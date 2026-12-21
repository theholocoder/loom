import { UserError } from './errors';

export const WORKTREE_SCRIPT_MAX = 10_000;

export const WORKTREE_SCRIPT_TIMEOUT_MINUTES = 10;

export function worktreeScriptError(script: string): string | undefined {
  if (script.trim().length > WORKTREE_SCRIPT_MAX) return `A worktree script is at most ${WORKTREE_SCRIPT_MAX.toLocaleString('en')} characters.`;
}

export function checkWorktreeScript(script: unknown): string {
  if (typeof script !== 'string') throw new Error('A worktree script must be text.');
  const error = worktreeScriptError(script);
  if (error) throw new UserError(error);
  return script.trim();
}
