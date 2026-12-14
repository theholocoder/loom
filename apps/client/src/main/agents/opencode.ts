// Detecting the user's installed OpenCode in an Environment, through its
// bridge: installed (on the PATH), version (`opencode --version`) and signed
// in (a private `opencode serve --stdio` lists a connected integration). It
// never runs `opencode auth list` or `opencode models`, which start the
// user's shared background service.
import { UserError } from '../../shared/errors';
import { DEFAULT_EFFORT, OPENCODE_NAME, type AgentStatus, type SubagentType } from '../../shared/api';
import { exec, isDatabaseUnlockable, isNotFound, type BridgeCall, type ExecResult } from '../environments/exec';
import type { AgentAdapter, AgentEnvironment } from './adapter';
import type { AcpProfile } from './acp-adapter';
import { OPENCODE_CONFIG_OPTION_IDS, OPENCODE_PERMISSION_OPTION_IDS, OPENCODE_SUBAGENTS, openCodeScriptCalls, openCodeToolName, openCodeToolOutput } from './opencode-acp';
import { agentCommandsOf } from './commands';
import type { Agent, CheckoutOffer } from './registry';
import { NO_TOOLS, OPENCODE_TOOLS, openCodePermission } from './opencode-permission';
import { openCodeUsage } from './opencode-usage';
import { isOlder, parseVersion } from './version';

/**
 * Sessions run on `opencode acp`, one process each, with Loom's approval
 * rules in OPENCODE_CONFIG_CONTENT, which OpenCode merges over the user's
 * own config. It carries the rules and nothing else.
 */
export const OPENCODE_ACP: AcpProfile = {
  name: OPENCODE_NAME,
  command: 'opencode',
  args: ['acp'],
  env: ({ approvals, workingCopy, tempDir, attachmentsDir, toolsOff }) => ({
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission: toolsOff ? NO_TOOLS : openCodePermission({ policy: approvals, workingCopy, tempDir, attachmentsDir }) }),
  }),
  ownTools: new Set(OPENCODE_TOOLS),
  // OpenCode keeps its to-do list with a tool, and tells ACP nothing else of it.
  planTool: 'todowrite',
  toolName: openCodeToolName,
  toolOutput: openCodeToolOutput,
  scriptCalls: openCodeScriptCalls,
  configOptionIds: OPENCODE_CONFIG_OPTION_IDS,
  primaryAgents: { optionId: 'mode' },
  permissionOptionIds: OPENCODE_PERMISSION_OPTION_IDS,
  subagents: OPENCODE_SUBAGENTS,
  // OpenCode 2.4.2 keeps every session's usage, Subagents' and the user's own included, and lists it.
  usage: openCodeUsage,
};
export function openCodeAgent(adapter: AgentAdapter): Agent {
  return { name: adapter.name, command: OPENCODE_ACP.command, adapter, detect: detectOpenCode, probeCheckout: probeOpenCodeCheckout, listSubagentTypes: listOpenCodeSubagentTypes };
}

/** The oldest OpenCode Loom drives. V1 OpenCode (`opencode-ai` 1.x) is refused. */
export const OPENCODE_MIN_VERSION = '2.1.4';
const OPENCODE = { name: OPENCODE_NAME, minVersion: OPENCODE_MIN_VERSION };

const VERSION_TIMEOUT_MS = 10_000;
// The bridge gives the probe 15 s; this leaves it room to answer.
const PROBE_REQUEST_TIMEOUT_MS = 20_000;

const DATABASE_UNLOCKABLE = `${OPENCODE_NAME} can't lock its database here: SQLite's WAL mode, which it always uses, doesn't work on WSL 1 or on a Windows drive under /mnt. Use ${OPENCODE_NAME} from the Windows Environment instead, or convert this distro to WSL 2, then Reload.`;

interface Integration {
  connections?: unknown[];
}

