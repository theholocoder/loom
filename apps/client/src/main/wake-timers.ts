import type { Clock, TimerHandle } from './clock';

const MAX_TIMER_MS = 2 ** 31 - 1;

export class WakeTimers {
  constructor(
    private readonly clock: Clock,
    private readonly timers: Map<number, TimerHandle> = new Map(),
    private readonly longestWaitMs = MAX_TIMER_MS,
  ) {}

  checkBy(id: number, at: number, check: () => void): void {
    this.clear(id);
    this.timers.set(
      id,
      this.clock.setTimeout(() => {
        this.timers.delete(id);
        check();
      }, Math.min(Math.max(0, at - this.clock.now()), this.longestWaitMs)),
    );
  }

  clear(id: number): void {
    const handle = this.timers.get(id);
    if (handle !== undefined) this.clock.clearTimeout(handle);
    this.timers.delete(id);
  }

  clearAll(): void {
    for (const id of [...this.timers.keys()]) this.clear(id);
  }
}
