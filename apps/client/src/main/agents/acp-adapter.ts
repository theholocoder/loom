import { withoutUndefined } from '../../shared/objects';
import { UserError } from '../../shared/errors';
import { attachmentReference, DEFAULT_APPROVALS, isImage, type AgentCommand, type AgentConfig, type AgentPick, type Answer, type CompactionStatus, type SubscriptionLimitReport, type ModelChoice, type PlanEntry, type PlanStatus, type QuestionField, type QuestionOption, type SubagentStatus, type TokenCounts, type ToolStatus } from '../../shared/api';
import { slashed, within } from '../../shared/paths';
import { localImagePath } from '../../shared/image-paths';
import { ForkRefused, ResumeRefused, type AgentAdapter, type ConversationFork, type ForksConversations, type AgentEnvironment, type AgentImage, type AgentUsageSource, type AgentEvent, type AgentPrompt, type PromptFile, type AgentResponse, type AgentSession, type ApprovalAction, type EnvVariable, type LoomTools, type OpenOptions, type ScriptCall, type Steered, type SubagentEvent, type SubagentReport, type ToolCall } from './adapter';
import { systemClock, type Clock, type TimerHandle } from '../clock';
import { isNotFound } from '../environments/exec';
import { tempDirOf } from '../environments/folders';
import type { CheckoutOffer } from './registry';
import { AcpConnection, AcpError } from './acp';
import type { AgentLogs } from './agent-logs';
import { agentCommandsOf } from './commands';

export interface AcpProfile {
  name: string;
  command: string;
  args: string[];
  env?: (options: SessionSettings) => Record<string, string>;
  launch?: (environment: AgentEnvironment) => { command: string; env: Record<string, string> };
  sessionParams?: (options: SessionSettings) => Record<string, unknown>;
  ownTools: ReadonlySet<string>;
  planTool?: string;
  toolName?: (call: AcpToolCall) => string | undefined;
  toolOutput?: (rawOutput: unknown) => string | undefined;
  scriptCalls?: (call: AcpToolCall) => ScriptCall[] | undefined;
  configOptionIds?: { model?: string; effort?: string };
  primaryAgents?: AcpPrimaryAgents;
  permissionMode?: string;
  permissionOptionIds?: PermissionOptionIds;
  subagents?: AcpSubagents;
  steering?: AcpSteering;
  forks?: AcpForks;
  clientCapabilities?: Record<string, unknown>;
  backgroundCommand?: (update: SessionUpdate) => BackgroundCommandNews | undefined;
  usage?: AgentUsageSource;
  limits?: (update: SessionUpdate) => SubscriptionLimitReport | undefined;
  limitResetOf?: (errorData: unknown) => number | undefined;
}

export type AcpForks = { at: 'end' } | { at: 'message'; params: (messageId: string) => Record<string, unknown> };

export interface AcpPrimaryAgents {
  optionId: string;
  none?: string;
  fixed?: true;
}

export interface BackgroundCommandNews {
  toolCallId: string;
  running: boolean;
}

export type SessionSettings = Pick<OpenOptions, 'approvals' | 'workingCopy' | 'tempDir' | 'attachmentsDir' | 'toolsOff' | 'primaryAgent' | 'loomTools'>;

export interface PermissionOptionIds {
  allowOnce: string;
  allowAlways: string;
  rejectOnce: string;
}

export interface SubagentInput {
  description: string;
  prompt?: string;
  agent?: string;
  model?: string;
}

export type SubagentNews = {
  childId: string;
  parentId?: string;
  depth?: number;
  title?: string;
} & (
  | { type: 'status'; status?: SubagentStatus; error?: string; usage?: unknown } & Partial<Omit<SubagentInput, 'description'>>
  | { type: 'update'; update?: SessionUpdate }
  | { type: 'launched'; toolCallId: string }
);

export interface AgentLink {
  request(method: string, params: unknown): Promise<unknown>;
  notify(method: string, params: unknown): Promise<void>;
}

export interface AcpSteering {
  steer: (agent: AgentLink, sessionId: string, prompt: PromptBlock[]) => Promise<Exclude<Steered, 'stopped'>>;
}

export type PromptBlock = Record<string, unknown>;

export interface AcpSubagents {
  capabilities: Record<string, unknown>;
  news: (method: string, params: unknown, sessionId: string, parentOf: (id: string) => string | undefined) => SubagentNews | undefined;
  startsSubagent?: (name: string) => boolean;
  inputOf?: (rawInput: unknown) => SubagentInput | undefined;
  startedId?: (call: AcpToolCall) => string | undefined;
  ownCall?: <C extends AcpToolCall>(call: C, childId: string, title: string | undefined) => C;
  ownMessage?: (message: string, title: string | undefined) => string;
  permissionAsker?: (call: (AcpToolCall & { _meta?: unknown }) | undefined) => string | undefined;
  questionAsker?: (toolCallId: unknown, known: (id: string) => boolean) => string | undefined;
  canStop?: (capabilities: AgentCapabilities | undefined) => boolean;
  stop?: (agent: AgentLink, subagentId: string, workingCopy: string) => Promise<void>;
}

const PROTOCOL_VERSION = 1;

export const BACKGROUND_RUN_QUIET_MS = 10_000;

const EXIT_GRACE_MS = 5_000;

const PROBE_COMMANDS_MS = 5_000;

export const LOOM_MCP_SERVER = 'loom';
export const CLAUDE_CODE_LOOM_TOOLS = `mcp__${LOOM_MCP_SERVER}`;

const mcpServerEnv = ({ env = [], instructions }: LoomTools): EnvVariable[] => [...env, ...(instructions ? [{ name: 'LOOM_MCP_INSTRUCTIONS', value: instructions }] : [])];

const LOOM_TOOL = new RegExp(`^(?:${CLAUDE_CODE_LOOM_TOOLS}__|${LOOM_MCP_SERVER}_)`);

export interface SessionUpdate {
  sessionUpdate: string;
}

export class AcpAdapter implements AgentAdapter {
  constructor(
    private readonly profile: AcpProfile,
    private readonly clientVersion: string,
    private readonly clock: Clock = systemClock,
    private readonly logs?: AgentLogs,
  ) {}

  get name(): string {
    return this.profile.name;
  }

  get canSteer(): boolean {
    return this.profile.steering !== undefined;
  }

  get primaryAgentFixed(): boolean {
    return this.profile.primaryAgents?.fixed === true;
  }

