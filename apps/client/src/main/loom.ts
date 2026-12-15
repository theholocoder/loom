import { UserError } from '../shared/errors';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import type { AgentRecovery, AgentStatus, Checkout, CleanupNotice, Commands, LeadAction, DatabaseStatus, EnvironmentStatus, Feedback, LeftoverWorktree, LoomApi, OpenSessionRequest, Project, RemovedProject, Session, Settings as SettingsValues, SubscriptionLimitReport, SubscriptionLimits, TopicParams, Topics, UsageStatus } from '../shared/api';
import { awaitsWorktree, modelNameIn } from '../shared/api';
import { slashed, within } from '../shared/paths';
import type { AgentAdapter } from './agents/adapter';
import { AcpAdapter } from './agents/acp-adapter';
import { OPENCODE_ACP, openCodeAgent } from './agents/opencode';
import { CLAUDE_AGENT_ACP, GITHUB_RELEASES, WrapperInstaller, type ReleaseSource, type WrapperRelease } from './agents/claude-agent-acp';
import { claudeCodeAcp, claudeCodeAgent } from './agents/claude-code';
import { About } from './about';
import { Agents, type Agent } from './agents/registry';
import type { Clock } from './clock';
import { distroOf, NATIVE_ENVIRONMENT_ID, wslEnvironmentId } from '../shared/environment-ids';
import { windowsPath } from '../shared/environment-paths';
import { bridgeBinaryPath } from './environments/bridge-path';
import { attachmentsDirOf, tempDirOf } from './environments/folders';
import { BridgeNotInstalled, Environment, type SpawnBridge } from './environments/environment';
import type { LeadCall } from './environments/bridge-connection';
import { Projects } from './projects/projects';
import { Attachments } from './sessions/attachments';
import { Babysit } from './sessions/babysit';
import { searchConversations } from './sessions/conversation-search';
import { Highlights } from './sessions/highlights';
import { Notifications, type DesktopNotification } from './notifications';
import { openIn, type Opener } from './sessions/open-in';
import { Panels } from './sessions/panels';
import { SessionForge } from './sessions/session-forge';
import { Servers } from './sessions/servers';
import { Sessions, type SessionEnvironment } from './sessions/sessions';
import { SETTING_UP } from './sessions/session-setup';
import { Terminals } from './sessions/terminals';
import { checkWorktreeRootFolder, expandRoot } from './sessions/working-copies';
import { Settings } from './settings';
import { DATABASE_FILE, DatabaseDamagedError, openDatabase, type LoomDatabase } from './storage/database';
import { listSnapshots, restoreLatestSnapshot } from './storage/snapshots';
import type { SqliteDriver } from './storage/sqlite';
import { Topic } from './topic';
import { Updates, type Updater } from './updates';
import { dashboard, pricedModels } from './usage/usage';
import { LimitsPoll } from './usage/limits-poll';
import { UsageSync } from './usage/usage-sync';
import { isWebLink } from '../shared/links';
import { ownLocale } from '../shared/dates';

export interface LoomOptions {
  userDataDir: string;
  appVersion: string;
  bridgePath: string;
  clock: Clock;
  pingIntervalMs?: number;
  maxUntrackedCounted?: number;
  spawnBridge?: SpawnBridge;
  chooseFolder?: (defaultPath?: string) => Promise<string | null>;
  /** The image picker, given the folder it opens in; main has none without it. */
  chooseImage?: (defaultPath?: string) => Promise<string | null>;
  openExternal: (url: string) => Promise<void>;
  openCodeStandIns?: AgentAdapter[];
  claudeWrapper?: { release: WrapperRelease; source: ReleaseSource };
  otherAgents?: Agent[];
  notify?: (notification: DesktopNotification) => void;
  windowFocused?: () => boolean;
  systemLocale?: string;
  updater?: Updater;
  sqliteDriver?: SqliteDriver;
  sendFeedback?: (feedback: Feedback) => void;
  readUsage?: boolean;
}

export interface Loom {
  api: LoomApi;
  close(): Promise<void>;
}

export async function createLoom(options: LoomOptions): Promise<Loom> {
  const database = new Topic<DatabaseStatus>({ state: 'ok' });
  const open = () => openDatabase(options.userDataDir, { now: () => options.clock.now(), driver: options.sqliteDriver });
  const updates = new Updates(options.updater, options.clock);
  let started: Loom | undefined;
  try {
    started = await startLoom(options, await open(), database, updates);
    updates.start();
    return started;
  } catch (error) {
    if (!(error instanceof DatabaseDamagedError)) throw error;
    database.set(damaged(options.userDataDir, error));
  }
  updates.start();

  let restoring: Promise<void> | undefined;
  const restore = async () => {
    restoreLatestSnapshot(join(options.userDataDir, DATABASE_FILE), options.userDataDir, options.clock.now());
    try {
      started = await startLoom(options, await open(), database, updates);
    } catch (error) {
      if (error instanceof DatabaseDamagedError) database.set(damaged(options.userDataDir, error));
      throw error;
    }
    database.set({ state: 'ok' });
  };
  const notStarted = () => new Error('the database is damaged; restore a snapshot first');
  return {
    api: {
      invoke: async (command, ...params) => {
        if (started) return started.api.invoke(command, ...params);
        if (command === 'update.status') return updates.status.value as never;
        if (command === 'update.restart') return updates.restart() as never;
        if (command === 'feedback.send') return sendFeedback(options, params[0] as Feedback) as never;
        if (command !== 'database.restoreLatestSnapshot') throw notStarted();
        restoring ??= restore().finally(() => (restoring = undefined));
        return restoring as never;
      },
      subscribe: (topic, listener, ...params) => {
        if (started) return started.api.subscribe(topic, listener, ...params);
        if (topic === 'update') return updates.status.subscribe(listener as never);
        if (topic !== 'database') throw notStarted();
        return database.subscribe(listener as never);
      },
    },
    close: async () => {
      updates.stop();
      await restoring?.catch(() => {});
      await started?.close();
    },
  };
}

