import type { ApprovalItem, QuestionItem, TranscriptItem } from '../../shared/api';
import type { PerSession } from './per-session';
import type { SessionStore } from './session-store';
import type { Transcripts } from './transcripts';

type SessionAsk = Extract<TranscriptItem, { kind: 'session-ask' }>;

export class LeadAsks {
  private readonly mirroring: Map<number, Promise<void>>;

  constructor(
    private readonly deps: {
      perSession: PerSession;
      store: Pick<SessionStore, 'has' | 'find'>;
      transcripts: Pick<Transcripts, 'load' | 'add' | 'replace' | 'endStreaming'>;
    },
  ) {
    this.mirroring = deps.perSession.map();
  }

  changed(sessionId: number, ask: QuestionItem | ApprovalItem): void {
    const session = this.deps.store.find(sessionId);
    if (session?.leadId === undefined) return;
    const leadId = session.leadId;
    const mirrored = (this.mirroring.get(leadId) ?? Promise.resolve())
      .then(() => this.mirror(leadId, sessionId, session.title, ask))
      .catch((error: unknown) => console.error(`could not show Session ${sessionId}'s ${ask.kind} in its Lead's conversation:`, error));
    this.mirroring.set(leadId, mirrored);
    void mirrored.finally(() => {
      if (this.mirroring.get(leadId) === mirrored) this.mirroring.delete(leadId);
    });
  }

  private async mirror(leadId: number, sessionId: number, title: string, ask: QuestionItem | ApprovalItem): Promise<void> {
    if (!this.deps.store.has(leadId)) return;
    const items = (await this.deps.transcripts.load(leadId)).value;
    const card = items.find((item): item is SessionAsk => item.kind === 'session-ask' && item.sessionId === sessionId && item.ask.id === ask.id);
    if (card) return this.deps.transcripts.replace(leadId, { ...card, title, ask });
    if (ask.state !== 'asked') return;
    this.deps.transcripts.endStreaming(leadId);
    this.deps.transcripts.add(leadId, { kind: 'session-ask', sessionId, title, ask });
  }
}
