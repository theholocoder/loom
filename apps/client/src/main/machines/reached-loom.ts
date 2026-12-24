import { randomUUID } from 'node:crypto';
import type { LoomApi, TopicName, Unsubscribe } from '../../shared/api';
import { UserError } from '../../shared/errors';
import { commandAccess, topicAccess } from '../../shared/link-access';
import { sentAsChanges, withListChange, type ListChange } from '../../shared/list-changes';
import { parseMachineAddress } from '../../shared/machine-address';
import { UPDATE_FEATURE, updateNeeded, type LinkedMachine, type LinkState, type MachineUpdate, type OfflineReason } from '../../shared/machines';
import type { Clock, TimerHandle } from '../clock';
import { answersWithin, dial, OtherMachine, type LinkedWire } from './dial';
import type { Identity } from './identity';
import { loomToUpdate, type Answer, type CallMessage, type Hello } from './link-messages';
import type { MachineLink } from './link-store';
import type { LinkedLoom } from './linked-looms';

const HELLO_WITHIN_MS = 10_000;
const OFFLINE_AFTER_MS = 60_000;
const FIRST_RETRY_MS = 1_000;
const LONGEST_RETRY_MS = 30_000;
const STEADY_AFTER_MS = 30_000;
const INCOMPATIBLE_RETRY_MS = 60_000;
const INSTALL_ANSWER_WITHIN_MS = 30_000;
const MAX_LIST_LENGTH = 1_000_000;

interface ReachedLoomOptions {
  clock: Clock;
  identity: Identity;
  hello: () => Hello;
  link: () => MachineLink;
  onHello: (hello: Hello) => void;
  onChange: () => void;
}

interface PendingCall {
  message: CallMessage;
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  sentTo?: string;
}

interface Subscription {
  topic: TopicName;
  params?: object;
  listener: (value: unknown) => void;
  list: unknown[];
}

export class ReachedLoom implements LinkedLoom {
  readonly api: LoomApi;
  private state: LinkState = { state: 'connecting' };
  private offered: ReadonlySet<string> = new Set();
  private lacksSome = false;
  private wire: LinkedWire | undefined;
  private run: string | undefined;
  private readonly calls = new Map<string, PendingCall>();
  private readonly subscriptions = new Map<number, Subscription>();
  private nextSubscription = 1;
  private attempt = new AbortController();
  private retryIn = FIRST_RETRY_MS;
  private lostAt: number;
  private metAt = 0;
  private lastReachedAt: number | undefined;
  private retryTimer: TimerHandle | undefined;
  private offlineTimer: TimerHandle | undefined;
  private stopped = false;
  private offeredUpdate: MachineUpdate | undefined;
  private installing: { id: string; working: number; resolve: () => void; reject: (error: Error) => void } | undefined;

  constructor(private readonly options: ReachedLoomOptions) {
    this.lostAt = options.clock.now();
    this.api = {
      invoke: (command, ...params) => this.invoke(command, params[0] as object | undefined) as never,
      subscribe: (topic, listener, ...params) => this.subscribe(topic, listener as (value: unknown) => void, params[0] as object | undefined),
    };
  }

  get machine(): LinkedMachine {
    const { number, name, address, reachesThis, version } = this.options.link();
    const update = this.state.state === 'connected' || this.state.state === 'incompatible' ? this.offeredUpdate : undefined;
    return { number, name, address, link: this.state, reachesThis, version, ...(this.offered.size > 0 && { features: [...this.offered] }), ...(this.lacksSome && { lacksSome: true }), ...(update && { update }) };
  }

  get features(): ReadonlySet<string> {
    return this.offered;
  }

  start(): void {
    this.waitForIt();
    void this.connect();
  }

  reconnect(): void {
    this.wire?.close();
    this.clearTimers();
    this.lostAt = this.options.clock.now();
    this.retryIn = FIRST_RETRY_MS;
    this.start();
  }

