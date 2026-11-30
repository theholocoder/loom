// What OpenCode 2.4.2 says over ACP beside ACP itself, as AcpProfile hooks:
// its tools' names and output, its Code Mode scripts, its option ids, and
// how it reports and stops its Subagents.
import type { SubagentStatus, ToolStatus } from '../../shared/api';
import type { ScriptCall } from './adapter';
import type { AcpSubagents, AcpToolCall, PermissionOptionIds, SessionUpdate, SubagentInput, SubagentNews } from './acp-adapter';

/** A tool call as OpenCode reports it: its tool's name beside ACP's fields, on the call's start only. */
type OpenCodeToolCall = AcpToolCall & { name?: unknown };

export function openCodeToolName(call: AcpToolCall): string | undefined {
  return text((call as OpenCodeToolCall).name);
}

/** OpenCode puts the text a tool returned in `output`, beside its metadata. */
export function openCodeToolOutput(rawOutput: unknown): string | undefined {
  const output = (rawOutput as { output?: unknown }).output;
  return typeof output === 'string' ? output : undefined;
}

const SCRIPT_STATUSES: Record<string, ToolStatus> = { running: 'running', completed: 'completed', error: 'failed' };

/**
 * The tools a Code Mode script (OpenCode's `execute` tool) called, as its
 * ended call's `rawOutput.metadata.toolCalls` lists them; undefined without.
 */
export function openCodeScriptCalls({ rawOutput }: AcpToolCall): ScriptCall[] | undefined {
  const listed = (rawOutput as { metadata?: { toolCalls?: unknown } } | undefined)?.metadata?.toolCalls;
  if (!Array.isArray(listed)) return undefined;
  return listed.flatMap((entry): ScriptCall[] => {
    const { tool, status, input } = (entry ?? {}) as { tool?: unknown; status?: unknown; input?: unknown };
    const known = typeof status === 'string' ? SCRIPT_STATUSES[status] : undefined;
    if (typeof tool !== 'string' || !tool || !known) return [];
    return [{ name: tool, status: known, ...(input === undefined ? {} : { input: typeof input === 'string' ? input : (JSON.stringify(input, null, 2) ?? '') }) }];
  });
}

export const OPENCODE_CONFIG_OPTION_IDS = { model: 'model', effort: 'effort' };
export const OPENCODE_PERMISSION_OPTION_IDS: PermissionOptionIds = { allowOnce: 'once', allowAlways: 'always', rejectOnce: 'reject' };

const CHILD_UPDATES = 'opencode/child-session-updates';
const CHILD_UPDATE = 'opencode/session/child_update';
const CHILD_SESSION = 'opencode/child-session';
const CHILD_STATUSES: Record<string, SubagentStatus> = { created: 'running', running: 'running', completed: 'completed', failed: 'failed', interrupted: 'interrupted' };

/** `opencode/session/child_update`: a status, or one of the Subagent's own session updates. */
interface ChildUpdate {
  rootSessionId?: unknown;
  childSessionId?: unknown;
  parentSessionId?: unknown;
  depth?: unknown;
  title?: unknown;
  type?: unknown;
  status?: unknown;
  error?: unknown;
  update?: unknown;
  /** Its tokens, in ACP's `PromptResponse.usage` shape, should OpenCode ever report them. */
  usage?: unknown;
}

/**
 * OpenCode 2.4.2 runs Subagents in the background, through its `subagent`
 * tool, and reports them apart to a client that opts in.
 */
export const OPENCODE_SUBAGENTS: AcpSubagents = {
  optIn: { [CHILD_UPDATES]: true },
  news(method, params, sessionId): SubagentNews | undefined {
    if (method !== CHILD_UPDATE) return undefined;
    const update = (params ?? {}) as ChildUpdate;
    if (update.rootSessionId !== sessionId || !text(update.childSessionId)) return undefined;
    const parentId = text(update.parentSessionId);
    const about = {
      childId: update.childSessionId as string,
      ...(parentId && parentId !== sessionId ? { parentId } : {}),
      ...(count(update.depth) !== undefined ? { depth: count(update.depth) } : {}),
      ...(text(update.title) ? { title: update.title as string } : {}),
    };
    if (update.type === 'status') {
      const status = typeof update.status === 'string' ? CHILD_STATUSES[update.status] : undefined;
      return { ...about, type: 'status', ...(status ? { status } : {}), ...(errorOf(update.error) ? { error: errorOf(update.error) } : {}), usage: update.usage };
    }
    return { ...about, type: 'update', ...(update.type === 'update' && typeof update.update === 'object' && update.update !== null ? { update: update.update as SessionUpdate } : {}) };
  },
  startsSubagent: (name) => name === 'subagent',
  inputOf(input): SubagentInput | undefined {
    const { description, agent, model } = (input ?? {}) as { description?: unknown; agent?: unknown; model?: unknown };
    if (!text(description)) return undefined;
    const { providerID, modelID } = (typeof model === 'object' && model !== null ? model : {}) as { providerID?: unknown; modelID?: unknown };
    const picked = text(model) ?? (text(providerID) && text(modelID) ? `${providerID as string}/${modelID as string}` : undefined);
    return { description: description as string, ...(text(agent) ? { agent: agent as string } : {}), ...(picked ? { model: picked } : {}) };
  },
  startedId: ({ rawOutput }) => text((rawOutput as { metadata?: { sessionID?: unknown } } | undefined)?.metadata?.sessionID),
  // OpenCode prefixes a Subagent's tool calls' ids with its id (`<id>:`) and their titles with its title (`<title>: `).
  ownCall(call, childId, title) {
    const out = { ...call };
    if (typeof call.toolCallId === 'string' && call.toolCallId.startsWith(`${childId}:`)) out.toolCallId = call.toolCallId.slice(childId.length + 1);
    if (title && typeof call.title === 'string' && call.title.startsWith(`${title}: `)) out.title = call.title.slice(title.length + 2);
    return out;
  },
  ownMessage: (message, title) => (title && message.startsWith(`${title}: `) ? message.slice(title.length + 2) : message),
  // It asks for a Subagent under the session's own id, naming the Subagent in its tool call's `_meta`.
  permissionAsker: (call) => text((call?._meta as { [CHILD_SESSION]?: { id?: unknown } } | undefined)?.[CHILD_SESSION]?.id),
  // It names the Subagent asking a question by the prefix of the tool call it asks from (`<id>:`).
  questionAsker(toolCallId, known) {
    if (typeof toolCallId !== 'string') return undefined;
    const prefix = toolCallId.split(':')[0]!;
    return prefix !== toolCallId && known(prefix) ? prefix : undefined;
  },
  // Stopping one takes it up as a session of its own, then closes it, which interrupts it.
  stop: {
    can: (capabilities) => capabilities?.loadSession === true && !!capabilities.sessionCapabilities?.close,
    async stop(request, subagentId, workingCopy) {
      // Its history, replayed, is no news: updates for any session but the Session's own are left out.
      await request('session/load', { sessionId: subagentId, cwd: workingCopy, mcpServers: [] });
      await request('session/close', { sessionId: subagentId });
    },
  },
};

function errorOf(error: unknown): string | undefined {
  if (text(error)) return error as string;
  return text((error as { message?: unknown } | undefined)?.message);
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function count(value: unknown): number | undefined {
  return Number.isInteger(value) && (value as number) >= 0 ? (value as number) : undefined;
}
