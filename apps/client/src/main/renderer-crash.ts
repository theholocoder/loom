export const RELOAD_AGAIN_AFTER_MS = 60_000;

export interface RendererGone {
  reason: string;
  exitCode: number;
}

export interface CrashRecoveryOptions {
  now(): number;
  reload(): void;
  offerReload(): void;
  log(message: string): void;
}

export function recoverFromCrashes({ now, reload, offerReload, log }: CrashRecoveryOptions): (gone: RendererGone) => void {
  let reloadedAt: number | undefined;
  return ({ reason, exitCode }) => {
    if (reason === 'clean-exit') return;
    const crash = `Loom's window crashed (${reason}, exit code ${exitCode})`;
    if (reloadedAt !== undefined && now() - reloadedAt < RELOAD_AGAIN_AFTER_MS) {
      log(`${crash} again: offering to reload it`);
      return offerReload();
    }
    log(`${crash}: reloading it`);
    reloadedAt = now();
    reload();
  };
}
