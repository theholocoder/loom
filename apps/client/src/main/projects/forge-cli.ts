import { FORGE_CLI, FORGE_NAMES, type ForgeKind } from '../../shared/api';
import { exec, isTimeout, type BridgeCall, type ExecResult } from '../environments/exec';
import { commandFailure } from '../environments/failures';
import { UserError, withDetails } from '../../shared/errors';

const JSON_TIMEOUT_MS = 30_000;

export async function runForgeCli(call: BridgeCall, kind: ForgeKind, args: string[], timeoutMs: number, workingCopy?: string): Promise<ExecResult> {
  const cli = FORGE_CLI[kind];
  const what = `${cli} ${args[0]} ${args[1]}`;
  const result = await exec(call, cli, args, timeoutMs, kind === 'gitlab' ? workingCopy : undefined).catch((error: unknown) => {
    if (!isTimeout(error)) throw error;
    throw new UserError(`${FORGE_NAMES[kind]} didn't answer in time: Loom stopped \`${what}\` after ${timeoutMs / 1000} seconds`, { cause: error });
  });
  if (result.exitCode !== 0) throw commandFailure(`${what} failed`, cli, result);
  return result;
}

class TruncatedOutput extends Error {}

export async function runJsonList(call: BridgeCall, kind: ForgeKind, size: number, argsOf: (limit: number) => string[], workingCopy?: string): Promise<{ listed: unknown; more: boolean }> {
  for (let limit = size; ; limit = Math.ceil(limit / 2)) {
    try {
      const listed = await runJson(call, kind, argsOf(limit), workingCopy, '[]');
      return { listed, more: Array.isArray(listed) && listed.length >= limit };
    } catch (error) {
      if (!(error instanceof TruncatedOutput) || limit === 1) throw error;
    }
  }
}

export async function runJson(call: BridgeCall, kind: ForgeKind, args: string[], workingCopy?: string, empty = ''): Promise<unknown> {
  const result = await runForgeCli(call, kind, args, JSON_TIMEOUT_MS, workingCopy);
  const what = `${FORGE_CLI[kind]} ${args[0]} ${args[1]}`;
  if (result.stdoutTruncated) throw new TruncatedOutput(`${what} printed more than Loom can read.`);
  try {
    return JSON.parse(result.stdout || empty);
  } catch {
    throw new Error(withDetails(`${what} printed something other than JSON`, result.stdout.slice(0, 200)));
  }
}

export type GitLabPlace = { workingCopy: string } | { host: string };

export function workingCopyOf(place: GitLabPlace): string | undefined {
  return 'workingCopy' in place ? place.workingCopy : undefined;
}

export function onGitLab(place: GitLabPlace, repository: string, args: string[]): string[] {
  if ('workingCopy' in place) return args;
  return args[0] === 'api' ? [...args, '--hostname', place.host] : [...args, '--repo', `https://${place.host}/${repository}`];
}
