import type { AgentEnvironment } from '../agents/adapter';
import type { Clock } from '../clock';
import type { Channel, ChannelExit } from '../environments/channel';
import { withDetails } from '../../shared/errors';
import { WORKTREE_SCRIPT_TIMEOUT_MINUTES } from '../../shared/worktree-script';

export const WORKTREE_SCRIPT_TIMEOUT_MS = WORKTREE_SCRIPT_TIMEOUT_MINUTES * 60_000;

const KEPT_OUTPUT_CHARS = 4_000;

export type ScriptOutcome = { state: 'passed' } | { state: 'failed'; failure: string } | { state: 'stopped' };

export interface WorktreeScriptRun {
  script: string;
  worktree: string;
  checkout: string;
}

export interface RunningScript {
  ended: Promise<ScriptOutcome>;
  stop(): Promise<void>;
}

export function runWorktreeScript(environment: Pick<AgentEnvironment, 'openChannel' | 'bridge'>, { script, worktree, checkout }: WorktreeScriptRun, clock: Clock): RunningScript {
  let channel: Channel | undefined;
  let stopped = false;
  let timedOut = false;
  let output = '';
  const keep = (chunk: Buffer) => {
    output = (output + chunk.toString('utf8')).slice(-KEPT_OUTPUT_CHARS);
  };
  const ended = (async (): Promise<ScriptOutcome> => {
    try {
      channel = await environment.openChannel({ ...shellRunning(script, environment.bridge?.()?.os), cwd: worktree, env: { LOOM_CHECKOUT: checkout } });
    } catch (error) {
      return { state: 'failed', failure: `The worktree script couldn't start: ${(error as Error).message}` };
    }
    const timer = clock.setTimeout(() => {
      timedOut = true;
      void channel!.kill().catch(() => {});
    }, WORKTREE_SCRIPT_TIMEOUT_MS);
    const exit = await new Promise<ChannelExit>((resolve) => {
      channel!.listen({ onData: keep, onStderr: keep, onExit: resolve });
      if (stopped) void channel!.kill().catch(() => {});
      void channel!.closeStdin().catch(() => {});
    });
    clock.clearTimeout(timer);
    if (stopped) return { state: 'stopped' };
    if (timedOut) return failed(`The worktree script didn't finish within ${WORKTREE_SCRIPT_TIMEOUT_MINUTES} minutes, so Loom stopped it.`, output);
    if (exit.error !== undefined) return failed(`The worktree script was cut short: ${exit.error}`, output);
    if (exit.exitCode !== 0) return failed(`The worktree script failed with exit code ${exit.exitCode}.`, output);
    return { state: 'passed' };
  })();
  return {
    ended,
    async stop() {
      stopped = true;
      await channel?.kill().catch(() => {});
      await ended;
    },
  };
}

function shellRunning(script: string, os: string | undefined): { command: string; args: string[] } {
  if (os === 'windows') return { command: 'powershell.exe', args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script] };
  return { command: 'sh', args: ['-c', 'exec "${SHELL:-sh}" -c "$1"', 'sh', script] };
}

function failed(why: string, output: string): ScriptOutcome {
  return { state: 'failed', failure: withDetails(why, output) };
}

export function scriptFailureNote(failure: string): string {
  return `[Loom: the Project's worktree script, which Loom runs in each worktree it creates, failed in yours, so it may lack what the script sets up. ${failure}]`;
}
