import type { Clock, TimerHandle } from '../clock';
import type { PerSession } from './per-session';
import type { SessionStore } from './session-store';

const MAX_TIMER_MS = 2 ** 31 - 1;

export const LIMIT_RESET_MARGIN_MS = 30_000;

export class LimitContinues {
  private readonly timers: Map<number, TimerHandle>;
  private readonly continuing = new Set<number>();

  constructor(
    private readonly deps: {
      clock: Clock;
      perSession: PerSession;
      store: Pick<SessionStore, 'get' | 'find' | 'list' | 'update'>;
      shuttingDown: () => boolean;
      continueNow: (id: number) => Promise<void>;
    },
  ) {
    this.timers = deps.perSession.timers();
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
    const handle = this.timers.get(id);
    if (handle !== undefined) this.deps.clock.clearTimeout(handle);
    this.timers.delete(id);
  }

  continueDue(sessionIds: number[]): void {
    const now = this.deps.clock.now();
    for (const id of sessionIds) {
      const at = this.deps.store.find(id)?.continuesAt;
      if (at !== undefined && at <= now) this.continueNow(id);
    }
  }

  shutdown(): void {
    for (const handle of this.timers.values()) this.deps.clock.clearTimeout(handle);
    this.timers.clear();
  }

  private watch(id: number): void {
    this.clear(id);
    const at = this.deps.store.find(id)?.continuesAt;
    if (at === undefined || this.deps.shuttingDown()) return;
    const left = at - this.deps.clock.now();
    if (left <= 0) {
      this.continueNow(id);
      return;
    }
    this.timers.set(
      id,
      this.deps.clock.setTimeout(() => {
        this.timers.delete(id);
        this.watch(id);
      }, Math.min(left, MAX_TIMER_MS)),
    );
  }

  private continueNow(id: number): void {
    if (this.continuing.has(id) || this.deps.shuttingDown()) return;
    this.continuing.add(id);
    void this.deps.continueNow(id).finally(() => this.continuing.delete(id));
  }
}
