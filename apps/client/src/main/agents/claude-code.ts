// Detecting the user's installed Claude Code in an Environment, through its
// bridge: installed (on the PATH) and recent enough (`claude --version`),
// signed in (`claude auth status --json`), then the ACP wrapper Loom drives
// it with installed there (ADR 0014).
import { CLAUDE_CODE_NAME, type AgentStatus } from '../../shared/api';
import { exec, isNotFound, type BridgeCall, type ExecResult } from '../environments/exec';
import type { AgentAdapter } from './adapter';
import type { WrapperInstaller } from './claude-agent-acp';
import type { Agent, DetectContext } from './registry';
import { isOlder, parseVersion } from './version';

/** The oldest Claude Code Loom drives: the one the pinned wrapper was tested against. */
export const CLAUDE_CODE_MIN_VERSION = '2.1.332';
const CLAUDE_CODE = { name: CLAUDE_CODE_NAME, minVersion: CLAUDE_CODE_MIN_VERSION };

const COMMAND_TIMEOUT_MS = 10_000;

/** Runs no Session yet: Claude Code is detected and its wrapper installed, but not driven. */
export const CLAUDE_CODE_NOT_DRIVEN: AgentAdapter = {
  name: CLAUDE_CODE_NAME,
  open: () => Promise.reject(new Error("Loom can't run Claude Code Sessions yet.")),
};

export function claudeCodeAgent(adapter: AgentAdapter, wrapper: WrapperInstaller): Agent {
  return {
    name: CLAUDE_CODE_NAME,
    adapter,
    detect: (call, context) => detectClaudeCode(call, context, wrapper),
    probeCheckout: async () => ({ models: [], commands: [] }),
  };
}

async function detectClaudeCode(call: BridgeCall, { bridge, local, report }: DetectContext, wrapper: WrapperInstaller): Promise<Omit<AgentStatus, 'checking'>> {
  let result: ExecResult;
  try {
    result = await exec(call, 'claude', ['--version'], COMMAND_TIMEOUT_MS);
  } catch (error) {
    if (isNotFound(error)) return { ...CLAUDE_CODE, state: 'missing' };
    return { ...CLAUDE_CODE, state: 'error', error: `claude --version failed: ${(error as Error).message}` };
  }
  const found = { ...CLAUDE_CODE, path: result.path };
  if (result.exitCode !== 0) {
    return { ...found, state: 'error', error: `claude --version exited with code ${result.exitCode}: ${(result.stderr || result.stdout).trim()}` };
  }
  const version = parseVersion(result.stdout);
  if (!version) return { ...found, state: 'error', error: `claude --version printed no version: ${result.stdout.trim()}` };
  const status = { ...found, version: version.join('.') };
  if (isOlder(version, CLAUDE_CODE_MIN_VERSION)) return { ...status, state: 'unsupported' };

  let auth: ExecResult;
  try {
    auth = await exec(call, 'claude', ['auth', 'status', '--json'], COMMAND_TIMEOUT_MS);
  } catch (error) {
    return { ...status, state: 'error', error: `could not ask Claude Code whether it is signed in: ${(error as Error).message}` };
  }
  let loggedIn: unknown;
  try {
    ({ loggedIn } = JSON.parse(auth.stdout) as { loggedIn?: unknown });
  } catch {
    return { ...status, state: 'error', error: `claude auth status --json printed no status (exit code ${auth.exitCode}): ${(auth.stderr || auth.stdout).trim()}` };
  }
  if (loggedIn !== true) return { ...status, state: 'signed-out' };

  try {
    await wrapper.install(call, { bridge, local }, (install) => report({ ...status, state: 'installing', install }));
  } catch (error) {
    return { ...status, state: 'error', error: `could not install the Claude Code wrapper ${wrapper.version}: ${(error as Error).message}` };
  }
  return { ...status, state: 'ready' };
}
