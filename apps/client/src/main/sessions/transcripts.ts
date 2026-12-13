import { withoutUndefined } from '../../shared/objects';
import { keepsWhenSaid, type ApprovalItem, type QuestionItem, type TranscriptItem } from '../../shared/api';
import type { AgentEvent } from '../agents/adapter';
import type { Clock } from '../clock';
import type { LoomDatabase } from '../storage/database';
import type { EventsTable } from '../storage/schema';
import { Topic } from '../topic';
import type { PerSession } from './per-session';
import type { SessionStore } from './session-store';
import { capToolDiffs, capToolOutput } from './tool-output';

export const CHECKPOINT_MS = 1000;

export type NewItem = TranscriptItem extends infer I ? (I extends TranscriptItem ? Omit<I, 'id'> : never) : never;

export type ToolEvent = Extract<AgentEvent, { type: 'tool-started' | 'tool-updated' }>;

type StreamedKind = 'agent' | 'thinking';

type GoingItem = Extract<TranscriptItem, { kind: 'tool' | 'compaction' | 'question' | 'trust' | 'approval' }>;

export class Transcripts {
  private readonly topics: Map<number, Topic<TranscriptItem[]>>;
  private readonly loading: Map<number, Promise<Topic<TranscriptItem[]>>>;
  private readonly checkpoints;

  constructor(
    private readonly deps: {
      db: LoomDatabase;
      clock: Clock;
      perSession: PerSession;
      store: Pick<SessionStore, 'write' | 'isDeleted'>;
      onAsk: (id: number, ask: QuestionItem | ApprovalItem) => void;
    },
  ) {
    this.topics = deps.perSession.map();
    this.loading = deps.perSession.map();
    this.checkpoints = deps.perSession.timers();
  }

  of(id: number): Topic<TranscriptItem[]> {
    const topic = this.topics.get(id);
    if (!topic) throw new Error(`Session ${id}'s transcript hasn't been read`);
    return topic;
  }

  loaded(id: number): Topic<TranscriptItem[]> | undefined {
    return this.topics.get(id);
  }

  start(id: number): void {
    this.topics.set(id, new Topic<TranscriptItem[]>([]));
  }

  load(id: number): Promise<Topic<TranscriptItem[]>> {
    const loaded = this.topics.get(id);
    if (loaded) return Promise.resolve(loaded);
    let loading = this.loading.get(id);
    if (!loading) {
      loading = this.deps.db
        .selectFrom('events')
        .selectAll()
        .where('session_id', '=', id)
        .orderBy('seq')
        .execute()
        .then((rows) => {
          const topic = new Topic(rows.map(itemOf));
          this.topics.set(id, topic);
          return topic;
        })
        .finally(() => this.loading.delete(id));
      this.loading.set(id, loading);
    }
    return loading;
  }

  add(id: number, item: NewItem): void {
    const items = this.of(id).value;
    const added = { ...item, ...(keepsWhenSaid(item) ? { at: this.deps.clock.now() } : {}), id: items.length } as TranscriptItem;
    this.of(id).set([...items, added]);
    this.save(id, added);
    this.changed(id, added);
  }

  replace(id: number, item: TranscriptItem): void {
    this.of(id).set(this.of(id).value.map((i) => (i.id === item.id ? item : i)));
    this.save(id, item);
    this.changed(id, item);
  }

  private changed(id: number, item: TranscriptItem): void {
    if (item.kind === 'question' || item.kind === 'approval') this.deps.onAsk(id, item);
  }

  appendText(id: number, kind: StreamedKind, text: string, labels: () => Pick<Extract<TranscriptItem, { kind: StreamedKind }>, 'primaryAgent' | 'model'>): void {
    const items = this.of(id).value;
    const last = items.at(-1);
    if (last?.kind === kind && last.streaming) {
      this.of(id).set([...items.slice(0, -1), { ...last, text: last.text + text }]);
      if (!this.checkpoints.has(id)) this.checkpoints.set(id, this.deps.clock.setTimeout(() => this.checkpoint(id), CHECKPOINT_MS));
    } else {
      this.endStreaming(id);
      this.add(id, { kind, text, streaming: true, ...labels() });
    }
  }

