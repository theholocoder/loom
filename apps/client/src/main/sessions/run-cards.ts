import { withoutUndefined } from '../../shared/objects';
import type { PlanEntry } from '../../shared/api';
import type { AgentEvent } from '../agents/adapter';
import type { PerSession } from './per-session';
import { asksToCompact } from './session-inputs';
import type { SessionStore } from './session-store';
import type { Transcripts } from './transcripts';

type CompactionSummary = Omit<Extract<AgentEvent, { type: 'compaction-summary' }>, 'type'>;

export class RunCards {
  private readonly plans: Map<number, number>;
  private readonly summaries: Map<number, CompactionSummary>;
  private readonly awaitingAfter: Map<number, number>;
  private readonly asked: Map<number, true>;

  constructor(
    private readonly deps: {
      perSession: PerSession;
      store: Pick<SessionStore, 'get'>;
      transcripts: Pick<Transcripts, 'of' | 'add' | 'replace' | 'endStreaming'>;
    },
  ) {
    this.plans = deps.perSession.map();
    this.summaries = deps.perSession.map();
    this.awaitingAfter = deps.perSession.map();
    this.asked = deps.perSession.map();
  }

  prompted(id: number, text: string): void {
    if (asksToCompact(text)) this.asked.set(id, true);
    else this.asked.delete(id);
  }

  endRun(id: number): void {
    this.plans.delete(id);
    this.summaries.delete(id);
    this.awaitingAfter.delete(id);
    this.asked.delete(id);
  }

  plan(id: number, entries: PlanEntry[]): void {
    const card = this.plans.get(id);
    if (card !== undefined) return this.deps.transcripts.replace(id, { kind: 'plan', id: card, entries });
    if (entries.length === 0) return;
    this.deps.transcripts.endStreaming(id);
    this.plans.set(id, this.deps.transcripts.of(id).value.length);
    this.deps.transcripts.add(id, { kind: 'plan', entries });
  }

  compaction(id: number, { compactionId, status, summary, error }: Extract<AgentEvent, { type: 'compaction' }>): void {
    const streamed = this.summaries.get(id);
    const kept = summary ?? (streamed?.compactionId === compactionId ? streamed.text.trim() || undefined : undefined);
    if (status !== 'running') this.summaries.delete(id);
    const ending = withoutUndefined({ status, summary: status === 'completed' ? kept : undefined, error: status === 'failed' ? error : undefined });
    const items = this.deps.transcripts.of(id).value;
    const card = items.findLast((i) => i.kind === 'compaction' && i.compactionId === compactionId);
    if (card?.kind === 'compaction') {
      if (card.status !== 'running' || status === 'running') return;
      this.deps.transcripts.replace(id, { ...card, ...ending });
    } else {
      this.deps.transcripts.endStreaming(id);
      const before = this.deps.store.get(id).context?.used;
      const manual = this.asked.has(id);
      this.asked.delete(id);
      this.deps.transcripts.add(id, { kind: 'compaction', compactionId, ...ending, ...(manual ? { manual: true as const } : {}), ...(before ? { before } : {}) });
    }
    if (status === 'completed') this.awaitingAfter.set(id, card?.id ?? items.length);
  }

  compactionSummary(id: number, { compactionId, text }: CompactionSummary): void {
    const streamed = this.summaries.get(id);
    this.summaries.set(id, { compactionId, text: (streamed?.compactionId === compactionId ? streamed.text : '') + text });
  }

  contextUsed(id: number, used: number): void {
    const seq = this.awaitingAfter.get(id);
    if (seq === undefined || used === 0) return;
    this.awaitingAfter.delete(id);
    const card = this.deps.transcripts.of(id).value[seq];
    if (card?.kind === 'compaction') this.deps.transcripts.replace(id, { ...card, after: used });
  }
}
