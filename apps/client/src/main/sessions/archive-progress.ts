import { withoutUndefined } from '../../shared/objects';
import { ARCHIVE_STEPS, type ArchiveProgress, type ArchiveStep } from '../../shared/api';
import type { Clock, TimerHandle } from '../clock';
import type { PerSession } from './per-session';
import type { SessionStore } from './session-store';

export const ARCHIVE_LEAVE_MS = 300;

export class ArchiveProgressTracker {
  private readonly leaving: Map<number, TimerHandle>;

  constructor(private readonly deps: { clock: Clock; perSession: PerSession; store: Pick<SessionStore, 'find' | 'update'> }) {
    this.leaving = deps.perSession.timers();
  }

  begin(id: number, steps: ArchiveStep[], done: number): void {
    this.stopLeaving(id);
    const session = this.deps.store.find(id);
    if (!session || !steps.length) return this.set(id, undefined);
    const { status, waitingReason, snoozedUntil, pinned, updatedAt } = session;
    this.set(id, { steps, done, before: withoutUndefined({ status, waitingReason, snoozedUntil, pinned, updatedAt }), startedAt: this.deps.clock.now() });
  }

  reach(id: number, step: ArchiveStep): void {
    const progress = this.deps.store.find(id)?.archiving;
    const at = progress?.steps.indexOf(step) ?? -1;
    if (progress && !progress.error && at > progress.done) this.set(id, { ...progress, done: at });
  }

  drop(id: number, step: ArchiveStep): void {
    const progress = this.deps.store.find(id)?.archiving;
    const at = progress?.steps.indexOf(step) ?? -1;
    if (progress && at >= 0) this.set(id, { ...progress, steps: progress.steps.filter((s) => s !== step), done: at < progress.done ? progress.done - 1 : progress.done });
  }

  fail(id: number, error: unknown): void {
    const progress = this.deps.store.find(id)?.archiving;
    const step = progress?.steps[progress.done];
    if (!progress || !step) return;
    const { failed } = ARCHIVE_STEPS[step];
    const cause = causeOf(error);
    this.set(id, { ...progress, error: cause.startsWith(failed) ? cause : `${failed}: ${cause}` });
  }

  done(id: number): void {
    const progress = this.deps.store.find(id)?.archiving;
    if (!progress) return;
    const { error: _, ...going } = progress;
    this.set(id, { ...going, done: progress.steps.length });
    this.stopLeaving(id);
    this.leaving.set(
      id,
      this.deps.clock.setTimeout(() => {
        this.leaving.delete(id);
        this.clear(id);
      }, ARCHIVE_LEAVE_MS),
    );
  }

  clear(id: number): void {
    this.stopLeaving(id);
    if (this.deps.store.find(id)?.archiving) this.set(id, undefined);
  }

  private stopLeaving(id: number): void {
    const handle = this.leaving.get(id);
    if (handle !== undefined) this.deps.clock.clearTimeout(handle);
    this.leaving.delete(id);
  }

  private set(id: number, archiving: ArchiveProgress | undefined): void {
    if (this.deps.store.find(id)) this.deps.store.update(id, { archiving });
  }
}

function causeOf(error: unknown): string {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  return cause instanceof Error ? cause.message : String(cause);
}
