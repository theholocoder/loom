import { UserError } from '../../shared/errors';
import { DEFAULT_APPROVALS, modelNameIn, type Highlight, type HighlightCounts, type HighlightResolution, type HighlightsSettings, type Session, type SessionHighlights, type TokenCounts, type TranscriptItem } from '../../shared/api';
import type { AgentEnvironment, AgentEvent, AgentSession } from '../agents/adapter';
import type { Agents } from '../agents/registry';
import type { Clock, TimerHandle } from '../clock';
import type { BridgeCall } from '../environments/exec';
import type { LoomDatabase } from '../storage/database';
import type { HighlightsTable } from '../storage/schema';
import { Topic } from '../topic';
import { recordTurn } from '../usage/usage';
import { checkPrompt, readAnswer, turnsOf } from './highlight-check';

export const CHECK_TIMEOUT_MS = 5 * 60_000;

export const MAX_CHECKS = 2;

const WRITE_TIMEOUT_MS = 30_000;

export interface HighlightsEnvironment extends AgentEnvironment {
  ready(): Promise<void>;
  tempDir(): string;
  request: BridgeCall;
}

export interface HighlightsOptions {
  db: LoomDatabase;
  clock: Clock;
  agents: Agents;
  settings: () => HighlightsSettings;
  session: (id: number) => Session | undefined;
  sessions: () => Session[];
  environment: (session: Session) => HighlightsEnvironment | undefined;
  transcript: (id: number) => Promise<TranscriptItem[]>;
  projectName: (projectId: number) => string;
  onCounts: (id: number, counts: HighlightCounts | undefined) => void;
  usage?: {
    covers(session: Session, agent: string): boolean;
    register(session: Session, agent: string, conversationId: string): Promise<void>;
    changed(session: Session, agent: string): void;
  };
}

interface State {
  highlights: Highlight[];
  checkedThrough?: number;
  seenThrough: number;
  error?: string;
  dueThrough?: number;
  pending: boolean;
  checking: boolean;
}

export class Highlights {
  private readonly states = new Map<number, State>();
  private readonly topics = new Map<number, Topic<SessionHighlights>>();
  private readonly running = new Set<Promise<void>>();
  private readonly pendingChecks: number[] = [];
  private readonly folderWrites = new Map<string, Promise<unknown>>();
  private stopped = false;

  private constructor(private readonly options: HighlightsOptions) {}

  static async load(options: HighlightsOptions): Promise<Highlights> {
    const service = new Highlights(options);
    const [rows, checks] = await Promise.all([
      options.db.selectFrom('highlights').selectAll().orderBy('id').execute(),
      options.db.selectFrom('highlight_checks').selectAll().execute(),
    ]);
    for (const check of checks) {
      service.states.set(check.session_id, {
        highlights: [],
        checkedThrough: check.checked_through,
        seenThrough: check.seen_through,
        ...(check.error ? { error: check.error } : {}),
        pending: false,
        checking: false,
      });
    }
    for (const row of rows) service.state(row.session_id).highlights.push(highlightOf(row));
    service.countAll();
    return service;
  }

  subscribe(id: number, listener: (value: SessionHighlights) => void): () => void {
    this.sessionOf(id);
    let topic = this.topics.get(id);
    if (!topic) this.topics.set(id, (topic = new Topic(this.view(id))));
    return topic.subscribe(listener);
  }

  turnEnded(id: number, through: number): void {
    if (this.stopped) return;
    const session = this.options.session(id);
    if (!session || session.status === 'archived') return;
    const state = this.state(id);
    if (!this.options.settings().on) {
      // Passed over, even with a check still running: turning it on again starts from the next turn.
      delete state.dueThrough;
      state.checkedThrough = Math.max(state.checkedThrough ?? -1, through);
      if (!state.checking) void this.saveCheck(id);
      return;
    }
    state.dueThrough = through;
    if (state.checking || state.pending) return;
    this.addPending(id);
    this.publish(id);
    this.startChecks();
  }

  settingsChanged(): void {
    if (!this.options.settings().on) {
      for (const id of [...this.pendingChecks]) {
        this.removePending(id);
        this.publish(id);
      }
    }
    this.countAll();
  }