  stop(): void {
    this.stopped = true;
    this.attempt.abort();
    this.clearTimers();
    this.wire?.close();
    this.failCalls(() => this.unlinked());
    this.installing?.reject(this.unlinked());
    this.subscriptions.clear();
  }

  private get name(): string {
    return this.options.link().name;
  }

  private async connect(): Promise<void> {
    this.attempt.abort();
    const attempt = (this.attempt = new AbortController());
    if (this.retryTimer !== undefined) this.options.clock.clearTimeout(this.retryTimer);
    const { clock, identity, hello, link } = this.options;
    try {
      const address = parseMachineAddress(link().address ?? '');
      if (!address) throw new UserError('The address is wrong.');
      const dialled = await dial(address, link().publicKey, identity, clock, attempt.signal);
      const { wire } = dialled;
      attempt.signal.addEventListener('abort', () => wire !== this.wire && wire.close());
      if (attempt.signal.aborted) return wire.close();
      const answeredInTime = answersWithin(HELLO_WITHIN_MS, dialled, clock);
      wire.send({ type: 'hello', hello: hello() });
      const answer = await wire.next().catch((error: unknown) => {
        answeredInTime();
        throw error;
      });
      if (answer.type === 'hello' && answer.hello.features.includes(UPDATE_FEATURE) && loomToUpdate(hello().protocol, answer.hello.protocol) === 'other') await this.readUpdate(wire);
      answeredInTime();
      if (attempt.signal.aborted) return wire.close();
      if (answer.type === 'hello') return this.met(wire, answer.hello);
      wire.close();
      this.failed(answer.type === 'refused' ? 'refused' : undefined);
    } catch (error) {
      if (!attempt.signal.aborted) this.failed(error instanceof OtherMachine ? 'other-machine' : undefined);
    }
  }

  private async readUpdate(wire: LinkedWire): Promise<void> {
    const told = await wire.next().catch(() => undefined);
    if (told?.type === 'update') this.offeredUpdate = told.update;
    const { installing } = this;
    if (told?.type !== 'update' || !installing) return;
    wire.send({ type: 'install', id: installing.id, working: installing.working });
    const answer = await wire.next().catch(() => undefined);
    if (answer?.type === 'installing' && answer.id === installing.id) this.answeredInstall(answer);
  }

