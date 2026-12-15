import { checkSessionPanels, DEFAULT_SESSION_PANELS, sameSessionPanels, servedPanels, withoutTerminals, type LayoutSettings, type SessionPanels } from '../../shared/panels';
import type { LoomDatabase } from '../storage/database';

export interface PanelsOptions {
  layout(): LayoutSettings;
  ended(id: number): boolean;
}

export class Panels {
  private listeners = new Map<number, Set<(panels: SessionPanels) => void>>();
  private published = new Map<number, SessionPanels>();

  private constructor(
    private readonly db: LoomDatabase,
    private readonly options: PanelsOptions,
    private readonly states: Map<number, SessionPanels>,
  ) {}

  static async load(db: LoomDatabase, options: PanelsOptions): Promise<Panels> {
    const rows = await db.selectFrom('session_panels').selectAll().execute();
    const states = new Map<number, SessionPanels>();
    for (const row of rows) {
      try {
        states.set(row.session_id, withoutTerminals(checkSessionPanels(JSON.parse(row.state))));
      } catch (error) {
        console.error(`dropping Session ${row.session_id}'s Panels, which Loom can't read:`, error);
      }
    }
    return new Panels(db, options, states);
  }

  of(sessionId: number): SessionPanels {
    return this.applied(this.states.get(sessionId) ?? DEFAULT_SESSION_PANELS);
  }

  subscribe(sessionId: number, listener: (panels: SessionPanels) => void): () => void {
    let listeners = this.listeners.get(sessionId);
    if (!listeners) this.listeners.set(sessionId, (listeners = new Set()));
    listeners.add(listener);
    const panels = this.of(sessionId);
    this.published.set(sessionId, panels);
    listener(panels);
    return () => {
      listeners.delete(listener);
      if (listeners.size) return;
      this.listeners.delete(sessionId);
      this.published.delete(sessionId);
    };
  }

  async set(sessionId: number, panels: SessionPanels): Promise<void> {
    const kept = this.applied(checkSessionPanels(panels));
    const state = JSON.stringify(kept);
    await this.db
      .insertInto('session_panels')
      .values({ session_id: sessionId, state })
      .onConflict((c) => c.column('session_id').doUpdateSet({ state }))
      .execute();
    this.states.set(sessionId, kept);
    this.publish(sessionId);
  }

  settingsChanged(): void {
    for (const sessionId of [...this.listeners.keys()]) this.publish(sessionId);
  }

  terminalsChanged(sessionId: number): void {
    this.publish(sessionId);
  }

  private applied(panels: SessionPanels): SessionPanels {
    return servedPanels(panels, this.options.layout(), (id) => this.options.ended(id));
  }

  private publish(sessionId: number): void {
    const listeners = this.listeners.get(sessionId);
    if (!listeners) return;
    const panels = this.of(sessionId);
    const last = this.published.get(sessionId);
    if (last && sameSessionPanels(last, panels)) return;
    this.published.set(sessionId, panels);
    for (const listener of [...listeners]) listener(panels);
  }
}
