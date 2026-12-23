import { withoutUndefined } from '../../shared/objects';
import { keepsWhenSaid, type Ask, type Attachment, type PlanEntry, type TranscriptItem } from '../../shared/api';
import type { AgentEvent } from '../agents/adapter';
import type { Clock, TimerHandle } from '../clock';
import type { LoomDatabase } from '../storage/database';
import type { EventsTable, SubagentEventsTable } from '../storage/schema';
import { Topic } from '../topic';
import type { PerSession } from './per-session';
import type { SessionStore, Write } from './session-store';
import { capToolDiffs, capToolOutput } from './tool-output';

export const CHECKPOINT_MS = 1000;

export type NewItem = TranscriptItem extends infer I ? (I extends TranscriptItem ? Omit<I, 'id'> : never) : never;

export type ToolEvent = Extract<AgentEvent, { type: 'tool-started' | 'tool-updated' }>;
export type RecordedCall = ToolEvent & { images?: Attachment[] };

type StreamedKind = 'agent' | 'thinking';

type Labels = Pick<Extract<TranscriptItem, { kind: StreamedKind }>, 'primaryAgent' | 'model'>;

type GoingItem = Extract<TranscriptItem, { kind: 'tool' | 'compaction' | 'question' | 'trust' | 'approval' }>;

export interface TranscriptKey {
  sessionId: number;
  subagentId?: string;
}

export interface TranscriptOptions {
  key: TranscriptKey;
  clock: Clock;
  write: (write: Write) => void;
  onAsk?: (ask: Ask) => void;
}

export class Transcript {
  readonly topic: Topic<TranscriptItem[]>;
  private checkpointing: TimerHandle | undefined;

  constructor(
    private readonly options: TranscriptOptions,
    items: TranscriptItem[] = [],
  ) {
    this.topic = new Topic(items);
  }

  static read(db: LoomDatabase, options: TranscriptOptions): Promise<Transcript> {
    const { sessionId, subagentId } = options.key;
    const rows =
      subagentId === undefined
        ? db.selectFrom('events').selectAll().where('session_id', '=', sessionId).orderBy('seq').execute()
        : db.selectFrom('subagent_events').selectAll().where('session_id', '=', sessionId).where('subagent_id', '=', subagentId).orderBy('seq').execute();
    return rows.then((read) => new Transcript(options, read.map(itemOf)));
  }

  get items(): TranscriptItem[] {
    return this.topic.value;
  }

  add(item: NewItem): void {
    const items = this.items;
    const added = { ...item, ...(keepsWhenSaid(item) ? { at: this.options.clock.now() } : {}), id: items.length } as TranscriptItem;
    this.topic.set([...items, added]);
    this.save(added);
    this.changed(added);
  }

  replace(item: TranscriptItem): void {
    this.topic.set(this.items.map((i) => (i.id === item.id ? item : i)));
    this.save(item);
    this.changed(item);
  }

  appendText(kind: StreamedKind, text: string, labels: () => Labels = () => ({}), messageId?: string): void {
    const last = this.lastOfRun();
    const named = kind === 'agent' && messageId !== undefined ? { messageId } : {};
    if (last?.kind === kind && last.streaming) {
      this.topic.set(this.items.with(last.id, { ...last, text: last.text + text, ...named }));
      if (this.checkpointing === undefined) this.checkpointing = this.options.clock.setTimeout(() => this.checkpoint(), CHECKPOINT_MS);
    } else {
      this.endStreaming();
      this.add({ kind, text, streaming: true, ...named, ...labels() });
    }
  }

  endStreaming(): void {
    const last = this.lastOfRun();
    if (!isStreamingText(last)) return;
    this.cancelCheckpoint();
    const ended = { ...last, streaming: false };
    this.topic.set(this.items.with(last.id, ended));
    this.save(ended);
  }

