import { UserError } from '../../shared/errors';
import { CLAUDE_CODE_NAME, type AgentCommand, type AgentStatus, type SkillSource, type ApprovalPolicy, type BridgeInfo, type SubscriptionLimitReport, type SubagentStatus } from '../../shared/api';
import { exec, isNotFound, type BridgeCall, type ExecResult } from '../environments/exec';
import { CLAUDE_CODE_LOOM_TOOLS, type AcpAdapter, type AcpProfile, type AcpSteering, type AcpSubagents, type BackgroundCommandNews, type SessionUpdate, type SubagentNews } from './acp-adapter';
import { askedCommands } from './asked-commands';
import { claudeCodeEfforts } from './claude-code-efforts';
import { claudeCodeSubagentTypes } from './claude-code-subagent-types';
import { claudeCodeUsage, unifiedWindowsReport } from './claude-code-usage';
import type { AgentEnvironment } from './adapter';
import type { WrapperInstaller } from './claude-agent-acp';
import type { Agent, CheckoutOffer, DetectContext } from './registry';
import { isOlder, parseVersion } from './version';

export const CLAUDE_CODE_MIN_VERSION = '2.1.332';
const CLAUDE_CODE = { name: CLAUDE_CODE_NAME, minVersion: CLAUDE_CODE_MIN_VERSION };

const CLAUDE_COMMAND = 'claude';
const COMMAND_TIMEOUT_MS = 10_000;
const SKILL_TIMEOUT_MS = 30_000;
const SKILLS_TIMEOUT_MS = 5_000;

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

interface ClaudeCodeMeta {
  claudeCode?: { toolName?: unknown; toolResponse?: { backgroundTaskId?: unknown } };
  terminal_exit?: unknown;
  '_claude/rateLimit'?: { unifiedWindows?: Record<string, unknown> };
}

function claudeCodeMeta(update: object): ClaudeCodeMeta | undefined {
  return (update as { _meta?: ClaudeCodeMeta })._meta;
}

const DEFAULT_MAX_MCP_DESCRIPTION_LENGTH = 2048;

export function claudeCodeAcp(wrapperPath: (bridge: BridgeInfo) => string): AcpProfile {
  return {
    name: CLAUDE_CODE_NAME,
    command: 'claude-agent-acp',
    args: [],
    launch: (environment) => {
      const bridge = environment.bridge?.();
      const claude = environment.agentStatus?.(CLAUDE_CODE_NAME);
      if (!bridge || claude?.state !== 'ready' || !claude.path) throw new UserError(`Claude Code isn't ready in ${environment.label}.`);
      return { command: wrapperPath(bridge), env: { CLAUDE_CODE_EXECUTABLE: claude.path } };
    },
    env: ({ loomTools }): Record<string, string> => {
      const length = Buffer.byteLength(loomTools?.instructions ?? '');
      return length > DEFAULT_MAX_MCP_DESCRIPTION_LENGTH ? { CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH: String(length) } : {};
    },
    sessionParams: ({ approvals, tempDir, attachmentsDir, toolsOff, primaryAgent }) => ({
      additionalDirectories: [tempDir, ...(attachmentsDir ? [attachmentsDir] : [])],
      _meta: {
        claudeCode: {
          options: {
            allowDangerouslySkipPermissions: false,
            settings: { permissions: { allow: [CLAUDE_CODE_LOOM_TOOLS], ask: askRules(approvals) } },
            ...(toolsOff ? { tools: [], strictMcpConfig: true } : {}),
            ...(primaryAgent ? { agent: primaryAgent } : {}),
          },
        },
      },
    }),
    permissionMode: 'acceptEdits',
    ownTools: new Set(CLAUDE_CODE_TOOLS),
    toolName: (call) => text((call as { name?: unknown }).name) ?? text(claudeCodeMeta(call)?.claudeCode?.toolName),
    configOptionIds: { model: 'model', effort: 'effort' },
    primaryAgents: { optionId: 'agent', none: 'default', fixed: true },
    subagents: CLAUDE_CODE_SUBAGENTS,
    steering: CLAUDE_CODE_STEERING,
    forks: { at: 'message', params: (messageId) => ({ _meta: { jetbrains: { air: { fork: { version: 1, messageId } } } } }) },
    clientCapabilities: { _meta: { terminal_output: true } },
    backgroundCommand,
    usage: claudeCodeUsage,
    limits,
    limitResetOf,
  };
}