  get forks(): ForksConversations | undefined {
    return this.profile.forks && `at-${this.profile.forks.at}`;
  }

  get usage(): AgentUsageSource | undefined {
    return this.profile.usage;
  }

  async probe(environment: AgentEnvironment, directory: string): Promise<CheckoutOffer> {
    let config: AgentConfig | undefined;
    let commands: AgentCommand[] | undefined;
    let announced!: () => void;
    const listed = new Promise<void>((resolve) => (announced = resolve));
    const session = await this.open({
      environment,
      workingCopy: directory,
      tempDir: tempDirOf(environment.bridge?.() ?? {}),
      approvals: DEFAULT_APPROVALS,
      onEvent: (event) => {
        if (event.type === 'config') config = event.config;
        if (event.type !== 'commands') return;
        commands = event.commands;
        announced();
      },
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([listed, new Promise<void>((resolve) => (timer = setTimeout(resolve, PROBE_COMMANDS_MS)))]);
    } finally {
      clearTimeout(timer);
      await session.close();
    }
    const models = (config?.models ?? []).map((model) => (model.id === config?.model ? { ...model, efforts: config.efforts, default: true as const } : model));
    return { models, primaryAgents: config?.primaryAgents ?? [], commands: commands ?? [] };
  }

  async open({ environment, workingCopy, tempDir, attachmentsDir, approvals, toolsOff, primaryAgent, loomTools, resume, fork, onEvent }: OpenOptions): Promise<AgentSession> {
    const settings: SessionSettings = { approvals, workingCopy, tempDir, ...(attachmentsDir ? { attachmentsDir } : {}), ...(toolsOff ? { toolsOff } : {}), ...(primaryAgent ? { primaryAgent } : {}), ...(loomTools ? { loomTools } : {}) };
    const launch = this.profile.launch?.(environment);
    const env = { ...this.profile.env?.(settings), ...launch?.env };
    const command = launch?.command ?? this.profile.command;
    const channel = await environment.openChannel({ command, args: this.profile.args, cwd: workingCopy, ...(Object.keys(env).length ? { env } : {}) }).catch((error: unknown) => {
      if (isNotFound(error)) throw new UserError(`${this.profile.name} isn't installed in ${environment.label}, or isn't on your shell's PATH.`);
      throw error;
    });
    const log = this.logs?.open({ agent: this.profile.name, environment: environment.label, command, args: this.profile.args, workingCopy });
    let sessionId: string | undefined;
    let earlyCommands: { forSession: string; update: SessionUpdate } | undefined;
    let replaying = false;
    let abandoned = false;
    let options: ConfigOption[] = [];
    const ids = this.profile.configOptionIds ?? {};
    const { primaryAgents } = this.profile;
    let config: AgentConfig = configOf(options, ids, primaryAgents);
    const configured = (reported: unknown) => {
      if (!Array.isArray(reported)) return;
      options = reported as ConfigOption[];
      config = configOf(options, ids, primaryAgents);
      onEvent({ type: 'config', config });
    };
    const asked = new Map<string, { answer: (response: AgentResponse) => void; cancel: () => void }>();
    let asks = 0;
    const ask = <T,>(prefix: string, event: (requestId: string) => AgentEvent, respond: (response: AgentResponse) => T | undefined, cancelled: T) => {
      const requestId = `${prefix}-${++asks}`;
      return new Promise<T>((resolve) => {
        const settle = (result: T) => {
          asked.delete(requestId);
          resolve(result);
          quietLater();
        };
        asked.set(requestId, {
          answer: (response) => {
            const result = respond(response);
            if (result !== undefined) settle(result);
          },
          cancel: () => settle(cancelled),
        });
        onEvent(event(requestId));
      });
    };
    const profile = this.profile;
    const { subagents } = profile;
    const context: UpdateContext = { calls: new Map(), workingCopy, profile };
    let prompting = false;
    let background: { state: 'expected' | 'working'; quiet?: TimerHandle } | undefined;
    const running = new Set<string>();
    const clock = this.clock;
    const quietLater = () => {
      if (!background) return;
      if (background.quiet !== undefined) clock.clearTimeout(background.quiet);
      background.quiet = undefined;
      if (running.size > 0 || asked.size > 0) return;
      background.quiet = clock.setTimeout(() => endBackground(), BACKGROUND_RUN_QUIET_MS);
    };
    const startBackground = (state: 'expected' | 'working') => {
      if (prompting || (background && (background.state === 'working' || state === 'expected'))) return;
      background = { ...background, state };
      onEvent({ type: 'run-started', background: state });
      quietLater();
    };
    const mainAgentActs = () => {
      if (background) startBackground('working');
    };
    const endBackground = ({ settle = true } = {}) => {
      if (!background) return;
      if (background.quiet !== undefined) clock.clearTimeout(background.quiet);
      background = undefined;
      running.clear();
      if (settle) onEvent({ type: 'run-settled', background: true });
    };
    const children = new Map<string, Child>();
    const unlinked = new Map<string, Array<{ toolCallId: string; input: SubagentInput }>>();
    const reportChild = (child: Child, error?: string) => onEvent({ type: 'subagent-status', subagent: childReport(child, error) });
    const link = (child: Child, toolCallId?: string): boolean => {
      if (child.toolCallId !== undefined) return false;
      const calls = unlinked.get(child.parentId ?? '') ?? [];
      const at = toolCallId !== undefined ? calls.findIndex((c) => c.toolCallId === toolCallId) : calls.findIndex((c) => c.input.description === child.title);
      if (at < 0) {
        if (toolCallId === undefined) return false;
        child.toolCallId = toolCallId;
        return true;
      }
      const [call] = calls.splice(at, 1);
      Object.assign(child, { toolCallId: call!.toolCallId, ...call!.input });
      return true;
    };
    const noteCall = (event: AgentEvent, parent: string, update: SessionUpdate) => {
      if (event.type !== 'tool-started' && event.type !== 'tool-updated') return;
      if (parent === '') {
        if (event.status === 'running') running.add(event.toolCallId);
        else if (event.status !== undefined) running.delete(event.toolCallId);
      }
      const named = (parent === '' ? context : children.get(parent)?.context)?.calls.get(event.toolCallId)?.name;
      if (!subagents?.startsSubagent || named === undefined || !subagents.startsSubagent(named)) return;
      const input = subagents.inputOf?.((update as AcpToolCall).rawInput);
      if (input) {
        const calls = unlinked.get(parent) ?? [];
        const known = calls.find((c) => c.toolCallId === event.toolCallId);
        if (known) known.input = input;
        else if (![...children.values()].some((c) => c.toolCallId === event.toolCallId)) calls.push({ toolCallId: event.toolCallId, input });
        unlinked.set(parent, calls);
        const waiting = [...children.values()].find((c) => (c.parentId ?? '') === parent && c.toolCallId === undefined && c.title === input.description);
        if (waiting && link(waiting)) reportChild(waiting);
      }
      const started = event.subagentId === undefined ? undefined : children.get(event.subagentId);
      if (started && link(started, event.toolCallId)) reportChild(started);
    };
    const report = (update: SessionUpdate) => {
      const event = translate(update, context);
      if (!event) return;
      noteCall(event, '', update);
      onEvent(event);
    };
    const inParent = (child: Child, event: SubagentEvent) => {
      if (child.parentId === undefined) onEvent(event);
      else onEvent({ type: 'subagent-event', subagentId: child.parentId, event });
    };
    const launched = (child: Child, toolCallId: string) => {
      if (child.toolCallId !== undefined) return;
      if (child.parentId === undefined) mainAgentActs();
      child.toolCallId = toolCallId;
      child.drawnCardId = toolCallId;
      reportChild(child);
      inParent(child, { type: 'tool-started', toolCallId, title: child.title ?? 'Subagent', status: 'running', subagentId: child.id });
    };
    const childUpdated = (news: SubagentNews, own: NonNullable<AcpProfile['subagents']>) => {
      const id = news.childId;
      let child = children.get(id);
      if (!child) {
        if (news.type === 'launched') return;
        const depth = news.depth ?? (news.parentId === undefined ? 1 : (children.get(news.parentId)?.depth ?? 0) + 1);
        child = { id, depth, status: 'running', context: { calls: new Map(), workingCopy, profile }, ...(news.parentId ? { parentId: news.parentId } : {}), ...(news.title ? { title: news.title } : {}) };
        children.set(id, child);
        link(child);
        if (news.type !== 'status') reportChild(child);
      }
      if (news.type === 'launched') return launched(child, news.toolCallId);
      if (news.type === 'status') {
        const { status, agent, model, prompt } = news;
        const changed = (agent !== undefined && agent !== child.agent) || (model !== undefined && model !== child.model) || (prompt !== undefined && child.prompt === undefined);
        if (agent !== undefined) child.agent = agent;
        if (model !== undefined) child.model = model;
        child.prompt ??= prompt;
        if (!status) {
          if (changed) reportChild(child);
          return;
        }
        const ended = status !== 'running';
        if (ended && child.parentId === undefined && child.status === 'running') startBackground('expected');
        const wasRunning = child.status === 'running';
        child.status = status;
        const tokens = tokensOf(news.usage);
        if (tokens) onEvent({ type: 'subagent-usage', subagentId: id, tokens });
        reportChild(child, news.error);
        if (ended && wasRunning && child.drawnCardId !== undefined) inParent(child, { type: 'tool-updated', toolCallId: child.drawnCardId, status: status === 'failed' ? 'failed' : 'completed', subagentId: child.id });
        return;
      }
      if (!news.update) return;
      const update = own.ownCall ? own.ownCall(news.update as SessionUpdate & AcpToolCall, child.id, news.title) : (news.update as SessionUpdate & AcpToolCall);
      const event = translate(update, child.context);
      if (!event || !SUBAGENT_EVENTS.has(event.type)) return;
      noteCall(event, child.id, update);
      onEvent({ type: 'subagent-event', subagentId: id, event: event as SubagentEvent });
    };
    const askerOf = (forSession: unknown, named: string | undefined): string | undefined | null => {
      const asker = forSession === sessionId ? named : forSession;
      if (asker === undefined) return undefined;
      return typeof asker === 'string' && children.has(asker) ? asker : null;
    };
    const backgroundCommands = new Set<string>();
    const endedCommands = new Set<string>();
    const noteBackgroundCommand = (update: SessionUpdate | undefined) => {
      const command = update && profile.backgroundCommand?.(update);
      if (!command) return;
      if (!command.running) endedCommands.add(command.toolCallId);
      const running = command.running && !endedCommands.has(command.toolCallId);
      if (backgroundCommands.has(command.toolCallId) === running) return;
      if (running) backgroundCommands.add(command.toolCallId);
      else backgroundCommands.delete(command.toolCallId);
      onEvent({ type: 'background-commands', running: backgroundCommands.size });
    };
    const connection = new AcpConnection(channel, {
      onStderr: (chunk) => log?.stderr(chunk),
      onProcessEnd: (how) => log?.end(how),
      onNotification: (method, params) => {
        if (method === 'session/update' && !replaying && sessionId !== undefined) noteBackgroundCommand((params as { update?: SessionUpdate }).update);
        if (subagents && !replaying && sessionId !== undefined) {
          const news = subagents.news(method, params, sessionId, (id) => (children.has(id) ? (children.get(id)!.parentId ?? sessionId) : undefined));
          if (news) return childUpdated(news, subagents);
        }
        if (method !== 'session/update') return;
        const { sessionId: forSession, update } = params as { sessionId: string; update: SessionUpdate };
        if (update?.sessionUpdate === 'available_commands_update') {
          if (sessionId === undefined) return void (earlyCommands = { forSession, update });
          if (forSession === sessionId) report(update);
          return;
        }
        if (forSession !== sessionId || replaying) return;
        if (update.sessionUpdate === 'config_option_update') return configured((update as { configOptions?: unknown }).configOptions);
        const doing = subagents !== undefined && BACKGROUND_WORK.has(update.sessionUpdate);
        if (doing) startBackground('working');
        report(update);
        if (doing) quietLater();
      },
      onRequest: (method, params) => {
        if (method === 'session/request_permission') {
          const request = params as PermissionRequest;
          const asker = askerOf(request.sessionId, subagents?.permissionAsker?.(request.toolCall));
          if (asker === null) return Promise.resolve({ outcome: { outcome: 'cancelled' } });
          if (asker === undefined) mainAgentActs();
          const call = asker === undefined || !request.toolCall || !subagents?.ownCall ? request.toolCall : subagents.ownCall(request.toolCall, asker, children.get(asker)?.title);
          const action = approvalActionOf(call ?? {}, profile, request.options);
          return ask<PermissionResponse>(
            'permission',
            (requestId) => ({ type: 'approval-asked', requestId, action, ...(asker ? { subagentId: asker } : {}) }),
            (response) => (response.kind === 'approval' ? permissionResponse(request.options, response, profile.permissionOptionIds) : undefined),
            { outcome: { outcome: 'cancelled' } },
          );
        }
        if (method !== 'elicitation/create') return undefined;
        const request = params as ElicitationRequest;
        const asker = askerOf(request.sessionId, subagents?.questionAsker?.(request.toolCallId, (id) => children.has(id)));
        if (asker === null) return Promise.resolve({ action: 'cancel' });
        const fields = request.mode === 'form' ? fieldsOf(request.requestedSchema) : undefined;
        if (!fields) return Promise.resolve({ action: 'cancel' });
        if (asker === undefined) mainAgentActs();
        const title = asker ? children.get(asker)?.title : undefined;
        const message = typeof request.message === 'string' ? (subagents?.ownMessage ? subagents.ownMessage(request.message, title) : request.message) : '';
        return ask<ElicitationResponse>(
          'elicitation',
          (requestId) => ({ type: 'question-asked', requestId, message, fields, ...(asker ? { subagentId: asker } : {}) }),
          (response) => (response.kind === 'question' ? elicitationResponse(response) : undefined),
          { action: 'cancel' },
        );
      },
      onClose: (reason) => {
        asked.clear();
        endBackground({ settle: false });
        if (abandoned) return;
        onEvent({ type: 'closed', error: reason });
      },
    });
    let images = false;
    let stopSubagent: AcpSubagents['stop'];
    try {
      const initialized = await connection.request<{ agentCapabilities?: AgentCapabilities }>('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, elicitation: { form: {} }, session: { compaction: {} }, ...mergedCapabilities(profile.clientCapabilities, subagents?.capabilities) },
        clientInfo: { name: 'loom', version: this.clientVersion },
      });
      images = initialized?.agentCapabilities?.promptCapabilities?.image === true;
      if (subagents?.stop && (subagents.canStop?.(initialized?.agentCapabilities) ?? true)) stopSubagent = subagents.stop;
      const mcpServers = loomTools ? [{ name: LOOM_MCP_SERVER, command: loomTools.command, args: loomTools.args, env: mcpServerEnv(loomTools) }] : [];
      const extra = profile.sessionParams?.(settings) ?? {};
      let reported: unknown;
      if (fork !== undefined) {
        if (!initialized?.agentCapabilities?.sessionCapabilities?.fork) throw new ForkRefused(`${profile.name} can't fork a conversation`);
        const params = { ...mergedCapabilities(extra, forkPointParams(profile, fork)), sessionId: fork.conversation, cwd: workingCopy, mcpServers };
        ({ sessionId, configOptions: reported } = await connection.request<{ sessionId: string; configOptions?: unknown }>('session/fork', params).catch((error: unknown) => {
          throw error instanceof AcpError ? new ForkRefused(error.message, { cause: error }) : error;
        }));
      } else if (resume === undefined) {
        ({ sessionId, configOptions: reported } = await connection.request<{ sessionId: string; configOptions?: unknown }>('session/new', { cwd: workingCopy, mcpServers, ...extra }));
      } else {
        sessionId = resume;
        const params = { sessionId, cwd: workingCopy, mcpServers, ...extra };
        const capabilities = initialized?.agentCapabilities;
        const refusal = (error: unknown) => {
          if (error instanceof AcpError) return error;
          throw error;
        };
        const resumed = capabilities?.sessionCapabilities?.resume
          ? await connection.request<{ configOptions?: unknown }>('session/resume', params).catch(refusal)
          : new AcpError(0, `${this.profile.name} can't resume a conversation`);
        let taken = resumed;
        if (resumed instanceof AcpError && capabilities?.loadSession === true) {
          replaying = true;
          try {
            taken = await connection.request<{ configOptions?: unknown }>('session/load', params).catch(refusal);
          } finally {
            replaying = false;
          }
        }
        if (taken instanceof AcpError) throw new ResumeRefused(`${this.profile.name} could not resume this Session's conversation: ${taken.message.replace(/\.$/, '')}`);
        reported = taken?.configOptions;
      }
      configured(reported);
      const mode = this.profile.permissionMode;
      const modeOption = mode === undefined ? undefined : optionOf(options, MODE, undefined);
      if (mode !== undefined && modeOption?.currentValue !== mode) {
        if (!modeOption) throw new Error(`it offers no mode ${mode}`);
        const switched = await connection.request<{ configOptions?: unknown }>('session/set_config_option', { sessionId, configId: modeOption.id, value: mode });
        configured(switched?.configOptions);
      }
      if (earlyCommands?.forSession === sessionId) report(earlyCommands.update);
      earlyCommands = undefined;
      log?.note(`session ${sessionId}`);
    } catch (error) {
      abandoned = true;
      await channel.kill().catch(() => {});
      if (error instanceof ResumeRefused || error instanceof ForkRefused) throw error;
      const whereLogged = log ? `. Its log is at ${log.path}` : '';
      throw new Error(`${this.profile.name} could not start a session: ${(error as Error).message.replace(/\.$/, '')}${whereLogged}`, { cause: error });
    }
    const id = sessionId;
    const name = this.profile.name;
    const set = async (category: string | undefined, fallbackId: string | undefined, value: string, what: string) => {
      const option = optionOf(options, category, fallbackId);
      if (!option) throw new UserError(`${name} offers no ${what} to pick here.`);
      try {
        const { configOptions } = await connection.request<{ configOptions?: unknown }>('session/set_config_option', { sessionId: id, configId: option.id, value });
        configured(configOptions);
      } catch (error) {
        throw new Error(`${name} could not switch to ${what} ${value}: ${(error as Error).message}`, { cause: error });
      }
    };
    const steering = this.profile.steering;
    const agentLink: AgentLink = { request: (method, params) => connection.request(method, params), notify: (method, params) => connection.notify(method, params) };
    let cancels = 0;
    const prompt = (message: AgentPrompt) => {
      endBackground({ settle: false });
      prompting = true;
      running.clear();
      onEvent({ type: 'run-started' });
      const ended = () => {
        prompting = false;
        running.clear();
      };
      connection.request<{ stopReason: string; usage?: unknown }>('session/prompt', { sessionId: id, prompt: promptBlocks(message, images) }).then(
        (response) => {
          ended();
          const tokens = tokensOf(response?.usage);
          if (tokens) onEvent({ type: 'turn-usage', tokens });
          onEvent({ type: 'run-settled' });
        },
        (error: Error) => {
          ended();
          const limitResetsAt = error instanceof AcpError ? this.profile.limitResetOf?.(error.data) : undefined;
          onEvent({ type: 'run-failed', error: error.message, ...(limitResetsAt === undefined ? {} : { limitResetsAt }) });
        },
      );
    };
    return {
      id,
      configure: async ({ model, effort, primaryAgent: picked }: AgentPick) => {
        if (primaryAgents && !primaryAgents.fixed && picked !== undefined && picked !== config.primaryAgent) await set(undefined, primaryAgents.optionId, picked, 'the primary agent');
        if (model !== undefined && model !== config.model) await set(MODEL, ids.model, model, 'the model');
        if (effort !== undefined && effort !== config.effort) await set(EFFORT, ids.effort, effort, 'Effort');
      },
      prompt,
      answer: (requestId, response) => asked.get(requestId)?.answer(response),
      cancel: () => {
        cancels += 1;
        for (const request of [...asked.values()]) request.cancel();
        void connection.notify('session/cancel', { sessionId: id }).catch(() => {});
        endBackground();
      },
      ...(steering
        ? {
            steer: async (message: AgentPrompt): Promise<Steered> => {
              const before = cancels;
              let steered: Steered;
              try {
                steered = await steering.steer(agentLink, id, promptBlocks(message, images));
              } catch (error) {
                if (cancels !== before) return 'stopped';
                throw new Error(`${name} could not take the message mid-run: ${(error as Error).message}`, { cause: error });
              }
              return cancels === before ? steered : 'stopped';
            },
          }
        : {}),
      ...(stopSubagent
        ? {
            stopSubagent: async (subagentId: string) => {
              const child = children.get(subagentId);
              if (child?.status !== 'running') throw new UserError('That Subagent is not running.');
              try {
                await stopSubagent(agentLink, subagentId, workingCopy);
              } catch (error) {
                throw new Error(`${name} could not stop the Subagent: ${(error as Error).message}`, { cause: error });
              }
            },
          }
        : {}),
      close: async () => {
        await connection.end().catch(() => {});
        let grace: ReturnType<typeof setTimeout> | undefined;
        const kill = new Promise<void>((resolve) => (grace = setTimeout(resolve, EXIT_GRACE_MS)));
        if ((await Promise.race([connection.exited.then(() => 'exited'), kill])) !== 'exited') await channel.kill().catch(() => {});
        clearTimeout(grace);
      },
    };
  }
}