  endStreaming(id: number): void {
    const items = this.of(id).value;
    const last = items.at(-1);
    if (!isStreamingText(last)) return;
    this.cancelCheckpoint(id);
    const ended = { ...last, streaming: false };
    this.of(id).set([...items.slice(0, -1), ended]);
    this.save(id, ended);
  }

  endGoingItems(id: number, kept: ReadonlyMap<number, unknown>): void {
    const items = this.of(id).value;
    const ends = (i: TranscriptItem): i is GoingItem => leftGoing(i) && !kept.has(i.id);
    if (!items.some(ends)) return;
    const ended = items.map((i) => (ends(i) ? endedItem(i) : i));
    this.of(id).set(ended);
    for (const [seq, item] of ended.entries()) {
      if (item === items[seq]) continue;
      this.save(id, item);
      this.changed(id, item);
    }
  }

  markRunEnd(id: number): void {
    const items = this.of(id).value;
    const last = items.findLast((i) => i.kind === 'agent' || i.kind === 'user');
    if (last?.kind === 'agent' && !last.endedRun) this.replace(id, { ...last, endedRun: { at: this.deps.clock.now(), lastItem: items.at(-1)!.id } });
  }

  recordTool(id: number, { type: _type, scriptCalls: _scriptCalls, ...call }: ToolEvent): void {
    const input = call.input === undefined ? undefined : capToolOutput(call.input);
    const output = call.output === undefined ? undefined : capToolOutput(call.output);
    const diffs = call.diffs === undefined ? undefined : capToolDiffs(call.diffs);
    const changes = withoutUndefined({ ...call, input: input?.text, output: output?.text, diffs: diffs?.diffs });
    const items = this.of(id).value;
    const at = items.findLastIndex((i) => i.kind === 'tool' && i.toolCallId === call.toolCallId);
    const card = items[at];
    const truncated = (card?.kind === 'tool' && card.truncated) || input?.truncated || output?.truncated || diffs?.truncated;
    if (card?.kind !== 'tool') {
      this.endStreaming(id);
      return this.add(id, { kind: 'tool', title: 'Tool call', status: 'running', ...changes, ...(truncated ? { truncated } : {}) });
    }
    this.replace(id, { ...card, ...changes, ...(truncated ? { truncated } : {}) });
  }

  checkpointAll(): void {
    for (const id of [...this.checkpoints.keys()]) this.checkpoint(id);
  }

  private checkpoint(id: number): void {
    this.cancelCheckpoint(id);
    const last = this.of(id).value.at(-1);
    if (isStreamingText(last)) this.save(id, last);
  }

  private cancelCheckpoint(id: number): void {
    const handle = this.checkpoints.get(id);
    if (handle === undefined) return;
    this.deps.clock.clearTimeout(handle);
    this.checkpoints.delete(id);
  }

  private save(id: number, { id: seq, kind, ...data }: TranscriptItem): void {
    if (this.deps.store.isDeleted(id)) return;
    const row: EventsTable = { session_id: id, seq, kind, data: JSON.stringify(data) };
    this.deps.store.write((trx) =>
      trx
        .insertInto('events')
        .values(row)
        .onConflict((oc) => oc.columns(['session_id', 'seq']).doUpdateSet({ kind: row.kind, data: row.data }))
        .execute(),
    );
  }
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

function itemOf(row: EventsTable): TranscriptItem {
  const item = { ...(JSON.parse(row.data) as object), kind: row.kind, id: row.seq } as TranscriptItem;
  return item.kind === 'html' && !item.page ? { ...item, error: item.error ?? 'Loom quit before it had kept this page.' } : item;
}
