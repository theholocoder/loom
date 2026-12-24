import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import type { Commands, LoomApi } from '../../shared/api';
import { UserError } from '../../shared/errors';
import { ADDRESS_RULE, DEFAULT_LINK_PORT, isPort, PORT_RULE, machineAddressText, parseMachineAddress, type MachineAddress } from '../../shared/machine-address';
import type { MachineNumber } from '../../shared/machine-ids';
import { machineName } from '../../shared/machine-names';
import type { LinkedMachine, LinkMachineParams, Machines as MachinesValue } from '../../shared/machines';
import type { Clock, TimerHandle } from '../clock';
import type { LoomDatabase } from '../storage/database';
import { restoresSoFar } from '../storage/snapshots';
import { Topic } from '../topic';
import { answersWithin, dial } from './dial';
import type { OwnUpdate } from '../own-update';
import { answerInstall, ServedLoom } from './served-loom';
import { loadIdentity, type Identity, type PublicKey } from './identity';
import { LinkCode, readLinkCode } from './link-code';
import { LINK_FEATURES, LINK_PROTOCOL, loomToUpdate, type Hello, type Protocol } from './link-messages';
import { LinkStore, type MachineLink } from './link-store';
import type { LinkedLoom } from './linked-looms';
import { linkWithCode, showCodeTo } from './linking';
import { LinkListener, type Caller } from './listener';
import { ownPrivateAddresses } from './private-addresses';
import { ReachedLoom } from './reached-loom';
import { WireClosed } from './wire';

const UPKEEP_MS = 30_000;
const LINKING_WITHIN_MS = 20_000;

export interface LinkingOptions {
  port?: number;
  protocol?: Protocol;
  features?: readonly string[];
}

interface MachinesOptions extends LinkingOptions {
  db: LoomDatabase;
  links: Topic<readonly LinkedLoom[]>;
  userDataDir: string;
  appVersion: string;
  clock: Clock;
  update: OwnUpdate;
}

type MachineCommandName = Extract<keyof Commands, `machines.${string}`>;

export class Machines {
  readonly topic: Topic<MachinesValue>;
  readonly commands: { [C in MachineCommandName]: (params: Commands[C]['params']) => Promise<Commands[C]['result']> };
  private readonly served = new Map<MachineNumber, ServedLoom>();
  private readonly reached = new Map<MachineNumber, ReachedLoom>();
  private readonly code: LinkCode;
  private readonly run = randomUUID();
  private readonly closing = new AbortController();
  private api: LoomApi | undefined;
  private identity: Promise<Identity> | undefined;
  private listener: LinkListener | undefined;
  private problem: string | undefined;
  private upkeep: TimerHandle | undefined;
  private changes: Promise<unknown> = Promise.resolve();
  private linking = false;
  private accessWhileLinking = false;