function mergedCapabilities(...parts: Array<Record<string, unknown> | undefined>): Record<string, unknown> {
  const merged = Object.assign({}, ...parts) as Record<string, unknown>;
  const metas = parts.flatMap((part) => (part?._meta ? [part._meta as Record<string, unknown>] : []));
  return metas.length ? { ...merged, _meta: Object.assign({}, ...metas) as Record<string, unknown> } : merged;
}

function forkPointParams({ name, forks }: AcpProfile, { throughMessage }: ConversationFork): Record<string, unknown> | undefined {
  if (throughMessage === undefined) return undefined;
  if (forks?.at !== 'message') throw new ForkRefused(`${name} can't fork a conversation at a message`);
  return forks.params(throughMessage);
}

function promptBlocks({ context, text, files }: AgentPrompt, images: boolean): PromptBlock[] {
  const fileBlock = ({ path, name, mimeType, size, data }: PromptFile) => {
    const uri = fileUri(path);
    if (images && isImage(mimeType) && data) return { type: 'image', mimeType, data: Buffer.from(data).toString('base64'), uri };
    return { type: 'resource_link', name, uri, mimeType, size };
  };
  const placed = new Set<string>();
  const referenced: Array<{ end: number; file: PromptFile }> = [];
  const unreferenced: PromptFile[] = [];
  for (const file of files) {
    const reference = attachmentReference(file.name);
    const at = placed.has(file.name) ? -1 : text.indexOf(reference);
    if (at < 0) unreferenced.push(file);
    else {
      placed.add(file.name);
      referenced.push({ end: at + reference.length, file });
    }
  }
  referenced.sort((a, b) => a.end - b.end);
  const blocks: PromptBlock[] = context === undefined ? [] : [{ type: 'text', text: context }];
  let from = 0;
  for (const { end, file } of referenced) {
    if (end > from) blocks.push({ type: 'text', text: text.slice(from, end) });
    blocks.push(fileBlock(file));
    from = end;
  }
  const tail = text.slice(from);
  const blankAfterReferences = referenced.length > 0 && !tail.trim();
  if (tail && !blankAfterReferences) blocks.push({ type: 'text', text: tail });
  return [...blocks, ...unreferenced.map(fileBlock)];
}

