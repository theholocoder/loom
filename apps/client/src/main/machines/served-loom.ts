import type { CommandName, LoomApi, TopicArgs, TopicName, Unsubscribe } from '../../shared/api';
import { commandAccess, topicAccess } from '../../shared/link-access';
import { listChange, sentAsChanges } from '../../shared/list-changes';
import { answer, failure } from '../answer';
import type { Clock } from '../clock';
import { FrameTooLarge } from './link-frames';
import type { Answer, CallMessage, LinkedMessage } from './link-messages';
import { Uploads } from './link-uploads';
import type { OwnerWire } from './listener';

const ANSWERS_KEPT_MS = 30 * 60_000;
const MAX_SUBSCRIPTIONS = 2_000;

interface AnsweredCall {
  wire: OwnerWire;
  answer?: Answer;
  at?: number;
}

export class ServedLoom {
  private readonly calls = new Map<string, AnsweredCall>();
  private readonly uploads: Uploads;
  private wire: OwnerWire | undefined;

  constructor(
    private readonly api: LoomApi,
    private readonly clock: Clock,
    uploadsFolder: string,
  ) {
    this.uploads = new Uploads(uploadsFolder, clock);
  }

  serve(wire: OwnerWire): void {
    this.wire?.close();
    this.wire = wire;
    this.forgetOldCalls();
    const subscriptions = new Map<number, Unsubscribe>();
    wire.whenClosed(() => {
      for (const unsubscribe of subscriptions.values()) unsubscribe();
      subscriptions.clear();
    });
    wire.trust((message) => {
      switch (message.type) {
        case 'command':
        case 'chunk':
          return this.call(wire, message);
        case 'got':
          return void this.calls.delete(message.id);
        case 'discard':
          return void this.uploads.discard(message.upload).catch(() => {});
        case 'subscribe':
          return subscribe(this.api, wire, subscriptions, message);
        case 'unsubscribe':
          subscriptions.get(message.id)?.();
          return void subscriptions.delete(message.id);
      }
    });
  }

  async leave(): Promise<void> {
    this.wire?.close();
    this.calls.clear();
    await this.uploads.clear();
  }

  private call(wire: OwnerWire, message: CallMessage): void {
    const known = this.calls.get(message.id);
    if (known) {
      known.wire = wire;
      if (known.answer) sendAnswer(wire, message.id, known.answer);
      return;
    }
    this.forgetOldCalls();
    const call: AnsweredCall = { wire };
    this.calls.set(message.id, call);
    void this.run(message).then((answer) => {
      call.answer = answer;
      call.at = this.clock.now();
      sendAnswer(call.wire, message.id, answer);
    });
  }

  private async run(message: CallMessage): Promise<Answer> {
    if (message.type === 'chunk') {
      return this.uploads.write(message).then(() => ({}), failure);
    }
    const { command, params } = message;
    if (commandAccess(command) !== 'session-machine') return { error: "This isn't available from another machine.", expected: true };
    let attached: Awaited<ReturnType<Uploads['attached']>>;
    try {
      attached = await this.uploads.attached(params);
    } catch (error) {
      return failure(error);
    }
    try {
      return await answer(this.api, command as CommandName, attached.params);
    } finally {
      await attached.done().catch(() => {});
    }
  }

  private forgetOldCalls(): void {
    const oldest = this.clock.now() - ANSWERS_KEPT_MS;
    for (const [id, { at }] of this.calls) if (at !== undefined && at < oldest) this.calls.delete(id);
  }
}

function sendAnswer(wire: OwnerWire, id: string, answer: Answer): void {
  try {
    wire.send({ type: 'answer', id, answer });
  } catch (error) {
    const why = error instanceof FrameTooLarge ? 'The answer is too big to send to another machine.' : 'Loom could not send the answer to another machine.';
    wire.send({ type: 'answer', id, answer: { error: why, expected: true } });
  }
}

function subscribe(api: LoomApi, wire: OwnerWire, subscriptions: Map<number, Unsubscribe>, { id, topic: name, params }: Extract<LinkedMessage, { type: 'subscribe' }>): void {
  if (subscriptions.has(id) || subscriptions.size >= MAX_SUBSCRIPTIONS || topicAccess(name) !== 'session-machine') return wire.send({ type: 'ended', id });
  const topic = name as TopicName;
  let ended = false;
  let unsubscribe: Unsubscribe | undefined;
  const end = () => {
    ended = true;
    unsubscribe?.();
  };
  const send = (value: unknown): boolean => {
    if (ended) return false;
    try {
      wire.send({ type: 'value', id, value });
      return true;
    } catch {
      console.warn(`a value of the topic "${topic}" was too big to send to a linked machine`);
      return false;
    }
  };
  const publish = topic === 'terminalOutput' ? send : latestOnly(wire, topic, send);
  subscriptions.set(id, end);
  try {
    unsubscribe = api.subscribe(topic, publish as never, ...((params === undefined ? [] : [params]) as TopicArgs<TopicName>));
    if (ended) unsubscribe();
  } catch {
    subscriptions.delete(id);
    ended = true;
    wire.send({ type: 'ended', id });
  }
}

function latestOnly(wire: OwnerWire, topic: TopicName, send: (value: unknown) => boolean): (value: unknown) => void {
  let sent: readonly unknown[] = [];
  let latest: unknown;
  const sendLatest = () => {
    if (!sentAsChanges(topic)) return void send(latest);
    const list = latest as readonly unknown[];
    sent = send(listChange(sent, list)) ? list : [];
  };
  return (value) => {
    latest = value;
    if (wire.congested) wire.whenDrained(sendLatest);
    else sendLatest();
  };
}