  endGoingItems(kept: ReadonlyMap<number, unknown> = new Map()): void {
    const items = this.items;
    const ends = (i: TranscriptItem): i is GoingItem => leftGoing(i) && !kept.has(i.id);
    if (!items.some(ends)) return;
    const ended = items.map((i) => (ends(i) ? endedItem(i) : i));
    this.topic.set(ended);
    for (const [seq, item] of ended.entries()) {
      if (item === items[seq]) continue;
      this.save(item);
      this.changed(item);
    }
  }

  recordTool({ type: _type, scriptCalls: _scriptCalls, ...call }: RecordedCall): void {
    const input = call.input === undefined ? undefined : capToolOutput(call.input);
    const output = call.output === undefined ? undefined : capToolOutput(call.output);
    const diffs = call.diffs === undefined ? undefined : capToolDiffs(call.diffs);
    const changes = withoutUndefined({ ...call, input: input?.text, output: output?.text, diffs: diffs?.diffs });
    const card = this.items.findLast((i) => i.kind === 'tool' && i.toolCallId === call.toolCallId);
    const truncated = (card?.kind === 'tool' && card.truncated) || input?.truncated || output?.truncated || diffs?.truncated;
    if (card?.kind !== 'tool') {
      this.endStreaming();
      return this.add({ kind: 'tool', title: 'Tool call', status: 'running', ...changes, ...(truncated ? { truncated } : {}) });
    }
    this.replace({ ...card, ...changes, ...(truncated ? { truncated } : {}) });
  }

  plan(card: number | undefined, entries: PlanEntry[]): number | undefined {
    if (card !== undefined) {
      this.replace({ kind: 'plan', id: card, entries });
      return card;
    }
    if (entries.length === 0) return undefined;
    this.endStreaming();
    const added = this.items.length;
    this.add({ kind: 'plan', entries });
    return added;
  }

  checkpoint(): void {
    if (this.checkpointing === undefined) return;
    this.cancelCheckpoint();
    const last = this.lastOfRun();
    if (isStreamingText(last)) this.save(last);
  }

  cancelCheckpoint(): void {
    if (this.checkpointing === undefined) return;
    this.options.clock.clearTimeout(this.checkpointing);
    this.checkpointing = undefined;
  }

  private lastOfRun(): TranscriptItem | undefined {
    return this.items.findLast((item) => item.kind !== 'user-command');
  }

  private changed(item: TranscriptItem): void {
    if (item.kind === 'question' || item.kind === 'approval') this.options.onAsk?.(item);
  }

  private save(item: TranscriptItem): void {
    this.options.write(upsert(this.options.key, item));
  }
}

export class Transcripts {
  private readonly held: Map<number, Transcript>;
  private readonly loading: Map<number, Promise<Topic<TranscriptItem[]>>>;

  constructor(
    private readonly deps: {
      db: LoomDatabase;
      clock: Clock;
      perSession: PerSession;
      store: Pick<SessionStore, 'write' | 'isDeleted'>;
      onAsk: (id: number, ask: Ask) => void;
    },
  ) {
    this.held = deps.perSession.map();
    this.loading = deps.perSession.map();
  }

  of(id: number): Topic<TranscriptItem[]> {
    return this.transcript(id).topic;
  }

  loaded(id: number): Topic<TranscriptItem[]> | undefined {
    return this.held.get(id)?.topic;
  }

  start(id: number, copied: TranscriptItem[] = []): void {
    const options = this.options(id);
    this.held.set(id, new Transcript(options, copied));
    for (const item of copied) options.write(upsert(options.key, item));
  }

  load(id: number): Promise<Topic<TranscriptItem[]>> {
    const loaded = this.held.get(id);
    if (loaded) return Promise.resolve(loaded.topic);
    let loading = this.loading.get(id);
    if (!loading) {
      loading = Transcript.read(this.deps.db, this.options(id))
        .then((transcript) => {
          this.held.set(id, transcript);
          return transcript.topic;
        })
        .finally(() => this.loading.delete(id));
      this.loading.set(id, loading);
    }
    return loading;
  }

  add(id: number, item: NewItem): void {
    this.transcript(id).add(item);
  }

  replace(id: number, item: TranscriptItem): void {
    this.transcript(id).replace(item);
  }