const MAX_FEEDBACK = 10_000;

async function sendFeedback(options: LoomOptions, { kind, message, email }: Feedback): Promise<void> {
  if (!options.sendFeedback) throw new Error('this build of Loom sends no feedback');
  const text = message.trim();
  if (!text) throw new UserError('the feedback is empty');
  if (text.length > MAX_FEEDBACK) throw new UserError(`the feedback is longer than ${MAX_FEEDBACK} characters`);
  options.sendFeedback({ kind: kind === 'idea' ? 'idea' : 'bug', message: text, email: email?.trim() || undefined });
}

function damaged(userDataDir: string, error: DatabaseDamagedError): DatabaseStatus {
  return { state: 'damaged', path: error.path, problem: error.problem, snapshots: listSnapshots(userDataDir).reverse() };
}

async function startLoom(options: LoomOptions, db: LoomDatabase, database: Topic<DatabaseStatus>, updates: Updates): Promise<Loom> {
  const spawnBridge: SpawnBridge = options.spawnBridge ?? ((command, args, env) => spawn(command, args, { stdio: 'pipe', env: { ...process.env, ...env } }));

  const claudeWrapper = new WrapperInstaller({ ...(options.claudeWrapper ?? { release: CLAUDE_AGENT_ACP, source: GITHUB_RELEASES }), userDataDir: options.userDataDir });
  const agents = new Agents([
    ...(options.openCodeStandIns?.length ? options.openCodeStandIns : [new AcpAdapter(OPENCODE_ACP, options.appVersion, options.clock)]).map(openCodeAgent),
    claudeCodeAgent(claudeWrapper, new AcpAdapter(claudeCodeAcp((bridge) => claudeWrapper.path(bridge)), options.appVersion, options.clock)),
    ...(options.otherAgents ?? []),
  ]);
  const environments = new Topic<EnvironmentStatus[]>([]);
  let babysit: Babysit | undefined;
  let limitsPoll: LimitsPoll | undefined;
  const environmentsById = new Map<string, Environment>();
  const environmentById = (id: string | undefined) => (id === undefined ? undefined : environmentsById.get(id));
  const usageReads = new Map<string, Promise<void>>();
  const background = new Set<Promise<unknown>>();
  const inBackground = (work: Promise<unknown>) => {
    const settled = work.catch(() => {}).finally(() => background.delete(settled));
    background.add(settled);
  };
  const publishEnvironments = () => environments.set([...environmentsById.values()].map((e) => e.status));
  const watchEnvironment = () => {
    let wasConnected = false;
    let lastState: EnvironmentStatus['state'] | undefined;
    return (status: EnvironmentStatus) => {
      publishEnvironments();
      const isConnected = status.state === 'connected';
      if (isConnected && !wasConnected) {
        inBackground(projectService.checkForges(status.id).catch(() => {}).then(() => babysit?.pollAll()));
        inBackground(sessionService.lookUpBranches(status.id));
        refreshLeftovers();
        inBackground(sessionService.archiveLeftWaiting());
        const reading = usageSync.sync(status.id);
        usageReads.set(status.id, reading);
        void reading.catch(() => {}).then(() => limitsPoll?.poll());
        if (status.id === NATIVE_ENVIRONMENT_ID) void listDistros();
      }
      wasConnected = isConnected;
      if (status.state === 'disconnected' && (lastState === 'connected' || lastState === 'unresponsive')) sessionService.environmentRestarted(status.id);
      lastState = status.state;
    };
  };
  const agentPathIn = (environmentId: string) => (agent: string) => settingsService.value.agentPaths[environmentId]?.[agent];
  const agentOn = (agent: string) => !settingsService.value.agentsOff.includes(agent);
  const answerLeadCall = (call: LeadCall) => sessionService.answerLeadCall(call);
  const native = new Environment({
    id: NATIVE_ENVIRONMENT_ID,
    label: 'Native',
    agentPath: agentPathIn(NATIVE_ENVIRONMENT_ID),
    launch: async () => ({ command: options.bridgePath, args: [] }),
    appVersion: options.appVersion,
    clock: options.clock,
    pingIntervalMs: options.pingIntervalMs,
    agents: agents.all(),
    spawnBridge,
    answerLeadCall,
    onChange: watchEnvironment(),
  });
  environmentsById.set(NATIVE_ENVIRONMENT_ID, native);

  const linuxBridgePath = bridgeBinaryPath(dirname(options.bridgePath), 'linux', 'x64');
  const wslEnvironment = (distro: string): Environment => {
    const id = wslEnvironmentId(distro);
    const known = environmentsById.get(id);
    if (known) return known;
    const distroBridge = async (method: 'wsl.bridge' | 'wsl.install') => {
      await native.ready();
      return native.request<{ wsl: string; path: string; current: boolean }>(method, WSL_DISTRO_TIMEOUT_MS, { distro, version: options.appVersion, binary: linuxBridgePath });
    };
    const environment = new Environment({
      id,
      label: distro,
      distro,
      waitsForUse: true,
      agentPath: agentPathIn(id),
      launch: async () => {
        const { wsl, path, current } = await distroBridge('wsl.bridge');
        if (!current) throw new BridgeNotInstalled(`loom-bridge ${options.appVersion} is not installed in ${distro}`);
        return { command: wsl, args: ['-d', distro, '--exec', path], env: wslEnv() };
      },
      install: async () => {
        await distroBridge('wsl.install');
      },
      appVersion: options.appVersion,
      clock: options.clock,
      pingIntervalMs: options.pingIntervalMs,
      agents: agents.all(),
      spawnBridge,
      answerLeadCall,
      onChange: watchEnvironment(),
    });
    environmentsById.set(id, environment);
    publishEnvironments();
    return environment;
  };
  const listDistros = async () => {
    const distros = await native
      .ready()
      .then(() => native.request<{ distros: Array<{ name: string }> }>('wsl.list', WSL_LIST_TIMEOUT_MS))
      .then(({ distros }) => distros, () => []);
    for (const { name } of distros) wslEnvironment(name);
  };
  publishEnvironments();

  const projects = new Topic<Project[]>([]);
  const removedProjects = new Topic<RemovedProject[]>([]);
  const projectService = await Projects.load({
    db,
    clock: options.clock,
    environment: (id) => {
      const environment = environmentById(id);
      return environment && { label: environment.status.label, connected: () => environment.status.state === 'connected', request: environment.request };
    },
    onChange: (list) => projects.set(list),
    onRemovedChange: (list) => removedProjects.set(list),
    agents,
    defaultAgent: () => {
      const { defaultAgent } = settingsService.value;
      return defaultAgent !== undefined && agentOn(defaultAgent) ? defaultAgent : undefined;
    },
  });
  projects.set(projectService.list());
  removedProjects.set(projectService.listRemoved());
  for (const { checkout } of projectService.list()) {
    const distro = distroOf(checkout.environmentId);
    if (distro) wslEnvironment(distro);
  }

  const about = await About.load(db, options.appVersion);
  let highlights: Highlights | undefined;
  const panels = await Panels.load(db, { layout: () => settingsService.value.layout, ended: (id) => terminals.ended(id) });
  const settingsService = await Settings.load(
    db,
    (value) => {
      settings.set(value);
      highlights?.settingsChanged();
      panels.settingsChanged();
    },
    {
      checkWorktreeRootFolder: (root) => (native.status.state === 'connected' ? checkWorktreeRootFolder(forSessions(native), root) : Promise.resolve()),
      agents,
    },
  );
  const settings = new Topic<SettingsValues>(settingsService.value);
  const requireLeads = () => {
    if (!settingsService.value.leads) throw new UserError('Leads are turned off in Settings.');
  };
  const firstReady = (statuses: AgentStatus[]) => agents.all().find(({ name }) => agentOn(name) && statuses.some((status) => status.name === name && status.state === 'ready'))?.name;
  let adoptingDefaultAgent: Promise<void> | undefined;
  const adoptFirstReady = () => {
    const first = firstReady(environments.value.flatMap((environment) => environment.agents ?? []));
    if (first) adoptingDefaultAgent = settingsService.adoptDefaultAgent(first);
  };
  const unwatchFirstReady = environments.subscribe(adoptFirstReady);

  const sessionEnvironments = new Map<Environment, SessionEnvironment>();
  const forSessions = (environment: Environment): SessionEnvironment => {
    const known = sessionEnvironments.get(environment);
    if (known) return known;
    const made: SessionEnvironment = {
      ...environment.forAgents,
      request: environment.request,
      home: () => environment.status.bridge?.home || undefined,
      ready: async () => {
        await environment.ready();
        if (agents.all().some(({ adapter }) => adapter.usage && !usageSync.covers(adapter.name, environment.status.id))) await usageReads.get(environment.status.id);
      },
      restart: () => environment.restart(),
      reloadAgents: () => environment.reload(),
      tempDir: () => tempDirOf(environment.status.bridge ?? {}),
      attachmentsDir: () => attachmentsDirOf(environment.status.bridge ?? {}),
      local: environment === native,
      bridgeExecutable: () => environment.status.bridge?.executable || undefined,
      bridgeAddress: () => environment.status.bridge?.address || undefined,
    };
    sessionEnvironments.set(environment, made);
    return made;
  };
  const sessionEnvironmentById = (id: string | undefined) => {
    const environment = environmentById(id);
    return environment && forSessions(environment);
  };
  const knownEnvironment = (id: string | undefined) => {
    const environment = environmentById(id);
    if (!environment) throw new Error(`unknown Environment "${id}"`);
    return environment;
  };
  const startIfIdle = async (id = NATIVE_ENVIRONMENT_ID) => {
    const environment = environmentById(id);
    if (environment?.status.state === 'idle') await environment.ready();
  };
  const knownProject = (id: number) => {
    const project = projectService.list().find((p) => p.id === id);
    if (!project) throw new Error(`unknown Project ${id}`);
    return project;
  };
  const readyCheckout = async (projectId: number) => {
    const project = knownProject(projectId);
    const environment = knownEnvironment(project.checkout.environmentId);
    await environment.ready();
    return { environment, path: project.checkout.path };
  };
  const newSessionAgent = async (projectId: number) => {
    const project = knownProject(projectId);
    if (project.defaultAgent !== undefined && agentOn(project.defaultAgent)) return project.defaultAgent;
    const environment = knownEnvironment(project.checkout.environmentId);
    const agent = firstReady(await environment.settledAgents());
    if (!agent) throw new UserError(`No agent is ready in ${environment.status.label}.`);
    return agent;
  };
  const listModels = async (projectId: number, agent?: string) => {
    const { environment, path } = await readyCheckout(projectId);
    return environment.listModels(agent ?? (await newSessionAgent(projectId)), path);
  };
  const listPrimaryAgents = async (projectId: number, agent?: string) => {
    const { environment, path } = await readyCheckout(projectId);
    return environment.listPrimaryAgents(agent ?? (await newSessionAgent(projectId)), path);
  };
  const listCommands = async (projectId: number, agent?: string, fresh?: boolean) => {
    const { environment, path } = await readyCheckout(projectId);
    return environment.listCommands(agent ?? (await newSessionAgent(projectId)), path, fresh);
  };
  const listSubagentTypes = async (projectId: number, agent?: string, fresh?: boolean) => {
    const { environment, path } = await readyCheckout(projectId);
    return environment.listSubagentTypes(agent ?? (await newSessionAgent(projectId)), path, fresh);
  };
  const listSessionSubagentTypes = async (id: number, fresh?: boolean) => {
    const { agent, projectId, path } = sessionService.agentPlace(id);
    const { environment } = await readyCheckout(projectId);
    return environment.listSubagentTypes(agent, path, fresh);
  };
  const readSessionSkill = async (id: number, toolCallId: string) => {
    const { agent, projectId, conversationId } = sessionService.agentPlace(id);
    const { environment } = await readyCheckout(projectId);
    return environment.readSkill(agent, conversationId, toolCallId);
  };
  const sessions = new Topic<Session[]>([]);
  const leftoverWorktrees = new Topic<LeftoverWorktree[]>([]);
  const cleanupNotice = new Topic<CleanupNotice | null>(null);
  const leadAction = new Topic<LeadAction | null>(null);
  const agentRecovered = new Topic<AgentRecovery | null>(null);
  const findLeftovers = async () => {
    const found = await sessionService.leftoverWorktrees();
    leftoverWorktrees.set(found);
    return found;
  };
  const refreshLeftovers = () => inBackground(findLeftovers().catch((error: unknown) => console.error('could not look for leftover worktrees:', error)));
  const openSession = new Topic<OpenSessionRequest | null>(null);
  let showing: number | null = null;
  const sessionOf = (id: number) => sessionService.list().find((s) => s.id === id);
  const projectName = (id: number) => projectService.list().find((p) => p.id === id)?.name ?? `Project ${id}`;
  const notifications = new Notifications({
    settings: () => settingsService.value.notifications,
    session: sessionOf,
    projectName,
    inView: (id) => showing === id && (options.windowFocused?.() ?? false),
    show: (notification) => options.notify?.(notification),
    open: (sessionId) => openSession.set({ sessionId, click: (openSession.value?.click ?? 0) + 1 }),
  });
  const environmentIdOf = (projectId: number) => projectService.list().find((p) => p.id === projectId)?.checkout.environmentId;
  const environmentForSession = (session: Session) => sessionEnvironmentById(environmentIdOf(session.projectId));
  const sessionEnvironment = (session: Session) => environmentById(environmentIdOf(session.projectId));
  const terminals = new Terminals({
    session: sessionOf,
    environment: (session) => {
      const environment = sessionEnvironment(session);
      return environment && { label: environment.status.label, os: () => environment.status.bridge?.os, ready: () => environment.ready(), openChannel: (params) => environment.openChannel(params) };
    },
    onChange: (sessionId) => panels.terminalsChanged(sessionId),
  });
  const sessionForge = new SessionForge({
    session: sessionOf,
    project: (id) => projectService.list().find((p) => p.id === id),
    environment: environmentForSession,
    linkIssue: (id, issue) => sessionService.linkIssue({ id, issue }),
  });
  const usage = new Topic<UsageStatus>({ counting: false, revision: 0 });
  const subscriptionLimits = new Topic<SubscriptionLimits[]>([]);
  const reportLimits = (agent: string, environmentId: string, limits: SubscriptionLimitReport) =>
    subscriptionLimits.set([...subscriptionLimits.value.filter((l) => l.agent !== agent || l.environmentId !== environmentId), { agent, environmentId, ...limits }]);
  const connectedCall = (id: string) => {
    const environment = environmentById(id);
    return environment?.status.state === 'connected' ? environment.request : undefined;
  };
  const usageAgents = agents.all().flatMap(({ name, adapter }) => (adapter.usage ? [{ name, usage: adapter.usage }] : []));
  const usageSync = await UsageSync.load({
    db,
    clock: options.clock,
    agents: options.readUsage === false ? [] : usageAgents,
    environment: connectedCall,
    readable: async ({ name, usage }, id) => {
      if (!usage.needsSupportedAgent) return true;
      const state = (await environmentById(id)?.detectedAgent(name))?.state;
      return state !== 'unsupported' && state !== 'missing';
    },
    installed: (name, id) => environmentById(id)?.forAgents.agentStatus?.(name)?.state !== 'missing',
    loomFolder: (environmentId, directory) => {
      const environment = environmentById(environmentId);
      if (!environment) return false;
      const path = slashed(directory);
      if (path.endsWith('/loom-highlights')) return true;
      try {
        const root = slashed(expandRoot(forSessions(environment), settingsService.value.worktreeRoot));
        return within(path, root) && path.length > root.length;
      } catch {
        return false;
      }
    },
    session: (id) => sessionService.usageFiling(id),
    onSessionUsage: (id, tokens, cost) => sessionService.addUsage(id, tokens, cost),
    onSubagentUsage: (id, subagentId, tokens) => sessionService.addSubagentUsage(id, subagentId, tokens),
    onStatus: (status) => usage.set(status),
  });
  usage.set(usageSync.status());
  const sessionService = await Sessions.load({
    db,
    clock: options.clock,
    agents,
    project: (id) => projectService.list().find((p) => p.id === id),
    projects: () => projectService.list(),
    newSessionAgent,
    adoptDefaultAgent: (projectId, agent) => projectService.adoptDefaultAgent(projectId, agent),
    environment: sessionEnvironmentById,
    worktreeRoot: () => settingsService.value.worktreeRoot,
    onChange: (list) => {
      sessions.set(list);
      babysit?.sessionsChanged(list);
      terminals.sessionsChanged(list);
      highlights?.sessionsChanged(list);
    },
    onTurnEnded: (id, through) => highlights?.turnEnded(id, through),
    linkNamedIssue: (id, issue) => sessionForge.linkNamedIssue(id, issue),
    onNews: (id, reason) => notifications.news(id, reason),
    usage: { covers: (agent, environmentId) => usageSync.covers(agent, environmentId), changed: (agent, environmentId) => void usageSync.sync(environmentId, agent) },
    onLimits: reportLimits,
    onCleanup: (notice) => cleanupNotice.set(notice),
    openHighlights: (id) => highlights?.open(id) ?? [],
    onLeadAction: (action) => leadAction.set(action),
    onAgentRecovered: (recovery) => agentRecovered.set(recovery),
    maxUntrackedCounted: options.maxUntrackedCounted,
    projectTrust: { get: (id) => projectService.trusted(id), set: (id, trusted) => projectService.setTrusted(id, trusted) },
    approvals: () => settingsService.value.approvals,
    leadInstructions: () => settingsService.value.leadInstructions,
    leadRunningLimit: () => settingsService.value.leadRunningLimit,
    agentOn,
    namedIssue: (projectId, issue) => projectService.namedIssue(projectId, issue),
    stuckAfterMs: () => settingsService.value.stuckAfterMinutes * 60_000,
    autoPromptDefault: () => settingsService.value.autoPromptDefault,
    deleteMergedBranches: () => settingsService.value.deleteMergedBranches,
    autoArchive: () => settingsService.value.autoArchive,
    approvalModeDefault: () => settingsService.value.approvalModeDefault,
    attachments: new Attachments(options.userDataDir),
    offered: async (projectId, agent) => {
      const environment = environmentById(environmentIdOf(projectId));
      if (!environment) throw new Error(`unknown Environment for Project ${projectId}`);
      if (environment.status.state !== 'connected') throw new UserError(`${environment.status.label} is not connected`);
      return { models: await listModels(projectId, agent), primaryAgents: await listPrimaryAgents(projectId, agent) };
    },
  });
  sessions.set(sessionService.list());
  limitsPoll = new LimitsPoll({
    clock: options.clock,
    agents: usageAgents,
    watched: () =>
      sessionService.list().flatMap((session) => {
        const environmentId = session.status === 'archived' ? undefined : environmentIdOf(session.projectId);
        return environmentId ? [{ agent: session.agent, environmentId }] : [];
      }),
    environment: connectedCall,
    subscribed: (agent, environmentId) => usageSync.subscribed(agent, environmentId),
    onLimits: reportLimits,
  });
  limitsPoll.start();
  highlights = await Highlights.load({
    db,
    clock: options.clock,
    agents,
    settings: () => {
      const { highlights } = settingsService.value;
      return highlights.agent !== undefined && !agentOn(highlights.agent) ? { ...highlights, on: false } : highlights;
    },
    session: sessionOf,
    sessions: () => sessionService.list(),
    environment: environmentForSession,
    transcript: (id) => sessionService.transcriptItems(id),
    projectName,
    onCounts: (id, counts) => sessionService.setHighlightCounts(id, counts),
    usage: {
      covers: (session, agent) => {
        const environmentId = environmentIdOf(session.projectId);
        return environmentId !== undefined && usageSync.covers(agent, environmentId);
      },
      register: (session, agent, conversationId) => usageSync.registerHighlights(agent, environmentIdOf(session.projectId)!, conversationId, session.id),
      changed: (session, agent) => void usageSync.sync(environmentIdOf(session.projectId)!, agent),
    },
  });
  const highlighter = highlights;

  babysit = await Babysit.load({
    db,
    clock: options.clock,
    sessions: sessionService,
    project: (id) => projectService.list().find((p) => p.id === id),
    call: (id) => environmentById(id)?.request,
  });
  const babysitter = babysit;

  const servers = new Servers({
    clock: options.clock,
    sessions: () => sessionService.list(),
    environmentId: (session) => environmentIdOf(session.projectId),
    call: (id) => {
      const environment = environmentById(id);
      return environment?.status.state === 'connected' ? environment.request : undefined;
    },
    focused: () => options.windowFocused?.() ?? false,
    worktreeGoesOnClose: (id) => sessionService.worktreeGoesOnClose(id),
  });

  void native.start();
  for (const { checkout } of projectService.list()) environmentById(checkout.environmentId)?.ready().catch(() => {});

  const folderToChooseIn = async (environmentId: string | undefined) => {
    const environment = environmentById(environmentId);
    const distro = environment?.status.distro;
    if (!environment || !distro) return undefined;
    await environment.ready().catch(() => {});
    return windowsPath(distro, environment.status.bridge?.home || '/');
  };

  /** A Project's root, as the dialogs of the machine Loom runs on reach it. */
  const rootToChooseIn = async ({ environmentId, path }: Checkout) => {
    const distro = environmentById(environmentId)?.status.distro;
    return distro ? windowsPath(distro, path) : path;
  };

  const openInSession = (id: number, opener: Opener, file?: string) => {
    const session = sessionOf(id);
    if (!session) throw new Error(`unknown Session ${id}`);
    if (awaitsWorktree(session)) throw new UserError(SETTING_UP);
    const environment = knownEnvironment(environmentIdOf(session.projectId));
    const { editorCommand, terminalCommand } = settingsService.value;
    const { distro } = environment.status;
    const opening = forSessions(environment);
    return openIn(distro ? { ...opening, wsl: { distro, windows: forSessions(native) } } : opening, {
      opener,
      command: opener === 'editor' ? editorCommand : terminalCommand,
      workingCopy: session.workingCopy.path,
      file,
    });
  };

  const topics: { [T in Exclude<keyof Topics, keyof TopicParams>]: Topic<Topics[T]> } = { environments, projects, removedProjects, settings, sessions, database, openSession, update: updates.status, about: about.topic, usage, subscriptionLimits, leftoverWorktrees, cleanupNotice, leadAction, agentRecovered };
  const paramTopics: { [T in keyof TopicParams]: (params: TopicParams[T], listener: (value: Topics[T]) => void) => () => void } = {
    transcript: ({ sessionId }, listener) => sessionService.subscribeTranscript(sessionId, listener),
    panels: ({ sessionId }, listener) => panels.subscribe(sessionId, listener),
    highlights: ({ sessionId }, listener) => highlighter.subscribe(sessionId, listener),
    reviewThreads: ({ sessionId }, listener) => babysitter.subscribeThreads(sessionId, listener),
    terminals: ({ sessionId }, listener) => terminals.subscribeList(sessionId, listener),
    terminalOutput: ({ id }, listener) => terminals.subscribeOutput(id, listener),
    servers: ({ sessionId }, listener) => servers.subscribe(sessionId, listener),
    subagents: ({ sessionId }, listener) => sessionService.subscribeSubagents(sessionId, listener),
    subagentTranscript: ({ sessionId, subagentId }, listener) => sessionService.subscribeSubagentTranscript(sessionId, subagentId, listener),
  };
  const commands: { [C in keyof Commands]: (params: Commands[C]['params']) => Commands[C]['result'] | Promise<Commands[C]['result']> } = {
    'environments.list': () => environments.value,
    'environments.detect': async () => {
      await listDistros();
      await Promise.all([...environmentsById.values()].map((e) => e.detectAgents()));
    },
    'environments.start': async ({ id }) => {
      const environment = knownEnvironment(id);
      if (environment.status.state === 'connected') return environment.detectAgents();
      await environment.restart();
      await environment.ready();
    },
    'environments.reload': async ({ id }) => {
      await knownEnvironment(id).reload();
      await projectService.checkForges(id);
    },
    'links.open': async ({ url }) => {
      if (!isWebLink(url)) throw new UserError('Loom only opens web links.');
      await options.openExternal(url);
    },
    'dialogs.chooseFolder': async (params) => {
      if (!options.chooseFolder) return null;
      return options.chooseFolder(await folderToChooseIn(params?.environmentId));
    },
    'projects.list': () => projects.value,
    'projects.link': async (params) => {
      await startIfIdle(params.environmentId);
      return projectService.link(params);
    },
    'projects.restorable': async (params) => {
      await startIfIdle(params.environmentId);
      return projectService.restorable(params);
    },
    'projects.remove': async ({ id, discard }) => {
      return sessionService.removeProject(id, discard ?? false, () => projectService.remove(id));
    },
    'projects.setBranchPrefix': ({ id, branchPrefix }) => projectService.setBranchPrefix(id, branchPrefix),
    'projects.edit': (params) => projectService.edit(params),
    'projects.chooseAvatarImage': async ({ id }) => {
      const project = projects.value.find((p) => p.id === id);
      if (!project) throw new Error(`unknown Project ${id}`);
      if (!options.chooseImage) return null;
      const path = await options.chooseImage(await rootToChooseIn(project.checkout));
      return path === null ? null : projectService.setAvatarImage(id, path);
    },
    'projects.avatarImage': ({ id }) => projectService.avatarImage(id),
    'projects.issues': ({ id, search }) => projectService.issues(id, search),
    'projects.branches': ({ id }) => sessionService.branches(id),
    'projects.check': () => projectService.checkForges(),
    'projects.models': ({ id, agent }) => listModels(id, agent),
    'projects.primaryAgents': ({ id, agent }) => listPrimaryAgents(id, agent),
    'projects.commands': ({ id, agent, fresh }) => listCommands(id, agent, fresh),
    'projects.subagentTypes': ({ id, agent, fresh }) => listSubagentTypes(id, agent, fresh),
    'projects.files': ({ id, ref }) => sessionService.projectFiles(id, ref),
    'sessions.check': async () => {
      await Promise.all(environments.value.map((e) => sessionService.lookUpBranches(e.id)));
      babysitter.pollAll();
    },
    'settings.setWorktreeRoot': ({ worktreeRoot }) => settingsService.setWorktreeRoot(worktreeRoot),
    'settings.setEditorCommand': ({ editorCommand }) => settingsService.setEditorCommand(editorCommand),
    'settings.setTerminalCommand': ({ terminalCommand }) => settingsService.setTerminalCommand(terminalCommand),
    'settings.setStuckAfterMinutes': ({ minutes }) => settingsService.setStuckAfterMinutes(minutes),
    'settings.setAutoPromptDefault': ({ on }) => settingsService.setAutoPromptDefault(on),
    'settings.setDeleteMergedBranches': ({ on }) => settingsService.setDeleteMergedBranches(on),
    'settings.setLeads': ({ on }) => settingsService.setLeads(on),
    'settings.setLeadInstructions': ({ instructions }) => settingsService.setLeadInstructions(instructions),
    'settings.setLeadRunningLimit': ({ limit }) => settingsService.setLeadRunningLimit(limit),
    'settings.setAutoArchive': async (params) => {
      const settings = await settingsService.setAutoArchive(params);
      void sessionService.archiveLeftWaiting();
      return settings;
    },
    'settings.setApprovalModeDefault': ({ mode }) => settingsService.setApprovalModeDefault(mode),
    'settings.setDefaultAgent': ({ agent }) => settingsService.setDefaultAgent(agent),
    'settings.setAgentOn': async ({ agent, on }) => {
      const changed = await settingsService.setAgentOn(agent, on);
      adoptFirstReady();
      return changed;
    },
    'settings.setAgentPath': async ({ agent, environmentId, path }) => {
      const environment = knownEnvironment(environmentId);
      const changed = await settingsService.setAgentPath(agent, environmentId, path);
      void environment.redetectAgents();
      return changed;
    },
    'settings.setDiffCollapsedPatterns': ({ patterns }) => settingsService.setDiffCollapsedPatterns(patterns),
    'settings.setAppearance': (appearance) => settingsService.setAppearance(appearance),
    'settings.setPanelSize': ({ kind, dimension, size }) => settingsService.setPanelSize(kind, dimension, size),
    'settings.setPanelPlace': ({ kind, area, stack }) => settingsService.setPanelPlace(kind, area, stack),
    'settings.setInbox': (inbox) => settingsService.setInbox(inbox),
    'settings.setDiffView': (diffView) => settingsService.setDiffView(diffView),
    'settings.setUsageChipLimit': ({ limit }) => settingsService.setUsageChipLimit(limit),
    'settings.setDashboardRange': ({ days }) => settingsService.setDashboardRange(days),
    'settings.setHighlights': (value) => settingsService.setHighlights(value),
    'settings.setModelPrice': async ({ model, price }) => {
      const changed = await settingsService.setModelPrice(model, price);
      usageSync.repriced();
      return changed;
    },
    'settings.setApproval': ({ category, setting }) => settingsService.setApproval(category, setting),
    'settings.setNotification': ({ kind, on }) => settingsService.setNotification(kind, on),
    'settings.setKeybinding': ({ name, shortcut }) => settingsService.setKeybinding(name, shortcut),
    'settings.setSingleKeyShortcuts': ({ on }) => settingsService.setSingleKeyShortcuts(on),
    'settings.resetKeybindings': () => settingsService.resetKeybindings(),
    'settings.setDateFormat': (dates) => settingsService.setDateFormat(dates),
    'settings.systemLocale': () => options.systemLocale || ownLocale(),
    'window.showing': ({ sessionId }) => {
      if (sessionId !== null && typeof sessionId !== 'number') throw new Error('The Session shown is a Session id, or null for none.');
      showing = sessionId;
    },
    'sessions.list': () => sessions.value,
    'sessions.create': (params) => {
      if (params.lead) requireLeads();
      return sessionService.create(params);
    },
    'sessions.start': async (params) => {
      if (params.lead) requireLeads();
      const { session, ready } = await sessionService.start(params);
      ready.catch(() => {});
      return session;
    },
    'sessions.discardSetup': (params) => sessionService.discardSetup(params),
    'sessions.diffBases': ({ id }) => sessionService.diffBases(id),
    'sessions.setDiffBase': ({ id, base }) => sessionService.setDiffBase(id, base),
    'sessions.send': (params) => sessionService.send(params),
    'sessions.page': ({ id, itemId, key }) => sessionService.page(id, itemId, key),
    'sessions.pageSource': ({ id, itemId }) => sessionService.pageSource(id, itemId),
    'sessions.attachment': ({ id, name, hash }) => sessionService.attachment(id, { name, hash }),
    'sessions.agentImage': ({ id, itemId, index }) => sessionService.agentImage(id, itemId, index),
    'sessions.subagentTypes': ({ id, fresh }) => listSessionSubagentTypes(id, fresh),
    'sessions.files': ({ id }) => sessionService.files(id),
    'sessions.skill': ({ id, toolCallId }) => readSessionSkill(id, toolCallId),
    'sessions.stop': (params) => sessionService.stop(params),
    'sessions.stopSubagent': (params) => sessionService.stopSubagent(params),
    'sessions.removeQueued': (params) => sessionService.removeQueued(params),
    'sessions.editQueued': (params) => sessionService.editQueued(params),
    'sessions.sendNow': (params) => sessionService.sendNow(params),
    'sessions.steer': (params) => sessionService.steer(params),
    'sessions.setModel': (params) => sessionService.setModel(params),
    'sessions.archive': async (params) => {
      if (params.stopServers) await servers.stopWorktreeServers(params.id);
      return sessionService.archiveAsUser(params);
    },
    'sessions.unarchive': (params) => sessionService.unarchive(params),
    'sessions.delete': async (params) => {
      if (params.stopServers) await servers.stopWorktreeServers(params.id);
      return sessionService.delete(params);
    },
    'sessions.stopServers': ({ id, keys }) => servers.stop(id, keys),
    'sessions.worktreeServers': ({ id }) => servers.worktreeServers(id),
    'sessions.unsavedWork': (params) => sessionService.unsavedWork(params),
    'sessions.requestMergeRequest': (params) => sessionService.requestMergeRequest(params),
    'sessions.linkMergeRequest': (params) => sessionService.linkMergeRequest(params),
    'sessions.mergeRequest': (params) => sessionForge.mergeRequest(params),
    'sessions.mergeRequestDiff': (params) => sessionForge.mergeRequestDiff(params),
    'sessions.squashAndMerge': async (params) => {
      const result = await sessionForge.squashAndMerge(params);
      if (!babysitter.pollNow(params.id) && result.state && result.state !== 'open') sessionService.setMergeRequestState(params.id, result.state);
      return result;
    },
    'sessions.replyToReviewThread': async (params) => {
      await sessionForge.replyToReviewThread(params);
      babysitter.pollNow(params.id);
    },
    'sessions.resolveReviewThread': async (params) => {
      await sessionForge.resolveReviewThread(params);
      babysitter.pollNow(params.id);
    },
    'sessions.sendFeedback': (params) => sessionService.sendFeedback(params),
    'sessions.endedBranch': (params) => sessionService.endedBranch(params),
    'sessions.deleteEndedBranch': (params) => sessionService.deleteEndedBranch(params),
    'sessions.setAutoPrompt': (params) => sessionService.setAutoPrompt(params),
    'sessions.setBabysitting': (params) => sessionService.setBabysitting(params),
    'sessions.setUnread': (params) => sessionService.setUnread(params),
    'sessions.snooze': (params) => sessionService.snooze(params),
    'sessions.rename': (params) => sessionService.rename(params),
    'sessions.makeLead': (params) => {
      requireLeads();
      return sessionService.makeLead(params);
    },
    'sessions.searchConversations': async ({ words }) => {
      if (!Array.isArray(words)) throw new Error('A search needs the words to look for.');
      await sessionService.flush();
      return searchConversations(db, new Set(sessionService.list().map((s) => s.id)), words);
    },
    'sessions.linkIssue': (params) => sessionService.linkIssue(params),
    'sessions.unlinkIssue': (params) => sessionService.unlinkIssue(params),
    'sessions.issue': (params) => sessionForge.issue(params),
    'sessions.setPanels': async ({ id, panels: state }) => {
      if (!sessionService.list().some((s) => s.id === id)) throw new Error(`unknown Session ${id}`);
      await settingsService.layoutKept();
      return panels.set(id, state);
    },
    'sessions.resolveHighlight': (params) => highlighter.resolve(params),
    'sessions.seeHighlights': (params) => highlighter.see(params),
    'sessions.openInEditor': ({ id, file }) => openInSession(id, 'editor', file),
    'sessions.openInTerminal': ({ id }) => openInSession(id, 'terminal'),
    'terminals.open': (params) => terminals.open(params),
    'terminals.write': ({ id, data }) => terminals.write(id, data),
    'terminals.resize': ({ id, cols, rows }) => terminals.resize(id, { cols, rows }),
    'terminals.ack': ({ id, bytes }) => terminals.ack(id, bytes),
    'terminals.close': ({ id }) => terminals.close(id),
    'sessions.diff': ({ id, scope }) => sessionService.diff(id, scope),
    'sessions.diffFingerprint': ({ id }) => sessionService.diffFingerprint(id),
    'sessions.diffFile': ({ id, path, scope }) => sessionService.diffFile(id, path, scope),
    'sessions.retry': (params) => sessionService.retry(params),
    'sessions.continue': (params) => sessionService.continue(params),
    'sessions.answer': (params) => sessionService.answer(params),
    'sessions.trust': (params) => sessionService.trust(params),
    'sessions.approve': (params) => sessionService.approve(params),
    'usage.dashboard': async ({ days }) => {
      await sessionService.flush();
      const models = sessionService.list().flatMap((s) => s.agentConfig?.models ?? []);
      return dashboard(db, days, options.clock.now(), (model) => modelNameIn(models, model), settingsService.value.modelPrices);
    },
    'usage.models': async () => {
      await sessionService.flush();
      const models = sessionService.list().flatMap((s) => s.agentConfig?.models ?? []);
      return pricedModels(db, (model) => modelNameIn(models, model), settingsService.value.modelPrices);
    },
    'usage.read': () => {
      for (const id of environmentsById.keys()) void usageSync.sync(id);
    },
    'update.status': () => updates.status.value,
    'update.restart': () => updates.restart(),
    'about.dismissUpdated': () => about.dismissUpdated(),
    'feedback.send': (feedback) => sendFeedback(options, feedback),
    'worktrees.findLeftovers': () => findLeftovers(),
    'worktrees.removeLeftover': async (params) => {
      const result = await sessionService.removeLeftover(params);
      if (result.removed) refreshLeftovers();
      return result;
    },
    'database.restoreLatestSnapshot': () => {
      throw new Error('the database is not damaged');
    },
  };

  const api: LoomApi = {
    invoke: async (command, ...params) => {
      if (!Object.hasOwn(commands, command)) throw new Error(`unknown command "${command}"`);
      return commands[command](params[0] as never) as never;
    },
    subscribe: (topic, listener, ...params) => {
      if (Object.hasOwn(paramTopics, topic)) {
        if (!params[0]) throw new Error(`topic "${topic}" needs parameters`);
        return paramTopics[topic as keyof TopicParams](params[0] as never, listener as never);
      }
      if (!Object.hasOwn(topics, topic)) throw new Error(`unknown topic "${topic}"`);
      return topics[topic as keyof typeof topics].subscribe(listener as never);
    },
  };

  return {
    api,
    close: async () => {
      unwatchFirstReady();
      await adoptingDefaultAgent;
      updates.stop();
      await babysitter.stop();
      await highlighter.stop();
      await terminals.closeAll();
      sessionForge.stop();
      servers.close();
      await sessionService.shutdown();
      await Promise.all(background);
      await limitsPoll?.stop();
      await usageSync.stop();
      await Promise.all([...environmentsById.values()].map((e) => e.stop()));
      await sessionService.flush();
      await db.destroy();
    },
  };
}

const WSL_LIST_TIMEOUT_MS = 30_000;
const WSL_DISTRO_TIMEOUT_MS = 130_000;

function wslEnv(): Record<string, string> {
  const shared = ['LOOM_BRIDGE_SENTRY_DSN', 'LOOM_SENTRY_RELEASE', 'LOOM_SENTRY_ENVIRONMENT'].filter((name) => process.env[name]).map((name) => `${name}/u`);
  return { WSL_UTF8: '1', WSLENV: [process.env.WSLENV, ...shared].filter(Boolean).join(':') };
}
