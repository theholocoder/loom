import { withoutUndefined } from '../../shared/objects';
import { modelNameIn, totalTokens, type Project, type SessionStatus, type SessionUsage, type SubscriptionLimitReport, type TokenCounts, type WaitingReason } from '../../shared/api';
import type { AgentEvent } from '../agents/adapter';
import type { Clock } from '../clock';
import type { LoomDatabase } from '../storage/database';
import type { SessionsTable } from '../storage/schema';
import { recordSpan, recordTurn } from '../usage/usage';
import type { PerSession } from './per-session';
import type { SessionStore } from './session-store';
import type { Subagents } from './subagents';

export const NO_USAGE: SessionUsage = { tokens: 0, reportedCost: 0, workingMs: 0 };

const NO_TOKENS: TokenCounts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };

type OpenSpan = { kind: 'run' | 'wait'; since: number; carried?: number };

export interface UsageFiling {
  projectId: number;
  projectName: string;
  modelName: (agent: string, model: string) => string | undefined;
}

export class SessionUsageMeter {
  private readonly reportedCosts: Map<number, number>;
  private readonly costReportedThisTurn: Map<number, true>;
  private readonly spans: Map<number, OpenSpan>;

  constructor(
    private readonly deps: {
      db: LoomDatabase;
      clock: Clock;
      perSession: PerSession;
      store: SessionStore;
      subagents: Pick<Subagents, 'addTokens'>;
      project: (id: number) => Project | undefined;
      runModel: (id: number) => string;
      usage?: {
        covers(agent: string, environmentId: string): boolean;
        changed(agent: string, environmentId: string): void;
      };
      onLimits?: (agent: string, environmentId: string, limits: SubscriptionLimitReport) => void;
    },
  ) {
    this.reportedCosts = deps.perSession.map();
    this.costReportedThisTurn = deps.perSession.map();
    this.spans = deps.perSession.map();
  }

  async load(rows: Array<Pick<SessionsTable, 'reported_cost' | 'wait_carried_ms'> & { id: number }>): Promise<void> {
    for (const row of rows) if (row.reported_cost !== null) this.reportedCosts.set(row.id, row.reported_cost);
    await this.loadTotals();
    const now = this.deps.clock.now();
    const carried = new Map(rows.map((row) => [row.id, row.wait_carried_ms]));
    for (const session of this.deps.store.list()) {
      if (spanOf(session.status, session.waitingReason) === 'wait') this.spans.set(session.id, { kind: 'wait', since: now, carried: carried.get(session.id) || undefined });
    }
  }

  started(id: number, now: number): void {
    this.spans.set(id, { kind: 'run', since: now });
    this.reportedCosts.set(id, 0);
  }

  newConversation(id: number, costFrom?: number): void {
    const cost = costFrom === undefined ? 0 : (this.reportedCosts.get(costFrom) ?? 0);
    this.reportedCosts.set(id, cost);
    this.deps.store.saveRowOnly(id, { reported_cost: cost });
  }

  record(id: number, event: AgentEvent): boolean {
    const fromRecords = this.fromRecords(id);
    if (event.type === 'run-started') this.costReportedThisTurn.delete(id);
    if (event.type === 'usage' && event.cost !== undefined) this.recordCost(id, event.cost, fromRecords);
    if (event.type === 'turn-usage') {
      if (!fromRecords) this.recordUsage(id, event.tokens, this.turnCost(id, event.tokens));
      return true;
    }
    if (event.type === 'subagent-usage') {
      if (fromRecords) return true;
      this.recordUsage(id, event.tokens, this.subagentCost(id));
      this.addSubagent(id, event.subagentId, event.tokens);
      return true;
    }
    if (event.type === 'run-settled' || event.type === 'run-failed' || event.type === 'closed' || (event.type === 'subagent-status' && event.subagent.status !== 'running')) this.changed(id);
    return false;
  }

  reportLimits(id: number, limits: SubscriptionLimitReport): void {
    const key = this.key(id);
    if (key) this.deps.onLimits?.(key.agent, key.environmentId, limits);
  }

  statusChanged(id: number, status: SessionStatus, waitingReason: WaitingReason | undefined, now: number): void {
    this.trackSpan(id, spanOf(status, waitingReason), now);
  }

  filing(id: number): UsageFiling | undefined {
    const session = this.deps.store.find(id);
    if (!session) return undefined;
    return {
      projectId: session.projectId,
      projectName: this.deps.project(session.projectId)?.name ?? `Project ${session.projectId}`,
      modelName: (agent, model) => (agent === session.agent ? modelNameIn(session.agentConfig?.models, model) : undefined),
    };
  }

  add(id: number, tokens: TokenCounts, cost: number | null): void {
    const { store } = this.deps;
    if (!store.has(id)) return;
    const usage = this.usageOf(id);
    store.update(id, { usage: { ...usage, tokens: usage.tokens + totalTokens(tokens), reportedCost: usage.reportedCost + (cost ?? 0), ...(cost === null ? { costUnknown: true } : {}) } });
  }

  addSubagent(id: number, subagentId: string, tokens: TokenCounts): void {
    this.deps.subagents.addTokens(id, subagentId, totalTokens(tokens));
  }

  shutdown(now: number): void {
    for (const [id, span] of [...this.spans]) {
      if (span.kind === 'run') this.trackSpan(id, undefined, now);
      else this.deps.store.saveRowOnly(id, { wait_carried_ms: (span.carried ?? 0) + now - span.since });
    }
    this.spans.clear();
  }