  appendText(id: number, kind: StreamedKind, text: string, labels: () => Labels, messageId?: string): void {
    this.transcript(id).appendText(kind, text, labels, messageId);
  }

  endStreaming(id: number): void {
    this.transcript(id).endStreaming();
  }

  endGoingItems(id: number, kept: ReadonlyMap<number, unknown>): void {
    this.transcript(id).endGoingItems(kept);
  }

  markRunEnd(id: number): void {
    const items = this.of(id).value;
    const last = items.findLast((i) => i.kind === 'agent' || i.kind === 'user');
    if (last?.kind === 'agent' && !last.endedRun) this.replace(id, { ...last, endedRun: { at: this.deps.clock.now(), lastItem: items.at(-1)!.id } });
  }

  recordTool(id: number, event: RecordedCall): void {
    this.transcript(id).recordTool(event);
  }

  plan(id: number, card: number | undefined, entries: PlanEntry[]): number | undefined {
    return this.transcript(id).plan(card, entries);
  }

  checkpointAll(): void {
    for (const transcript of this.held.values()) transcript.checkpoint();
  }

  forget(id: number): void {
    this.held.get(id)?.cancelCheckpoint();
  }

  private transcript(id: number): Transcript {
    const transcript = this.held.get(id);
    if (!transcript) throw new Error(`Session ${id}'s transcript hasn't been read`);
    return transcript;
  }

  private options(id: number): TranscriptOptions {
    const { clock, store, onAsk } = this.deps;
    return {
      key: { sessionId: id },
      clock,
      write: (write) => {
        if (!store.isDeleted(id)) store.write(write);
      },
      onAsk: (ask) => onAsk(id, ask),
    };
  }
}

function upsert({ sessionId, subagentId }: TranscriptKey, { id: seq, kind, ...data }: TranscriptItem): Write {
  if (subagentId === undefined) {
    const row: EventsTable = { session_id: sessionId, seq, kind, data: JSON.stringify(data) };
    return (trx) =>
      trx
        .insertInto('events')
        .values(row)
        .onConflict((oc) => oc.columns(['session_id', 'seq']).doUpdateSet({ kind: row.kind, data: row.data }))
        .execute();
  }
  const row: SubagentEventsTable = { session_id: sessionId, subagent_id: subagentId, seq, kind, data: JSON.stringify(data) };
  return (trx) =>
    trx
      .insertInto('subagent_events')
      .values(row)
      .onConflict((oc) => oc.columns(['session_id', 'subagent_id', 'seq']).doUpdateSet({ kind: row.kind, data: row.data }))
      .execute();
}

export function settledItem(item: TranscriptItem): TranscriptItem {
  if (isStreamingText(item)) return { ...item, streaming: false };
  return leftGoing(item) ? endedItem(item) : item;
}

function leftGoing(item: TranscriptItem): item is GoingItem {
  return ((item.kind === 'tool' || item.kind === 'compaction') && item.status === 'running') || ((item.kind === 'question' || item.kind === 'trust' || item.kind === 'approval') && item.state === 'asked');
}

function endedItem(item: GoingItem): TranscriptItem {
  if (item.kind === 'tool') return { ...item, status: 'failed' };
  if (item.kind === 'compaction') return { ...item, status: 'cancelled' };
  return { ...item, state: 'expired' };
}

function isStreamingText(item: TranscriptItem | undefined): item is Extract<TranscriptItem, { kind: StreamedKind }> {
  return (item?.kind === 'agent' || item?.kind === 'thinking') && item.streaming;
}

function itemOf(row: Pick<EventsTable, 'seq' | 'kind' | 'data'>): TranscriptItem {
  const item = { ...(JSON.parse(row.data) as object), kind: row.kind, id: row.seq } as TranscriptItem;
  if (item.kind === 'user-command' && !item.ended) return { ...item, ended: { outcome: { kind: 'quit' }, delivery: 'held' } };
  return item.kind === 'html' && !item.page ? { ...item, error: item.error ?? 'Loom quit before it had kept this page.' } : item;
}