export async function detectOpenCode(call: BridgeCall): Promise<Omit<AgentStatus, 'checking'>> {
  let result: ExecResult;
  try {
    result = await exec(call, 'opencode', ['--version'], VERSION_TIMEOUT_MS);
  } catch (error) {
    if (isNotFound(error)) return { ...OPENCODE, state: 'missing' };
    return { ...OPENCODE, state: 'error', error: `opencode --version failed: ${(error as Error).message}` };
  }
  const found = { ...OPENCODE, path: result.path };
  if (result.exitCode !== 0) {
    return { ...found, state: 'error', error: `opencode --version exited with code ${result.exitCode}: ${(result.stderr || result.stdout).trim()}` };
  }
  const version = parseVersion(result.stdout);
  if (!version) return { ...found, state: 'error', error: `opencode --version printed no version: ${result.stdout.trim()}` };
  const status = { ...found, version: version.join('.') };
  if (isOlder(version, OPENCODE_MIN_VERSION)) return { ...status, state: 'unsupported' };

  let integrations: Integration[];
  try {
    ({ integrations } = await call<{ integrations: Integration[] }>('opencode.probe', PROBE_REQUEST_TIMEOUT_MS, { command: OPENCODE_ACP.command }));
  } catch (error) {
    if (isDatabaseUnlockable(error)) return { ...status, state: 'unsupported', error: DATABASE_UNLOCKABLE };
    return { ...status, state: 'error', error: `could not ask OpenCode whether it is signed in: ${(error as Error).message}` };
  }
  const signedIn = Array.isArray(integrations) && integrations.some((i) => Array.isArray(i.connections) && i.connections.length > 0);
  return { ...status, state: signedIn ? 'ready' : 'signed-out' };
}

/** A model as OpenCode's `GET /api/model` lists it; only what Loom reads. */
interface ApiModel {
  id?: unknown;
  providerID?: unknown;
  name?: unknown;
  enabled?: unknown;
  variants?: Array<{ id?: unknown }>;
}

/**
 * What OpenCode offers in the checkout `directory`, from a private
 * `opencode serve --stdio`: its models as `provider/model`, with their Effort
 * levels as its ACP bridge offers them (their variants, then `default`),
 * leaving out the models the user turned off, its default one marked when it
 * says which; then its commands and skills,
 * none if it didn't list them, each skill with where it comes from as the
 * bridge tells.
 */
export async function probeOpenCodeCheckout(call: BridgeCall, directory: string, environment: AgentEnvironment): Promise<CheckoutOffer> {
  await refuseUnsupported(environment);
  const { models, defaultModel, commands, skills, primaryAgents = [] } = await call<{ models?: ApiModel[]; defaultModel?: { providerID?: unknown; id?: unknown }; commands?: unknown; skills?: unknown; primaryAgents?: Array<{ id: string; name?: string; description?: string }> }>('opencode.probe', PROBE_REQUEST_TIMEOUT_MS, { command: OPENCODE_ACP.command, directory });
  if (!Array.isArray(models)) throw new Error('OpenCode listed no models');
  const defaultId = typeof defaultModel?.providerID === 'string' && typeof defaultModel.id === 'string' ? `${defaultModel.providerID}/${defaultModel.id}` : undefined;
  return {
    models: models.flatMap((model) => {
      if (typeof model?.providerID !== 'string' || typeof model.id !== 'string' || model.enabled === false) return [];
      const variants = (Array.isArray(model.variants) ? model.variants : []).flatMap((v) => (typeof v?.id === 'string' ? [v.id] : []));
      const id = `${model.providerID}/${model.id}`;
      return [{ id, name: typeof model.name === 'string' && model.name ? model.name : id, efforts: variants.length ? [...new Set([...variants, DEFAULT_EFFORT])] : [], ...(id === defaultId && { default: true as const }) }];
    }),
    primaryAgents: primaryAgents.map(({ id, name, description }) => ({ id, name: name || id, ...(description ? { description } : {}) })),
    commands: [...agentCommandsOf('command', commands), ...agentCommandsOf('skill', skills)],
  };
}

async function refuseUnsupported(environment: AgentEnvironment): Promise<void> {
  const status = await environment.detectedAgent?.(OPENCODE_NAME);
  if (status?.state === 'unsupported') throw new UserError(status.error ?? `${OPENCODE_NAME} ${status.version} is too old. Install ${OPENCODE_NAME} ${OPENCODE_MIN_VERSION} or later, then Reload.`);
}

async function listOpenCodeSubagentTypes(call: BridgeCall, directory: string, environment: AgentEnvironment): Promise<SubagentType[]> {
  await refuseUnsupported(environment);
  const { subagents } = await call<{ subagents: Array<{ id: string; description?: string }> }>('opencode.subagents', PROBE_REQUEST_TIMEOUT_MS, { command: OPENCODE_ACP.command, directory });
  return subagents.map(({ id, description }) => ({ name: id, mention: `@${id}`, ...(description ? { description } : {}) }));
}
