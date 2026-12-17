import type { Ask, SessionAskItem, TranscriptItem } from '../../shared/api';
import { queue } from '../queue';
import type { PerSession } from './per-session';
import type { SessionStore } from './session-store';
import type { Transcripts } from './transcripts';

export class TreeAsks {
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
    const treeId = session?.treeId;
    if (treeId === undefined) return;
    void queue(this.mirroring, treeId, () =>
      this.mirror(treeId, sessionId, session!.title, ask).catch((error: unknown) => console.error(`could not show Session ${sessionId}'s ${ask.kind} in the first Session of its tree:`, error)),
    );
  }

  private async mirror(treeId: number, sessionId: number, title: string, ask: Ask): Promise<void> {
    if (!this.deps.store.has(treeId)) return;
    const items = (await this.deps.transcripts.load(treeId)).value;
    const card = items.find((item): item is SessionAskItem => item.kind === 'session-ask' && item.sessionId === sessionId && item.ask.id === ask.id);
    if (card) return this.deps.transcripts.replace(treeId, { ...card, title, ask });
    if (ask.state !== 'asked') return;
    this.deps.transcripts.endStreaming(treeId);
    this.deps.transcripts.add(treeId, { kind: 'session-ask', sessionId, title, ask });
  }
}
