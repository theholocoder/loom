import { createServer, connect, type AddressInfo, type Server, type Socket } from 'node:net';
import { afterEach } from 'vitest';
import type { CommandName, LoomApi, TopicName } from '../../src/shared/api';
import { UserError } from '../../src/shared/errors';
import type { CannotUpdate, LinkedMachine, LinkState, Machines as MachinesValue } from '../../src/shared/machines';
import { dial, type LinkedWire } from '../../src/main/machines/dial';
import { loadIdentity, type Identity } from '../../src/main/machines/identity';
import type { OwnerMessage } from '../../src/main/machines/link-messages';
import type { LinkedLoom } from '../../src/main/machines/linked-looms';
import { Machines, type LinkingOptions } from '../../src/main/machines/machines';
import { OwnUpdate } from '../../src/main/own-update';
import { Updates, type RestartOptions, type Updater } from '../../src/main/updates';
import { openDatabase, type LoomDatabase } from '../../src/main/storage/database';
import { Topic } from '../../src/main/topic';
import { ManualClock, tempDir } from './harness';

const undo: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (undo.length) await undo.pop()!();
});

export class StandInLoom {
  readonly invoked: { command: string; params: unknown }[] = [];
  readonly topics = new Map<string, Topic<unknown>>();
  readonly subscribed: string[] = [];
  commands: Partial<Record<CommandName, (params: never) => unknown>> = {};

  topic(name: TopicName, params?: object): Topic<unknown> {
    const key = JSON.stringify([name, params]);
    let topic = this.topics.get(key);
    if (!topic) this.topics.set(key, (topic = new Topic<unknown>([])));
    return topic;
  }

  readonly api: LoomApi = {
    invoke: async (command, ...params) => {
      this.invoked.push({ command, params: params[0] });
      const run = this.commands[command];
      if (!run) throw new UserError(`${command} is not scripted`);
      return (await run(params[0] as never)) as never;
    },
    subscribe: (topic, listener, ...params) => {
      this.subscribed.push(topic);
      return this.topic(topic, params[0] as object | undefined).subscribe(listener as never);
    },
  };
}

export class StandInUpdater implements Updater {
  readonly restarts: RestartOptions[] = [];
  readonly looks: ((version: string | null) => void)[] = [];

  checkAndDownload(): Promise<string | null> {
    return new Promise((resolve) => this.looks.push(resolve));
  }

  async quitAndInstall(options: RestartOptions): Promise<void> {
    this.restarts.push(options);
  }
}

export interface TestMachine {
  update: OwnUpdate;
  db: LoomDatabase;
  machines: Machines;
  links: Topic<readonly LinkedLoom[]>;
  loom: StandInLoom;
  userDataDir: string;
  access(): MachinesValue['access'];
  linked(): LinkedMachine[];
  address(): string;
  until(predicate: (value: MachinesValue) => boolean): Promise<MachinesValue>;
  stop(): Promise<void>;
}

export interface TestMachineOptions extends LinkingOptions {
  name?: string;
  userDataDir?: string;
  appVersion?: string;
  updater?: Updater;
  cannotUpdate?: CannotUpdate;
}

export async function startMachine(clock: ManualClock, { name = 'workstation', userDataDir = tempDir('loom-machine-'), appVersion = '1.0.0', updater, cannotUpdate = 'package', ...linking }: TestMachineOptions = {}): Promise<TestMachine> {
  const db = await openDatabase(userDataDir);
  const links = new Topic<readonly LinkedLoom[]>([]);
  const updates = new Updates(updater, clock);
  updates.start();
  const update = new OwnUpdate(updates, cannotUpdate);
  const machines = await Machines.load({ port: 0, ...linking, db, links, userDataDir, appVersion, clock, update });
  const loom = new StandInLoom();
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    updates.stop();
    await machines.stop();
    await db.destroy();
  };
  undo.push(stop);
  await machines.start(loom.api);
  await machines.commands['machines.renameThis']({ name });
  return {
    db,
    update,
    machines,
    links,
    loom,
    userDataDir,
    access: () => machines.topic.value.access,
    linked: () => machines.topic.value.linked,
    address: () => `127.0.0.1:${machines.topic.value.access.port}`,
    until: (predicate) =>
      new Promise((resolve) => {
        let unsubscribe = () => {};
        unsubscribe = machines.topic.subscribe((value) => {
          if (!predicate(value)) return;
          queueMicrotask(() => unsubscribe());
          resolve(value);
        });
      }),
    stop,
  };
}