  sessionsChanged(sessions: Session[]): void {
    const ids = new Set(sessions.map((s) => s.id));
    for (const id of [...this.states.keys()]) {
      if (ids.has(id)) continue;
      this.removePending(id);
      this.states.delete(id);
      this.topics.delete(id);
    }
    // An archived Session isn't checked: its turns are left for the next turn's check, once it reopens.
    for (const session of sessions) {
      if (session.status !== 'archived' || !this.states.get(session.id)?.pending) continue;
      this.removePending(session.id);
      this.publish(session.id);
    }
    for (const session of sessions) if (!session.highlights) this.count(session.id);
  }

  open(id: number): Highlight[] {
    return this.states.get(id)?.highlights.filter((h) => !h.resolved) ?? [];
  }

  async resolve({ id, highlightId, resolved }: { id: number; highlightId: number; resolved: boolean }): Promise<void> {
    this.sessionOf(id);
    const state = this.state(id);
    const at = state.highlights.findIndex((h) => h.id === highlightId);
    if (at < 0) throw new Error(`Session ${id} has no Highlight ${highlightId}.`);
    const resolution = resolved ? { by: 'user' as const, at: this.options.clock.now() } : undefined;
    await this.options.db
      .updateTable('highlights')
      .set({ resolved_by: resolution?.by ?? null, resolved_reason: null, resolved_item_id: null, resolved_at: resolution?.at ?? null })
      .where('id', '=', highlightId)
      .execute();
    const { resolved: _was, ...open } = state.highlights[at]!;
    state.highlights = state.highlights.map((h, i) => (i === at ? (resolution ? { ...open, resolved: resolution } : open) : h));
    this.publish(id);
  }

