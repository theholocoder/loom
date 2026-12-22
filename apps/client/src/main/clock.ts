export type TimerHandle = unknown;

export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
}

/** Electron's main process keeps the time zone it started in: touching TZ makes Node look for the machine's again. */
export function redetectTimeZone(): void {
  if (process.env.TZ === undefined) delete process.env.TZ;
  else process.env.TZ = `${process.env.TZ}`;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};
