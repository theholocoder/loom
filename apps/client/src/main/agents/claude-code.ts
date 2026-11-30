import { CLAUDE_CODE_NAME, type AgentStatus, type ApprovalPolicy, type BridgeInfo } from '../../shared/api';
import { exec, isNotFound, type BridgeCall, type ExecResult } from '../environments/exec';
import type { AcpAdapter, AcpProfile, AcpToolCall } from './acp-adapter';
import { askedCommands } from './asked-commands';
import type { WrapperInstaller } from './claude-agent-acp';
import type { Agent, DetectContext } from './registry';
import { isOlder, parseVersion } from './version';

export const CLAUDE_CODE_MIN_VERSION = '2.1.332';
const CLAUDE_CODE = { name: CLAUDE_CODE_NAME, minVersion: CLAUDE_CODE_MIN_VERSION };

const COMMAND_TIMEOUT_MS = 10_000;

const CLAUDE_CODE_TOOLS = [
  'agent',
  'askuserquestion',
  'bash',
  'bashoutput',
  'edit',
  'enterplanmode',
  'exitplanmode',
  'glob',
  'grep',
  'killshell',
  'ls',
  'monitor',
  'multiedit',
  'notebookedit',
  'read',
  'skill',
  'slashcommand',
  'task',
  'taskcreate',
  'taskget',
  'tasklist',
  'taskoutput',
  'taskstop',
  'taskupdate',
  'todowrite',
  'webfetch',
  'websearch',
  'write',
];

type ClaudeCodeToolCall = AcpToolCall & { name?: unknown; _meta?: { claudeCode?: { toolName?: unknown } } };

export function claudeCodeAcp(wrapperPath: (bridge: BridgeInfo) => string): AcpProfile {
  return {
    name: CLAUDE_CODE_NAME,
    command: 'claude-agent-acp',
    args: [],
    launch: (environment) => {
      const bridge = environment.bridge?.();
      const claude = environment.agentStatus?.(CLAUDE_CODE_NAME);
      if (!bridge || claude?.state !== 'ready' || !claude.path) throw new Error(`Claude Code isn't ready in ${environment.label}.`);
      return { command: wrapperPath(bridge), env: { CLAUDE_CODE_EXECUTABLE: claude.path } };
    },
    sessionParams: ({ approvals, tempDir, attachmentsDir, toolsOff }) => ({
      additionalDirectories: [tempDir, ...(attachmentsDir ? [attachmentsDir] : [])],
      _meta: {
        claudeCode: {
          options: {
            allowDangerouslySkipPermissions: false,
            settings: { permissions: { ask: askRules(approvals) } },
            ...(toolsOff ? { tools: [] } : {}),
          },
        },
      },
    }),
    permissionMode: 'acceptEdits',
    ownTools: new Set(CLAUDE_CODE_TOOLS),
    toolName: ({ name, _meta }: ClaudeCodeToolCall) => text(name) ?? text(_meta?.claudeCode?.toolName),
    configOptionIds: { model: 'model', effort: 'effort' },
  };
}

function askRules(policy: ApprovalPolicy): string[] {
  return [...askedCommands(policy).map((pattern) => `Bash(${pattern})`), ...(policy.mcp === 'ask' ? ['mcp__*'] : [])];
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

export function claudeCodeAgent(wrapper: WrapperInstaller, adapter: AcpAdapter): Agent {
  return {
    name: CLAUDE_CODE_NAME,
    adapter,
    detect: (call, context) => detectClaudeCode(call, context, wrapper),
    probeCheckout: (_call, directory, environment) => adapter.probe(environment, directory),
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
