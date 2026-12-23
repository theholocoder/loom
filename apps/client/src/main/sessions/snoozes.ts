import { UserError } from '../../shared/errors';
import type { AutoArchiveSettings, ArchiveResult, CleanupNotice, Commands, Session } from '../../shared/api';
import type { Clock, TimerHandle } from '../clock';
import type { PerSession } from './per-session';
import type { SessionStore } from './session-store';
import type { NewItem } from './transcripts';

const MAX_TIMER_MS = 2 ** 31 - 1;

const DAY_MS = 24 * 60 * 60_000;

export const AUTO_ARCHIVE_CHECK_MS = 60 * 60_000;

export class Snoozes {
  private readonly wakes: Map<number, TimerHandle>;
  private readonly wokeAt: Map<number, number>;
  private autoArchiveCheck: TimerHandle | undefined;
  private autoArchiving: Promise<void> | undefined;

  constructor(
    private readonly deps: {
      clock: Clock;
      perSession: PerSession;
      store: Pick<SessionStore, 'get' | 'find' | 'list' | 'update' | 'saveRowOnly'>;
      shuttingDown: () => boolean;
      autoArchive: () => AutoArchiveSettings;
      leftWaiting: (session: Session) => boolean;
      archive: (id: number) => Promise<ArchiveResult>;
      holdForParent: (id: number) => void;
      tellParent: (id: number) => void;
      addItem: (id: number, item: NewItem) => void;
      onCleanup?: (notice: CleanupNotice) => void;
    },
  ) {
    this.wakes = deps.perSession.timers();
    this.wokeAt = deps.perSession.map();
  }

  load(rows: Array<{ id: number; woke_at: number | null }>): void {
    for (const row of rows) if (row.woke_at !== null) this.wokeAt.set(row.id, row.woke_at);
  }

  start(): void {
    for (const session of this.deps.store.list()) if (session.snoozedUntil !== undefined) this.watchWake(session.id);
    this.scheduleAutoArchiveCheck();
  }

  snooze({ id, until }: Commands['sessions.snooze']['params']): void {
    const { store, clock } = this.deps;
    const session = store.get(id);
    if (until === null) {
      this.endSnooze(id);
      return;
    }
    if (typeof until !== 'number' || !Number.isFinite(until)) throw new Error('A snooze needs a time to wake at.');
    if (until <= clock.now()) throw new UserError('A snooze must end in the future.');
    if (session.status !== 'waiting') throw new UserError('Only a Waiting Session can be snoozed.');
    if (session.worktreeMissing) throw new UserError("This Session's worktree is missing; it can only be archived.");
    store.update(id, { snoozedUntil: until });
    this.watchWake(id);
  }

  endSnooze(id: number, wake = false): void {
    const { store, clock } = this.deps;
    this.clearWake(id);
    if (store.get(id).snoozedUntil === undefined) return;
    store.update(id, { snoozedUntil: undefined, ...(wake ? { unread: true } : {}) });
    if (!wake) return;
    const now = clock.now();
    store.saveRowOnly(id, { woke_at: now });
    this.wokeAt.set(id, now);
  }

  clearWake(id: number): void {
    const handle = this.wakes.get(id);
    if (handle !== undefined) this.deps.clock.clearTimeout(handle);
    this.wakes.delete(id);
  }

  archiveLeftWaiting(): Promise<void> {
    const check = (this.autoArchiving ?? Promise.resolve()).catch(() => {}).then(() => this.archiveLeftWaitingNow());
    this.autoArchiving = check;
    return check;
  }

  shutdown(): void {
    const { clock } = this.deps;
    if (this.autoArchiveCheck !== undefined) clock.clearTimeout(this.autoArchiveCheck);
    for (const handle of this.wakes.values()) clock.clearTimeout(handle);
    this.wakes.clear();
  }

  private async archiveLeftWaitingNow(): Promise<void> {
    const { on, days } = this.deps.autoArchive();
    if (!on || this.deps.shuttingDown()) return;
    const cutoff = this.deps.clock.now() - days * DAY_MS;
    const archived: number[] = [];
    for (const { id } of this.deps.store.list()) {
      const session = this.deps.store.find(id);
      if (!session || !this.isLeftWaitingSince(session, cutoff)) continue;
      try {
        const result = await this.deps.archive(id);
        if (!result.archived) continue;
        this.deps.holdForParent(id);
        this.deps.addItem(id, { kind: 'auto-archived', days });
        archived.push(id);
      } catch (error) {
        console.error(`could not auto-archive Session ${id}:`, error);
      }
    }
    for (const id of archived) this.deps.tellParent(id);
    if (archived.length) this.deps.onCleanup?.({ kind: 'auto-archived', sessionIds: archived, days });
  }

  private isLeftWaitingSince(session: Session, since: number): boolean {
    if (!this.deps.leftWaiting(session)) return false;
    return Math.max(session.updatedAt, this.wokeAt.get(session.id) ?? 0) <= since;
  }

  private scheduleAutoArchiveCheck(): void {
    if (this.deps.shuttingDown()) return;
    this.autoArchiveCheck = this.deps.clock.setTimeout(() => {
      this.scheduleAutoArchiveCheck();
      void this.archiveLeftWaiting();
    }, AUTO_ARCHIVE_CHECK_MS);
  }

  private watchWake(id: number): void {
    this.clearWake(id);
    const until = this.deps.store.get(id).snoozedUntil;
    if (until === undefined || this.deps.shuttingDown()) return;
    const left = until - this.deps.clock.now();
    if (left <= 0) {
      this.endSnooze(id, true);
      return;
    }
    this.wakes.set(
      id,
      this.deps.clock.setTimeout(() => {
        this.wakes.delete(id);
        if (!this.deps.shuttingDown()) this.watchWake(id);
      }, Math.min(left, MAX_TIMER_MS)),
    );
  }
}
