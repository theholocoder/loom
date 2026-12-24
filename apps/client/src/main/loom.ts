import { UserError } from '../shared/errors';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import type { CloneElsewhere } from '../shared/clones';
import type { AgentRecovery, HelperModelSettings, AgentStatus, Checkout, CleanupNotice, Commands, NestedSessionAction, DatabaseStatus, EnvironmentStatus, Feedback, LeftoverWorktree, LoomApi, OpenSessionRequest, Project, RemovedProject, Session, Settings as SettingsValues, TopicParams, Topics, UsageStatus } from '../shared/api';
import { awaitsWorktree, helperModelOn, modelNameIn, usesGit, withoutGitDetails } from '../shared/api';
import { placeOf, withPanelShown } from '../shared/panels';
import { slashed, within } from '../shared/paths';
import type { AgentAdapter } from './agents/adapter';
import { AcpAdapter } from './agents/acp-adapter';
import { AgentLogs } from './agents/agent-logs';
import { OPENCODE_ACP, openCodeAgent } from './agents/opencode';
import { CLAUDE_AGENT_ACP, GITHUB_RELEASES, WrapperInstaller, type ReleaseSource, type WrapperRelease } from './agents/claude-agent-acp';
import { claudeCodeAcp, claudeCodeAgent } from './agents/claude-code';
import { About } from './about';
import { Agents, type Agent } from './agents/registry';
import { isToolLessFolder } from './agents/tool-less-run';
import type { Clock } from './clock';
import { distroOf, NATIVE_ENVIRONMENT_ID, wslEnvironmentId } from '../shared/environment-ids';
import { windowsPath } from '../shared/environment-paths';
import { bridgeBinaryPath } from './environments/bridge-path';
import { attachmentsDirOf, tempDirOf } from './environments/folders';
import { BridgeNotInstalled, Environment, type SpawnBridge } from './environments/environment';
import type { CloneProgressEvent, ToolCall } from './environments/bridge-connection';
import { Browser } from './browser/browser';
import { BrowserTools } from './browser/browser-tools';
import type { PageEngine } from './browser/page';
import { SiteAccess } from './browser/site-access';
import { cloneSourceOf, ignoredFilesOf, readIgnoredFile } from './projects/clone-source';
import { ProjectClones } from './projects/project-clones';
import { Projects } from './projects/projects';
import { MyForge } from './projects/my-forge';
import { Attachments } from './sessions/attachments';
import { Babysit } from './sessions/babysit';
import { Schedules } from './sessions/schedules';
import { searchConversations } from './sessions/conversation-search';
import { namer } from './sessions/smart-names';
import { Notifications, type DesktopNotification } from './notifications';
import { Machines, type LinkingOptions } from './machines/machines';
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
import { dashboard, pricedModels, type ListedModelName } from './usage/usage';
import { KnownLimits } from './usage/known-limits';
import { LimitsPoll } from './usage/limits-poll';
import { UsageSync } from './usage/usage-sync';
import { isWebLink } from '../shared/links';
import { Dates, dateSettingsOf, ownLocale } from '../shared/dates';
import type { Schedule } from '../shared/schedules';
import type { CannotUpdate, MachineInView } from '../shared/machines';
import type { LinkedLoom, LinkedLooms } from './machines/linked-looms';
import type { CloneCommand } from './machines/clones-elsewhere';
import { OwnUpdate } from './own-update';
import { MergedApi } from './machines/merged-api';

export interface LoomOptions {
  userDataDir: string;
  agentLogsDir: string;
  appVersion: string;
  bridgePath: string;
  clock: Clock;
  pingIntervalMs?: number;
  maxUntrackedCounted?: number;
  spawnBridge?: SpawnBridge;
  chooseFolder?: (defaultPath?: string) => Promise<string | null>;
  chooseImage?: (defaultPath?: string) => Promise<string | null>;
  openExternal: (url: string) => Promise<void>;
  openCodeStandIns?: AgentAdapter[];
  claudeWrapper?: { release: WrapperRelease; source: ReleaseSource };
  otherAgents?: Agent[];
  notify?: (notification: DesktopNotification) => void;
  windowFocused?: () => boolean;
  systemLocale?: string;
  updater?: Updater;
  noUpdatesBecause?: CannotUpdate;
  sqliteDriver?: SqliteDriver;
  sendFeedback?: (feedback: Feedback) => void;
  readUsage?: boolean;
  browser?: PageEngine;
  linking?: LinkingOptions;
  linkedLooms?: LinkedLooms;
}