export const linkIs =
  (state: LinkState['state']) =>
  ({ linked }: MachinesValue): boolean =>
    linked[0]?.link?.state === state;

export async function showCode({ machines, access }: TestMachine): Promise<string> {
  if (!access().on) await machines.commands['machines.setAccess']({ on: true });
  await machines.commands['machines.newCode']();
  return access().code!.code;
}

export async function linkTwo(from: TestMachine, to: TestMachine, { reachesThis = false, address }: { reachesThis?: boolean; address?: string } = {}): Promise<LoomApi> {
  const code = await showCode(to);
  await from.machines.commands['machines.link']({ address: address ?? to.address(), code, reachesThis });
  await from.until(linkIs('connected'));
  return reachedLoom(from, from.linked()[0]!.number)!.api;
}

export async function reachedBack(clock: ManualClock, machine: TestMachine): Promise<void> {
  await machine.until((value) => linkIs('connected')(value) || linkIs('offline')(value));
  if (linkIs('connected')(machine.machines.topic.value)) return;
  const met = machine.until(linkIs('connected'));
  clock.advance(1_000);
  await met;
}

export interface Cable {
  address: string;
  leadTo(port: number): void;
  cut(): void;
  pull(): void;
  pullBack(): void;
  plugIn(): void;
}

export async function cableTo(port: number): Promise<Cable> {
  let to = port;
  const pairs = new Set<[Socket, Socket]>();
  let pulled = false;
  let pulledBack = false;
  const server: Server = createServer((near) => {
    const far = connect(to, '127.0.0.1');
    const pair: [Socket, Socket] = [near, far];
    pairs.add(pair);
    for (const [from, into] of [pair, [far, near] as const]) {
      from.on('data', (chunk) => void (pulled || (pulledBack && from === far) || into.write(chunk)));
      from.on('error', () => {});
      from.on('close', () => {
        if (!pulled) into.destroy();
        pairs.delete(pair);
      });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const cut = () => {
    for (const pair of pairs) for (const socket of pair) socket.destroy();
  };
  undo.push(async () => {
    cut();
    await new Promise((resolve) => server.close(resolve));
  });
  return { address: `127.0.0.1:${(server.address() as AddressInfo).port}`, leadTo: (port) => (to = port), cut, pull: () => (pulled = true), pullBack: () => (pulledBack = true), plugIn: () => (pulled = pulledBack = false) };
}

export async function silentAddress(): Promise<string> {
  const sockets: Socket[] = [];
  const server = createServer((socket) => {
    socket.on('error', () => {});
    sockets.push(socket);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  undo.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  });
  return `127.0.0.1:${(server.address() as AddressInfo).port}`;
}

export interface Stranger {
  wire: LinkedWire;
  identity: Identity;
  send(message: object): void;
  next(): Promise<OwnerMessage | 'closed'>;
}

export async function stranger(to: { access(): { port: number } }, clock: ManualClock, identity?: Identity): Promise<Stranger> {
  const own = identity ?? (await loadIdentity(tempDir('loom-stranger-')));
  const { wire } = await dial({ host: '127.0.0.1', port: to.access().port }, 'any', own, clock, new AbortController().signal);
  undo.push(() => wire.close());
  return { wire, identity: own, send: (message) => wire.send(message as never), next: () => wire.next().catch(() => 'closed' as const) };
}

export function reachedLoom({ links }: TestMachine, number: number): LinkedLoom | undefined {
  return links.value.find(({ machine }) => machine.number === number);
}