  private constructor(
    private readonly options: MachinesOptions,
    private readonly store: LinkStore,
  ) {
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
      'machines.update': ({ number, working }) => this.update(number, working),
      'machines.remove': ({ number }) => this.inTurn(() => this.remove(number)),
    };
  }

  static async load(options: MachinesOptions): Promise<Machines> {
    return new Machines(options, await LinkStore.load(options.db, restoresSoFar(options.userDataDir)));
  }

  async start(api: LoomApi): Promise<void> {
    this.api = api;
    await this.inTurn(async () => {
      if (this.accessOn) await this.listen();
      for (const { number, address } of this.store.all()) if (address !== null) await this.reach(number);
    });
  }

  async stop(): Promise<void> {
    this.closing.abort();
    this.code.hide();
    for (const loom of this.reached.values()) loom.stop();
    await this.stopListening();
    await this.changes;
    for (const loom of this.reached.values()) loom.stop();
    await this.stopListening();
    for (const loom of this.served.values()) loom.leave();
  }

  private get accessOn(): boolean {
    return this.store.access.on || this.accessWhileLinking;
  }

  private get port(): number {
    return this.store.access.port ?? this.options.port ?? DEFAULT_LINK_PORT;
  }

  private get ownName(): string {
    return this.store.access.name ?? (machineName(hostname().replace(/\.local$/, '')) || 'This machine');
  }

  private value(): MachinesValue {
    const port = this.listener?.port ?? this.port;
    const { code, ended } = this.code.state;
    return {
      access: {
        on: this.accessOn,
        name: this.ownName,
        port,
        addresses: this.accessOn ? ownPrivateAddresses().map((host) => machineAddressText({ host, port })) : [],
        code,
        ...(ended && { codeEnded: ended }),
        ...(this.problem !== undefined && { problem: this.problem }),
      },
      linked: this.store.all().map((link) => ({ ...(this.reached.get(link.number)?.machine ?? notReached(link)), ...(link.awaited && { notSeenYet: true as const }) })),
    };
  }

  private publish(): void {
    this.topic.set(this.value());
    this.options.links.set([...this.reached.values()]);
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

  private async setAccess(on: boolean): Promise<void> {
    try {
      if (on) {
        await this.store.keepAccess({ on });
        this.accessWhileLinking = false;
        await this.listen();
      } else {
        this.accessWhileLinking = false;
        await this.stopListening();
        await this.store.closeAccessEvenIfNotKept();
      }
    } finally {
      this.publish();
    }
  }

  private async setPort(port: number): Promise<void> {
    if (!isPort(port)) throw new UserError(PORT_RULE);
    await this.store.keepAccess({ port });
    if (this.accessOn) {
      await this.stopListening();
      await this.listen();
    }
    this.publish();
  }

  private async renameThis(typed: string): Promise<string> {
    await this.store.keepAccess({ name: machineName(String(typed)) || undefined });
    this.publish();
    return this.ownName;
  }

  private newCode(): void {
    if (!this.accessOn || !this.listener) throw new UserError(this.problem ?? 'Turn on access to this machine first.');
    this.code.show();
  }

  private async listen(): Promise<void> {
    if (!this.listener) {
      try {
        this.listener = await LinkListener.start(this.port, await this.ownIdentity(), this.options.clock, (caller) => void this.meet(caller).catch((error: unknown) => this.lost(caller, error)));
        this.problem = undefined;
      } catch (error) {
        this.problem = (error as Error).message;
      }
    }
    if (this.upkeep !== undefined) this.options.clock.clearTimeout(this.upkeep);
    this.upkeep = this.options.clock.setTimeout(() => {
      this.upkeep = undefined;
      void this.inTurn(async () => {
        if (this.accessOn) await this.listen();
        if (JSON.stringify(this.value().access) !== JSON.stringify(this.topic.value.access)) this.publish();
      }).catch(() => {});
    }, UPKEEP_MS);
  }

  private async stopListening(): Promise<void> {
    if (this.upkeep !== undefined) this.options.clock.clearTimeout(this.upkeep);
    this.upkeep = undefined;
    this.problem = undefined;
    const { listener } = this;
    this.listener = undefined;
    this.code.hide();
    await listener?.stop();
  }

  private lost({ wire }: Caller, error: unknown): void {
    wire.close();
    if (!(error instanceof WireClosed)) console.error('could not answer another machine:', error);
  }

  private async meet(caller: Caller): Promise<void> {
    const { wire, key } = caller;
    const first = await wire.next();
    if (first.type === 'link') return this.linkFrom(caller, first.nonce);
    const link = this.allowed(key);
    if (first.type !== 'hello' || !link) return wire.sendLast({ type: 'refused', reason: 'not-linked' });
    if (link.awaited) this.seen(link.number);
    wire.send({ type: 'hello', hello: this.hello() });
    if (loomToUpdate(this.hello().protocol, first.hello.protocol)) {
      this.heard(link.number, first.hello);
      return this.updateFor(caller);
    }
    caller.known();
    this.servedLoom(link.number, key).serve(wire);
    this.heard(link.number, first.hello);
  }

  private allowed(key: PublicKey): MachineLink | undefined {
    return this.store.access.on ? this.store.allowed(key) : undefined;
  }

  private async updateFor({ wire, key }: Caller): Promise<void> {
    const { update } = this.options;
    wire.send({ type: 'update', update: update.topic.value });
    const asked = await wire.next();
    if (!this.allowed(key)) return wire.sendLast({ type: 'refused', reason: 'not-linked' });
    if (asked.type === 'install') answerInstall(wire, update, asked, () => !!this.allowed(key));
  }

  private servedLoom(number: MachineNumber, key: PublicKey): ServedLoom {
    const known = this.served.get(number);
    if (known) return known;
    const { clock, userDataDir } = this.options;
    const loom = new ServedLoom(this.api!, clock, userDataDir, this.options.update, () => !!this.allowed(key));
    this.served.set(number, loom);
    return loom;
  }

  private async linkFrom(caller: Caller, nonce: string): Promise<void> {
    const { publicKey } = await this.ownIdentity();
    const accepted = await showCodeTo(caller, nonce, publicKey, () => this.hello(), this.code);
    if (!accepted) return;
    const address = accepted.port === undefined ? undefined : machineAddressText({ host: caller.address, port: accepted.port });
    await this.inTurn(async () => {
      if (caller.wire.closed) throw new WireClosed();
      await this.keepLink(caller.key, accepted.hello, { reachesThis: true, awaited: true, ...(address !== undefined && { address }) });
    });
    caller.wire.sendLast({ type: 'linked' });
  }

  private async link({ address: typedAddress, code: typedCode, reachesThis }: LinkMachineParams): Promise<void> {
    const address = parseMachineAddress(String(typedAddress));
    if (!address) throw new UserError(ADDRESS_RULE);
    const code = readLinkCode(String(typedCode));
    if (!code) throw new UserError('A code has 16 letters and digits. Copy it from the other machine.');
    if (this.linking) throw new UserError('Loom is already linking a machine. Wait for it to finish.');
    this.linking = true;
    try {
      if (reachesThis === true) await this.givingAccess((port) => this.linkTo(address, code, port));
      else await this.linkTo(address, code, undefined);
    } finally {
      this.linking = false;
    }
  }

  private async givingAccess(link: (port: number) => Promise<void>): Promise<void> {
    const port = await this.inTurn(async () => {
      if (!this.accessOn) {
        this.accessWhileLinking = true;
        await this.listen();
        this.publish();
      }
      return this.listener?.port;
    });
    try {
      if (port === undefined) throw new UserError(this.problem ?? "Loom can't give access to this machine.");
      await link(port);
    } catch (error) {
      if (!this.closing.signal.aborted) {
        await this.inTurn(async () => {
          if (!this.accessWhileLinking) return;
          this.accessWhileLinking = false;
          await this.stopListening();
          this.publish();
        });
      }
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
      const { hello, confirmed } = await linkWithCode(wire, code, { connecting: identity.publicKey, showing: key }, { hello: this.hello(), ...(port !== undefined && { port }) });
      await this.inTurn(async () => {
        await this.keepLink(key, hello, { address: machineAddressText(address), ...(port !== undefined && { reachesThis: true }) });
        if (this.accessWhileLinking) await this.store.keepAccess({ on: true });
        this.accessWhileLinking = false;
      });
      if (!confirmed) throw new UserError(`The connection dropped at the last step. If ${hello.name} doesn't connect below, link it again with a new code.`);
    } catch (error) {
      if (error instanceof WireClosed) throw new UserError('The other machine closed the connection. Show a new code there, and try again.');
      throw error;
    } finally {
      answeredInTime();
      wire.close();
    }
  }

  private async keepLink(key: PublicKey, hello: Hello, change: { address?: string; reachesThis?: true; awaited?: true }): Promise<void> {
    const { number } = await this.store.link(key, hello, change);
    if (change.address !== undefined) await this.reach(number);
    this.publish();
  }

  private async reach(number: MachineNumber): Promise<void> {
    const known = this.reached.get(number);
    if (known) return known.reconnect();
    let identity: Identity;
    try {
      identity = await this.ownIdentity();
    } catch (error) {
      this.problem = (error as Error).message;
      return this.publish();
    }
    const last = this.store.get(number);
    const loom = new ReachedLoom({
      clock: this.options.clock,
      identity,
      hello: () => this.hello(),
      link: () => this.store.find(number) ?? last,
      onHello: (hello) => this.heard(number, hello),
      onChange: () => this.publish(),
    });
    this.reached.set(number, loom);
    loom.start();
  }

  private seen(number: MachineNumber): void {
    void this.inTurn(async () => {
      if (!this.store.find(number)) return;
      await this.store.change(number, { awaited: 0 });
      this.publish();
    }).catch((error: unknown) => console.error('could not keep that a linked machine came:', error));
  }

  private heard(number: MachineNumber, { name, app }: Hello): void {
    const link = this.store.find(number);
    if (!link || (link.theirName === name && link.version === app)) return;
    void this.inTurn(async () => {
      if (!this.store.find(number)) return;
      await this.store.change(number, { name, version: app });
      this.publish();
    }).catch(() => {});
  }

  private async rename(number: MachineNumber, typed: string): Promise<string> {
    const { name } = await this.store.change(number, { given_name: machineName(String(typed)) || null });
    this.publish();
    return name;
  }

  private async setAddress(number: MachineNumber, typed: string): Promise<string> {
    if (this.store.get(number).address === null) throw new UserError('This machine has no access to that one. Link it with a code from there.');
    const parsed = parseMachineAddress(String(typed));
    if (!parsed) throw new UserError(ADDRESS_RULE);
    const address = machineAddressText(parsed);
    await this.store.change(number, { address });
    await this.reach(number);
    this.publish();
    return address;
  }

  private async update(number: MachineNumber, working: number): Promise<void> {
    const { address } = this.store.get(number);
    const loom = this.reached.get(number);
    if (address === null || !loom) throw new UserError('This machine has no access to that one. Link it with a code from there.');
    await loom.update(Number.isSafeInteger(working) && working > 0 ? working : 0);
  }

  private async remove(number: MachineNumber): Promise<void> {
    this.store.get(number);
    const removedFromDatabase = this.store.remove(number);
    this.reached.get(number)?.stop();
    this.reached.delete(number);
    this.served.get(number)?.leave();
    this.served.delete(number);
    this.publish();
    await removedFromDatabase;
  }
}

function notReached({ number, name, address, reachesThis, version }: MachineLink): LinkedMachine {
  return { number, name, address, link: null, reachesThis, version };
}