export interface Loom {
  api: LoomApi;
  ownApi: LoomApi;
  close(): Promise<void>;
}

type OwnLoom = Pick<Loom, 'close'> & { api: LoomApi };

export async function createLoom(options: LoomOptions): Promise<Loom> {
  const links = new Topic<readonly LinkedLoom[]>([]);
  const own = await createOwnLoom(options, links);
  const merged = new MergedApi(own.api, options.linkedLooms ?? links, options.clock);
  return {
    api: merged,
    ownApi: own.api,
    close: () => {
      merged.close();
      return own.close();
    },
  };
}

async function createOwnLoom(options: LoomOptions, links: Topic<readonly LinkedLoom[]>): Promise<OwnLoom> {
  const database = new Topic<DatabaseStatus>({ state: 'ok' });
  const open = () => openDatabase(options.userDataDir, { now: () => options.clock.now(), driver: options.sqliteDriver });
  const updates = new Updates(options.updater, options.clock);
  let started: OwnLoom | undefined;
  try {
    started = await startLoom(options, await open(), database, updates, links);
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
      started = await startLoom(options, await open(), database, updates, links);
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

async function startLoom(options: LoomOptions, db: LoomDatabase, database: Topic<DatabaseStatus>, updates: Updates, links: Topic<readonly LinkedLoom[]>): Promise<OwnLoom> {
  const spawnBridge: SpawnBridge = options.spawnBridge ?? ((command, args, env) => spawn(command, args, { stdio: 'pipe', env: { ...process.env, ...env } }));

  const claudeWrapper = new WrapperInstaller({ ...(options.claudeWrapper ?? { release: CLAUDE_AGENT_ACP, source: GITHUB_RELEASES }), userDataDir: options.userDataDir });
  const agentLogs = new AgentLogs(options.agentLogsDir, options.clock);
  void agentLogs.prune();
  const agents = new Agents([
    ...(options.openCodeStandIns?.length ? options.openCodeStandIns : [new AcpAdapter(OPENCODE_ACP, options.appVersion, options.clock, agentLogs)]).map(openCodeAgent),
    claudeCodeAgent(claudeWrapper, new AcpAdapter(claudeCodeAcp((bridge) => claudeWrapper.path(bridge)), options.appVersion, options.clock, agentLogs)),
    ...(options.otherAgents ?? []),
  ]);
  const environments = new Topic<EnvironmentStatus[]>([]);
  let babysit: Babysit | undefined;
  let limitsPoll: LimitsPoll | undefined;
  let schedules: Schedules | undefined;
  const environmentsById = new Map<string, Environment>();
  const environmentById = (id: string | undefined) => (id === undefined ? undefined : environmentsById.get(id));
  const usageReads = new Map<string, Promise<void>>();
  const background = new Set<Promise<unknown>>();
  const inBackground = (work: Promise<unknown>) => {
    const settled = work.catch(() => {}).finally(() => background.delete(settled));
    background.add(settled);
  };
  let sessionSettings: Pick<EnvironmentStatus, 'agentsOff' | 'smartNames'> = {};
  const publishEnvironments = () => environments.set([...environmentsById.values()].map((e) => ({ ...e.status, ...sessionSettings })));
  const publishSessionSettings = ({ agentsOff, smartNames }: SettingsValues) => {
    const next = { ...(agentsOff.length > 0 && { agentsOff }), ...(helperModelOn(smartNames, (agent) => !agentsOff.includes(agent)) && { smartNames: true as const }) };
    if (JSON.stringify(next) === JSON.stringify(sessionSettings)) return;
    sessionSettings = next;
    publishEnvironments();
  };
  const watchEnvironment = () => {
    let wasConnected = false;
    let lastState: EnvironmentStatus['state'] | undefined;
    return (status: EnvironmentStatus) => {
      publishEnvironments();
      const isConnected = status.state === 'connected';
      if (isConnected && !wasConnected) {
        inBackground(projectService.checkCheckouts(status.id).catch(() => {}).then(() => babysit?.pollAll()));
        inBackground(sessionService.lookUpBranches(status.id));
        sessionService.continueDueAtLimitResets(status.id);
        schedules?.checkAll();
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
  const withAgentOn = (settings: HelperModelSettings): HelperModelSettings => (helperModelOn(settings, agentOn) ? settings : { ...settings, on: false });
  const answerToolCall = (call: ToolCall) => sessionService.answerToolCall(call);
  const onCloneProgress = (progress: CloneProgressEvent) => projectClones.progressed(progress);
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
    answerToolCall,
    onCloneProgress,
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
      answerToolCall,
      onCloneProgress,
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
  let onGitChange = (_regained: number[]) => {};
  let idsWithoutGit = new Set<number>();
  const projectService = await Projects.load({
    db,
    clock: options.clock,
    environment: (id) => {
      const environment = environmentById(id);
      return environment && { label: environment.status.label, connected: () => environment.status.state === 'connected', request: environment.request };
    },
    onChange: (list) => {
      projects.set(list);
      const before = idsWithoutGit;
      idsWithoutGit = new Set(list.filter((p) => p.checkout.noGit).map((p) => p.id));
      if (before.size === idsWithoutGit.size && [...before].every((id) => idsWithoutGit.has(id))) return;
      onGitChange(list.filter((p) => before.has(p.id) && !p.checkout.noGit).map((p) => p.id));
    },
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
  const hasGit = (session: Session) => usesGit(session, projectService.get(session.projectId));
  const panels = await Panels.load(db, {
    layout: () => settingsService.value.layout,
    browser: () => settingsService.value.browser,
    ended: (id) => terminals.ended(id),
    usesGit: (id) => {
      const session = sessionService.list().find((s) => s.id === id);
      return !session || hasGit(session);
    },
  });
  const settingsService = await Settings.load(
    db,
    (value) => {
      settings.set(value);
      publishSessionSettings(value);
      panels.republish();
    },
    {
      checkWorktreeRootFolder: (root) => (native.status.state === 'connected' ? checkWorktreeRootFolder(forSessions(native), root) : Promise.resolve()),
      agents,
      onSet: {
        autoArchive: () => void sessionService.archiveLeftWaiting(),
        agentsOff: () => adoptFirstReady(),
        modelPrices: () => usageSync.repriced(),
        browser: () => {
          browser.switched();
          sessionService.loomToolsSwitched();
        },
        nestedSessions: () => sessionService.nestedSessionsSwitched(),
        preReleases: () => updates.setPreReleases(settingsService.value.preReleases),
      },
    },
  );
  updates.setPreReleases(settingsService.value.preReleases);
  const settings = new Topic<SettingsValues>(settingsService.value);
  publishSessionSettings(settingsService.value);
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
      connected: () => environment.status.state === 'connected',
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
    const project = projectService.get(id);
    if (!project) throw new Error(`unknown Project ${id}`);
    return project;
  };
  const readyCheckout = async (projectId: number) => {
    const project = knownProject(projectId);
    const environment = knownEnvironment(project.checkout.environmentId);
    await environment.ready();
    return { environment, path: project.checkout.path };
  };
  const projectClones = new ProjectClones({
    clock: options.clock,
    environment: (id) => {
      const environment = knownEnvironment(id);
      return { label: environment.status.label, home: () => environment.status.bridge?.home || undefined, ready: () => environment.ready(), request: environment.request };
    },
    projectsRoot: () => settingsService.value.projectsRoot,
    link: (place, given) => projectService.link(place, given),
  });
  const readyProject = async (id: number) => {
    const { environment } = await readyCheckout(id);
    return { project: knownProject(id), request: environment.request };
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
  const publishSessions = (list: Session[]) => sessions.set(list.map((session) => (hasGit(session) ? session : withoutGitDetails(session))));
  const leftoverWorktrees = new Topic<LeftoverWorktree[]>([]);
  const scheduleList = new Topic<Schedule[]>([]);
  const cleanupNotice = new Topic<CleanupNotice | null>(null);
  const nestedSessionAction = new Topic<NestedSessionAction | null>(null);
  const agentRecovered = new Topic<AgentRecovery | null>(null);
  const findLeftovers = async () => {
    const found = await sessionService.leftoverWorktrees();
    leftoverWorktrees.set(found);
    return found;
  };
  const refreshLeftovers = () => inBackground(findLeftovers().catch((error: unknown) => console.error('could not look for leftover worktrees:', error)));
  const openSession = new Topic<OpenSessionRequest | null>(null);
  let showing: number | null = null;
  const sessionOf = (id: number) => sessionService.find(id);
  const listedModelName: ListedModelName = (agent, model) =>
    modelNameIn(
      sessionService.list().flatMap((s) => (s.agent === agent ? (s.agentConfig?.models ?? []) : [])),
      model,
    );
  const projectName = (id: number) => projectService.get(id)?.name ?? `Project ${id}`;
  const notifications = new Notifications({
    settings: () => settingsService.value.notifications,
    session: sessionOf,
    projectName,
    inView: (id) => showing === id && (options.windowFocused?.() ?? false),
    show: (notification) => options.notify?.(notification),
    open: (sessionId) => openSession.set({ sessionId, click: (openSession.value?.click ?? 0) + 1 }),
  });
  const environmentIdOf = (projectId: number) => projectService.get(projectId)?.checkout.environmentId;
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
  const sites = new SiteAccess({
    fullAccess: (id) => !!sessionOf(id)?.fullAccess,
    always: () => settingsService.value.browserSites,
    allowAlways: (site) => settingsService.run('settings.setBrowserSite', { site, allowed: true }),
    ask: (id, site) => sessionService.askSite(id, site),
  });
  const browser = new Browser({ engine: options.browser, on: () => settingsService.value.browser, session: sessionOf, sites });
  const attachments = new Attachments(options.userDataDir, options.clock);
  await attachments.clearUploads().catch((error: unknown) => console.warn('could not clear the unfinished uploads:', error));
  const browserTools = new BrowserTools({
    browser,
    sites,
    clock: options.clock,
    on: () => settingsService.value.browser,
    servers: (id) => servers.list(id),
    showPanel: async (id) => {
      const shown = panels.of(id);
      if (placeOf(shown, 'browser') && browser.pageOf(id)) return;
      await panels.set(id, withPanelShown(shown, 'browser', settingsService.value.layout));
    },
    keepScreenshot: async (id, image) => (await attachments.store(id, [{ name: 'Screenshot.png', mimeType: 'image/png', data: image }]))[0]!,
    subagentRuns: (id) => sessionService.subagentRuns(id),
  });
  const sessionForge = new SessionForge({
    session: sessionOf,
    project: (id) => projectService.get(id),
    environment: environmentForSession,
    linkIssue: (id, issue) => sessionService.linkIssue({ id, issue }),
  });
  const usage = new Topic<UsageStatus>({ counting: false, revision: 0 });
  const connectedCall = (id: string) => {
    const environment = environmentById(id);
    return environment?.status.state === 'connected' ? environment.request : undefined;
  };
  const myForge = new MyForge(() => [...environmentsById.values()].flatMap((environment) => (environment.status.state === 'connected' ? [{ id: environment.status.id, call: environment.request }] : [])));
  const usageAgents = agents.all().flatMap(({ name, adapter }) => (adapter.usage ? [{ name, usage: adapter.usage }] : []));
  const knownLimits = await KnownLimits.load(db);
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
      if (isToolLessFolder(path)) return true;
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
    onSubscriptionEnded: (agent, environmentId) => knownLimits.forget(agent, environmentId),
  });
  usage.set(usageSync.status());
  const sessionService = await Sessions.load({
    db,
    clock: options.clock,
    agents,
    project: (id) => projectService.get(id),
    projects: () => projectService.list(),
    newSessionAgent,
    adoptDefaultAgent: (projectId, agent) => projectService.adoptDefaultAgent(projectId, agent),
    findsGit: (projectId) => projectService.findsGit(projectId),
    environment: sessionEnvironmentById,
    worktreeRoot: () => settingsService.value.worktreeRoot,
    onChange: (list) => {
      publishSessions(list);
      babysit?.sessionsChanged(list);
      terminals.sessionsChanged(list);
      browser.sessionsChanged(list);
    },
    linkNamedIssue: (id, issue) => sessionForge.linkNamedIssue(id, issue),
    onNews: (id, reason) => notifications.news(id, reason),
    usage: { covers: (agent, environmentId) => usageSync.covers(agent, environmentId), changed: (agent, environmentId) => void usageSync.sync(environmentId, agent) },
    onLimits: (agent, environmentId, limits) => knownLimits.merge(agent, environmentId, limits),
    onCleanup: (notice) => cleanupNotice.set(notice),
    namer: namer({
      agents,
      clock: options.clock,
      settings: () => withAgentOn(settingsService.value.smartNames),
      environment: (projectId) => sessionEnvironmentById(environmentIdOf(projectId)),
    }),
    onNestedSessionAction: (action) => nestedSessionAction.set(action),
    onAgentRecovered: (recovery) => agentRecovered.set(recovery),
    maxUntrackedCounted: options.maxUntrackedCounted,
    projectTrust: { get: (id) => projectService.trusted(id), set: (id, trusted) => projectService.setTrusted(id, trusted) },
    approvals: () => settingsService.value.approvals,
    nestedSessions: () => settingsService.value.nestedSessions,
    browser: browserTools,
    delegationInstructions: () => settingsService.value.delegationInstructions,
    agentOn,
    namedIssue: (projectId, issue) => projectService.namedIssue(projectId, issue),
    stuckAfterMs: () => settingsService.value.stuckAfterMinutes * 60_000,
    autoPromptDefault: () => settingsService.value.autoPromptDefault,
    deleteMergedBranches: () => settingsService.value.deleteMergedBranches,
    autoArchive: () => settingsService.value.autoArchive,
    approvalModeDefault: () => settingsService.value.approvalModeDefault,
    attachments,
    offered: async (projectId, agent) => {
      const environment = environmentById(environmentIdOf(projectId));
      if (!environment) throw new Error(`unknown Environment for Project ${projectId}`);
      if (environment.status.state !== 'connected') throw new UserError(`${environment.status.label} is not connected`);
      return { models: await listModels(projectId, agent), primaryAgents: await listPrimaryAgents(projectId, agent) };
    },
  });
  publishSessions(sessionService.list());
  onGitChange = (regained) => {
    publishSessions(sessionService.list());
    panels.republish();
    for (const id of regained) inBackground(sessionService.lookUpGitOf(id));
  };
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
    onLimits: (agent, environmentId, limits) => knownLimits.replace(agent, environmentId, limits),
  });
  limitsPoll.start();

  babysit = await Babysit.load({
    db,
    clock: options.clock,
    sessions: sessionService,
    project: (id) => projectService.get(id),
    environment: sessionEnvironmentById,
  });
  const babysitter = babysit;

  const scheduler = await Schedules.load({
    db,
    clock: options.clock,
    project: (id) => projectService.get(id),
    environment: (projectId) => {
      const environment = environmentById(environmentIdOf(projectId));
      return environment && { label: environment.status.label, connected: environment.status.state === 'connected' };
    },
    environmentAnswers: async (projectId) => (await environmentById(environmentIdOf(projectId))?.answers()) ?? false,
    checkAgent: (agent) => void agents.get(agent),
    sessions: sessionService,
    limits: (agent, projectId) => knownLimits.topic.value.find((known) => known.agent === agent && known.environmentId === environmentIdOf(projectId)),
    models: listModels,
    dates: () => new Dates(options.systemLocale || ownLocale(), dateSettingsOf(settingsService.value)),
    onChange: (list) => scheduleList.set(list),
  });
  schedules = scheduler;

  const servers = new Servers({
    clock: options.clock,
    sessions: () => sessionService.list(),
    environmentId: (session) => environmentIdOf(session.projectId),
    call: connectedCall,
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

  const ownUpdate = new OwnUpdate(updates, options.noUpdatesBecause ?? 'package');
  sessions.subscribe((list) => ownUpdate.sessionsChanged(list));
  const machines = await Machines.load({ ...options.linking, db, userDataDir: options.userDataDir, appVersion: options.appVersion, clock: options.clock, links, update: ownUpdate });

  const topics: { [T in Exclude<keyof Topics, keyof TopicParams>]: Topic<Topics[T]> } = { environments, projects, removedProjects, settings, sessions, database, openSession, update: updates.status, about: about.topic, usage, subscriptionLimits: knownLimits.topic, leftoverWorktrees, schedules: scheduleList, cleanupNotice, nestedSessionAction, agentRecovered, machines: machines.topic, machinesInView: new Topic<MachineInView[]>([]), clones: new Topic<CloneElsewhere[]>([]) };
  const paramTopics: { [T in keyof TopicParams]: (params: TopicParams[T], listener: (value: Topics[T]) => void) => () => void } = {
    transcript: ({ sessionId }, listener) => sessionService.subscribeTranscript(sessionId, listener),
    agentRun: ({ sessionId }, listener) => sessionService.subscribeAgentRun(sessionId, listener),
    panels: ({ sessionId }, listener) => panels.subscribe(sessionId, listener),
    reviewThreads: ({ sessionId }, listener) => babysitter.subscribeThreads(sessionId, listener),
    terminals: ({ sessionId }, listener) => terminals.subscribeList(sessionId, listener),
    terminalOutput: ({ id }, listener) => terminals.subscribeOutput(id, listener),
    browserPage: ({ sessionId }, listener) => browser.subscribe(sessionId, listener),
    servers: ({ sessionId }, listener) => servers.subscribe(sessionId, listener),
    subagents: ({ sessionId }, listener) => sessionService.subscribeSubagents(sessionId, listener),
    agentCommands: ({ sessionId }, listener) => sessionService.subscribeAgentCommands(sessionId, listener),
    projectClone: (params, listener) => projectClones.subscribe(params, listener),
    subagentTranscript: ({ sessionId, subagentId }, listener) => sessionService.subscribeSubagentTranscript(sessionId, subagentId, listener),
  };
  const commands: { [C in Exclude<keyof Commands, CloneCommand>]: (params: Commands[C]['params']) => Commands[C]['result'] | Promise<Commands[C]['result']> } = {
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
      await projectService.checkCheckouts(id);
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
    'projects.cloneSource': async ({ id }) => {
      const { project, request } = await readyProject(id);
      return cloneSourceOf(request, project);
    },
    'projects.ignoredFiles': async ({ id, folder }) => {
      const { project, request } = await readyProject(id);
      return ignoredFilesOf(request, project, folder);
    },
    'projects.readIgnoredFile': async ({ id, path, offset }) => {
      const { project, request } = await readyProject(id);
      return readIgnoredFile(request, project, path, offset);
    },
    'projects.cloneFolder': (params) => projectClones.folder(params),
    'projects.clone': (params) => projectClones.start(params),
    'projects.writeClonedFile': (params) => projectClones.writeFile(params),
    'projects.finishClone': (params) => projectClones.finish(params),
    'projects.cancelClone': (params) => projectClones.cancel(params),
    'projects.remove': async ({ id, discard }) => {
      return sessionService.removeProject(id, discard ?? false, async () => {
        await projectService.remove(id);
        await scheduler.projectRemoved(id);
      });
    },
    'projects.setBranchPrefix': ({ id, branchPrefix }) => projectService.setBranchPrefix(id, branchPrefix),
    'projects.edit': (params) => projectService.edit(params),
    'projects.chooseAvatarImage': async ({ id }) => {
      const project = knownProject(id);
      if (!options.chooseImage) return null;
      const path = await options.chooseImage(await rootToChooseIn(project.checkout));
      return path === null ? null : projectService.setAvatarImage(id, path);
    },
    'projects.avatarImage': ({ id }) => projectService.avatarImage(id),
    'projects.issues': ({ id, search }) => projectService.issues(id, search),
    'projects.branches': ({ id }) => sessionService.branches(id),
    'forge.myMergeRequests': () => myForge.mergeRequests(),
    'forge.mergeRequest': (params) => myForge.mergeRequest(params),
    'forge.mergeRequestTimeline': (params) => myForge.mergeRequestTimeline(params),
    'forge.mergeRequestDiff': (params) => myForge.mergeRequestDiff(params),
    'forge.myIssues': () => myForge.issues(),
    'forge.issue': (params) => myForge.issue(params),
    'forge.issueTimeline': (params) => myForge.issueTimeline(params),
    'projects.check': () => projectService.checkCheckouts(),
    'projects.initGit': ({ id }) => projectService.initGit(id),
    'projects.models': ({ id, agent }) => listModels(id, agent),
    'projects.primaryAgents': ({ id, agent }) => listPrimaryAgents(id, agent),
    'projects.commands': ({ id, agent, fresh }) => listCommands(id, agent, fresh),
    'projects.subagentTypes': ({ id, agent, fresh }) => listSubagentTypes(id, agent, fresh),
    'projects.files': ({ id, ref }) => sessionService.projectFiles(id, ref),
    'sessions.check': async () => {
      await Promise.all(
        environments.value.map(async ({ id }) => {
          await projectService.lookForGit(id);
          await sessionService.lookUpBranches(id);
        }),
      );
      babysitter.pollAll();
    },
    ...settingsService.commands,
    'settings.setAgentPath': async (params) => {
      const environment = knownEnvironment(params.environmentId);
      const changed = await settingsService.run('settings.setAgentPath', params);
      void environment.redetectAgents();
      return changed;
    },
    'settings.systemLocale': () => options.systemLocale || ownLocale(),
    'browser.open': ({ id, address }) => void browser.open(id, address, 'user'),
    'browser.reload': ({ id }) => browser.reload(id),
    'browser.control': ({ id, control }) => browser.control(id, control),
    'browser.pointAt': ({ id, at }) => browser.pointAt(id, at),
    'browser.pick': ({ id, at }) => browser.pick(id, at),
    'browser.answer': ({ id, alert, answer }) => browser.answer(id, alert, answer),
    'browser.resize': ({ id, size }) => browser.resize(id, size),
    'browser.scroll': ({ id, at, by }) => browser.scroll(id, at, by),
    'browser.place': ({ id, rect, visible, over }) => browser.place(id, { rect, visible, over }),
    'browser.still': ({ id }) => browser.still(id),
    'browser.clearData': () => browser.clearData(),
    'window.showing': ({ sessionId }) => {
      if (sessionId !== null && typeof sessionId !== 'number') throw new Error('The Session shown is a Session id, or null for none.');
      showing = sessionId;
      if (sessionId !== null) return settingsService.keepLastSession(sessionId);
    },
    'sessions.list': () => sessions.value,
    'sessions.create': (params) => sessionService.create(params),
    'sessions.start': async (params) => {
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
    'attachments.upload': (params) => attachments.upload(params),
    'sessions.attachment': ({ id, name, hash }) => sessionService.attachment(id, { name, hash }),
    'sessions.attachmentPath': ({ id, name, hash }) => sessionService.attachmentPath(id, { name, hash }),
    'sessions.agentImage': ({ id, itemId, index }) => sessionService.agentImage(id, itemId, index),
    'sessions.subagentTypes': ({ id, fresh }) => listSessionSubagentTypes(id, fresh),
    'sessions.files': ({ id }) => sessionService.files(id),
    'sessions.skill': ({ id, toolCallId }) => readSessionSkill(id, toolCallId),
    'sessions.stop': (params) => sessionService.stop(params),
    'sessions.runUserCommand': (params) => sessionService.runUserCommand(params),
    'sessions.stopUserCommand': (params) => sessionService.stopUserCommand(params),
    'sessions.holdUserCommand': (params) => sessionService.holdUserCommand(params),
    'sessions.sendUserCommands': (params) => sessionService.sendUserCommands(params),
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
    'sessions.fixMergeRequest': (params) => babysitter.fixProblems(params),
    'sessions.linkMergeRequest': (params) => sessionService.linkMergeRequest(params),
    'sessions.mergeRequest': (params) => sessionForge.mergeRequest(params),
    'sessions.mergeRequestTimeline': (params) => sessionForge.mergeRequestTimeline(params),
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
    'sessions.setAutoMerge': (params) => sessionService.setAutoMerge(params),
    'sessions.setBabysitting': (params) => sessionService.setBabysitting(params),
    'sessions.setUnread': (params) => sessionService.setUnread(params),
    'sessions.snooze': (params) => sessionService.snooze(params),
    'sessions.pin': (params) => sessionService.pin(params),
    'sessions.rename': (params) => sessionService.rename(params),
    'sessions.searchConversations': async ({ words }) => {
      if (!Array.isArray(words)) throw new Error('A search needs the words to look for.');
      await sessionService.flush();
      return searchConversations(db, new Set(sessionService.list().map((s) => s.id)), words);
    },
    'sessions.linkIssue': (params) => sessionService.linkIssue(params),
    'sessions.unlinkIssue': (params) => sessionService.unlinkIssue(params),
    'sessions.issue': (params) => sessionForge.issue(params),
    'sessions.issueTimeline': (params) => sessionForge.issueTimeline(params),
    'sessions.setPanels': async ({ id, panels: state }) => {
      if (!sessionService.list().some((s) => s.id === id)) throw new Error(`unknown Session ${id}`);
      await settingsService.kept();
      const had = placeOf(panels.of(id), 'browser') !== undefined;
      await panels.set(id, state);
      const has = placeOf(panels.of(id), 'browser') !== undefined;
      if (had === has) return;
      browserTools.panelToggled(id, has);
      if (!has) browser.close(id);
    },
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
    'sessions.continueAtReset': (params) => sessionService.continueAtReset(params),
    'sessions.answer': (params) => sessionService.answer(params),
    'sessions.trust': (params) => sessionService.trust(params),
    'sessions.approve': (params) => sessionService.approve(params),
    'usage.dashboard': async ({ days }) => {
      await sessionService.flush();
      return dashboard(db, days, options.clock.now(), listedModelName, settingsService.value.modelPrices);
    },
    'usage.models': async () => {
      await sessionService.flush();
      return pricedModels(db, listedModelName, settingsService.value.modelPrices);
    },
    'usage.read': () => {
      for (const id of environmentsById.keys()) void usageSync.sync(id);
    },
    'update.status': () => updates.status.value,
    'update.restart': () => updates.restart(),
    'about.dismissUpdated': () => about.dismissUpdated(),
    'feedback.send': (feedback) => sendFeedback(options, feedback),
    'schedules.create': (params) => scheduler.create(params),
    'schedules.edit': (params) => scheduler.edit(params),
    'schedules.setPaused': (params) => scheduler.setPaused(params),
    'schedules.runNow': (params) => scheduler.runNow(params),
    'schedules.delete': (params) => scheduler.delete(params),
    'worktrees.findLeftovers': () => findLeftovers(),
    ...machines.commands,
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
      return commands[command as keyof typeof commands](params[0] as never) as never;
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

  void machines.start(api).catch((error: unknown) => console.error('could not start the links to other machines:', error));

  return {
    api,
    close: async () => {
      await machines.stop();
      projectClones.close();
      attachments.close();
      unwatchFirstReady();
      await adoptingDefaultAgent;
      updates.stop();
      await scheduler.stop();
      await babysitter.stop();
      browser.closeAll();
      await terminals.closeAll();
      sessionForge.stop();
      servers.close();
      await sessionService.shutdown();
      await Promise.all(background);
      await limitsPoll?.stop();
      await usageSync.stop();
      await Promise.all([...environmentsById.values()].map((e) => e.stop()));
      await sessionService.flush();
      await knownLimits.flush();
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