function fileUri(path: string): string {
  const slashed = path.replaceAll('\\', '/');
  return `file://${slashed.startsWith('/') ? '' : '/'}${encodeURI(slashed).replaceAll('?', '%3F').replaceAll('#', '%23')}`;
}

interface UpdateContext {
  calls: Map<string, { name?: string; kind?: string }>;
  workingCopy: string;
  profile: AcpProfile;
}

interface Child extends Partial<SubagentInput> {
  id: string;
  parentId?: string;
  depth: number;
  title?: string;
  status: SubagentStatus;
  toolCallId?: string;
  drawnCardId?: string;
  context: UpdateContext;
}

const BACKGROUND_WORK = new Set(['agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update', 'plan', 'compaction_update', 'compaction_summary_chunk']);

const SUBAGENT_EVENTS = new Set<AgentEvent['type']>(['text-delta', 'thinking-delta', 'plan', 'tool-started', 'tool-updated']);

function childReport({ id, parentId, depth, status, title, toolCallId, description, prompt, agent, model }: Child, error?: string): SubagentReport {
  return withoutUndefined({ subagentId: id, parentId, depth, status, description: description ?? title, prompt, toolCallId, agent, model, error: status === 'failed' ? error : undefined });
}

const IMAGE_FILE = /\.(?:png|jpe?g|gif|webp|svg)$/i;