function limitResetOf(errorData: unknown): number | undefined {
  const { errorKind, rateLimit } = (errorData ?? {}) as { errorKind?: unknown; rateLimit?: { resetsAt?: unknown } };
  const resetsAt = rateLimit?.resetsAt;
  if (errorKind !== 'rate_limit' || typeof resetsAt !== 'number' || !Number.isFinite(resetsAt)) return undefined;
  return resetsAt * 1000;
}

function limits(update: SessionUpdate): SubscriptionLimitReport | undefined {
  const windows = claudeCodeMeta(update)?.['_claude/rateLimit']?.unifiedWindows;
  if (!windows || typeof windows !== 'object') return undefined;
  return unifiedWindowsReport(windows);
}

const CLAUDE_CODE_STEERING: AcpSteering = {
  async steer({ request }, sessionId, prompt) {
    const { outcome } = ((await request('_session/steering', { sessionId, prompt, _meta: { steering: { idleBehavior: 'promptRequired' } } })) ?? {}) as { outcome?: unknown };
    if (outcome === 'injected') return 'taken';
    if (outcome === 'promptRequired') return 'handed-back';
    throw new Error(`it answered ${JSON.stringify(outcome)}`);
  },
};

function askRules(policy: ApprovalPolicy): string[] {
  return [...askedCommands(policy).map((pattern) => `Bash(${pattern})`), ...(policy.mcp === 'ask' ? ['mcp__*'] : [])];
}

function backgroundCommand(update: SessionUpdate): BackgroundCommandNews | undefined {
  const { toolCallId } = update as SessionUpdate & { toolCallId?: unknown };
  const meta = claudeCodeMeta(update);
  if (update.sessionUpdate !== 'tool_call_update' || typeof toolCallId !== 'string') return undefined;
  if (meta?.terminal_exit !== undefined) return { toolCallId, running: false };
  if (text(meta?.claudeCode?.toolResponse?.backgroundTaskId)) return { toolCallId, running: true };
  return undefined;
}

interface SubagentUpdate extends SessionUpdate {
  sessionId?: unknown;
  title?: unknown;
  description?: unknown;
  state?: { state?: unknown; stopReason?: unknown; error?: unknown };
  messageId?: unknown;
  senderSessionId?: unknown;
  recipientSessionId?: unknown;
  recipientMessageId?: unknown;
  content?: unknown;
  configOptions?: unknown;
}

const CLAUDE_CODE_SUBAGENTS: AcpSubagents = {
  capabilities: { subagents: {} },
  news(method, params, rootId, parentOf): SubagentNews | undefined {
    if (method !== 'session/update') return undefined;
    const known = (id: string) => parentOf(id) !== undefined;
    const { sessionId: updatedSession, update } = (params ?? {}) as { sessionId?: unknown; update?: SubagentUpdate };
    if (typeof updatedSession !== 'string' || !update) return undefined;
    const parent = updatedSession === rootId ? {} : { parentId: updatedSession };
    if (update.sessionUpdate === 'subagent_update') {
      const childId = text(update.sessionId);
      if (!childId || (updatedSession !== rootId && !known(updatedSession))) return undefined;
      const title = text(update.title);
      const agent = text(update.description);
      return { childId, ...parent, ...(title ? { title } : {}), type: 'status', ...stateOf(update.state), ...(agent ? { agent } : {}) };
    }
    if (update.sessionUpdate === 'session_message') {
      const toolCallId = text(update.recipientMessageId);
      const recipient = text(update.recipientSessionId);
      if (toolCallId && update.senderSessionId === updatedSession && recipient && parentOf(recipient) === updatedSession) return { childId: recipient, ...parent, type: 'launched', toolCallId };
      if (updatedSession === rootId || !known(updatedSession)) return undefined;
      const message = messageText(update.content);
      if (recipient === updatedSession && update.senderSessionId === parentOf(updatedSession)) return message ? { childId: updatedSession, type: 'status', prompt: message } : undefined;
      if (update.senderSessionId !== updatedSession) return undefined;
      return message ? { childId: updatedSession, type: 'update', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: message } } as SessionUpdate } : undefined;
    }
    if (updatedSession === rootId || !known(updatedSession)) return undefined;
    if (update.sessionUpdate === 'config_option_update') {
      const model = configValue(update.configOptions, 'model');
      const agent = configValue(update.configOptions, 'agent');
      return { childId: updatedSession, type: 'status', ...(model ? { model } : {}), ...(agent ? { agent } : {}) };
    }
    return { childId: updatedSession, type: 'update', update };
  },
  startsSubagent: (name) => name === 'Agent' || name === 'Task',
  startedId: ({ content }) => (Array.isArray(content) ? content.find((block: { type?: unknown; sessionId?: unknown }) => block?.type === 'session' && text(block.sessionId))?.sessionId : undefined),
  stop: ({ notify }, subagentId) => notify('session/cancel', { sessionId: subagentId }),
};