  async update(working: number): Promise<void> {
    const unreachable = this.unreachable();
    const updatable = this.wire || (this.state.state === 'incompatible' && this.state.update === 'other');
    if (!updatable) throw unreachable ?? new UserError(`${this.name} isn't connected. Try again when it is back.`);
    if (this.installing) throw new UserError(`Loom is already asking ${this.name} to update.`);
    const id = randomUUID();
    let timer: TimerHandle | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        this.installing = { id, working, resolve, reject };
        timer = this.options.clock.setTimeout(() => reject(this.didNotAnswerInstall()), INSTALL_ANSWER_WITHIN_MS);
        if (this.wire) this.wire.send({ type: 'install', id, working });
        else void this.connect();
      });
    } finally {
      this.options.clock.clearTimeout(timer);
      this.installing = undefined;
    }
  }

  private answeredInstall({ id, refused }: { id: string; refused?: string }): void {
    if (this.installing?.id !== id) return;
    if (refused !== undefined) return this.installing.reject(new UserError(refused));
    this.installing.resolve();
    if (this.wire || !this.offeredUpdate) return;
    this.offeredUpdate = { state: this.offeredUpdate.state === 'ready' ? 'restarting' : 'checking', working: this.offeredUpdate.working };
    this.options.onChange();
  }

  private didNotAnswerInstall(): UserError {
    return new UserError(`${this.name} didn't answer. Check there whether it is updating.`);
  }

  private failed(reason: OfflineReason | undefined): void {
    this.installing?.reject(this.didNotAnswerInstall());
    if (reason) this.goOffline(reason);
    else if (this.state.state === 'incompatible' || this.state.state === 'offline') this.setState({ state: 'offline', ...this.since });
    this.retryLater();
  }

  private retry(ms: number): void {
    this.retryTimer = this.options.clock.setTimeout(() => void this.connect(), ms);
  }

  private met(wire: LinkedWire, hello: Hello): void {
    const { clock } = this.options;
    this.options.onHello(hello);
    const update = loomToUpdate(this.options.hello().protocol, hello.protocol);
    if (update) {
      wire.close();
      this.clearTimers();
      this.lostAt = this.lastReachedAt = clock.now();
      this.setState({ state: 'incompatible', update });
      this.options.onChange();
      this.failCalls((call) => (call.sentTo ? this.unanswered(call) : this.unreachable()));
      this.retry(INCOMPATIBLE_RETRY_MS);
      return;
    }
    this.clearTimers();
    this.metAt = clock.now();
    const away = clock.now() - this.lostAt >= OFFLINE_AFTER_MS;
    if (away) this.failCalls((call) => this.unanswered(call));
    this.wire = wire;
    this.run = hello.run;
    this.offered = new Set(hello.features);
    this.lacksSome = false;
    wire.whenClosed(() => this.dropped(wire));
    wire.trust((message) => {
      if (message.type === 'answer') this.answered(message.id, message.answer);
      else if (message.type === 'value') this.published(message.id, message.value);
      else if (message.type === 'installing') this.answeredInstall(message);
      else if (message.type === 'update') {
        this.offeredUpdate = message.update;
        this.options.onChange();
      } else if (message.type === 'ended') this.ended(message.id, message.unknown === true);
    });
    if (wire.closed) return;
    for (const [id, subscription] of this.subscriptions) this.sendSubscription(id, subscription);
    for (const call of [...this.calls.values()]) this.sendCall(call);
    this.setState({ state: 'connected' });
  }

  private dropped(wire: LinkedWire): void {
    if (this.wire !== wire) return;
    this.wire = undefined;
    if (this.stopped) return;
    this.installing?.reject(new UserError(`The connection to ${this.name} dropped before it answered. Check there whether it is updating.`));
    const { clock } = this.options;
    this.lostAt = clock.now();
    this.lastReachedAt = wire.heardAt;
    if (clock.now() - wire.heardAt >= OFFLINE_AFTER_MS) this.failCalls((call) => this.unanswered(call));
    this.waitForIt();
    if (clock.now() - this.metAt >= STEADY_AFTER_MS) this.retryIn = FIRST_RETRY_MS;
    this.retryLater();
  }

  private retryLater(): void {
    this.retry(this.retryIn);
    this.retryIn = Math.min(this.retryIn * 2, LONGEST_RETRY_MS);
  }

  private waitForIt(): void {
    this.offlineTimer = this.options.clock.setTimeout(() => this.goOffline(), OFFLINE_AFTER_MS);
    this.setState({ state: 'connecting' });
  }

  private goOffline(reason?: OfflineReason): void {
    if (this.offlineTimer !== undefined) this.options.clock.clearTimeout(this.offlineTimer);
    this.setState({ state: 'offline', ...this.since, ...(reason && { reason }) });
    this.failCalls((call) => this.unanswered(call));
  }

  private setState(state: LinkState): void {
    if (this.stopped || JSON.stringify(state) === JSON.stringify(this.state)) return;
    this.state = state;
    this.options.onChange();
  }

  private clearTimers(): void {
    for (const timer of [this.retryTimer, this.offlineTimer]) if (timer !== undefined) this.options.clock.clearTimeout(timer);
  }

  private get since(): { since?: number } {
    return this.lastReachedAt === undefined ? {} : { since: this.lastReachedAt };
  }

  private unlinked(): UserError {
    return new UserError(`${this.name} is no longer linked to this machine.`);
  }

  private unreachable(): UserError | undefined {
    if (this.stopped) return this.unlinked();
    if (this.state.state === 'offline') return new UserError(`${this.name} is offline.`);
    if (this.state.state === 'incompatible') return new UserError(updateNeeded(this.state.update, this.name));
    return undefined;
  }

  private unanswered({ sentTo }: PendingCall): UserError {
    return new UserError(sentTo ? `The connection to ${this.name} dropped before it answered. Check whether it was done before you try again.` : `${this.name} is offline. Nothing was sent.`);
  }

  private failCalls(error: (call: PendingCall) => Error | undefined): void {
    for (const [id, call] of [...this.calls]) {
      this.calls.delete(id);
      call.reject(error(call) ?? this.unanswered(call));
    }
  }

  private async invoke(command: string, params: object | undefined): Promise<unknown> {
    if (commandAccess(command) !== 'session-machine') throw new UserError("This isn't available on another machine.");
    return this.call({ type: 'command', id: randomUUID(), command, ...(params && { params }) });
  }

  private call(message: CallMessage): Promise<unknown> {
    const unreachable = this.unreachable();
    if (unreachable) return Promise.reject(unreachable);
    return new Promise((resolve, reject) => {
      const call: PendingCall = { message, resolve, reject };
      this.calls.set(message.id, call);
      this.sendCall(call);
    });
  }

  private sendCall(call: PendingCall): void {
    if (!this.wire) return;
    if (call.sentTo && call.sentTo !== this.run) {
      this.calls.delete(call.message.id);
      return call.reject(new UserError(`${this.name} restarted before it answered. Check whether it was done before you try again.`));
    }
    try {
      this.wire.send(call.message);
      call.sentTo = this.run;
    } catch {
      this.calls.delete(call.message.id);
      call.reject(new UserError(`This is too big to send to ${this.name}.`));
    }
  }

  private ended(id: number, unknown: boolean): void {
    console.warn(`a linked machine ${unknown ? "doesn't know" : 'refused'} the topic "${this.subscriptions.get(id)?.topic}"`);
    if (unknown) this.foundLacking();
  }

  private foundLacking(): void {
    if (this.lacksSome) return;
    this.lacksSome = true;
    this.options.onChange();
  }

  private answered(id: string, { result, error, expected, unknown }: Answer): void {
    this.wire?.send({ type: 'got', id });
    const call = this.calls.get(id);
    if (!call) return;
    this.calls.delete(id);
    if (unknown) {
      this.foundLacking();
      call.reject(new UserError(`Loom on ${this.name} is too old for this. Update it there.`));
    } else if (error === undefined) call.resolve(result);
    else call.reject(expected ? new UserError(error) : new Error(error));
  }

  private subscribe(topic: TopicName, listener: (value: unknown) => void, params: object | undefined): Unsubscribe {
    if (topicAccess(topic) !== 'session-machine') throw new UserError("This isn't available on another machine.");
    const id = this.nextSubscription++;
    const subscription: Subscription = { topic, listener, list: [], ...(params && { params }) };
    this.subscriptions.set(id, subscription);
    if (this.wire) this.sendSubscription(id, subscription);
    return () => {
      if (this.subscriptions.delete(id)) this.wire?.send({ type: 'unsubscribe', id });
    };
  }

  private sendSubscription(id: number, subscription: Subscription): void {
    subscription.list = [];
    const { topic, params } = subscription;
    this.wire?.send({ type: 'subscribe', id, topic, ...(params && { params }) });
  }

  private published(id: number, value: unknown): void {
    const subscription = this.subscriptions.get(id);
    if (!subscription) return;
    let published = value;
    if (sentAsChanges(subscription.topic)) {
      if (!isListChange(value)) throw new Error('a list came with a change of the wrong shape');
      published = subscription.list = withListChange(subscription.list, value);
    }
    try {
      subscription.listener(published);
    } catch (error) {
      console.error(`a listener of "${subscription.topic}" on a linked machine failed:`, error);
    }
  }
}

function isListChange(value: unknown): value is ListChange<unknown> {
  const { length, changed } = (value ?? {}) as Partial<ListChange<unknown>>;
  if (!Number.isInteger(length) || length! < 0 || length! > MAX_LIST_LENGTH || !Array.isArray(changed)) return false;
  return changed.every((change: unknown) => Array.isArray(change) && Number.isInteger(change[0]) && change[0] >= 0 && change[0] < length!);
}