function imageIn(content: unknown): AgentImage | undefined {
  const { type, mimeType, data, uri } = (content ?? {}) as { type?: unknown; mimeType?: unknown; data?: unknown; uri?: unknown };
  const anImage = typeof mimeType === 'string' && /^image\/[\w.+-]+$/i.test(mimeType);
  if (type === 'image' && anImage && typeof data === 'string' && data) return { mimeType: mimeType.toLowerCase(), data };
  if (type !== 'resource_link' || typeof uri !== 'string' || !(anImage || (mimeType === undefined && IMAGE_FILE.test(uri)))) return undefined;
  const path = localImagePath(uri);
  return path ? { path } : undefined;
}

function translate(update: SessionUpdate, { calls, workingCopy, profile }: UpdateContext): AgentEvent | undefined {
  const { planTool, subagents } = profile;
  switch (update.sessionUpdate) {
    case 'available_commands_update': {
      const listed = (update as { availableCommands?: unknown }).availableCommands;
      if (!Array.isArray(listed)) return undefined;
      return { type: 'commands', commands: agentCommandsOf('command', listed) };
    }
    case 'usage_update': {
      const { used, size, cost } = update as { used?: unknown; size?: unknown; cost?: { amount?: unknown; currency?: unknown } };
      if (!isCount(used) || !isCount(size) || size === 0) return undefined;
      const amount = cost?.amount;
      const reported = typeof amount === 'number' && Number.isFinite(amount) && amount >= 0 && (cost?.currency ?? 'USD') === 'USD' ? amount : undefined;
      const limits = profile.limits?.(update);
      return { type: 'usage', used, size, ...(reported === undefined ? {} : { cost: reported }), ...(limits ? { limits } : {}) };
    }
    case 'agent_message_chunk':
    case 'agent_thought_chunk': {
      const image = update.sessionUpdate === 'agent_message_chunk' ? imageIn((update as ContentChunk).content) : undefined;
      if (image) return { type: 'image', image };
      const text = (update as ContentChunk).content?.type === 'text' ? (update as ContentChunk).content?.text : undefined;
      if (!text) return undefined;
      if (update.sessionUpdate === 'agent_thought_chunk') return { type: 'thinking-delta', text };
      const { messageId } = update as ContentChunk;
      return { type: 'text-delta', text, ...(typeof messageId === 'string' && messageId ? { messageId } : {}) };
    }
    case 'compaction_update': {
      const { compactionId, status, summary, error } = update as { compactionId?: unknown; status?: unknown; summary?: unknown; error?: unknown };
      const known = typeof status === 'string' ? COMPACTION_STATUSES[status] : undefined;
      if (typeof compactionId !== 'string' || !compactionId || !known) return undefined;
      const text = Array.isArray(summary) ? summary.map(contentBlockText).join('').trim() : '';
      return { type: 'compaction', compactionId, status: known, ...(text ? { summary: text } : {}), ...(typeof error === 'string' && error ? { error } : {}) };
    }
    case 'compaction_summary_chunk': {
      const { compactionId } = update as { compactionId?: unknown };
      const text = contentBlockText((update as ContentChunk).content);
      return typeof compactionId === 'string' && compactionId && text ? { type: 'compaction-summary', compactionId, text } : undefined;
    }
    case 'plan': {
      const { entries } = update as { entries?: unknown };
      return Array.isArray(entries) ? { type: 'plan', entries: planOf(entries) } : undefined;
    }
    case 'tool_call':
    case 'tool_call_update': {
      const call = update as AcpToolCall;
      if (typeof call.toolCallId !== 'string') return undefined;
      const known = calls.get(call.toolCallId) ?? {};
      const name = known.name ?? profile.toolName?.(call);
      const reportedKind = typeof call.kind === 'string' ? call.kind : undefined;
      const kind = reportedKind ?? known.kind;
      calls.set(call.toolCallId, { ...(name ? { name } : {}), ...(kind ? { kind } : {}) });
      if (planTool !== undefined && name === planTool) {
        const todos = (call.rawInput as { todos?: unknown } | undefined)?.todos;
        return Array.isArray(todos) ? { type: 'plan', entries: planOf(todos) } : undefined;
      }
      const command = kind === 'execute' ? (call.rawInput as { command?: unknown } | undefined)?.command : undefined;
      const fields = {
        toolCallId: call.toolCallId,
        toolKind: reportedKind,
        name: update.sessionUpdate === 'tool_call' ? name : undefined,
        command: typeof command === 'string' && command ? command : undefined,
        subject: subjectOf(call, workingCopy),
        status: STATUSES[call.status as string],
        input: call.rawInput === undefined ? undefined : stringOf(call.rawInput),
        output: outputOf(call, profile),
        diffs: diffsOf(call, workingCopy),
        scriptCalls: profile.scriptCalls?.(call),
        subagentId: name !== undefined && subagents?.startsSubagent?.(name) ? subagents.startedId?.(call) : undefined,
      };
      const title = typeof call.title === 'string' && call.title.trim() ? call.title : undefined;
      const defined = withoutUndefined(fields);
      if (update.sessionUpdate === 'tool_call') return { type: 'tool-started', title: title ?? 'Tool call', ...defined };
      return { type: 'tool-updated', ...(title ? { title } : {}), ...defined };
    }
  }
  return undefined;
}