function stateOf(state: SubagentUpdate['state']): { status?: SubagentStatus; error?: string } {
  switch (state?.state) {
    case 'running':
    case 'requires_action':
      return { status: 'running' };
    case 'unknown':
      return { status: 'interrupted' };
    case 'idle':
      if (state.stopReason === 'cancelled') return { status: 'interrupted' };
      if (state.stopReason !== 'error') return { status: 'completed' };
      const error = text((state.error as { message?: unknown } | undefined)?.message);
      return { status: 'failed', ...(error ? { error } : {}) };
  }
  return {};
}

function configValue(options: unknown, id: string): string | undefined {
  if (!Array.isArray(options)) return undefined;
  const option = options.find((o: { id?: unknown; category?: unknown }) => o?.id === id || o?.category === id) as { currentValue?: unknown } | undefined;
  return text(option?.currentValue);
}

function messageText(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  const message = content.flatMap((block: { type?: unknown; text?: unknown }) => (block?.type === 'text' && typeof block.text === 'string' ? [block.text] : [])).join('\n');
  return message || undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

export function claudeCodeAgent(wrapper: WrapperInstaller, adapter: AcpAdapter): Agent {
  return {
    name: CLAUDE_CODE_NAME,
    command: CLAUDE_COMMAND,
    adapter,
    detect: (call, context) => detectClaudeCode(call, context, wrapper),
    probeCheckout: (call, directory, environment) => probeClaudeCheckout(call, directory, environment, adapter),
    listSubagentTypes: (_call, directory, environment) => claudeCodeSubagentTypes(environment, directory),
    readSkill: readClaudeSkill,
  };
}

async function detectClaudeCode(call: BridgeCall, { bridge, local, report }: DetectContext, wrapper: WrapperInstaller): Promise<Omit<AgentStatus, 'checking'>> {
  let result: ExecResult;
  try {
    result = await exec(call, CLAUDE_COMMAND, ['--version'], COMMAND_TIMEOUT_MS);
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
    auth = await exec(call, CLAUDE_COMMAND, ['auth', 'status', '--json'], COMMAND_TIMEOUT_MS);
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

async function probeClaudeCheckout(call: BridgeCall, directory: string, environment: AgentEnvironment, adapter: AcpAdapter): Promise<CheckoutOffer> {
  const [offer, skills, efforts] = await Promise.all([adapter.probe(environment, directory), claudeSkillsIn(call, directory), claudeCodeEfforts(environment, directory)]);
  return {
    ...offer,
    models: offer.models.map((model) => ({ ...model, ...(efforts.has(model.id) && { efforts: efforts.get(model.id) }) })),
    commands: offer.commands.map((command) => asSkillIfListed(command, skills.get(command.name))),
  };
}

async function claudeSkillsIn(call: BridgeCall, directory: string): Promise<Map<string, SkillSource>> {
  try {
    const { skills } = await call<{ skills: { name: string; source: SkillSource }[] }>('claude.skills', SKILLS_TIMEOUT_MS, { directory });
    return new Map(skills.map(({ name, source }) => [name, source]));
  } catch {
    return new Map();
  }
}

function asSkillIfListed(command: AgentCommand, source: SkillSource | undefined): AgentCommand {
  return source ? { ...command, kind: 'skill', source } : command;
}

/**
 * The text a Skill call loaded: Claude Code gives it the model apart from the
 * call's result, which says only that it launched, and keeps it in the
 * conversation's transcript, which the bridge reads. None when the
 * conversation's transcript is gone.
 */
async function readClaudeSkill(call: BridgeCall, conversationId: string, toolCallId: string): Promise<string | null> {
  try {
    const { text } = await call<{ text?: string }>('claude.skill', SKILL_TIMEOUT_MS, { id: conversationId, toolUseId: toolCallId });
    return text ?? null;
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}
