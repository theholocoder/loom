import { FORGE_CLI, type ForgeKind } from '../../shared/api';
import { exec, type BridgeCall, type ExecResult } from '../environments/exec';
import { commandFailure } from '../environments/failures';
import { withDetails } from '../../shared/errors';

const JSON_TIMEOUT_MS = 30_000;

/** Runs the Forge's CLI, in the working copy for glab, and gives what it printed; rejects with what it said when it fails. */
export async function runForgeCli(call: BridgeCall, kind: ForgeKind, args: string[], timeoutMs: number, workingCopy?: string): Promise<ExecResult> {
  const cli = FORGE_CLI[kind];
  const result = await exec(call, cli, args, timeoutMs, kind === 'gitlab' ? workingCopy : undefined);
  if (result.exitCode !== 0) throw commandFailure(`${cli} ${args[0]} ${args[1]} failed`, cli, result);
  return result;
}

/** What the Forge's CLI printed was cut short by the bridge. */
class TooMuchOutput extends Error {}

/**
 * Runs the Forge's CLI to list at most `size` items with the arguments
 * `argsOf` gives, or as many fewer, halved each time, as the bridge passes on
 * whole. `more` is whether there may be more.
 */
export async function runJsonList(call: BridgeCall, kind: ForgeKind, size: number, argsOf: (limit: number) => string[], workingCopy?: string): Promise<{ listed: unknown; more: boolean }> {
  for (let limit = size; ; limit = Math.ceil(limit / 2)) {
    try {
      const listed = await runJson(call, kind, argsOf(limit), workingCopy, '[]');
      return { listed, more: Array.isArray(listed) && listed.length >= limit };
    } catch (error) {
      if (!(error instanceof TooMuchOutput) || limit === 1) throw error;
    }
  }
}

/** Runs the Forge's CLI and parses the JSON it prints, or `empty` when it prints nothing. */
export async function runJson(call: BridgeCall, kind: ForgeKind, args: string[], workingCopy?: string, empty = ''): Promise<unknown> {
  const result = await runForgeCli(call, kind, args, JSON_TIMEOUT_MS, workingCopy);
  const what = `${FORGE_CLI[kind]} ${args[0]} ${args[1]}`;
  if (result.stdoutTruncated) throw new TooMuchOutput(`${what} printed more than Loom can read.`);
  try {
    return JSON.parse(result.stdout || empty);
  } catch {
    throw new Error(withDetails(`${what} printed something other than JSON`, result.stdout.slice(0, 200)));
  }
}
