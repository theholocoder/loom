import type { LoomApi, TopicArgs, Topics, Unsubscribe } from '../../shared/api';
import { UserError } from '../../shared/errors';
import type { MachineNumber } from '../../shared/machine-ids';
import type { MachineInView } from '../../shared/machines';
import type { Clock, TimerHandle } from '../clock';
import { Topic } from '../topic';
import { idsHere } from './id-translation';
import { CLONE_FEATURE } from './link-messages';
import type { LinkedLoom, LinkedLooms } from './linked-looms';
import { checkList } from './list-items';
import { LIST_TOPICS, type ListTopic } from './routes';
import { subscribeUnlessRefused } from './subscribe-unless-refused';

const HIDDEN_AFTER_MS = 60_000;

type Lists = { [T in ListTopic]: Topics[T] };

const NO_LISTS: Lists = { environments: [], projects: [], removedProjects: [], sessions: [], subscriptionLimits: [] };

const TOPICS = Object.keys(LIST_TOPICS) as ListTopic[];

const SESSIONS_BEFORE_PROJECTS = TOPICS.toReversed();

interface Machine {
  number: MachineNumber;
  name: string;
  connected?: LoomApi;
  inView: boolean;
  clones?: boolean;
  lists: Lists;
  unsubscribes: Unsubscribe[];
  hiding?: TimerHandle;
}

type ConnectionListener = (api: LoomApi | undefined) => void;

export class LinkedMachines {
  readonly inView = new Topic<MachineInView[]>([]);
  readonly lists: { [T in ListTopic]: Topic<Topics[T]> } = {
    environments: new Topic<Topics['environments']>([]),
    projects: new Topic<Topics['projects']>([]),
    removedProjects: new Topic<Topics['removedProjects']>([]),
    sessions: new Topic<Topics['sessions']>([]),
    subscriptionLimits: new Topic<Topics['subscriptionLimits']>([]),
  };
  private readonly machines = new Map<MachineNumber, Machine>();
  private readonly connections = new Map<MachineNumber, Set<ConnectionListener>>();
  private readonly unsubscribe: Unsubscribe;

  constructor(
    looms: LinkedLooms,
    private readonly clock: Clock,
  ) {
    this.unsubscribe = looms.subscribe((list) => this.update(list));
  }

  connectedNumbers(): MachineNumber[] {
    return [...this.machines.values()].filter((machine) => machine.connected).map((machine) => machine.number);
  }

  nameOf(number: MachineNumber): string {
    return this.machines.get(number)?.name ?? 'another machine';
  }

  api(number: MachineNumber): LoomApi {
    const machine = this.machines.get(number);
    if (!machine) throw new UserError("This Session's machine is no longer linked.");
    if (!machine.connected) throw new UserError(`${machine.name} isn't connected. Try again when it is back.`);
    return machine.connected;
  }

  onConnection(number: MachineNumber, listener: ConnectionListener): Unsubscribe {
    const listeners = this.connections.get(number) ?? new Set();
    this.connections.set(number, listeners.add(listener));
    const connected = this.machines.get(number)?.connected;
    if (connected) listener(connected);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && this.connections.get(number) === listeners) this.connections.delete(number);
    };
  }

  close(): void {
    this.unsubscribe();
    for (const machine of this.machines.values()) this.disconnect(machine);
    for (const machine of this.machines.values()) this.stopHiding(machine);
    this.machines.clear();
  }

  private update(looms: readonly LinkedLoom[]): void {
    const reached = looms.filter((loom) => loom.machine.link !== null);
    const numbers = new Set(reached.map((loom) => loom.machine.number));
    for (const machine of [...this.machines.values()]) {
      if (numbers.has(machine.number)) continue;
      this.disconnect(machine);
      this.hide(machine);
      this.machines.delete(machine.number);
    }
    for (const loom of reached) this.updateMachine(loom);
    this.publishInView();
  }

  private updateMachine({ machine: { number, name, link }, api, features }: LinkedLoom): void {
    const machine = this.machines.get(number) ?? { number, name, inView: false, lists: NO_LISTS, unsubscribes: [] };
    this.machines.set(number, machine);
    machine.name = name;
    machine.clones = features.has(CLONE_FEATURE);
    if (link?.state === 'connected') {
      if (machine.connected !== api) this.connect(machine, api);
      return;
    }
    this.disconnect(machine);
    if (link?.state === 'incompatible') this.hide(machine);
    else if (machine.inView) this.hideLater(machine, (link?.state === 'offline' ? link.since : undefined) ?? this.clock.now());
  }

  private connect(machine: Machine, api: LoomApi): void {
    this.disconnect(machine);
    this.stopHiding(machine);
    machine.connected = api;
    machine.inView = true;
    this.publishInView();
    machine.unsubscribes = TOPICS.map((topic) => this.follow(machine, api, topic));
    this.announce(machine, api);
  }

  private follow<T extends ListTopic>(machine: Machine, api: LoomApi, topic: T): Unsubscribe {
    const ids = idsHere(machine.number);
    const translate = LIST_TOPICS[topic] as (item: Topics[T][number], to: typeof ids) => Topics[T][number];
    const onList = (list: Topics[T]) => {
      if (machine.connected !== api) return;
      checkList(topic, list);
      machine.lists = { ...machine.lists, [topic]: list.map((item) => translate(item, ids)) };
      this.publish(topic);
    };
    return subscribeUnlessRefused(api, topic, onList, ...([] as unknown as TopicArgs<T>));
  }

  private disconnect(machine: Machine): void {
    if (!machine.connected) return;
    machine.connected = undefined;
    for (const unsubscribe of machine.unsubscribes.splice(0)) unsubscribe();
    this.announce(machine, undefined);
  }

  private announce(machine: Machine, api: LoomApi | undefined): void {
    for (const listener of [...(this.connections.get(machine.number) ?? [])]) listener(api);
  }

  private hideLater(machine: Machine, since: number): void {
    if (machine.hiding !== undefined) return;
    const left = since + HIDDEN_AFTER_MS - this.clock.now();
    if (left <= 0) return this.hide(machine);
    machine.hiding = this.clock.setTimeout(() => {
      machine.hiding = undefined;
      this.hide(machine);
      this.publishInView();
    }, left);
  }

  private stopHiding(machine: Machine): void {
    if (machine.hiding === undefined) return;
    this.clock.clearTimeout(machine.hiding);
    machine.hiding = undefined;
  }

  private hide(machine: Machine): void {
    this.stopHiding(machine);
    if (!machine.inView) return;
    machine.inView = false;
    machine.lists = NO_LISTS;
    for (const topic of SESSIONS_BEFORE_PROJECTS) this.publish(topic);
  }

  private publish<T extends ListTopic>(topic: T): void {
    const merged = [...this.machines.values()].sort((a, b) => a.number - b.number).flatMap((machine) => machine.lists[topic] as Topics[T][number][]);
    (this.lists[topic] as unknown as Topic<Topics[T][number][]>).set(merged);
  }

  private publishInView(): void {
    const shown = [...this.machines.values()].filter((machine) => machine.inView).sort((a, b) => a.number - b.number);
    this.inView.set(shown.map(({ number, name, connected, clones }) => ({ number, name, reconnecting: !connected, ...(clones && { clones }) })));
  }
}
