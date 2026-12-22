import type { Clock } from '../clock';
import { withDetails } from '../../shared/errors';
import { WORKTREE_SCRIPT_TIMEOUT_MINUTES } from '../../shared/worktree-script';
import { runShell, type ShellEnd, type ShellEnvironment, type ShellStopper } from './shell-command';

export const WORKTREE_SCRIPT_TIMEOUT_MS = WORKTREE_SCRIPT_TIMEOUT_MINUTES * 60_000;

const KEPT_OUTPUT_BYTES = 4_000;

export type ScriptOutcome = { state: 'passed' } | { state: 'failed'; failure: string } | { state: 'stopped' };

export interface WorktreeScriptRun {
  script: string;
  worktree: string;
  checkout: string;
}

export interface RunningScript {
  ended: Promise<ScriptOutcome>;
  stop(by: ShellStopper): Promise<void>;
}

export function runWorktreeScript(environment: ShellEnvironment, { script, worktree, checkout }: WorktreeScriptRun, clock: Clock): RunningScript {
  let output = Buffer.alloc(0);
  const keep = (chunk: Buffer) => {
    output = Buffer.concat([output, chunk]).subarray(-KEPT_OUTPUT_BYTES);
  };
  const { ended, stop } = runShell(environment, { script, cwd: worktree, env: { LOOM_CHECKOUT: checkout }, timeoutMs: WORKTREE_SCRIPT_TIMEOUT_MS, onStdout: keep, onStderr: keep }, clock);
  return { ended: ended.then((end) => outcomeOf(end, output.toString('utf8'))), stop };
}

function outcomeOf(end: ShellEnd, printed: string): ScriptOutcome {
  switch (end.kind) {
    case 'not-started':
      return { state: 'failed', failure: `The worktree script couldn't start: ${end.error}` };
    case 'stopped':
      return end.by === 'loom' ? { state: 'stopped' } : failed('You stopped the worktree script before it finished.', printed);
    case 'timed-out':
      return failed(`The worktree script didn't finish within ${WORKTREE_SCRIPT_TIMEOUT_MINUTES} minutes, so Loom stopped it.`, printed);
    case 'cut-short':
      return failed(`The worktree script was cut short: ${end.error}`, printed);
    case 'exited':
      return end.exitCode === 0 ? { state: 'passed' } : failed(`The worktree script failed with exit code ${end.exitCode}.`, printed);
  }
}

function failed(why: string, output: string): ScriptOutcome {
  return { state: 'failed', failure: withDetails(why, output) };
}

export function scriptFailureNote(failure: string): string {
  return `[Loom: the Project's worktree script, which Loom runs in each worktree it creates, failed in yours, so it may lack what the script sets up. ${failure}]`;
}