  async see({ id }: { id: number }): Promise<void> {
    this.sessionOf(id);
    const state = this.state(id);
    const last = state.highlights.at(-1)?.id ?? 0;
    if (last <= state.seenThrough) return;
    state.seenThrough = last;
    await this.saveCheck(id);
    this.publish(id);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const id of [...this.pendingChecks]) this.removePending(id);
    await Promise.allSettled([...this.running]);
  }

  private startChecks(): void {
    while (!this.stopped && this.running.size < MAX_CHECKS && this.pendingChecks.length) {
      const id = this.pendingChecks.shift()!;
      const state = this.states.get(id);
      if (!state) continue;
      state.pending = false;
      this.track(this.check(id));
    }
  }

  private addPending(id: number): void {
    this.state(id).pending = true;
    this.pendingChecks.push(id);
  }

  private removePending(id: number): void {
    const at = this.pendingChecks.indexOf(id);
    if (at >= 0) this.pendingChecks.splice(at, 1);
    const state = this.states.get(id);
    if (state) state.pending = false;
  }

  private async check(id: number): Promise<void> {
    const state = this.state(id);
    state.checking = true;
    this.publish(id);
    let checked = false;
    try {
      const through = state.dueThrough;
      const session = this.options.session(id);
      if (this.stopped || !isDue(state) || !session || session.status === 'archived' || !this.options.settings().on) return;
      try {
        await this.checkThrough(session, through!);
        // Never back: turns passed over meanwhile (the setting turned off) stay passed over.
        state.checkedThrough = Math.max(state.checkedThrough ?? -1, through!);
        delete state.error;
        checked = true;
      } catch (error) {
        state.error = (error as Error).message;
      } finally {
        if (this.states.has(id)) await this.saveCheck(id);
      }
    } finally {
      state.checking = false;
      if (this.states.has(id)) {
        // Only after a check that went through: one that didn't run, or failed, leaves the turns for the next turn's.
        if (checked && isDue(state) && !this.stopped && this.options.settings().on) this.addPending(id);
        this.publish(id);
      }
    }
  }

  private async checkThrough(session: Session, through: number): Promise<void> {
    const state = this.state(session.id);
    const items = (await this.options.transcript(session.id)).filter((item) => item.id <= through);
    // Nothing checked yet: the first turn checked is the one that just ended, even for a Session older than the setting.
    const after = (state.checkedThrough ??= (items.findLast((item) => item.kind === 'user')?.id ?? 0) - 1);
    const turns = turnsOf(items, after);
    if (!turns.length) return;
    const open = this.open(session.id);
    const { agent, model, effort } = this.options.settings();
    if (!agent) throw new UserError('Pick the agent that checks Sessions for highlights.');
    const reply = await this.ask(session, agent, checkPrompt(open, turns), { model, effort });
    let answer;
    try {
      answer = readAnswer(reply, { open: new Set(open.map((h) => h.id)), turns: turns.map((t) => t.itemId) });
    } catch (error) {
      throw new Error(`Session highlights' model didn't answer as asked: ${(error as Error).message}`);
    }
    if (!this.states.has(session.id)) return;
    const now = this.options.clock.now();
    // Applied once written: a check whose write fails leaves the Highlights as they were.
    const added: Highlight[] = [];
    const resolutions = new Map<number, HighlightResolution>();
    await this.options.db.transaction().execute(async (trx) => {
      for (const { kind, text, turn } of answer.add) {
        const row = { session_id: session.id, kind, text, item_id: turn, created_at: now, resolved_by: null, resolved_reason: null, resolved_item_id: null, resolved_at: null };
        const { id } = await trx.insertInto('highlights').values(row).returning('id').executeTakeFirstOrThrow();
        added.push(highlightOf({ ...row, id }));
      }
      for (const { id, reason, turn } of answer.resolve) {
        const highlight = state.highlights.find((h) => h.id === id);
        // The user may have resolved it meanwhile: theirs stands.
        if (!highlight || highlight.resolved) continue;
        const { numUpdatedRows } = await trx
          .updateTable('highlights')
          .set({ resolved_by: 'model', resolved_reason: reason || null, resolved_item_id: turn, resolved_at: now })
          .where('id', '=', id)
          .where('resolved_at', 'is', null)
          .executeTakeFirstOrThrow();
        if (numUpdatedRows > 0n) resolutions.set(id, { by: 'model', ...(reason ? { reason } : {}), itemId: turn, at: now });
      }
    });
    state.highlights = [
      ...state.highlights.map((h) => {
        const resolution = resolutions.get(h.id);
        // Again, theirs stands: the user's resolution is written after the check's.
        return resolution && !h.resolved ? { ...h, resolved: resolution } : h;
      }),
      ...added,
    ];
  }

  private async ask(session: Session, agentName: string, prompt: string, pick: { model?: string; effort?: string }): Promise<string> {
    const environment = this.options.environment(session);
    if (!environment) throw new Error(`Loom has no Environment for Session ${session.id}.`);
    const { adapter } = this.options.agents.get(agentName);
    await environment.ready();
    let reply = '';
    let settle: (outcome: { error?: string }) => void = () => {};
    const done = new Promise<{ error?: string }>((resolve) => (settle = resolve));
    let tokens: TokenCounts | undefined;
    let cost = 0;
    let agent: AgentSession | undefined;
    const onEvent = (event: AgentEvent) => {
      switch (event.type) {
        case 'text-delta':
          reply += event.text;
          return;
        case 'turn-usage':
          tokens = event.tokens;
          return;
        case 'usage':
          if (event.cost !== undefined) cost = event.cost;
          return;
        case 'approval-asked':
          return agent?.answer(event.requestId, { kind: 'approval', approved: false });
        case 'question-asked':
          return agent?.answer(event.requestId, { kind: 'question', answer: null });
        case 'trust-asked':
          return agent?.answer(event.requestId, { kind: 'trust', trusted: false });
        case 'run-settled':
          return settle({});
        case 'run-failed':
          return settle({ error: event.error });
        case 'closed':
          return settle({ error: event.error ?? `${adapter.name} stopped` });
      }
    };
    const tempDir = environment.tempDir();
    // A folder of the checks' own, made by writing a file in it: the temp directory itself may not be there yet (native Windows).
    const folder = `${tempDir}/loom-highlights`;
    const readme = "Session highlights' checks run here, with every tool refused.\n";
    await this.writeFolder(environment, folder, readme);
    // `toolsOff` stands in for any approval policy; the adapter still takes one.
    agent = await adapter.open({ environment, workingCopy: folder, tempDir, approvals: DEFAULT_APPROVALS, toolsOff: true, onEvent });
    const usage = this.options.usage?.covers(session, agentName) ? this.options.usage : undefined;
    let timer: TimerHandle | undefined;
    try {
      await usage?.register(session, agentName, agent.id);
      await agent.configure(pick);
      timer = this.options.clock.setTimeout(() => {
        agent!.cancel();
        settle({ error: `It didn't answer within ${CHECK_TIMEOUT_MS / 60_000} minutes.` });
      }, CHECK_TIMEOUT_MS);
      agent.prompt({ text: prompt, files: [] });
      const outcome = await done;
      if (outcome.error) throw new Error(outcome.error);
      return reply;
    } finally {
      if (timer !== undefined) this.options.clock.clearTimeout(timer);
      await agent.close().catch(() => {});
      if (usage) usage.changed(session, agentName);
      else if (tokens || cost > 0) await this.recordUsage(session, agentName, pick.model ?? 'default', tokens, cost);
    }
  }

  private writeFolder(environment: HighlightsEnvironment, folder: string, readme: string): Promise<unknown> {
    const write = (this.folderWrites.get(folder) ?? Promise.resolve())
      .catch(() => {})
      .then(() => environment.request('files.write', WRITE_TIMEOUT_MS, { path: `${folder}/README.md`, data: Buffer.from(readme, 'utf8').toString('base64') }));
    this.folderWrites.set(folder, write);
    return write;
  }

  private async recordUsage(session: Session, agent: string, model: string, tokens: TokenCounts | undefined, cost: number): Promise<void> {
    const turn = {
      sessionId: session.id,
      projectId: session.projectId,
      projectName: this.options.projectName(session.projectId),
      model,
      modelName: session.agent === agent ? modelNameIn(session.agentConfig?.models, model) : undefined,
      endedAt: this.options.clock.now(),
      tokens: tokens ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
      cost,
    };
    await this.options.db
      .transaction()
      .execute((trx) => recordTurn(trx, turn, 'highlight_usage'))
      .catch((error: unknown) => console.error(`could not record Session ${session.id}'s highlights usage:`, error));
  }

  private track(check: Promise<void>): void {
    const tracked = check.catch((error: unknown) => console.error('Session highlights check failed:', error));
    this.running.add(tracked);
    void tracked.finally(() => {
      this.running.delete(tracked);
      this.startChecks();
    });
  }

  private async saveCheck(id: number): Promise<void> {
    const state = this.state(id);
    const row = { session_id: id, checked_through: state.checkedThrough ?? -1, seen_through: state.seenThrough, error: state.error ?? null };
    await this.options.db
      .insertInto('highlight_checks')
      .values(row)
      .onConflict((c) => c.column('session_id').doUpdateSet({ checked_through: row.checked_through, seen_through: row.seen_through, error: row.error }))
      .execute()
      // A Session deleted meanwhile has no row to keep this for.
      .catch((error: unknown) => {
        if (this.options.session(id)) console.error(`could not save Session ${id}'s highlights:`, error);
      });
  }

  private state(id: number): State {
    let state = this.states.get(id);
    if (!state) this.states.set(id, (state = { highlights: [], seenThrough: 0, pending: false, checking: false }));
    return state;
  }

  private view(id: number): SessionHighlights {
    const { highlights, seenThrough, pending, checking, error } = this.state(id);
    return { highlights, seenThrough, pending, checking, ...(error ? { error } : {}) };
  }

  private publish(id: number): void {
    this.topics.get(id)?.set(this.view(id));
    this.count(id);
  }

  private count(id: number): void {
    const state = this.states.get(id);
    const count = state?.highlights.length ?? 0;
    const unseen = state?.highlights.filter((h) => h.id > state.seenThrough).length ?? 0;
    this.options.onCounts(id, this.options.settings().on || count > 0 ? { count, unseen } : undefined);
  }

  private countAll(): void {
    for (const session of this.options.sessions()) this.count(session.id);
  }

  private sessionOf(id: number): Session {
    const session = this.options.session(id);
    if (!session) throw new Error(`unknown Session ${id}`);
    return session;
  }
}

function isDue(state: State): boolean {
  return state.dueThrough !== undefined && state.dueThrough > (state.checkedThrough ?? -1);
}

function highlightOf(row: Omit<HighlightsTable, 'id'> & { id: number }): Highlight {
  return {
    id: row.id,
    kind: row.kind,
    text: row.text,
    itemId: row.item_id,
    createdAt: row.created_at,
    ...(row.resolved_at !== null && row.resolved_by !== null
      ? { resolved: { by: row.resolved_by, ...(row.resolved_reason ? { reason: row.resolved_reason } : {}), ...(row.resolved_item_id !== null ? { itemId: row.resolved_item_id } : {}), at: row.resolved_at } }
      : {}),
  };
}
