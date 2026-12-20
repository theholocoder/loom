import { exec, type BridgeCall, type ExecResult } from '../environments/exec';
import { GIT_TIMEOUT_MS, parseRemote } from './forge';

const NO_SUCH_REMOTE = 2;

export async function mainWorktreeOf(call: BridgeCall, directory: string): Promise<string | null> {
  const result = await exec(call, 'git', ['-C', directory, 'worktree', 'list', '--porcelain'], GIT_TIMEOUT_MS);
  if (result.exitCode !== 0) return null;
  const main = /^worktree (.+)$/m.exec(result.stdout)?.[1]?.trim();
  return main ? main.replaceAll('\\', '/') : null;
}

export function saysNoRepository(result: ExecResult): boolean {
  return result.exitCode !== 0 && /not a git repository \(or any/i.test(result.stderr);
}

export async function repositoryAt(call: BridgeCall, folder: string): Promise<'top' | 'inside' | 'none' | 'unreadable'> {
  const result = await exec(call, 'git', ['-C', folder, 'rev-parse', '--show-prefix'], GIT_TIMEOUT_MS).catch(() => undefined);
  if (!result) return 'unreadable';
  if (result.exitCode === 0) return result.stdout.trim() === '' ? 'top' : 'inside';
  return saysNoRepository(result) ? 'none' : 'unreadable';
}

export async function originOf(call: BridgeCall, checkout: string): Promise<{ origin: string | null } | undefined> {
  const result = await exec(call, 'git', ['-C', checkout, 'remote', 'get-url', 'origin'], GIT_TIMEOUT_MS);
  if (result.exitCode === NO_SUCH_REMOTE) return { origin: null };
  if (result.exitCode !== 0) return undefined;
  const remote = parseRemote(result.stdout.trim());
  return { origin: remote ? `${remote.host}/${remote.repository.toLowerCase()}` : null };
}
