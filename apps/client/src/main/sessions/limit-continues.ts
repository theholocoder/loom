import type { Clock } from '../clock';
import { WakeTimers } from '../wake-timers';
import type { PerSession } from './per-session';
import type { SessionStore } from './session-store';

export const LIMIT_RESET_MARGIN_MS = 30_000;

export class LimitContinues {
  private readonly wakes: WakeTimers;
  private readonly continuing = new Set<number>();

  constructor(
    private readonly deps: {
      clock: Clock;
      perSession: PerSession;
      store: Pick<SessionStore, 'find' | 'list' | 'update'>;
      shuttingDown: () => boolean;
      continueNow: (id: number) => Promise<void>;
    },
  ) {
    this.wakes = new WakeTimers(deps.clock, deps.perSession.timers());
  }

  start(): void {
    for (const session of this.deps.store.list()) if (session.continuesAt !== undefined) this.watch(session.id);
  }

  schedule(id: number, limitResetsAt: number): void {
    this.deps.store.update(id, { continuesAt: limitResetsAt + LIMIT_RESET_MARGIN_MS });
    this.watch(id);
  }

  cancel(id: number): void {
    this.clear(id);
    if (this.deps.store.find(id)?.continuesAt !== undefined) this.deps.store.update(id, { continuesAt: undefined });
  }

  clear(id: number): void {
    this.wakes.clear(id);
  }

  continueDue(sessionIds: number[]): void {
    const now = this.deps.clock.now();
    for (const id of sessionIds) {
      const at = this.deps.store.find(id)?.continuesAt;
      if (at !== undefined && at <= now) this.continueNow(id);
    }
  }

  shutdown(): void {
    this.wakes.clearAll();
  }

  private watch(id: number): void {
    this.clear(id);
    const at = this.deps.store.find(id)?.continuesAt;
    if (at === undefined || this.deps.shuttingDown()) return;
    if (at <= this.deps.clock.now()) this.continueNow(id);
    else this.wakes.checkBy(id, at, () => this.watch(id));
  }

  private continueNow(id: number): void {
    if (this.continuing.has(id) || this.deps.shuttingDown()) return;
    this.continuing.add(id);
    void this.deps.continueNow(id).finally(() => this.continuing.delete(id));
  }
}