  private async loadTotals(): Promise<void> {
    const { db, store } = this.deps;
    const [buckets, runs] = await Promise.all([
      db
        .selectFrom('usage_buckets')
        .select((eb) => [
          'session_id',
          eb.fn.sum<number>(eb(eb(eb(eb('input_tokens', '+', eb.ref('output_tokens')), '+', eb.ref('cache_read_tokens')), '+', eb.ref('cache_write_tokens')), '+', eb.ref('reasoning_tokens'))).as('tokens'),
          eb.fn.sum<number>('cost').as('cost'),
          eb.fn.max<number>(eb('cost', 'is', null)).as('costUnknown'),
        ])
        .groupBy('session_id')
        .execute(),
      db
        .selectFrom('session_spans')
        .select((eb) => ['session_id', eb.fn.sum<number>(eb('ended_at', '-', eb.ref('started_at'))).as('ms')])
        .where('kind', '=', 'run')
        .groupBy('session_id')
        .execute(),
    ]);
    const usage = new Map<number, SessionUsage>();
    const usageFor = (id: number) => usage.get(id) ?? usage.set(id, { ...NO_USAGE }).get(id)!;
    for (const b of buckets) Object.assign(usageFor(b.session_id), { tokens: Number(b.tokens), reportedCost: Number(b.cost), ...(Number(b.costUnknown) ? { costUnknown: true } : {}) });
    for (const r of runs) usageFor(r.session_id).workingMs = Number(r.ms);
    for (const session of [...store.values()]) store.put(session.id, { ...session, usage: usage.get(session.id) ?? { ...NO_USAGE } });
  }

  private recordCost(id: number, reported: number, fromRecords: boolean): void {
    const before = this.reportedCosts.get(id);
    if (reported === before) return;
    this.reportedCosts.set(id, reported);
    this.deps.store.saveRowOnly(id, { reported_cost: reported });
    if (fromRecords) return;
    this.costReportedThisTurn.set(id, true);
    if (before !== undefined && reported > before) this.recordUsage(id, NO_TOKENS, reported - before);
  }

  private turnCost(id: number, tokens: TokenCounts): number | null {
    return this.costReportedThisTurn.has(id) || totalTokens(tokens) === 0 ? 0 : null;
  }

  private subagentCost(id: number): number | null {
    return (this.reportedCosts.get(id) ?? 0) > 0 ? 0 : null;
  }

  private key(id: number): { agent: string; environmentId: string } | undefined {
    const session = this.deps.store.get(id);
    const environmentId = this.deps.project(session.projectId)?.checkout.environmentId;
    return environmentId === undefined ? undefined : { agent: session.agent, environmentId };
  }

  private fromRecords(id: number): boolean {
    const key = this.key(id);
    return !!key && !!this.deps.usage?.covers(key.agent, key.environmentId);
  }

  private changed(id: number): void {
    const key = this.key(id);
    if (key) this.deps.usage?.changed(key.agent, key.environmentId);
  }

  private recordUsage(id: number, tokens: TokenCounts, cost: number | null): void {
    const session = this.deps.store.get(id);
    const model = this.deps.runModel(id);
    const turn = {
      sessionId: id,
      projectId: session.projectId,
      projectName: this.deps.project(session.projectId)?.name ?? `Project ${session.projectId}`,
      model,
      modelName: modelNameIn(session.agentConfig?.models, model),
      endedAt: this.deps.clock.now(),
      tokens,
      cost,
    };
    this.deps.store.write((trx) => recordTurn(trx, turn));
    this.add(id, tokens, cost);
  }

  private usageOf(id: number): SessionUsage {
    return this.deps.store.get(id).usage ?? NO_USAGE;
  }

  private trackSpan(id: number, kind: OpenSpan['kind'] | undefined, now: number): void {
    const open = this.spans.get(id);
    if (open && open.kind === kind) return;
    if (open) {
      const started = open.since - (open.carried ?? 0);
      this.deps.store.write((trx) => recordSpan(trx, { session_id: id, kind: open.kind, started_at: started, ended_at: now }));
      if (open.carried) this.deps.store.saveRowOnly(id, { wait_carried_ms: 0 });
    }
    if (kind) this.spans.set(id, { kind, since: now });
    else this.spans.delete(id);
    this.trackWorkingTime(id, open, kind, now);
  }

  private trackWorkingTime(id: number, open: OpenSpan | undefined, kind: OpenSpan['kind'] | undefined, now: number): void {
    const session = this.deps.store.find(id);
    if (!session || (open?.kind !== 'run' && kind !== 'run')) return;
    const usage = this.usageOf(id);
    const workingMs = usage.workingMs + (open?.kind === 'run' ? Math.max(0, now - open.since) : 0);
    this.deps.store.put(id, { ...session, usage: withoutUndefined({ ...usage, workingMs, workingSince: kind === 'run' ? now : undefined }) });
  }
}

function spanOf(status: SessionStatus, waitingReason: WaitingReason | undefined): OpenSpan['kind'] | undefined {
  if (status === 'working') return 'run';
  if (status === 'waiting' && (waitingReason === 'question' || waitingReason === 'approval' || waitingReason === 'finished')) return 'wait';
  return undefined;
}