export interface AgentCapabilities {
  loadSession?: unknown;
  promptCapabilities?: { image?: unknown };
  sessionCapabilities?: { resume?: unknown; close?: unknown; fork?: unknown };
}

interface ConfigOption {
  id?: unknown;
  category?: unknown;
  type?: unknown;
  currentValue?: unknown;
  options?: unknown;
}

const MODEL = 'model';
const EFFORT = 'thought_level';
const MODE = 'mode';

function optionOf(options: ConfigOption[], category: string | undefined, fallbackId: string | undefined): (ConfigOption & { id: string }) | undefined {
  const selects = options.filter((o): o is ConfigOption & { id: string } => typeof o?.id === 'string' && o.type === 'select');
  return (category === undefined ? undefined : selects.find((o) => o.category === category)) ?? (fallbackId === undefined ? undefined : selects.find((o) => o.id === fallbackId));
}

interface Choice {
  value: string;
  name?: string;
  description?: string;
}

function choicesOf(option: ConfigOption | undefined): Choice[] {
  const flat = (list: unknown): Choice[] =>
    Array.isArray(list)
      ? list.flatMap((o: { value?: unknown; name?: unknown; description?: unknown; options?: unknown }) =>
          typeof o?.value === 'string' ? [{ value: o.value, ...(typeof o.name === 'string' ? { name: o.name } : {}), ...(typeof o.description === 'string' && o.description ? { description: o.description } : {}) }] : flat(o?.options),
        )
      : [];
  return flat(option?.options);
}

