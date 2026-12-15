// A Session's Subagents (CONTEXT.md): what the Session service keeps of each
// one, and its transcript, built from the agent's reports as the Session's own
// is, but readonly: a Subagent asks nothing of the user in it. Both are kept in
// the database with the Session, and go with it.
import { withoutUndefined } from '../../shared/objects';
import type { Subagent, TranscriptItem } from '../../shared/api';
import type { SubagentEvent, SubagentReport } from '../agents/adapter';
import type { Clock } from '../clock';
import type { LoomDatabase } from '../storage/database';
import type { SubagentsTable } from '../storage/schema';
import { Topic } from '../topic';
import type { Write } from './session-store';
import { Transcript, type TranscriptOptions } from './transcripts';

export interface SubagentsOptions {
  db: LoomDatabase;
  clock: Clock;
  /** Queues a write, committed with the Session service's own. */
  write: (write: Write) => void;
}

/** One Subagent's transcript while Loom holds it: read from the database, or new. */
interface Held {
  transcript: Transcript;
  /** Its plan card's place, once it has one. */
  plan?: number;
}

export class Subagents {
  /** Every Session's Subagents, read at start, in the order they started. */
  private readonly lists = new Map<number, Topic<Subagent[]>>();
  /** Transcripts held, by `key`. */
  private readonly held = new Map<string, Held>();
  /** Transcripts being read, with what the agent reported meanwhile, applied once read. */
  private readonly reading = new Map<string, { read: Promise<Held>; later: Array<(held: Held) => void> }>();

  constructor(private readonly options: SubagentsOptions) {}

  /**
   * Reads every Session's Subagents. One left running when the Client last
   * stopped went with its agent's process: it is interrupted, ending now.
   */
  async load(): Promise<void> {
    const now = this.options.clock.now();
    await this.options.db.updateTable('subagents').set({ status: 'interrupted', ended_at: now }).where('status', '=', 'running').execute();
    const rows = await this.options.db.selectFrom('subagents').selectAll().orderBy('started_at').execute();
    for (const row of rows) this.listTopic(row.session_id).set([...this.listOf(row.session_id), fromRow(row)]);
  }

  listOf(sessionId: number): Subagent[] {
    return this.lists.get(sessionId)?.value ?? [];
  }

  /** How many of the Session's Subagents are running. */
  running(sessionId: number): number {
    return this.listOf(sessionId).filter((s) => s.status === 'running').length;
  }

  find(sessionId: number, subagentId: string): Subagent | undefined {
    return this.listOf(sessionId).find((s) => s.id === subagentId);
  }

  subscribeList(sessionId: number, listener: (list: Subagent[]) => void): () => void {
    return this.listTopic(sessionId).subscribe(listener);
  }

