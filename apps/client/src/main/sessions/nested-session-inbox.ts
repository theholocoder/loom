import type { NestedSessionNotification, Session } from '../../shared/api';
import { NOTIFIED_TURNS_MAX } from '../../shared/nested-sessions';
import { withArchiveUndone } from './nested-session-notifications';
import type { PerSession } from './per-session';
import type { SessionStore } from './session-store';
import type { Transcripts } from './transcripts';

export class NestedSessionInbox {
  private readonly held: Map<number, NestedSessionNotification[]>;
  private readonly notifiedTurnsInARow: Map<number, number>;

  constructor(
    private readonly deps: {
      perSession: PerSession;
      store: Pick<SessionStore, 'has' | 'find' | 'saveRowOnly'>;
      transcripts: Pick<Transcripts, 'load' | 'of' | 'add'>;
      shuttingDown: () => boolean;
      settled: (id: number) => Promise<void>;
      takesNotifications: (id: number) => boolean;
      sendNotifications: (id: number) => void;
      markUnread: (id: number) => void;
    },
  ) {
    this.held = deps.perSession.map();
    this.notifiedTurnsInARow = deps.perSession.map();
  }

  load(rows: Array<{ id: number; held_notifications: string | null; notified_turns_in_a_row: number }>): void {
    for (const row of rows) {
      if (row.held_notifications !== null) this.held.set(row.id, JSON.parse(row.held_notifications) as NestedSessionNotification[]);
      if (row.notified_turns_in_a_row > 0) this.notifiedTurnsInARow.set(row.id, row.notified_turns_in_a_row);
    }
  }

  tell(session: Session, notification: NestedSessionNotification | undefined): void {
    if (!notification || session.parentId === undefined) return;
    this.holdForParent(session, notification);
    this.waiting(session.parentId);
  }

  holdForParent({ parentId }: Session, notification: NestedSessionNotification): void {
    const parent = parentId === undefined ? undefined : this.deps.store.find(parentId);
    if (!parent || parent.status === 'archived') return;
    this.hold(parent.id, [...(this.held.get(parent.id) ?? []), notification]);
  }

  archiveUndone({ id, parentId }: Session): void {
    if (parentId !== undefined) this.hold(parentId, withArchiveUndone(this.held.get(parentId) ?? [], id));
  }

  waiting(id: number): void {
    if (this.held.has(id)) this.schedule(id);
  }

  take(id: number): NestedSessionNotification[] {
    const held = this.held.get(id) ?? [];
    this.hold(id, []);
    return held;
  }

  drop(id: number): void {
    this.hold(id, []);
  }

  resetTurns(id: number): void {
    if (this.notifiedTurns(id) > 0) this.setNotifiedTurns(id, 0);
  }

  private hold(id: number, notifications: NestedSessionNotification[]): void {
    if (notifications.length === 0 && !this.held.has(id)) return;
    if (notifications.length > 0) this.held.set(id, notifications);
    else this.held.delete(id);
    this.deps.store.saveRowOnly(id, { held_notifications: notifications.length > 0 ? JSON.stringify(notifications) : null });
  }

  private schedule(id: number): void {
    void Promise.resolve()
      .then(() => this.deliver(id))
      .catch((error: unknown) => console.error(`could not tell Session ${id} what happened to its Nested sessions:`, error));
  }

  private async deliver(id: number): Promise<void> {
    if (!this.deps.store.has(id)) return;
    await this.deps.transcripts.load(id);
    await this.deps.settled(id);
    if (this.deps.shuttingDown() || !this.held.has(id) || !this.deps.takesNotifications(id)) return;
    if (this.notifiedTurns(id) >= NOTIFIED_TURNS_MAX) return this.pause(id);
    this.setNotifiedTurns(id, this.notifiedTurns(id) + 1);
    this.deps.sendNotifications(id);
  }

  private pause(id: number): void {
    const said = this.deps.transcripts.of(id).value.findLast((item) => item.kind === 'user' || item.kind === 'notifications-paused');
    if (said?.kind === 'notifications-paused') return;
    this.deps.transcripts.add(id, { kind: 'notifications-paused', turns: NOTIFIED_TURNS_MAX });
    this.deps.markUnread(id);
  }

  private notifiedTurns(id: number): number {
    return this.notifiedTurnsInARow.get(id) ?? 0;
  }

  private setNotifiedTurns(id: number, count: number): void {
    this.notifiedTurnsInARow.set(id, count);
    this.deps.store.saveRowOnly(id, { notified_turns_in_a_row: count });
  }
}