function configOf(options: ConfigOption[], ids: NonNullable<AcpProfile['configOptionIds']>, primaryAgents: AcpPrimaryAgents | undefined): AgentConfig {
  const model = optionOf(options, MODEL, ids.model);
  const effort = optionOf(options, EFFORT, ids.effort);
  const models: ModelChoice[] = choicesOf(model).map(({ value, name }) => {
    const provider = value.split('/', 1)[0]!;
    const shown = name?.startsWith(`${provider}/`) ? name.slice(provider.length + 1) : name;
    return { id: value, name: shown || value };
  });
  const efforts = choicesOf(effort).map((c) => c.value);
  return {
    ...(typeof model?.currentValue === 'string' && model.currentValue ? { model: model.currentValue } : {}),
    models,
    ...(typeof effort?.currentValue === 'string' && efforts.length ? { effort: effort.currentValue } : {}),
    efforts,
    ...(primaryAgents ? primaryAgentsOf(options, primaryAgents) : {}),
  };
}

function primaryAgentsOf(options: ConfigOption[], { optionId, none }: AcpPrimaryAgents): Pick<AgentConfig, 'primaryAgent' | 'primaryAgents'> {
  const option = optionOf(options, undefined, optionId);
  const offered = choicesOf(option).filter(({ value }) => value !== none);
  if (offered.length === 0) return {};
  const current = option?.currentValue;
  return {
    ...(typeof current === 'string' && current && current !== none ? { primaryAgent: current } : {}),
    primaryAgents: offered.map(({ value, name, description }) => ({ id: value, name: name || value, ...(description ? { description } : {}) })),
  };
}

function tokensOf(usage: unknown): TokenCounts | undefined {
  if (typeof usage !== 'object' || usage === null) return undefined;
  const u = usage as Record<string, unknown>;
  if (!isCount(u.inputTokens) || !isCount(u.outputTokens)) return undefined;
  const count = (value: unknown) => (isCount(value) ? value : 0);
  return { input: u.inputTokens, output: u.outputTokens, reasoning: count(u.thoughtTokens), cacheRead: count(u.cachedReadTokens), cacheWrite: count(u.cachedWriteTokens) };
}

function isCount(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0;
}

interface ContentChunk {
  messageId?: unknown;
  content?: { type: string; text?: string };
}

export interface AcpToolCall {
  toolCallId?: unknown;
  locations?: unknown;
  title?: unknown;
  kind?: unknown;
  status?: unknown;
  content?: unknown;
  rawInput?: unknown;
  rawOutput?: unknown;
  _meta?: unknown;
}

const COMPACTION_STATUSES: Record<string, CompactionStatus> = { in_progress: 'running', completed: 'completed', failed: 'failed', cancelled: 'cancelled' };

function contentBlockText(block: unknown): string {
  const { type, text } = (block ?? {}) as { type?: unknown; text?: unknown };
  return type === 'text' && typeof text === 'string' ? text : '';
}

const STATUSES: Record<string, ToolStatus> = { pending: 'running', in_progress: 'running', completed: 'completed', failed: 'failed' };

function outputOf({ content, rawOutput, _meta }: AcpToolCall, profile: AcpProfile): string | undefined {
  const terminal = (_meta as { terminal_output?: { data?: unknown } } | undefined)?.terminal_output?.data;
  if (typeof terminal === 'string') return terminal;
  if (Array.isArray(content) && content.length > 0) {
    const blocks = content.filter((block) => !isDiff(block) && !isReference(block));
    if (blocks.length) return blocks.map(contentText).join('\n');
    if (!content.every(isReference)) return undefined;
  }
  if (rawOutput === undefined || rawOutput === null) return undefined;
  return profile.toolOutput?.(rawOutput) ?? stringOf(rawOutput);
}

function contentText(block: unknown): string {
  const { type, content } = (block ?? {}) as { type?: unknown; content?: { type?: unknown; text?: unknown } };
  if (type === 'content') return content?.type === 'text' && typeof content.text === 'string' ? content.text : `[${String(content?.type ?? 'content')}]`;
  return `[${String(type ?? 'content')}]`;
}

const PLAN_STATUSES = new Set<string>(['pending', 'in_progress', 'completed', 'cancelled']);

function planOf(entries: unknown[]): PlanEntry[] {
  return entries.flatMap((entry) => {
    const { content, status } = (entry ?? {}) as { content?: unknown; status?: unknown };
    if (typeof content !== 'string' || !content.trim()) return [];
    return [{ content, status: typeof status === 'string' && PLAN_STATUSES.has(status) ? (status as PlanStatus) : 'pending' }];
  });
}

function subjectOf({ rawInput, locations }: AcpToolCall, workingCopy: string): string | undefined {
  const input = (rawInput ?? {}) as { pattern?: unknown; query?: unknown; url?: unknown };
  const sought = [input.pattern, input.query, input.url].find((value): value is string => typeof value === 'string' && value !== '');
  if (sought) return sought;
  const paths = Array.isArray(locations) ? locations.flatMap((l: { path?: unknown }) => (typeof l?.path === 'string' ? [inWorkingCopy(l.path, workingCopy)] : [])) : [];
  const named = paths.filter((path) => path !== '' && path !== workingCopy);
  return named.length ? named.join(', ') : undefined;
}

interface AcpDiff {
  type: 'diff';
  path: string;
  oldText?: string | null;
  newText: string;
}

const REFERENCE_BLOCKS = new Set(['terminal', 'session']);

function isReference(block: unknown): boolean {
  return REFERENCE_BLOCKS.has((block as { type?: unknown } | undefined)?.type as string);
}

function isDiff(block: unknown): block is AcpDiff {
  const { type, path, oldText, newText } = (block ?? {}) as Record<string, unknown>;
  return type === 'diff' && typeof path === 'string' && typeof newText === 'string' && (oldText === undefined || oldText === null || typeof oldText === 'string');
}

function diffsOf({ content }: AcpToolCall, workingCopy: string): ToolCall['diffs'] {
  if (!Array.isArray(content)) return undefined;
  const diffs = content.filter(isDiff).map(({ path, oldText, newText }) => ({ path: inWorkingCopy(path, workingCopy), ...(typeof oldText === 'string' ? { oldText } : {}), newText }));
  return diffs.length ? diffs : undefined;
}

function inWorkingCopy(path: string, workingCopy: string): string {
  const root = slashed(workingCopy);
  const file = slashed(path);
  return within(file, root) && file.length > root.length ? file.slice(root.length + 1) : path;
}

function stringOf(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? '';
}

