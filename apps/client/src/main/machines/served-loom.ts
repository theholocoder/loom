import type { CommandName, LoomApi, TopicArgs, TopicName, Unsubscribe } from '../../shared/api';
import { commandAccess, knowsCommand, knowsTopic, topicAccess } from '../../shared/link-access';
import { listChange, sentAsChanges, type ListChange } from '../../shared/list-changes';
import { answer } from '../answer';
import { isKeptByLoom } from '../sessions/attachments';
import type { Clock } from '../clock';
import type { OwnUpdate } from '../own-update';
import { FrameTooLarge } from './link-frames';
import type { Answer, CallMessage, LinkedMessage } from './link-messages';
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
  private wire: OwnerWire | undefined;

  constructor(
    private readonly api: LoomApi,
    private readonly clock: Clock,
    private readonly userDataDir: string,
    private readonly update: OwnUpdate,
    private readonly stillAllowed: () => boolean,
  ) {}

  serve(wire: OwnerWire): void {
    this.wire?.close();
    this.wire = wire;
    this.forgetOldCalls();
    const subscriptions = new Map<number, Unsubscribe>();
    const unwatchUpdate = this.update.topic.subscribe((update) => wire.send({ type: 'update', update }));
    wire.whenClosed(() => {
      unwatchUpdate();
      for (const unsubscribe of subscriptions.values()) unsubscribe();
      subscriptions.clear();
    });
    wire.trust((message) => {
      switch (message.type) {
        case 'command':
          return this.call(wire, message);
        case 'got':
          return void this.calls.delete(message.id);
        case 'subscribe':
          return subscribe(this.api, wire, subscriptions, message);
        case 'install':
          return answerInstall(wire, this.update, message, this.stillAllowed);
        case 'unsubscribe':
          subscriptions.get(message.id)?.();
          return void subscriptions.delete(message.id);
      }
    });
  }

  leave(): void {
    this.wire?.close();
    this.calls.clear();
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

  private async run({ command, params }: CallMessage): Promise<Answer> {
    if (!knowsCommand(command)) return { error: 'This version of Loom has no such command.', expected: true, unknown: true };
    if (commandAccess(command) !== 'session-machine') return { error: "This isn't available from another machine.", expected: true };
    if (!this.attachesOnlyKeptFiles(params)) return { error: 'Loom refused to attach a file that was not sent to it.', expected: true };
    return answer(this.api, command as CommandName, params);
  }

  private attachesOnlyKeptFiles(params: object | undefined): boolean {
    const attachments = (params as { attachments?: unknown } | undefined)?.attachments;
    if (attachments === undefined) return true;
    if (!Array.isArray(attachments)) return false;
    return attachments.every((attachment: unknown) => {
      if (typeof attachment !== 'object' || attachment === null) return false;
      return !('path' in attachment) || (typeof attachment.path === 'string' && isKeptByLoom(this.userDataDir, attachment.path));
    });
  }

  private forgetOldCalls(): void {
    const oldest = this.clock.now() - ANSWERS_KEPT_MS;
    for (const [id, { at }] of this.calls) if (at !== undefined && at < oldest) this.calls.delete(id);
  }
}

export function answerInstall(wire: OwnerWire, update: OwnUpdate, { id, working }: Extract<LinkedMessage, { type: 'install' }>, stillAllowed: () => boolean): void {
  try {
    update.install(working, stillAllowed);
    wire.send({ type: 'installing', id });
  } catch (error) {
    wire.send({ type: 'installing', id, refused: (error as Error).message });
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
  if (!knowsTopic(name)) return wire.send({ type: 'ended', id, unknown: true });
  if (subscriptions.has(id) || subscriptions.size >= MAX_SUBSCRIPTIONS || topicAccess(name) !== 'session-machine') return wire.send({ type: 'ended', id });
  const topic = name as TopicName;
  let ended = false;
  let unsubscribe: Unsubscribe | undefined;
  const end = () => {
    ended = true;
    unsubscribe?.();
  };
  const send = (value: unknown): boolean => {
    if (ended) return true;
    try {
      wire.send({ type: 'value', id, value });
      return true;
    } catch {
      return false;
    }
  };
  const tooBig = () => console.warn(`a value of the topic "${topic}" was too big to send to a linked machine`);
  let paused = false;
  const resume = () => {
    if (ended) return;
    paused = false;
    open();
  };
  const replayedOnceDrained = (value: unknown) => {
    if (paused) return;
    if (!wire.congested) return void (send(value) || tooBig());
    paused = true;
    unsubscribe?.();
    unsubscribe = undefined;
    wire.whenDrained(resume);
  };
  const publish = topic === 'terminalOutput' ? replayedOnceDrained : latestOnly(wire, topic, send, tooBig);
  const open = () => {
    unsubscribe = api.subscribe(topic, publish as never, ...((params === undefined ? [] : [params]) as TopicArgs<TopicName>));
    if (ended || paused) unsubscribe();
  };
  subscriptions.set(id, end);
  try {
    open();
  } catch {
    subscriptions.delete(id);
    ended = true;
    wire.send({ type: 'ended', id });
  }
}

type Send = (value: unknown) => boolean;

function sendInParts(send: Send, change: ListChange<unknown>, sentLength: number): boolean {
  if (send(change)) return true;
  const { length, changed } = change;
  if (changed.length < 2) return false;
  const middle = changed.length >> 1;
  const known = Math.min(length, Math.max(sentLength, changed[middle]![0]));
  return sendInParts(send, { length: known, changed: changed.slice(0, middle) }, sentLength) && sendInParts(send, { length, changed: changed.slice(middle) }, known);
}

function latestOnly(wire: OwnerWire, topic: TopicName, send: Send, tooBig: () => void): (value: unknown) => void {
  let sent: readonly unknown[] = [];
  let latest: unknown;
  const sendLatest = () => {
    if (!sentAsChanges(topic)) return void (send(latest) || tooBig());
    const list = latest as readonly unknown[];
    const whole = sendInParts(send, listChange(sent, list), sent.length);
    sent = whole ? list : [];
    if (!whole) tooBig();
  };
  return (value) => {
    latest = value;
    if (wire.congested) wire.whenDrained(sendLatest);
    else sendLatest();
  };
}
