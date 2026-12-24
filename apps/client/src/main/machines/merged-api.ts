import type { CommandName, Commands, LoomApi, TopicArgs, TopicName, TopicParams, Topics, Unsubscribe } from '../../shared/api';
import { UserError } from '../../shared/errors';
import { THIS_MACHINE, type MachineNumber } from '../../shared/machine-ids';
import type { Clock } from '../clock';
import { ClonesElsewhere, type MergedCommand } from './clones-elsewhere';
import { idsHere, idsOnOwner, type MachineIds, type Translate } from './id-translation';
import type { LinkedLooms } from './linked-looms';
import { LinkedMachines } from './linked-machines';
import { OwnerPanels } from './owner-panels';
import { COMMAND_ROUTES, LIST_TOPICS, OWNED_TOPICS, UNAVAILABLE_COMMANDS, UNAVAILABLE_TOPICS, type CommandRoute, type ListTopic, type OwnedTopic } from './routes';
import { sendAttachments } from './send-attachments';
import { subscribeUnlessRefused } from './subscribe-unless-refused';

type AnyRoute = CommandRoute<unknown, unknown>;
type OwnedRoute = { machine(params: unknown): MachineNumber; params: Translate<unknown>; value?: Translate<unknown>; item?: Translate<object> };
type AnyInvoke = (command: CommandName, params?: unknown) => Promise<unknown>;

export class MergedApi implements LoomApi {
  private readonly machines: LinkedMachines;
  private readonly clones: ClonesElsewhere;
  private readonly ownerPanels = new OwnerPanels();

  constructor(
    private readonly own: LoomApi,
    looms: LinkedLooms,
    clock: Clock,
  ) {
    this.machines = new LinkedMachines(looms, clock);
    this.clones = new ClonesElsewhere(this, looms);
  }

  close(): void {
    this.clones.close();
    this.machines.close();
  }

  invoke: LoomApi['invoke'] = async (command, ...params) => (await this.route(command, params[0])) as never;

  subscribe: LoomApi['subscribe'] = (topic, listener, ...params) => {
    if (topic === 'machinesInView') return this.machines.inView.subscribe(listener as (value: Topics['machinesInView']) => void);
    if (topic === 'clones') return this.clones.topic.subscribe(listener as (value: Topics['clones']) => void);
    if (Object.hasOwn(LIST_TOPICS, topic)) return this.subscribeList(topic as ListTopic, listener as (list: unknown[]) => void);
    const owner = this.ownerOfTopic(topic, params[0]);
    if (owner === THIS_MACHINE) return this.own.subscribe(topic, listener, ...params);
    return this.subscribeOwned(topic as OwnedTopic, owner, params[0], listener as (value: unknown) => void);
  };

  private async route(command: CommandName, params: unknown): Promise<unknown> {
    const invokeOwn = () => (this.own.invoke as AnyInvoke)(command, params);
    if (Object.hasOwn(UNAVAILABLE_COMMANDS, command)) {
      const owner = (UNAVAILABLE_COMMANDS[command as keyof typeof UNAVAILABLE_COMMANDS] as (params: unknown) => MachineNumber)(params);
      if (owner !== THIS_MACHINE) throw this.unavailableOn(owner);
      return invokeOwn();
    }
    if (Object.hasOwn(this.clones.commands, command)) return this.clones.commands[command as MergedCommand](params as never);
    if (!Object.hasOwn(COMMAND_ROUTES, command)) return invokeOwn();
    const route = COMMAND_ROUTES[command as keyof typeof COMMAND_ROUTES] as AnyRoute;
    switch (route.to) {
      case 'this-machine':
        return invokeOwn();
      case 'list':
        return [...((await invokeOwn()) as unknown[]), ...this.machines.lists[route.topic].value];
      case 'every-machine':
        for (const number of this.machines.connectedNumbers()) (this.machines.api(number).invoke as AnyInvoke)(command, params).catch((error: unknown) => console.warn(`${command} failed on ${this.machines.nameOf(number)}:`, error));
        return invokeOwn();
      case 'owner': {
        const owner = route.machine(params);
        if (owner === THIS_MACHINE) return invokeOwn();
        const api = this.machines.api(owner);
        const sent = route.params(await this.toSend(command, params, owner, api), idsOnOwner(owner));
        return route.result(await (api.invoke as AnyInvoke)(command, sent), idsHere(owner));
      }
    }
  }

