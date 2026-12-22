import { BridgeRequestError } from './bridge-connection';

export type BridgeCall = <T>(method: string, timeoutMs: number, params?: unknown) => Promise<T>;

export interface ExecResult {
  path: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  /** Whether `stdout` is only the start of what it printed: the bridge keeps 6 MB (`maxStdout` in bridge/protocol/exec.go). */
  stdoutTruncated?: boolean;
}

/**
 * Runs `command` with `args`, giving it `timeoutMs` and the bridge 5 s more
 * to answer. Rejects with a `not_found` BridgeRequestError (see isNotFound)
 * when the command isn't on the PATH. Runs in `cwd` if given (a bridge older
 * than this option ignores it and runs in its own directory).
 */
export function exec(call: BridgeCall, command: string, args: string[], timeoutMs: number, cwd?: string): Promise<ExecResult> {
  return call<ExecResult>('exec', timeoutMs + 5_000, { command, args, timeoutMs, ...(cwd ? { cwd } : {}) });
}

export function isNotFound(error: unknown): boolean {
  return error instanceof BridgeRequestError && error.code === 'not_found';
}

export function isTimeout(error: unknown): boolean {
  return error instanceof BridgeRequestError && error.code === 'timeout';
}

export function isDatabaseUnlockable(error: unknown): boolean {
  return error instanceof BridgeRequestError && error.code === 'database_unlockable';
}
