import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { Commands, LoomApi } from '../../shared/api';
import { UserError } from '../../shared/errors';
import { DEFAULT_LINK_PORT, isPort, machineAddressText, parseMachineAddress, type MachineAddress } from '../../shared/machine-address';
import type { MachineNumber } from '../../shared/machine-ids';
import { machineName } from '../../shared/machine-names';
import type { LinkedMachine, LinkMachineParams, Machines as MachinesValue } from '../../shared/machines';
import type { Clock, TimerHandle } from '../clock';
import type { LoomDatabase } from '../storage/database';
import { Topic } from '../topic';
import { answersWithin, dial } from './dial';
import { Guest } from './guest';
import { loadIdentity, type Identity, type PublicKey } from './identity';
import { LinkCode, readLinkCode } from './link-code';
import { LINK_FEATURES, LINK_PROTOCOL, type Hello, type Protocol } from './link-messages';
import { UPLOADS_FOLDER } from './link-uploads';
import type { LinkedLoom, LinkedLooms } from './linked-looms';
import { linkWithCode, showCodeTo } from './linking';
import { LinkListener, type Peer } from './listener';
import { ownPrivateAddresses } from './private-addresses';
import { RemoteLoom, type LinkRow } from './remote-loom';
import { WireClosed } from './wire';

const ACCESS_KEY = 'machineAccess';
const UPKEEP_MS = 30_000;
const LINKING_WITHIN_MS = 20_000;

export interface LinkingOptions {
  port?: number;
  protocol?: Protocol;
  features?: readonly string[];
}

export interface MachinesOptions extends LinkingOptions {
  db: LoomDatabase;
  userDataDir: string;
  appVersion: string;
  clock: Clock;
}

interface Access {
  on: boolean;
  name?: string;
  port?: number;
}

interface KeptLink extends LinkRow {
  ownName: string | null;
  theirName: string;
}

type MachineCommandName = Extract<keyof Commands, `machines.${string}`>;