  private async toSend(command: CommandName, params: unknown, owner: MachineNumber, api: LoomApi): Promise<unknown> {
    switch (command) {
      case 'sessions.send':
      case 'sessions.create':
      case 'sessions.start': {
        const message = params as Commands['sessions.send' | 'sessions.create']['params'];
        return message.attachments ? { ...message, attachments: await sendAttachments(api, owner, message.attachments) } : message;
      }
      case 'sessions.setPanels': {
        const { id, panels } = params as Commands['sessions.setPanels']['params'];
        return { id, panels: this.ownerPanels.arrange(id, panels) };
      }
      default:
        return params;
    }
  }

  private subscribeList(topic: ListTopic, listener: (list: unknown[]) => void): Unsubscribe {
    let own: unknown[] | undefined;
    const linked = this.machines.lists[topic];
    const emit = () => own && listener(linked.value.length ? [...own, ...linked.value] : own);
    const stopOwn = this.own.subscribe(topic, (list) => {
      own = list;
      emit();
    });
    const stopLinked = linked.changes(emit);
    return () => {
      stopOwn();
      stopLinked();
    };
  }

  private ownerOfTopic(topic: TopicName, params: unknown): MachineNumber {
    if (Object.hasOwn(UNAVAILABLE_TOPICS, topic)) {
      const owner = (UNAVAILABLE_TOPICS[topic as keyof typeof UNAVAILABLE_TOPICS] as (params: unknown) => MachineNumber)(params);
      if (owner !== THIS_MACHINE) throw this.unavailableOn(owner);
      return owner;
    }
    if (!params || !Object.hasOwn(OWNED_TOPICS, topic)) return THIS_MACHINE;
    return OWNED_TOPICS[topic as OwnedTopic].machine(params as never);
  }

  private subscribeOwned(topic: OwnedTopic, owner: MachineNumber, params: unknown, listener: (value: unknown) => void): Unsubscribe {
    const route = OWNED_TOPICS[topic] as unknown as OwnedRoute;
    const read = translated(route, idsHere(owner));
    const shown = (value: unknown) => (topic === 'panels' ? this.ownerPanels.shownHere((params as TopicParams['panels']).sessionId, value as Topics['panels']) : value);
    const sent = [route.params(params, idsOnOwner(owner))] as unknown as TopicArgs<OwnedTopic>;
    let stop: Unsubscribe | undefined;
    const stopWatching = this.machines.onConnection(owner, (api) => {
      stop?.();
      stop = api && subscribeUnlessRefused(api, topic, (value) => listener(shown(read(value))), ...sent);
    });
    const stopArranging = topic === 'panels' && this.ownerPanels.watch((params as TopicParams['panels']).sessionId, listener);
    return () => {
      stopWatching();
      if (stopArranging) stopArranging();
      stop?.();
    };
  }

  private unavailableOn(owner: MachineNumber): UserError {
    return new UserError(`Loom can't do this from here for a Session on ${this.machines.nameOf(owner)}.`);
  }
}

function translated({ value, item }: OwnedRoute, ids: MachineIds): (value: unknown) => unknown {
  if (value) return (read) => value(read, ids);
  const known = new WeakMap<object, object>();
  return (list) =>
    (list as object[]).map((read) => {
      const kept = known.get(read) ?? item!(read, ids);
      known.set(read, kept);
      return kept;
    });
}