interface PermissionRequest {
  sessionId?: unknown;
  toolCall?: AcpToolCall & { _meta?: unknown };
  options?: unknown;
}

function approvalActionOf(call: NonNullable<PermissionRequest['toolCall']>, { ownTools, toolName }: AcpProfile, options: unknown): ApprovalAction {
  const input = (call.rawInput ?? {}) as { command?: unknown; cwd?: unknown; workdir?: unknown };
  const name = toolName?.(call);
  const tool = name ?? (typeof call.kind === 'string' ? call.kind : 'tool');
  const command = typeof input.command === 'string' ? input.command : undefined;
  const cwd = typeof input.workdir === 'string' ? input.workdir : typeof input.cwd === 'string' ? input.cwd : undefined;
  const paths = Array.isArray(call.locations) ? call.locations.flatMap((l: { path?: unknown }) => (typeof l?.path === 'string' ? [l.path] : [])) : [];
  return withoutUndefined({
    toolCallId: typeof call.toolCallId === 'string' ? call.toolCallId : undefined,
    tool,
    toolKind: typeof call.kind === 'string' ? call.kind : undefined,
    title: typeof call.title === 'string' && call.title.trim() ? call.title : (command ?? tool),
    command,
    cwd: command === undefined ? undefined : cwd,
    paths: command === undefined ? paths : [],
    extension: name !== undefined && !ownTools.has(name.toLowerCase()),
    loomTool: name !== undefined && LOOM_TOOL.test(name) ? true : undefined,
    always: permissionOption(options, 'allow_always') ? true : undefined,
  });
}

function permissionOption(options: unknown, kind: string): { optionId: string } | undefined {
  return Array.isArray(options) ? options.find((o: { kind?: unknown; optionId?: unknown }) => o?.kind === kind && typeof o.optionId === 'string') : undefined;
}

type PermissionResponse = { outcome: { outcome: 'selected'; optionId: string } } | { outcome: { outcome: 'cancelled' } };

function permissionResponse(options: unknown, { approved, always }: { approved: boolean; always?: boolean }, ids: PermissionOptionIds | undefined): PermissionResponse {
  const [kind, fallback] = !approved ? (['reject_once', 'rejectOnce'] as const) : always ? (['allow_always', 'allowAlways'] as const) : (['allow_once', 'allowOnce'] as const);
  const optionId = permissionOption(options, kind)?.optionId ?? ids?.[fallback];
  return optionId === undefined ? { outcome: { outcome: 'cancelled' } } : { outcome: { outcome: 'selected', optionId } };
}

interface ElicitationRequest {
  sessionId?: unknown;
  toolCallId?: unknown;
  mode?: unknown;
  message?: unknown;
  requestedSchema?: { properties?: Record<string, PropertySchema>; required?: unknown };
}

interface PropertySchema {
  type?: unknown;
  title?: unknown;
  description?: unknown;
  default?: unknown;
  minLength?: unknown;
  maxLength?: unknown;
  pattern?: unknown;
  format?: unknown;
  minimum?: unknown;
  maximum?: unknown;
  minItems?: unknown;
  maxItems?: unknown;
  enum?: unknown;
  enumNames?: unknown;
  oneOf?: unknown;
  anyOf?: unknown;
  items?: { enum?: unknown; anyOf?: unknown };
}

type ElicitationResponse = { action: 'accept'; content: Answer } | { action: 'decline' } | { action: 'cancel' };

function elicitationResponse(response: Extract<AgentResponse, { kind: 'question' }>): ElicitationResponse {
  return response.answer ? { action: 'accept', content: response.answer } : { action: 'decline' };
}

const FORMATS = new Set(['email', 'uri', 'date', 'date-time']);

function fieldsOf(schema: ElicitationRequest['requestedSchema']): QuestionField[] | undefined {
  const required = new Set(Array.isArray(schema?.required) ? schema.required : []);
  const fields: QuestionField[] = [];
  for (const [key, property] of Object.entries(schema?.properties ?? {})) {
    const field = fieldOf(key, property ?? {}, required.has(key));
    if (!field) return undefined;
    fields.push(field);
  }
  return fields;
}

function fieldOf(key: string, p: PropertySchema, required: boolean): QuestionField | undefined {
  const base = withoutUndefined({ key, title: text(p.title), description: text(p.description), required });
  switch (p.type) {
    case 'string': {
      const options = optionsOf(p.oneOf, p.enum, p.enumNames);
      if (options) return withoutUndefined({ ...base, type: 'select' as const, options, default: text(p.default) });
      const format = typeof p.format === 'string' && FORMATS.has(p.format) ? (p.format as 'email') : undefined;
      return withoutUndefined({ ...base, type: 'text' as const, default: text(p.default), minLength: count(p.minLength), maxLength: count(p.maxLength), pattern: text(p.pattern), format });
    }
    case 'array': {
      const options = optionsOf(p.items?.anyOf, p.items?.enum);
      if (!options) return undefined;
      const values = Array.isArray(p.default) ? p.default.filter((v): v is string => typeof v === 'string') : undefined;
      return withoutUndefined({ ...base, type: 'multiselect' as const, options, default: values, minItems: count(p.minItems), maxItems: count(p.maxItems) });
    }
    case 'number':
    case 'integer':
      return withoutUndefined({ ...base, type: 'number' as const, integer: p.type === 'integer', default: num(p.default), minimum: num(p.minimum), maximum: num(p.maximum) });
    case 'boolean':
      return withoutUndefined({ ...base, type: 'boolean' as const, default: typeof p.default === 'boolean' ? p.default : undefined });
  }
  return undefined;
}

function optionsOf(titled: unknown, values?: unknown, names?: unknown): QuestionOption[] | undefined {
  if (Array.isArray(titled)) {
    const options = titled
      .filter((o): o is { const: string; title?: unknown; description?: unknown } => typeof (o as { const?: unknown })?.const === 'string')
      .map((o) => withoutUndefined({ value: o.const, label: text(o.title) ?? o.const, description: text(o.description) }));
    return options.length ? options : undefined;
  }
  if (Array.isArray(values)) {
    const labels = Array.isArray(names) ? names : [];
    const options = values.filter((v): v is string => typeof v === 'string').map((value, i) => ({ value, label: text(labels[i]) ?? value }));
    return options.length ? options : undefined;
  }
  return undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function count(value: unknown): number | undefined {
  return Number.isInteger(value) && (value as number) >= 0 ? (value as number) : undefined;
}