export class Machines implements LinkedLooms {
  readonly topic: Topic<MachinesValue>;
  readonly commands: { [C in MachineCommandName]: (params: Commands[C]['params']) => Promise<void> };
  private readonly links = new Map<MachineNumber, KeptLink>();
  private readonly guests = new Map<MachineNumber, Guest>();
  private readonly remotes = new Map<MachineNumber, RemoteLoom>();
  private readonly listeners = new Set<(looms: readonly LinkedLoom[]) => void>();
  private readonly code: LinkCode;
  private readonly run = randomUUID();
  private readonly closing = new AbortController();
  private api: LoomApi | undefined;
  private identity: Promise<Identity> | undefined;
  private listener: LinkListener | undefined;
  private problem: string | undefined;
  private upkeep: TimerHandle | undefined;
  private changes: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly options: MachinesOptions,
    private access: Access,
    links: KeptLink[],
  ) {
    for (const link of links) this.links.set(link.number, link);
    this.code = new LinkCode(options.clock, () => this.publish());
    this.topic = new Topic(this.value());
    this.commands = {
      'machines.setAccess': ({ on }) => this.inTurn(() => this.setAccess(on === true)),
      'machines.setPort': ({ port }) => this.inTurn(() => this.setPort(port)),
      'machines.renameThis': ({ name }) => this.inTurn(() => this.renameThis(name)),
      'machines.newCode': async () => this.newCode(),
      'machines.link': (params) => this.link(params),
      'machines.rename': ({ number, name }) => this.inTurn(() => this.rename(number, name)),
      'machines.setAddress': ({ number, address }) => this.inTurn(() => this.setAddress(number, address)),
      'machines.remove': ({ number }) => this.inTurn(() => this.remove(number)),
    };
  }

  static async load(options: MachinesOptions): Promise<Machines> {
    const kept = await options.db.selectFrom('settings').select('value').where('key', '=', ACCESS_KEY).executeTakeFirst();
    const rows = await options.db.selectFrom('machine_links').selectAll().execute();
    const links = rows.map((row): KeptLink => ({
      number: row.number,
      publicKey: row.public_key as PublicKey,
      name: row.own_name ?? row.name,
      theirName: row.name,
      ownName: row.own_name,
      address: row.address,
      reachesThis: row.reaches_this === 1,
    }));
    return new Machines(options, kept ? (JSON.parse(kept.value) as Access) : { on: false }, links);
  }

  async start(api: LoomApi): Promise<void> {
    this.api = api;
    await rm(join(this.options.userDataDir, UPLOADS_FOLDER), { recursive: true, force: true }).catch(() => {});
    await this.inTurn(async () => {
      if (this.access.on) await this.listen();
      for (const { number, address } of this.links.values()) if (address !== null) await this.reach(number);
    });
  }

  async stop(): Promise<void> {
    this.closing.abort();
    this.code.hide();
    for (const remote of this.remotes.values()) remote.stop();
    await this.stopListening();
    await this.changes;
    for (const remote of this.remotes.values()) remote.stop();
    await this.stopListening();
    await Promise.all([...this.guests.values()].map((guest) => guest.leave()));
  }

  get(machine: MachineNumber): LinkedLoom | undefined {
    return this.remotes.get(machine);
  }

  subscribe(listener: (looms: readonly LinkedLoom[]) => void): () => void {
    this.listeners.add(listener);
    listener([...this.remotes.values()]);
    return () => this.listeners.delete(listener);
  }

  private get port(): number {
    return this.access.port ?? this.options.port ?? DEFAULT_LINK_PORT;
  }

  private get ownName(): string {
    return this.access.name ?? (machineName(hostname().replace(/\.local$/, '')) || 'This machine');
  }

  private value(): MachinesValue {
    const port = this.listener?.port ?? this.port;
    const { code, ended } = this.code.state;
    return {
      access: {
        on: this.access.on,
        name: this.ownName,
        port,
        addresses: this.access.on ? ownPrivateAddresses().map((host) => machineAddressText({ host, port })) : [],
        code,
        ...(ended && { codeEnded: ended }),
        ...(this.problem !== undefined && { problem: this.problem }),
      },
      linked: [...this.links.values()].map((link) => this.remotes.get(link.number)?.machine ?? shown(link)),
    };
  }

  private publish(): void {
    this.topic.set(this.value());
    for (const listener of [...this.listeners]) listener([...this.remotes.values()]);
  }

  private inTurn<T>(change: () => Promise<T>): Promise<T> {
    const changing = this.changes.then(() => {
      if (this.closing.signal.aborted) throw new UserError('Loom is closing.');
      return change();
    });
    this.changes = changing.catch(() => {});
    return changing;
  }

  private ownIdentity(): Promise<Identity> {
    this.identity ??= loadIdentity(this.options.userDataDir).catch((error: unknown) => {
      this.identity = undefined;
      throw error;
    });
    return this.identity;
  }

  private hello(): Hello {
    const { protocol = LINK_PROTOCOL, features = LINK_FEATURES, appVersion } = this.options;
    return { protocol, features: [...features], app: appVersion, name: this.ownName, run: this.run };
  }

  private async keepAccess(change: Partial<Access>): Promise<void> {
    const access = { ...this.access, ...change };
    const value = JSON.stringify(access);
    await this.options.db
      .insertInto('settings')
      .values({ key: ACCESS_KEY, value })
      .onConflict((c) => c.column('key').doUpdateSet({ value }))
      .execute();
    this.access = access;
  }

  private async setAccess(on: boolean): Promise<void> {
    await this.keepAccess({ on });
    if (on) await this.listen();
    else await this.stopListening();
    this.publish();
  }

  private async setPort(port: number): Promise<void> {
    if (!isPort(port)) throw new UserError('A port is a whole number from 1 to 65535.');
    await this.keepAccess({ port });
    if (this.access.on) {
      await this.stopListening();
      await this.listen();
    }
    this.publish();
  }

  private async renameThis(typed: string): Promise<void> {
    await this.keepAccess({ name: machineName(String(typed)) || undefined });
    this.publish();
  }

  private newCode(): void {
    if (!this.access.on || !this.listener) throw new UserError(this.problem ?? 'Turn on access to this machine first.');
    this.code.show();
  }

  private async listen(): Promise<void> {
    if (!this.listener) {
      try {
        this.listener = await LinkListener.start(this.port, await this.ownIdentity(), this.options.clock, (peer) => void this.meet(peer).catch((error: unknown) => this.lost(peer, error)));
        this.problem = undefined;
      } catch (error) {
        this.problem = (error as Error).message;
      }
    }
    if (this.upkeep !== undefined) this.options.clock.clearTimeout(this.upkeep);
    this.upkeep = this.options.clock.setTimeout(() => {
      this.upkeep = undefined;
      void this.inTurn(async () => {
        if (this.access.on) await this.listen();
        if (JSON.stringify(this.value().access) !== JSON.stringify(this.topic.value.access)) this.publish();
      }).catch(() => {});
    }, UPKEEP_MS);
  }

  private async stopListening(): Promise<void> {
    if (this.upkeep !== undefined) this.options.clock.clearTimeout(this.upkeep);
    this.upkeep = undefined;
    this.code.hide();
    this.problem = undefined;
    const { listener } = this;
    this.listener = undefined;
    await listener?.stop();
  }

  private lost({ wire }: Peer, error: unknown): void {
    wire.close();
    if (!(error instanceof WireClosed)) console.error('could not answer another machine:', error);
  }

  private async meet(peer: Peer): Promise<void> {
    const { wire, key } = peer;
    const first = await wire.next();
    if (first.type === 'link') return this.linkFrom(peer, first.nonce);
    const link = this.access.on ? [...this.links.values()].find(({ publicKey, reachesThis }) => reachesThis && publicKey === key) : undefined;
    if (first.type !== 'hello' || !link) return wire.sendLast({ type: 'refused', reason: 'not-linked' });
    wire.send({ type: 'hello', hello: this.hello() });
    if (!this.compatible(first.hello)) return this.heard(link.number, first.hello);
    peer.known();
    this.guestOf(link.number).serve(wire);
    this.heard(link.number, first.hello);
  }

  private compatible({ protocol }: Hello): boolean {
    const own = this.hello().protocol;
    return own.version >= protocol.oldest && protocol.version >= own.oldest;
  }

  private guestOf(number: MachineNumber): Guest {
    const known = this.guests.get(number);
    if (known) return known;
    const { clock, userDataDir } = this.options;
    const guest = new Guest(this.api!, clock, join(userDataDir, UPLOADS_FOLDER));
    this.guests.set(number, guest);
    return guest;
  }

  private async linkFrom(peer: Peer, nonce: string): Promise<void> {
    const { publicKey } = await this.ownIdentity();
    const accepted = await showCodeTo(peer, nonce, publicKey, () => this.hello(), this.code);
    if (!accepted) return;
    const address = accepted.port === undefined ? undefined : machineAddressText({ host: peer.address, port: accepted.port });
    await this.inTurn(async () => {
      if (peer.wire.closed) throw new WireClosed();
      await this.keepLink(peer.key, accepted.hello, { reachesThis: true, ...(address !== undefined && { address }) });
    });
    peer.wire.sendLast({ type: 'linked' });
  }

  private async link({ address: typedAddress, code: typedCode, reachesThis }: LinkMachineParams): Promise<void> {
    const address = parseMachineAddress(String(typedAddress));
    if (!address) throw new UserError('Type an address such as 192.168.1.20, or the name of the machine.');
    const code = readLinkCode(String(typedCode));
    if (!code) throw new UserError('A code has 16 letters and digits. Copy it from the other machine.');
    if (reachesThis !== true) return this.linkTo(address, code, undefined);
    const wasOn = this.access.on;
    const port = await this.inTurn(async () => {
      if (!this.listener) await this.listen();
      if (this.listener) return this.listener.port;
      const { problem } = this;
      if (!wasOn) await this.stopListening();
      throw new UserError(problem ?? "Loom can't give access to this machine.");
    });
    try {
      await this.linkTo(address, code, port);
    } catch (error) {
      await this.inTurn(async () => {
        if (!this.access.on) await this.stopListening();
      });
      throw error;
    }
  }

  private async linkTo(address: MachineAddress, code: string, port: number | undefined): Promise<void> {
    const { clock } = this.options;
    const identity = await this.ownIdentity();
    const dialled = await dial(address, 'any', identity, clock, this.closing.signal);
    const { wire, key } = dialled;
    const answeredInTime = answersWithin(LINKING_WITHIN_MS, dialled, clock);
    try {
      if (key === identity.publicKey) throw new UserError('That is the address of this machine. Type the one of the other machine.');
      const hello = await linkWithCode(wire, code, { connecting: identity.publicKey, showing: key }, { hello: this.hello(), ...(port !== undefined && { port }) });
      await this.inTurn(async () => {
        if (port !== undefined) await this.keepAccess({ on: true });
        await this.keepLink(key, hello, { address: machineAddressText(address), ...(port !== undefined && { reachesThis: true }) });
      });
    } catch (error) {
      if (error instanceof WireClosed) throw new UserError('The other machine closed the connection. Show a new code there, and try again.');
      throw error;
    } finally {
      answeredInTime();
      wire.close();
    }
  }

  private async keepLink(key: PublicKey, { name, app }: Hello, change: { address?: string; reachesThis?: true }): Promise<void> {
    const row = await this.options.db
      .insertInto('machine_links')
      .values({ public_key: key, name, own_name: null, address: change.address ?? null, reaches_this: change.reachesThis ? 1 : 0 })
      .onConflict((c) => c.column('public_key').doUpdateSet({ name, ...(change.address !== undefined && { address: change.address }), ...(change.reachesThis && { reaches_this: 1 }) }))
      .returningAll()
      .executeTakeFirstOrThrow();
    const { number, own_name: ownName, address } = row;
    this.links.set(number, { number, publicKey: key, name: ownName ?? name, theirName: name, ownName, address, reachesThis: row.reaches_this === 1, version: app });
    if (change.address !== undefined) await this.reach(number);
    this.publish();
  }

  private async reach(number: MachineNumber): Promise<void> {
    const known = this.remotes.get(number);
    if (known) return known.reconnect();
    let identity: Identity;
    try {
      identity = await this.ownIdentity();
    } catch (error) {
      this.problem = (error as Error).message;
      return this.publish();
    }
    const remote = new RemoteLoom({
      clock: this.options.clock,
      identity,
      hello: () => this.hello(),
      row: () => this.links.get(number) ?? removedLink(number),
      onHello: (hello) => this.heard(number, hello),
      onChange: () => this.publish(),
    });
    this.remotes.set(number, remote);
    remote.start();
  }

  private heard(number: MachineNumber, { name, app }: Hello): void {
    const link = this.links.get(number);
    if (!link || (link.theirName === name && link.version === app)) return;
    this.links.set(number, { ...link, theirName: name, name: link.ownName ?? name, version: app });
    this.publish();
    if (link.theirName === name) return;
    void this.inTurn(async () => void (await this.options.db.updateTable('machine_links').set({ name }).where('number', '=', number).execute())).catch(() => {});
  }

  private linked(number: MachineNumber): KeptLink {
    const link = this.links.get(number);
    if (!link) throw new UserError('That machine is no longer linked.');
    return link;
  }

  private async rename(number: MachineNumber, typed: string): Promise<void> {
    this.linked(number);
    const ownName = machineName(String(typed)) || null;
    await this.options.db.updateTable('machine_links').set({ own_name: ownName }).where('number', '=', number).execute();
    const link = this.linked(number);
    this.links.set(number, { ...link, ownName, name: ownName ?? link.theirName });
    this.publish();
  }

  private async setAddress(number: MachineNumber, typed: string): Promise<void> {
    if (this.linked(number).address === null) throw new UserError('This machine has no access to that one. Link it with a code from there.');
    const parsed = parseMachineAddress(String(typed));
    if (!parsed) throw new UserError('Type an address such as 192.168.1.20, or the name of the machine.');
    const address = machineAddressText(parsed);
    await this.options.db.updateTable('machine_links').set({ address }).where('number', '=', number).execute();
    this.links.set(number, { ...this.linked(number), address });
    await this.reach(number);
    this.publish();
  }

  private async remove(number: MachineNumber): Promise<void> {
    this.linked(number);
    await this.options.db.deleteFrom('machine_links').where('number', '=', number).execute();
    const remote = this.remotes.get(number);
    const guest = this.guests.get(number);
    remote?.stop();
    this.remotes.delete(number);
    this.guests.delete(number);
    this.links.delete(number);
    const left = guest?.leave();
    this.publish();
    await left;
  }
}

function shown({ number, name, address, reachesThis, version }: LinkRow): LinkedMachine {
  return { number, name, address, link: null, reachesThis, ...(version !== undefined && { version }) };
}

function removedLink(number: MachineNumber): LinkRow {
  return { number, publicKey: '' as PublicKey, name: 'That machine', address: null, reachesThis: false };
}