  /** Calls `listener` with the Subagent's transcript, read from the database, then as it changes: empty until the agent reports it. */
  subscribeTranscript(sessionId: number, subagentId: string, listener: (items: TranscriptItem[]) => void): () => void {
    let unsubscribe: (() => void) | undefined;
    let cancelled = false;
    this.withTranscript(sessionId, subagentId, (held) => {
      if (!cancelled) unsubscribe = held.transcript.topic.subscribe(listener);
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }

  /**
   * Records what the agent reported of a Subagent: a new one, or what
   * changed of it. One that ends has its streaming text finished and its
   * tool calls still running failed. Returns whether anything changed.
   */
  report(sessionId: number, report: SubagentReport): boolean {
    const now = this.options.clock.now();
    const was = this.find(sessionId, report.subagentId);
    const restarted = was !== undefined && was.status !== 'running' && report.status === 'running';
    const ended = report.status !== 'running';
    const subagent: Subagent = withoutUndefined({
      id: report.subagentId,
      parentId: report.parentId ?? was?.parentId,
      depth: report.depth,
      toolCallId: report.toolCallId ?? was?.toolCallId,
      agent: report.agent ?? was?.agent,
      description: report.description ?? was?.description ?? 'Subagent',
      prompt: was?.prompt ?? report.prompt,
      model: report.model ?? was?.model,
      tokens: was?.tokens,
      status: report.status,
      error: report.error,
      startedAt: was && !restarted ? was.startedAt : now,
      endedAt: !ended ? undefined : was?.status === report.status ? was.endedAt : now,
    });
    if (was && same(was, subagent)) return false;
    // A new one has no transcript yet to read.
    if (!was && !this.held.has(key(sessionId, subagent.id)) && !this.reading.has(key(sessionId, subagent.id))) this.held.set(key(sessionId, subagent.id), { transcript: new Transcript(this.transcriptOptions(sessionId, subagent.id)) });
    this.keep(sessionId, was, subagent);
    if (ended) this.withTranscript(sessionId, subagent.id, ({ transcript }) => endTranscript(transcript));
    return true;
  }

  addTokens(sessionId: number, subagentId: string, tokens: number): void {
    const was = this.find(sessionId, subagentId);
    if (!was || tokens === 0) return;
    this.keep(sessionId, was, { ...was, tokens: (was.tokens ?? 0) + tokens });
  }

  /** Records what a Subagent did in its transcript. */
  event(sessionId: number, subagentId: string, event: SubagentEvent): void {
    if (!this.find(sessionId, subagentId)) return;
    this.withTranscript(sessionId, subagentId, (held) => {
      switch (event.type) {
        case 'text-delta':
          return held.transcript.appendText('agent', event.text);
        case 'thinking-delta':
          return held.transcript.appendText('thinking', event.text);
        case 'plan':
          held.plan = held.transcript.plan(held.plan, event.entries);
          return;
        case 'tool-started':
        case 'tool-updated':
          return held.transcript.recordTool(event);
      }
    });
  }

  /** Ends every running Subagent of the Session, as its agent's process ended: interrupted. Returns whether any was. */
  endAll(sessionId: number): boolean {
    let any = false;
    for (const subagent of this.listOf(sessionId)) {
      if (subagent.status !== 'running') continue;
      any = this.report(sessionId, { ...reportOf(subagent), status: 'interrupted' }) || any;
    }
    return any;
  }

  /** Writes every streaming text as it is now, as the Client stops. */
  checkpointAll(): void {
    for (const held of this.held.values()) held.transcript.checkpoint();
  }

  /** Forgets a deleted Session's Subagents; their rows go with the Session's. */
  forget(sessionId: number): void {
    this.lists.delete(sessionId);
    for (const key of [...this.reading.keys()]) if (parseKey(key)[0] === sessionId) this.reading.delete(key);
    for (const [key, held] of [...this.held]) {
      if (parseKey(key)[0] !== sessionId) continue;
      held.transcript.cancelCheckpoint();
      this.held.delete(key);
    }
  }

  private listTopic(sessionId: number): Topic<Subagent[]> {
    let topic = this.lists.get(sessionId);
    if (!topic) this.lists.set(sessionId, (topic = new Topic<Subagent[]>([])));
    return topic;
  }

  /** Runs `then` with the Subagent's transcript: at once when held, else once read, in the order asked. */
  private withTranscript(sessionId: number, subagentId: string, then: (held: Held) => void): void {
    const id = key(sessionId, subagentId);
    const held = this.held.get(id);
    if (held) return then(held);
    const reading = this.reading.get(id);
    if (reading) return void reading.later.push(then);
    const later = [then];
    const read = Transcript.read(this.options.db, this.transcriptOptions(sessionId, subagentId)).then((transcript) => {
      const plan = transcript.items.findLastIndex((i) => i.kind === 'plan');
      const loaded: Held = { transcript, ...(plan >= 0 ? { plan } : {}) };
      this.held.set(id, loaded);
      this.reading.delete(id);
      for (const next of later) next(loaded);
      return loaded;
    });
    read.catch((error: unknown) => {
      this.reading.delete(id);
      console.error(`could not read a Subagent's transcript of Session ${sessionId}:`, error);
    });
    this.reading.set(id, { read, later });
  }

  private transcriptOptions(sessionId: number, subagentId: string): TranscriptOptions {
    return {
      key: { sessionId, subagentId },
      clock: this.options.clock,
      write: (write) => {
        if (this.lists.has(sessionId)) this.options.write(write);
      },
    };
  }

  private keep(sessionId: number, was: Subagent | undefined, subagent: Subagent): void {
    const list = this.listOf(sessionId);
    this.listTopic(sessionId).set(was ? list.map((s) => (s === was ? subagent : s)) : [...list, subagent]);
    const row = toRow(sessionId, subagent);
    this.options.write((trx) =>
      trx
        .insertInto('subagents')
        .values(row)
        .onConflict((oc) => oc.columns(['session_id', 'id']).doUpdateSet({ ...row }))
        .execute(),
    );
  }
}

const key = (sessionId: number, subagentId: string) => `${sessionId}:${subagentId}`;
function parseKey(held: string): [number, string] {
  const at = held.indexOf(':');
  return [Number(held.slice(0, at)), held.slice(at + 1)];
}

function reportOf({ id, parentId, depth, status, description, toolCallId, agent, model, error }: Subagent): SubagentReport {
  return withoutUndefined({ subagentId: id, parentId, depth, status, description, toolCallId, agent, model, error });
}

function fromRow(row: SubagentsTable): Subagent {
  return withoutUndefined({
    id: row.id,
    parentId: row.parent_id ?? undefined,
    depth: row.depth,
    toolCallId: row.tool_call_id ?? undefined,
    agent: row.agent ?? undefined,
    description: row.description,
    prompt: row.prompt ?? undefined,
    model: row.model ?? undefined,
    tokens: row.tokens ?? undefined,
    status: row.status,
    error: row.error ?? undefined,
    startedAt: row.started_at,
    endedAt: row.ended_at ?? undefined,
  });
}

function toRow(sessionId: number, s: Subagent): SubagentsTable {
  return {
    session_id: sessionId,
    id: s.id,
    parent_id: s.parentId ?? null,
    depth: s.depth,
    tool_call_id: s.toolCallId ?? null,
    agent: s.agent ?? null,
    description: s.description,
    prompt: s.prompt ?? null,
    model: s.model ?? null,
    tokens: s.tokens ?? null,
    status: s.status,
    error: s.error ?? null,
    started_at: s.startedAt,
    ended_at: s.endedAt ?? null,
  };
}

/** Finishes what the Subagent left going as it ended: its streaming text, and its tool calls still running, which failed. */
function endTranscript(transcript: Transcript): void {
  transcript.endStreaming();
  transcript.endGoingItems();
}

function same(a: Subagent, b: Subagent): boolean {
  return JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
}
