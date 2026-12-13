import type { Ask, SessionAskItem, TranscriptItem } from '../../shared/api';
import { queue } from '../queue';
import type { PerSession } from './per-session';
import type { SessionStore } from './session-store';
import type { Transcripts } from './transcripts';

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

  changed(sessionId: number, ask: Ask): void {
    const session = this.deps.store.find(sessionId);
    const leadId = session?.leadId;
    if (leadId === undefined) return;
    void queue(this.mirroring, leadId, () =>
      this.mirror(leadId, sessionId, session!.title, ask).catch((error: unknown) => console.error(`could not show Session ${sessionId}'s ${ask.kind} in its Lead's conversation:`, error)),
    );
  }

  private async mirror(leadId: number, sessionId: number, title: string, ask: Ask): Promise<void> {
    if (!this.deps.store.has(leadId)) return;
    const items = (await this.deps.transcripts.load(leadId)).value;
    const card = items.find((item): item is SessionAskItem => item.kind === 'session-ask' && item.sessionId === sessionId && item.ask.id === ask.id);
    if (card) return this.deps.transcripts.replace(leadId, { ...card, title, ask });
    if (ask.state !== 'asked') return;
    this.deps.transcripts.endStreaming(leadId);
    this.deps.transcripts.add(leadId, { kind: 'session-ask', sessionId, title, ask });
  }
}
