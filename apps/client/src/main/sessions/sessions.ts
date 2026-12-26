import { withoutUndefined } from '../../shared/objects';
import { UserError } from '../../shared/errors';
import { FORGE_CLI, isApprovalMode, MAX_AUTO_PROMPTS, MAX_LISTED_FILES, modelNameIn, primaryAgentName, canRunUserCommands, hasNothingToSend, stopsBackgroundCommands, withUserCommandsRunning, type AgentConfig, type AgentRecovery, type AgentRun, type Answer, type BabysitStatus, type EndedMergeRequestState, type ForgeLink, type MergeRequestState, type ApprovalCategory, type ApprovalDecision, type ApprovalMode, type ApprovalPolicy, type ApprovalState, type ArchiveResult, type ArchiveStep, type AutoArchiveSettings, type CleanupNotice, type LeftoverWorktree, type RemoveLeftoverResult, type ReopenResult, type SendResult, type Attachment, type CloseSessionParams, type DeleteResult, type EndedBranch, type FeedbackItem, type MergeRequestEnded, type Branches, type Commands, type DiffScope, type DiffSummary, type FileDiff, type Issue, type NestedSessionAction, type NestedSessionEvent, type DelegationReport, type ModelChoice, type AgentPick, type PrimaryAgent, type Project, type RemoveProjectResult, type Session, type UnsavedSession, type UnsavedWork, type SessionStatus, type SessionSetup, setupFailed, awaitsWorktree, type TokenCounts, type TranscriptItem, type WaitingReason } from '../../shared/api';
import { heldBackTogether, type HeldBack } from '../../shared/nested-sessions';
import { issueBranch, namedByModel, suggestBranch } from '../../shared/branches';
import { SessionForks, type GivenContext, type NativeFork } from './session-forks';
import { ForkRefused, ResumeRefused, type ConversationFork, type AgentEnvironment, type AgentEvent, type AgentSession, type ApprovalAction, type LoomTools, type PromptFile, type Steered } from '../agents/adapter';
import { checkTrueOrFalse } from '../../shared/checks';
import type { Clock, TimerHandle } from '../clock';
import { exec } from '../environments/exec';
import { GIT_TIMEOUT_MS } from '../projects/forge';
import type { FeedbackDelivery } from './babysit';
import { feedbackPrompt } from './feedback-prompt';
import { mergeRequestForge } from '../projects/merge-requests';
import type { LoomDatabase } from '../storage/database';
import { branchWhere, checkBranchName, commitWork, createWorktree, tryFetchOrigin, type Fetched, findWorktree, isWorkingTree, listBranches, listFiles, pathExists, removeWorktree, walkFiles, unsavedWork, type GitEnvironment, type NewWorktree } from './working-copies';
import { failedSetup, firstSetup, named, NO_WORKTREE_YET, progressed, runningScript, scriptFailed, SETTING_UP, SETUP_FAILED, startingAgent } from './session-setup';
import { UserCommands } from './user-commands';
import { runWorktreeScript, scriptFailureNote, type RunningScript, type ScriptOutcome } from './worktree-script';
import { checkAnswer } from '../../shared/answers';
import { lastOfConversation, goingOn, awaitedLimitReset, inRunOrAsking } from '../../shared/going-on';
import { actionKindOf, classifyApproval, folderToShow, mayPush, type ApprovalContext, type ApprovalVerdict } from './approvals';
import { checkAttachments, type Attachments } from './attachments';
import { picturesOf } from './picked-element-prompt';
import { Subagents } from './subagents';
import { launchRecovering, type RecoveringEnvironment } from './agent-recovery';
import { NestedSessionTools, type NestedSessionRequest, type NestedSessionToolsOptions, type MessageDelivery, type StartedSession } from './nested-session-tools';
import { delegationInstructions } from './delegation-instructions';
import { BROWSER_INSTRUCTIONS, SESSION_INSTRUCTIONS } from './session-instructions';
import { archiveFailedNotification, eventNotification, messageNotification, notificationOf, promptTextOf, withoutArchive } from './nested-session-notifications';
import type { ToolAnswer, ToolCall } from '../environments/bridge-connection';
import type { AgentCommand, AskingSubagent, ErrorSource, SubscriptionLimitReport, NewAttachment, Subagent } from '../../shared/api';
import { Topic } from '../topic';
import type { Agents } from '../agents/registry';
import { PerSession } from './per-session';
import { fromRow, type NewSession, SessionStore } from './session-store';
import { askedBy, type AskCard } from './ask-details';
import { CHECKPOINT_MS, Transcripts, type NewItem, type ToolEvent } from './transcripts';
import { NO_USAGE, SessionUsageMeter, type UsageFiling } from './session-usage';
import { defaultBranchOf, SessionDiffs } from './session-diffs';
import { WorktreeClaims } from './worktree-claims';
import { SessionGit } from './session-git';
import { SessionMergeRequests, worktreeBranch } from './merge-requests';
import { MessageQueue } from './message-queue';
import { Snoozes } from './snoozes';
import { LimitContinues } from './limit-continues';
import { ArchiveProgressTracker } from './archive-progress';
import { TreeAsks } from './tree-asks';
import { NestedSessionInbox } from './nested-session-inbox';
import { RenderedPages } from './rendered-pages';
import { AgentImages } from './agent-images';
import { LinkCalls, type LinkTool } from './link-calls';
import { BrowserCalls } from '../browser/browser-calls';
import type { ScreenshotTaker } from '../browser/browser-tools';
import type { SiteAnswer } from '../browser/site-access';
import { RunCards } from './run-cards';
import type { Namer, SessionNames } from './smart-names';
import { baseNamed, checkBranch, checkExisting, checkIssue, checkPick, CONTINUE_AFTER_STOP_PROMPT, CONTINUE_PROMPT, continueAfterErrorPrompt, issuePrompt, mergeRequestPrompt, isSlashCommand, messageOf, promptText, sentByParent, titleOf, type Message } from './session-inputs';

export interface SessionsOptions {
  db: LoomDatabase;
  clock: Clock;
  agents: Agents;
  project: (id: number) => Project | undefined;
  projects: () => Project[];
  newSessionAgent: (projectId: number) => Promise<string>;
  adoptDefaultAgent: (projectId: number, agent: string) => Promise<void>;
  findsGit: (projectId: number) => Promise<boolean>;
  environment: (id: string) => SessionEnvironment | undefined;
  worktreeRoot: () => string;
  onChange: (sessions: Session[]) => void;
  maxUntrackedCounted?: number;
  projectTrust: {
    get(projectId: number): boolean | undefined;
    set(projectId: number, trusted: boolean): Promise<void>;
  };
  autoPromptDefault: () => boolean;
  deleteMergedBranches: () => boolean;
  autoArchive: () => AutoArchiveSettings;
  approvalModeDefault: () => ApprovalMode;
  approvals: () => ApprovalPolicy;
  nestedSessions: () => boolean;
  browser: BrowserForSessions;
  delegationInstructions: () => string;
  agentOn: (agent: string) => boolean;
  namedIssue: (projectId: number, issue: string) => Promise<Issue>;
  stuckAfterMs: () => number;
  offered: (projectId: number, agent: string) => Promise<{ models: ModelChoice[]; primaryAgents: PrimaryAgent[] }>;
  attachments: Attachments;
  linkNamedIssue: (id: number, issue: string) => Promise<void>;
  onNews?: (id: number, reason: WaitingReason) => void;
  usage?: {
    covers(agent: string, environmentId: string): boolean;
    changed(agent: string, environmentId: string): void;
  };
  onLimits?: (agent: string, environmentId: string, limits: SubscriptionLimitReport) => void;
  onCleanup?: (notice: CleanupNotice) => void;
  namer?: Namer;
  onNestedSessionAction: (action: NestedSessionAction) => void;
  onAgentRecovered?: (recovery: AgentRecovery) => void;
}

const APPROVAL_STATES: Record<ApprovalDecision, ApprovalState> = { once: 'approved', session: 'approved-session', always: 'approved-always', deny: 'denied' };

export interface BrowserForSessions {
  on(): boolean;
  tools: NestedSessionToolsOptions['toolsOfAnySession'];
  whatOf(id: number, ref: string): string | undefined;
  takeScreenshots(id: number, by: ScreenshotTaker): Attachment[];
  runStarted(id: number): void;
  runStopped(id: number): void;
}

export interface ModelGone {
  model: string;
  used?: string;
}

interface StartOptions {
  title?: string;
  parentId?: number;
  scheduleId?: number;
  modelGone?: ModelGone;
  awaited?: boolean;
}

export interface SessionEnvironment extends AgentEnvironment, GitEnvironment, RecoveringEnvironment {
  connected(): boolean;
  ready(): Promise<void>;
  restart(): Promise<void>;
  tempDir(): string;
  attachmentsDir(): string;
  local: boolean;
  bridgeExecutable(): string | undefined;
  bridgeAddress(): string | undefined;
}

export const ENVIRONMENT_RESTARTED = 'Environment restarted';

export const IDLE_STOP_MS = 10 * 60_000;

export { CHECKPOINT_MS };
export { AUTO_ARCHIVE_CHECK_MS } from './snoozes';
export { CONTINUE_AFTER_STOP_PROMPT, CONTINUE_PROMPT, continueAfterErrorPrompt };

type Interruption = { sendNow?: number };
type Run = { background?: true; interruption?: Interruption };
const OUTPUT_PUBLISHED_EVERY_MS = 1000;
const SETTLING_EVENTS = new Set<AgentEvent['type']>(['run-settled', 'run-failed', 'closed', 'question-asked']);
type StatusChange = { status: SessionStatus; waitingReason?: WaitingReason; asks?: string; error?: string };
type AgentRequestId = string;
type Asker = AgentRequestId | ((answer: SiteAnswer) => void);
type LastRun = { waitingReason: 'finished' } | { waitingReason: 'error'; error: string };
type Failure = { source: ErrorSource; evenIfWaiting?: boolean; limitResetsAt?: number };
type UnsavedHandling = Required<Pick<CloseSessionParams, 'discard' | 'commitWork'>>;

interface ArchiveOptions {
  after?: AfterArchive;
  parentHears?: NestedSessionEvent;
}

interface AfterArchive {
  steps: ArchiveStep[];
  run: () => Promise<void>;
}
const NO_BRANCH_TO_COMMIT_TO = "This Session's worktree is on no branch, so its work can't be committed to one.";
const DEFAULT_MODEL = 'default';
class BranchGone extends Error {
  constructor(readonly branch: string) {
    super(`The branch "${branch}" is gone, here and on origin.`);
  }
}

interface Launched {
  agent: AgentSession;
  fork?: NativeFork;
}

export class Sessions {
  private readonly perSession: PerSession;
  private readonly store: SessionStore;
  private readonly transcripts: Transcripts;
  private readonly subagents: Subagents;
  private readonly agentCommands = new Map<number, Topic<AgentCommand[] | null>>();
  private readonly usage: SessionUsageMeter;
  private readonly diffs: SessionDiffs;
  private readonly git: SessionGit;
  private readonly mergeRequests: SessionMergeRequests;
  private readonly claims: WorktreeClaims;
  private readonly queue: MessageQueue;
  private readonly snoozes: Snoozes;
  private readonly limitContinues: LimitContinues;
  private readonly archiveProgress: ArchiveProgressTracker;
  private readonly nestedSessionInbox: NestedSessionInbox;
  private readonly treeAsks: TreeAsks;
  private readonly pages: RenderedPages;
  private readonly agentImages: AgentImages;
  private readonly forks: SessionForks;
  private readonly linkCalls: LinkCalls;
  private readonly browserCalls: BrowserCalls;
  private readonly runCards: RunCards;
  private readonly userCommands: UserCommands;
  private readonly nestedSessionTools: NestedSessionTools;
  private readonly live: Map<number, AgentSession>;
  private readonly idleStops: Map<number, TimerHandle>;
  private readonly stuckWatches: Map<number, TimerHandle>;
  private readonly agentRuns: Map<number, Topic<AgentRun | null>>;
  private readonly closing: Map<number, Promise<void>>;
  private readonly launching: Map<number, Promise<AgentSession | undefined>>;
  private readonly toolsChanged = new Set<number>();
  private readonly toolsLaunched: Map<number, string>;
  private readonly archiving = new Map<number, Promise<unknown>>();
  private readonly deleting = new Map<number, Promise<unknown>>();
  private readonly nestedStarts = new Map<number, Set<Promise<unknown>>>();
  private readonly reopening = new Map<number, Promise<void>>();
  private readonly scripts = new Map<number, RunningScript>();
  private readonly scriptFailures = new Map<number, string>();
  private readonly mergeRequestEnding = new Set<number>();
  private readonly archivedFrom: Map<number, Pick<StatusChange, 'waitingReason' | 'error'>>;
  private readonly removing = new Set<number>();
  private readonly asks: Map<number, Map<number, Asker>>;
  private readonly grants: Map<number, Set<ApprovalCategory>>;
  private readonly approvedCalls: Map<number, Set<string>>;
  private readonly denyMessages: Map<number, string>;
  private readonly switching: Map<number, Promise<void>>;
  private readonly runs: Map<number, Run>;
  private readonly delivering: Map<number, AbortController>;
  private shuttingDown = false;
  private readonly afterTurns: Map<number, Promise<unknown>>;
  private readonly linking: Map<number, Promise<unknown>>;
  private readonly autoPromptsInARow: Map<number, number>;
  private readonly runModels: Map<number, string>;
  private readonly betweenRuns: Map<number, LastRun>;
  private readonly backgroundCommands: Map<number, number>;

  private constructor(private readonly options: SessionsOptions) {
    const { db, clock } = options;
    const perSession = (this.perSession = new PerSession(clock));
    const shuttingDown = () => this.shuttingDown;
    const environmentOf = (session: Pick<Session, 'projectId'>) => this.environmentOf(session);
    const store = (this.store = new SessionStore(db, perSession, (sessions) => options.onChange(sessions.map(withUserCommandsRunning))));
    const transcripts = (this.transcripts = new Transcripts({ db, clock, perSession, store, onAsk: (id, ask) => this.treeAsks.changed(id, ask) }));
    this.treeAsks = new TreeAsks({ perSession, store, transcripts });
    this.subagents = new Subagents({ db, clock, write: (write) => store.write(write) });
    this.usage = new SessionUsageMeter({ db, clock, perSession, store, subagents: this.subagents, project: options.project, runModel: (id) => this.runModels.get(id) ?? this.modelOf(id), usage: options.usage, onLimits: options.onLimits });
    this.diffs = new SessionDiffs({ store, project: options.project, hasNoGit: (projectId) => this.hasNoGit(projectId), environmentOf, maxUntrackedCounted: options.maxUntrackedCounted, shuttingDown });
    const git = (this.git = new SessionGit({ store, hasNoGit: (projectId) => this.hasNoGit(projectId), environmentOf, shuttingDown }));
    this.mergeRequests = new SessionMergeRequests({
      perSession,
      store,
      transcripts,
      git,
      diffs: this.diffs,
      project: options.project,
      environmentOf,
      inGitQueue: (projectId, task) => this.claims.inGitQueue(projectId, task),
      deleteMergedBranches: options.deleteMergedBranches,
      onCleanup: options.onCleanup,
      shuttingDown,
    });
    this.claims = new WorktreeClaims({ projects: options.projects, project: options.project, environmentOf, worktreeRoot: options.worktreeRoot, sessions: () => store.values(), reopening: (id) => this.reopening.has(id) });
    this.queue = new MessageQueue({ db, clock, store });
    this.archiveProgress = new ArchiveProgressTracker({ clock, perSession, store });
    this.snoozes = new Snoozes({
      clock,
      perSession,
      store,
      shuttingDown,
      autoArchive: options.autoArchive,
      leftWaiting: (session) => this.isLeftWaiting(session),
      archive: (id) => this.archive({ id }),
      holdForParent: (id) => this.holdForParent(id, { kind: 'archived', by: 'loom' }),
      tellParent: (id) => this.tellParentWhatIsHeld(id),
      addItem: (id, item) => transcripts.add(id, item),
      onCleanup: options.onCleanup,
    });
    this.limitContinues = new LimitContinues({ clock, perSession, store, shuttingDown, continueNow: (id) => this.continueAtLimitReset(id) });
    this.nestedSessionInbox = new NestedSessionInbox({
      perSession,
      store,
      transcripts,
      shuttingDown,
      settled: (id) => this.switched(id),
      takesNotifications: (id) => this.takesNotifications(id),
      sendNotifications: (id) => this.sendNext(id, { text: '' }),
      markUnread: (id) => this.writeUnread(id, true),
    });
    this.pages = new RenderedPages({ perSession, store, transcripts, attachments: options.attachments, environmentOf, shuttingDown });
    this.agentImages = new AgentImages({ perSession, store, transcripts, attachments: options.attachments, environmentOf, shuttingDown });
    this.forks = new SessionForks({ store, transcripts, attachments: options.attachments, agentImages: this.agentImages, forksOf: (session) => this.adapterOf(session).forks, inRun: inRunOrAsking });
    this.runCards = new RunCards({ perSession, store, transcripts });
    this.userCommands = new UserCommands({ clock, perSession, store, transcripts, environmentOf, lastEnded: (id, end) => this.lastUserCommandEnded(id, end.kind === 'stopped') });
    this.browserCalls = new BrowserCalls({ perSession, browser: options.browser, subagentRuns: (id) => this.subagentRuns(id) });
    this.linkCalls = new LinkCalls({ perSession, transcripts, link: (id, tool, named) => this.linkNamed(id, tool, named) });
    this.nestedSessionTools = new NestedSessionTools({
      sessions: () => store.values(),
      on: () => options.nestedSessions(),
      browserOn: () => options.browser.on(),
      hasNoGit: (projectId) => this.hasNoGit(projectId),
      start: (parent, request) => this.startNestedSession(parent, request),
      transcript: (id) => this.transcriptItems(id),
      changes: (id) => this.diff(id),
      send: (id, text) => this.sendFromParent(id, text),
      stop: (id) => this.stopRun(id, { stopsUserCommands: false }),
      archive: (id) => this.archiveAsked({ id }),
      report: (parentId, report) => this.reportTurn(parentId, report),
      onAction: (action) => options.onNestedSessionAction(action),
      toolsOfAnySession: {
        show_image: (session, args) => this.agentImages.attach(session, args),
        render_html: (session, args) => this.pages.readFile(session, args),
        babysit_merge_request: (session) => this.babysitMergeRequest(session.id),
        ...options.browser.tools,
      },
    });
    this.live = perSession.map();
    this.toolsLaunched = perSession.map();
    this.idleStops = perSession.timers();
    this.stuckWatches = perSession.timers();
    this.agentRuns = perSession.map();
    this.closing = perSession.map();
    this.launching = perSession.map();
    this.archivedFrom = perSession.map();
    this.asks = perSession.map();
    this.grants = perSession.map();
    this.approvedCalls = perSession.map();
    this.denyMessages = perSession.map();
    this.switching = perSession.map();
    this.runs = perSession.map();
    this.delivering = perSession.map();
    this.afterTurns = perSession.map();
    this.linking = perSession.map();
    this.autoPromptsInARow = perSession.map();
    this.runModels = perSession.map();
    this.betweenRuns = perSession.map();
    this.backgroundCommands = perSession.map();
  }

  static async load(options: SessionsOptions): Promise<Sessions> {
    const sessions = new Sessions(options);
    const all = await options.db.selectFrom('sessions').selectAll().execute();
    const unfinished = all.filter((row) => row.working_copy_kind === 'worktree' && row.working_copy_path === NO_WORKTREE_YET);
    for (const { id } of unfinished) {
      await options.db.deleteFrom('sessions').where('id', '=', id).execute();
      await options.attachments.remove(id).catch((error: unknown) => console.error(`could not remove Session ${id}'s attachments:`, error));
    }
    const rows = all.filter((row) => !unfinished.includes(row));
    for (const row of rows) {
      sessions.store.put(row.id, sessions.withCapabilities(fromRow(row)));
      if (row.auto_prompts_in_a_row > 0) sessions.autoPromptsInARow.set(row.id, row.auto_prompts_in_a_row);
    }
    sessions.mergeRequests.load(rows);
    sessions.snoozes.load(rows);
    sessions.nestedSessionInbox.load(rows);
    await sessions.usage.load(rows);
    await sessions.subagents.load();
    await sessions.queue.load();
    for (const session of sessions.list()) {
      if (!inRunOrAsking(session)) continue;
      await sessions.transcripts.load(session.id);
      sessions.endRun(session.id);
      sessions.transcripts.add(session.id, { kind: 'interruption', by: 'quit' });
      sessions.setStatus(session.id, { status: 'waiting', waitingReason: 'interrupted' });
      sessions.store.update(session.id, { diffStat: undefined });
    }
    sessions.snoozes.start();
    sessions.limitContinues.start();
    await sessions.flush();
    return sessions;
  }

  async branches(projectId: number): Promise<Branches> {
    const project = this.options.project(projectId);
    if (!project) throw new Error(`unknown Project ${projectId}`);
    const environment = this.environmentOf({ projectId });
    await environment.ready();
    if (!(await this.options.findsGit(projectId))) return { bases: [], existing: [], worktrees: [] };
    const branches = await listBranches(environment, project.checkout.path, project.defaultBranch);
    return branches;
  }

  private hasNoGit(projectId: number): boolean {
    return !!this.options.project(projectId)?.checkout.noGit;
  }

  worktreeGoesOnClose(id: number): boolean {
    const session = this.store.get(id);
    return session.workingCopy.kind === 'worktree' && !this.worktreeShared(id) && !!this.options.project(session.projectId);
  }

  private worktreeShared(id: number, closedFirst: (other: Session) => boolean = () => false): boolean {
    const { workingCopy } = this.store.get(id);
    if (workingCopy.kind !== 'worktree') return false;
    if (this.claims.isClaimed(workingCopy.path)) return true;
    const inUse = (other: Session) => !awaitsWorktree(other) && (other.status !== 'archived' || this.reopening.has(other.id)) && !closedFirst(other);
    return [...this.store.values()].some((other) => other.id !== id && inUse(other) && other.workingCopy.kind === 'worktree' && other.workingCopy.path === workingCopy.path);
  }

  attachment(id: number, attachment: Pick<Attachment, 'name' | 'hash'>): Promise<Uint8Array> {
    this.store.get(id);
    return this.options.attachments.read(id, attachment);
  }

  async attachmentPath(id: number, attachment: Pick<Attachment, 'name' | 'hash'>): Promise<string> {
    return (await this.options.attachments.kept(id, attachment)).path;
  }

  agentImage(id: number, itemId: number, index: number): Promise<Uint8Array> {
    return this.agentImages.read(id, itemId, index);
  }

  page(id: number, itemId: number, key: string): Promise<string> {
    return this.pages.page(id, itemId, key);
  }

  pageSource(id: number, itemId: number): Promise<string> {
    return this.pages.source(id, itemId);
  }

  files(id: number): Promise<string[]> {
    const session = this.store.get(id);
    if (awaitsWorktree(session)) throw new UserError(SETTING_UP);
    if (this.reopenable(id)) {
      if (session.workingCopy.kind !== 'worktree') return this.listFilesIn(session.projectId, session.workingCopy.path);
      return session.branch ? this.projectFiles(session.projectId, session.branch) : Promise.resolve([]);
    }
    if (session.status === 'archived') throw new UserError('This Session is archived.');
    if (session.worktreeMissing) throw new UserError("This Session's worktree is missing; it can only be archived.");
    return this.listFilesIn(session.projectId, session.workingCopy.path);
  }

  agentPlace(id: number): { agent: string; projectId: number; path: string; conversationId?: string } {
    const { agent, projectId, workingCopy, agentSessionId } = this.store.get(id);
    const project = this.options.project(projectId);
    if (!project) throw new Error(`unknown Project ${projectId}`);
    const worktreeGone = workingCopy.kind === 'worktree' && this.reopenable(id);
    return { agent, projectId, path: worktreeGone ? project.checkout.path : workingCopy.path, ...(agentSessionId ? { conversationId: agentSessionId } : {}) };
  }

  projectFiles(projectId: number, ref?: string): Promise<string[]> {
    const project = this.options.project(projectId);
    if (!project) throw new Error(`unknown Project ${projectId}`);
    if (ref !== undefined && (typeof ref !== 'string' || !ref || ref.startsWith('-'))) throw new Error('A ref needs a name.');
    return this.listFilesIn(projectId, project.checkout.path, ref);
  }

  private async listFilesIn(projectId: number, path: string, ref?: string): Promise<string[]> {
    const environment = this.environmentOf({ projectId });
    await environment.ready();
    if (this.hasNoGit(projectId)) return walkFiles(environment, path, MAX_LISTED_FILES);
    return listFiles(environment, path, MAX_LISTED_FILES, ref);
  }

  list(): Session[] {
    return this.store.list().map(withUserCommandsRunning);
  }

  find(id: number): Session | undefined {
    const session = this.store.find(id);
    return session && withUserCommandsRunning(session);
  }

  subagentRuns(id: number): boolean {
    return this.subagents.running(id) > 0;
  }

  async create(params: Commands['sessions.create']['params'], options: { title?: string; parentId?: number } = {}): Promise<Session> {
    const { session, ready } = await this.start(params, { ...options, awaited: true });
    try {
      await ready;
    } catch (error) {
      await this.forget(session.id);
      throw error;
    }
    return this.store.find(session.id) ?? session;
  }

  async start(params: Commands['sessions.create']['params'], { title, parentId, scheduleId, modelGone, awaited = false }: StartOptions = {}): Promise<{ session: Session; ready: Promise<void> }> {
    const { projectId, workingCopy, issue } = params;
    const project = this.options.project(projectId);
    if (!project) throw new Error(`unknown Project ${projectId}`);
    if (this.removing.has(projectId)) throw beingRemoved(project);
    if (workingCopy !== 'checkout' && workingCopy !== 'worktree') throw new Error(`unsupported working copy "${workingCopy as string}"`);
    if (workingCopy === 'worktree') await this.checkUsesGit(project);
    if (issue) checkIssue(issue);
    checkPick(params);
    if (params.approvalMode !== undefined && !isApprovalMode(params.approvalMode)) throw new Error(`"${String(params.approvalMode)}" is not an Approval mode`);
    const { existing } = params;
    if (existing !== undefined) {
      checkExisting(existing);
      if (workingCopy !== 'worktree') throw new Error('Only a worktree Session works on an existing branch or worktree.');
      if (params.branch !== undefined || params.base !== undefined) throw new Error("A Session on an existing branch or worktree doesn't name or base a new one.");
    }
    if (params.base !== undefined) checkBranch(params.base, 'A base');
    const { copyOf } = params;
    if (copyOf !== undefined && (workingCopy !== 'worktree' || existing !== undefined || params.base !== undefined)) throw new Error('A copy of a worktree is a new worktree, with no other base.');
    const forked = params.fork && (await this.forks.source(params.fork, projectId));
    const agent = await this.agentFor(projectId, params.agent);
    await this.checkOffered(projectId, agent, params);
    const newAttachments = await checkAttachments(params.attachments);
    const text = promptText(issue && issue.url !== forked?.session.issue?.url ? [issuePrompt(issue), params.prompt.trim()].filter(Boolean).join('\n\n') : params.prompt, { attached: newAttachments.length > 0 });
    let path = project.checkout.path;
    let branch: string | undefined;
    let worktree: NewWorktree['branch'] | undefined;
    const { namer } = this.options;
    const byModel = namedByModel({ smartNamesOn: namer?.on() === true, startedBySession: title !== undefined || parentId !== undefined, issue: !!issue, typedBranch: params.branch });
    const namesBranch = byModel.branch && workingCopy === 'worktree' && existing === undefined;
    const claimed = existing && 'worktree' in existing;
    if (existing && 'worktree' in existing) {
      const found = await this.claims.inGitQueue(projectId, async () => {
        const worktree = await findWorktree(this.environmentOf({ projectId }), project.checkout.path, existing.worktree, project.name);
        this.claims.claim(worktree.path);
        return worktree;
      });
      path = found.path;
      branch = found.branch;
    } else if (workingCopy === 'worktree') {
      path = NO_WORKTREE_YET;
      if (existing) {
        worktree = { existing: existing.branch };
      } else {
        const typed = params.branch?.trim();
        const name = typed || (issue ? issueBranch(project.branchPrefix, issue) : suggestBranch(project.branchPrefix, text));
        await checkBranchName(this.environmentOf({ projectId }), name);
        if (copyOf !== undefined) await findWorktree(this.environmentOf({ projectId }), project.checkout.path, copyOf, project.name);
        worktree = { new: name, ...(copyOf !== undefined ? { copyOf } : params.base !== undefined && { base: params.base }) };
      }
      branch = namesBranch ? undefined : 'new' in worktree ? worktree.new : worktree.existing.name;
    }
    const now = this.options.clock.now();
    const stored: NewSession = {
      projectId,
      title: titleOf(title ?? (text || newAttachments[0]!.name)),
      workingCopy: { kind: workingCopy, path },
      agent,
      status: 'working',
      unread: false,
      branch,
      issue: issue && { number: issue.number, url: issue.url },
      model: params.model,
      effort: params.effort,
      primaryAgent: params.primaryAgent,
      createdAt: now,
      updatedAt: now,
      autoPrompt: this.options.autoPromptDefault() || undefined,
      fullAccess: (params.approvalMode ?? this.options.approvalModeDefault()) === 'full' || undefined,
      parentId,
      treeId: this.treeOfNestedSession(parentId),
      scheduleId,
    };
    const script = worktree && project.worktreeScript;
    const setup = firstSetup(worktree && { branch, fetches: 'new' in worktree ? copyOf === undefined : worktree.existing.remote, namesBranch, runsScript: !!script });
    let id: number;
    try {
      const session = await this.store.insert(stored);
      id = session.id;
      this.store.put(id, { ...this.withCapabilities(session), setup, usage: { ...NO_USAGE, workingSince: now } });
      this.usage.started(id, now);
    } finally {
      if (claimed) this.claims.unclaim(path);
    }
    let attachments: Attachment[] | undefined;
    try {
      if (newAttachments.length) attachments = await this.options.attachments.store(id, newAttachments);
      if (forked) await this.forks.copyTo(id, forked);
      else this.transcripts.start(id);
    } catch (error) {
      await this.forget(id).catch((e: unknown) => console.error(`could not undo Session ${id}:`, e));
      throw new Error(`Loom could not keep the ${forked ? 'forked conversation' : 'attachments'}: ${(error as Error).message}`, { cause: error });
    }
    const message = messageOf({ text, attachments, byParent: sentByParent(parentId !== undefined) });
    if (modelGone) this.transcripts.add(id, { kind: 'model-gone', ...modelGone });
    this.transcripts.add(id, { kind: 'user', ...message });
    this.store.publish();
    const session = this.store.get(id);
    const names = byModel.title && namer ? this.nameSession(namer, id, projectId, text) : undefined;
    return { session, ready: this.setUp(id, worktree, message, { awaited, names: namesBranch ? names : undefined, script }) };
  }

  scheduleDeleted(scheduleId: number): void {
    for (const session of this.list()) if (session.scheduleId === scheduleId) this.store.update(session.id, { scheduleId: undefined });
  }

  private assertSetUp(id: number): void {
    const session = this.store.get(id);
    if (awaitsWorktree(session)) throw new UserError(setupFailed(session.setup!) ? SETUP_FAILED : SETTING_UP);
  }

  async discardSetup({ id }: { id: number }): Promise<void> {
    const discarding = this.deleting.get(id);
    if (discarding && !this.store.has(id)) {
      await discarding;
      return;
    }
    const { setup } = this.store.get(id);
    if (!setup) throw new UserError('This Session is set up already.');
    if (!setupFailed(setup)) throw new UserError(SETTING_UP);
    const forgetting = this.forget(id);
    this.deleting.set(id, forgetting);
    try {
      await forgetting;
    } finally {
      this.deleting.delete(id);
    }
  }

  private async nameSession(namer: Namer, id: number, projectId: number, request: string): Promise<SessionNames> {
    const provisional = this.store.get(id).title;
    const names = await namer.name(projectId, request).catch((error: unknown): SessionNames => {
      console.error(`could not name Session ${id}:`, error);
      return {};
    });
    if (names.title && this.store.has(id) && !this.store.isDeleted(id) && this.store.get(id).title === provisional) this.store.update(id, { title: names.title });
    return names;
  }

  private async namedBranch(id: number, worktree: Extract<NewWorktree['branch'], { new: string }>, names: Promise<SessionNames>): Promise<NewWorktree['branch']> {
    const { branch } = await names;
    const chosen = branch ?? worktree.new;
    const setup = this.store.find(id)?.setup;
    if (setup && !setupFailed(setup)) {
      this.store.update(id, { setup: named(setup, chosen), branch: chosen });
    }
    return { ...worktree, new: chosen };
  }

  private async setUp(id: number, worktree: NewWorktree['branch'] | undefined, message: Message, { awaited, names, script }: { awaited: boolean; names?: Promise<SessionNames>; script?: string }): Promise<void> {
    const { projectId } = this.store.get(id);
    if (worktree) {
      try {
        const project = this.options.project(projectId);
        if (!project) throw new UserError('The Project was removed.');
        const environment = this.environmentOf({ projectId });
        let branch = worktree;
        let fetched: Fetched | undefined;
        if ('new' in worktree && names) {
          const fetching = this.claims.inGitQueue(projectId, () => (worktree.copyOf === undefined ? tryFetchOrigin(environment, project.checkout.path) : Promise.resolve<Fetched>({ state: 'none' }))).then((result) => {
            this.changeSetup(id, (setup) => progressed(setup, { fetched: result }));
            return result;
          });
          [branch, fetched] = await Promise.all([this.namedBranch(id, worktree, names), fetching]);
        }
        const made = await this.claims.inGitQueue(projectId, async () => {
          const made = await createWorktree(
            environment,
            { checkout: project.checkout.path, projectName: project.name, branchPrefix: project.branchPrefix, ...defaultBranchOf(project), branch, fetched, root: this.options.worktreeRoot() },
            (event) => this.changeSetup(id, (setup) => progressed(setup, event)),
          );
          this.claims.claim(made.path);
          return made;
        });
        try {
          this.store.update(id, { workingCopy: { kind: 'worktree', path: made.path }, branch: made.branch });
        } finally {
          this.claims.unclaim(made.path);
        }
      } catch (error) {
        const message = (error as Error).message;
        this.changeSetup(id, (setup) => failedSetup(setup, message));
        if (!awaited) this.setStatus(id, { status: 'waiting', waitingReason: 'error', error: message });
        throw error;
      }
    }
    const { agent } = this.store.get(id);
    await this.options.adoptDefaultAgent(projectId, agent).catch((e: unknown) => console.error(`could not make ${agent} the default agent of Project ${projectId}:`, e));
    void this.git.lookUpBranch(id);
    if (!script) return this.startAgent(id, message);
    void this.setUpScript(id, script)
      .then((goesOn) => goesOn && this.startAgent(id, message))
      .catch((error: unknown) => console.error(`could not finish setting up Session ${id}:`, error));
  }

  private startAgent(id: number, message: Message): void {
    this.changeSetup(id, startingAgent);
    void this.run(id, { ...message, text: this.agentTextOf(id, message) }).finally(() => {
      if (this.store.has(id) && !this.store.isDeleted(id)) this.store.update(id, { setup: undefined });
    });
  }

  private async setUpScript(id: number, script: string): Promise<boolean> {
    let outcome: ScriptOutcome = { state: 'stopped' };
    if (!this.closingSession(id)) {
      this.changeSetup(id, runningScript);
      outcome = await this.runScript(id, script);
    }
    if (this.shuttingDown || !this.store.has(id) || this.store.isDeleted(id)) return false;
    if (outcome.state === 'stopped' || this.closingSession(id)) {
      await this.archiving.get(id)?.catch(() => {});
      if (!this.store.has(id) || this.store.isDeleted(id)) return false;
      this.store.update(id, { setup: undefined });
      if (this.store.get(id).status === 'working') this.setStatus(id, { status: 'waiting', waitingReason: 'stopped' });
      return false;
    }
    if (outcome.state === 'failed') this.changeSetup(id, (setup) => scriptFailed(setup, outcome.failure));
    return true;
  }

  private closingSession(id: number): boolean {
    return this.archiving.has(id) || this.deleting.has(id) || this.store.get(id).status === 'archived';
  }

  private async runScript(id: number, script: string): Promise<ScriptOutcome> {
    const session = this.store.get(id);
    const checkout = this.options.project(session.projectId)!.checkout.path;
    const running = runWorktreeScript(this.environmentOf(session), { script, worktree: session.workingCopy.path, checkout }, this.options.clock);
    this.scripts.set(id, running);
    try {
      const outcome = await running.ended;
      if (outcome.state === 'failed' && this.store.has(id) && !this.store.isDeleted(id)) {
        this.scriptFailures.set(id, outcome.failure);
        this.transcripts.add(id, { kind: 'error', message: outcome.failure, source: 'worktree-script' });
      }
      return outcome;
    } finally {
      if (this.scripts.get(id) === running) this.scripts.delete(id);
    }
  }

  private changeSetup(id: number, change: (setup: SessionSetup) => SessionSetup): void {
    const { setup } = this.store.get(id);
    if (setup) this.store.update(id, { setup: change(setup) });
  }

  private async startNestedSession(parent: Session, request: NestedSessionRequest): Promise<StartedSession> {
    this.assertParentStays(parent.id);
    const starting = this.startForParent(parent, request);
    const starts = this.nestedStarts.get(parent.id) ?? new Set();
    this.nestedStarts.set(parent.id, starts.add(starting));
    try {
      return await starting;
    } finally {
      starts.delete(starting);
      if (starts.size === 0 && this.nestedStarts.get(parent.id) === starts) this.nestedStarts.delete(parent.id);
    }
  }

  private assertParentStays(id: number): void {
    if (this.archiving.has(id) || this.deleting.has(id)) throw new UserError('you are being archived or deleted, with your Nested sessions.');
  }

  private async checkUsesGit({ id, name }: Project): Promise<void> {
    if (!(await this.options.findsGit(id))) throw new UserError(`${name} has no git repository, so it has no branches or worktrees: a Session works in its folder.`);
  }

  private async startForParent(parent: Session, request: NestedSessionRequest): Promise<StartedSession> {
    const project = this.options.project(parent.projectId);
    if (!project) throw new UserError('Your Project was removed.');
    if (request.branch === 'new' && !(await this.options.findsGit(project.id))) {
      throw new UserError(`${project.name} has no git repository, so a Nested session can't have its own branch: start it with branch "here".`);
    }
    const issue = request.issue === undefined ? undefined : await this.options.namedIssue(project.id, request.issue);
    const agent = await this.agentFor(project.id, request.agent);
    const projectsModel = agent === project.defaultAgent && request.model === undefined ? project.defaultModel : undefined;
    const modelPick = withoutUndefined({ model: request.model ?? projectsModel?.model, effort: request.effort ?? projectsModel?.effort });
    const uncommitted = request.branch === 'new' && parent.workingCopy.kind === 'worktree' && (await this.hasUncommittedChanges(parent));
    this.assertParentStays(parent.id);
    const session = await this.create(
      { projectId: project.id, prompt: request.prompt, agent, ...modelPick, ...this.nestedSessionPlace(parent, request), ...(issue && { issue }), approvalMode: parent.fullAccess ? 'full' : 'supervised' },
      { title: request.title, parentId: parent.id },
    );
    return { session, uncommitted };
  }

  private nestedSessionPlace(parent: Session, { branch, base }: NestedSessionRequest): Pick<Commands['sessions.create']['params'], 'workingCopy' | 'existing' | 'base'> {
    const inWorktree = parent.workingCopy.kind === 'worktree';
    if (branch === 'here') return inWorktree ? { workingCopy: 'worktree', existing: { worktree: parent.workingCopy.path } } : { workingCopy: 'checkout' };
    const from = base ?? (inWorktree ? parent.branch : undefined);
    return { workingCopy: 'worktree', ...(from && { base: baseNamed(from) }) };
  }

  private treeOfNestedSession(parentId: number | undefined): number | undefined {
    if (parentId === undefined) return undefined;
    const parent = this.store.get(parentId);
    return parent.treeId ?? parent.id;
  }

  private async hasUncommittedChanges(session: Session): Promise<boolean> {
    return (await unsavedWork(this.environmentOf(session), session.workingCopy.path))?.uncommitted === true;
  }

  private async agentFor(projectId: number, name: unknown): Promise<string> {
    if (name !== undefined && !this.options.agentOn(String(name))) throw new UserError(`${String(name)} is turned off in Settings.`);
    const agent = name === undefined ? await this.options.newSessionAgent(projectId) : this.options.agents.get(String(name)).name;
    const environment = this.environmentOf({ projectId });
    const state = environment.agentStatus?.(agent)?.state ?? 'unknown';
    if (state !== 'ready' && state !== 'unknown') throw new UserError(`${agent} isn't ready in ${environment.label}.`);
    return agent;
  }

  send(params: Commands['sessions.send']['params']): Promise<SendResult> {
    return this.sendForUser(params, { carriesResults: true });
  }

  private async sendForUser(params: Commands['sessions.send']['params'], { carriesResults }: { carriesResults: boolean }): Promise<SendResult> {
    const { id, prompt, attachments: attached, comments, startFresh = false } = params;
    const given = await checkAttachments(attached);
    const pictures = picturesOf(comments, given);
    const newAttachments = await checkAttachments([...given, ...pictures.map(({ picture }) => picture)]);
    const text = promptText(prompt, { attached: newAttachments.length > 0, comments, pictures });
    this.assertSetUp(id);
    await this.transcripts.load(id);
    if (this.store.get(id).status !== 'archived') {
      await this.prompt(id, text, newAttachments, { carriesResults });
      this.nestedSessionInbox.tell(this.store.get(id), messageNotification(this.store.get(id), text));
      return { sent: true };
    }
    const running = this.reopening.get(id);
    if (running) {
      await running.catch(() => {});
      return this.sendForUser(params, { carriesResults });
    }
    const gone = await this.reopen(id, startFresh, () => this.prompt(id, text, newAttachments, { reopening: true, carriesResults }));
    if (gone) return { sent: false, branchGone: gone };
    this.nestedSessionInbox.tell(this.store.get(id), messageNotification(this.store.get(id), text));
    return { sent: true };
  }

  private async reopen(id: number, startFresh: boolean, then: () => Promise<unknown> | void): Promise<string | undefined> {
    const reopening = (async () => {
      await this.prepareReopen(id, startFresh);
      await then();
    })();
    this.reopening.set(id, reopening);
    try {
      await reopening;
    } catch (error) {
      if (error instanceof BranchGone) return error.branch;
      throw error;
    } finally {
      if (this.reopening.get(id) === reopening) this.reopening.delete(id);
    }
  }

  async unarchive({ id, startFresh = false }: { id: number; startFresh?: boolean }): Promise<ReopenResult> {
    this.store.get(id);
    await this.transcripts.load(id);
    const running = this.reopening.get(id);
    if (running) {
      await running.catch(() => {});
      if (this.store.get(id).status !== 'archived') return { reopened: true };
    }
    if (this.store.get(id).status !== 'archived') throw new UserError('This Session is not archived.');
    const gone = await this.reopen(id, startFresh, () => {
      this.assertCanReopen(id);
      this.setStatus(id, { status: 'waiting', ...(this.archivedFrom.get(id) ?? { waitingReason: 'finished' }) });
      this.archivedFrom.delete(id);
    });
    if (gone) return { reopened: false, branchGone: gone };
    void this.diffs.lookUpStat(id);
    return { reopened: true };
  }

  private async prompt(id: number, text: string, newAttachments: NewAttachment[], { reopening = false, byParent = false, carriesResults = false } = {}): Promise<MessageDelivery> {
    await this.switched(id);
    const queues = () => (byParent ? this.inRun(id) || this.store.get(id).setup !== undefined : (this.store.get(id).status === 'working' && !this.betweenRuns.has(id)) || this.isStuck(id));
    if (reopening) this.assertCanReopen(id);
    else if (!queues()) this.assertCanReply(id);
    const attachments = newAttachments.length ? await this.options.attachments.store(id, newAttachments) : undefined;
    const held = carriesResults && !isSlashCommand(text) ? this.userCommands.held(id) : [];
    if (hasNothingToSend({ text, attachments, userCommands: held })) throw new UserError('There is no result to send.');
    const message = messageOf({ text, attachments, userCommands: held.length ? held : undefined, byParent: sentByParent(byParent) });
    this.resetAutoPrompts(id);
    if (!byParent) this.nestedSessionInbox.resetTurns(id);
    if (reopening) {
      this.assertCanReopen(id);
      this.reply(id, message, { reopening });
      this.userCommands.deliver(id, held, 'sent');
      return 'sent';
    }
    if (!queues()) {
      this.reply(id, message);
      this.userCommands.deliver(id, held, 'sent');
      return 'sent';
    }
    const queued = this.queue.enqueue(id, message);
    this.userCommands.deliver(id, held, 'sent');
    const run = this.runs.get(id);
    if (!byParent && this.isStuck(id) && run && run.interruption?.sendNow === undefined) this.interrupt(id, run, { sendNow: queued.id });
    return 'queued';
  }

  private async sendFromParent(id: number, text: string): Promise<MessageDelivery> {
    this.store.get(id);
    await this.transcripts.load(id);
    return this.prompt(id, text, [], { byParent: true });
  }

  private reopenable(id: number): boolean {
    const session = this.store.get(id);
    return session.status === 'archived' && this.options.project(session.projectId) !== undefined;
  }

  private assertCanReopen(id: number): void {
    const session = this.store.get(id);
    const project = this.options.project(session.projectId);
    if (!project) throw new UserError("This Session's Project was removed, so it can't be reopened.");
    if (this.removing.has(project.id)) throw beingRemoved(project);
    if (this.archiving.has(id)) throw new UserError('This Session is being archived.');
    if (this.deleting.has(id)) throw new UserError('This Session is being deleted.');
    if (session.status !== 'archived') throw new UserError('This Session is no longer archived.');
  }

  private async prepareReopen(id: number, startFresh: boolean): Promise<void> {
    this.assertCanReopen(id);
    const session = this.store.get(id);
    const project = this.options.project(session.projectId)!;
    if (session.workingCopy.kind === 'worktree') {
      const environment = this.environmentOf(session);
      const { path } = session.workingCopy;
      const name = session.branch;
      if (await pathExists(environment, path)) {
        const head = await exec(environment.request, 'git', ['-C', path, 'rev-parse', '--abbrev-ref', 'HEAD'], GIT_TIMEOUT_MS).catch(() => undefined);
        const now = head?.exitCode === 0 ? head.stdout.trim() : undefined;
        if (!name || now !== name) {
          const sharer = [...this.store.values()].find((other) => other.id !== id && other.status !== 'archived' && other.workingCopy.kind === 'worktree' && other.workingCopy.path === path);
          if (sharer && name && now) throw new UserError(`The Session "${sharer.title}" works in ${path}, now on "${now}"; switch it back to "${name}", or archive that Session, to reopen this one.`);
          throw new UserError(`${path} isn't this Session's worktree on "${name ?? 'its branch'}"; move it away to reopen the Session.`);
        }
      } else {
        if (!name) throw new UserError("This Session's worktree was on no branch, so it can't be reopened.");
        await this.claims.inGitQueue(project.id, async () => {
          const where = await branchWhere(environment, project.checkout.path, name);
          if (where === 'gone' && !startFresh) throw new BranchGone(name);
          await createWorktree(environment, {
            checkout: project.checkout.path,
            projectName: project.name,
            branchPrefix: project.branchPrefix,
            root: this.options.worktreeRoot(),
            ...defaultBranchOf(project),
            branch: where === 'gone' ? { new: name } : { existing: { name, remote: where === 'origin' } },
            at: path,
          });
        });
        if (project.worktreeScript) await this.runScript(id, project.worktreeScript);
      }
    }
    if (session.mergeRequestState === 'open') await this.mergeRequests.lookUpState(id);
  }

  private reply(id: number, message: Message, { reopening = false } = {}): void {
    if (!reopening) this.assertCanReply(id);
    this.sendNext(id, message);
  }

  async removeQueued({ id, queuedId }: { id: number; queuedId: number }): Promise<void> {
    await this.transcripts.load(id);
    const { userCommands = [] } = this.queue.remove(id, queuedId);
    this.userCommands.deliver(id, userCommands, 'held');
  }

  async editQueued({ id, queuedId, text }: { id: number; queuedId: number; text: string }): Promise<void> {
    await this.transcripts.load(id);
    this.queue.edit(id, queuedId, text);
    const { userCommands } = this.queue.queued(id, queuedId);
    if (!userCommands || !isSlashCommand(text.trim())) return;
    this.queue.dropUserCommands(id, queuedId);
    this.userCommands.deliver(id, userCommands, 'held');
  }

  async runUserCommand({ id, command }: Commands['sessions.runUserCommand']['params']): Promise<void> {
    if (typeof command !== 'string' || !command.trim()) throw new UserError('Type a command to run.');
    this.assertSetUp(id);
    await this.transcripts.load(id);
    this.assertCanPrompt(id);
    if (this.archiving.has(id)) throw new UserError('This Session is being archived.');
    if (this.deleting.has(id)) throw new UserError('This Session is being deleted.');
    if (this.shuttingDown) throw new UserError('Loom is quitting.');
    if (this.scripts.has(id) || !canRunUserCommands(this.store.get(id))) throw new UserError(SETTING_UP);
    this.snoozes.endSnooze(id);
    this.userCommands.run(id, command.trim());
  }

  stopUserCommand({ id, itemId }: Commands['sessions.stopUserCommand']['params']): Promise<void> {
    this.store.get(id);
    return this.userCommands.stop(id, itemId);
  }

  async holdUserCommand({ id, itemId, held }: Commands['sessions.holdUserCommand']['params']): Promise<void> {
    checkTrueOrFalse(held, 'Whether the result is held');
    this.store.get(id);
    await this.transcripts.load(id);
    this.userCommands.hold(id, itemId, held);
  }

  async sendUserCommands({ id }: Commands['sessions.sendUserCommands']['params']): Promise<void> {
    this.assertSetUp(id);
    await this.transcripts.load(id);
    this.assertCanPrompt(id);
    if (!this.userCommands.held(id).length) throw new UserError('There is no result to send.');
    await this.prompt(id, '', [], { carriesResults: true });
    this.nestedSessionInbox.tell(this.store.get(id), messageNotification(this.store.get(id), ''));
  }

  private lastUserCommandEnded(id: number, stopped: boolean): void {
    const session = this.store.get(id);
    if (withUserCommandsRunning(session) === session) return;
    this.store.update(id, { unread: true, updatedAt: this.options.clock.now() });
    if (!stopped) this.options.onNews?.(id, 'finished');
  }

  stop({ id }: { id: number }): Promise<void> {
    return this.stopRun(id, { stopsUserCommands: true });
  }

  private async stopRun(id: number, { stopsUserCommands }: { stopsUserCommands: boolean }): Promise<void> {
    this.assertSetUp(id);
    const script = this.scripts.get(id);
    if (script) return script.stop('user');
    await this.transcripts.load(id);
    await this.switched(id);
    const run = this.runs.get(id);
    if (run) return this.interrupt(id, run, {});
    const stopsCommands = stopsUserCommands && this.userCommands.isRunning(id);
    if (stopsCommands) await this.userCommands.stopAll(id, 'user');
    if (!stopsBackgroundCommands(this.store.get(id))) {
      if (stopsCommands) return;
      throw new UserError('The agent is not working on this Session.');
    }
    this.transcripts.add(id, { kind: 'interruption', by: 'stop' });
    this.closeAgent(id, 'stop its Background commands');
    this.backgroundGone(id);
    this.setStatus(id, { status: 'waiting', waitingReason: 'stopped' });
  }

  async stopSubagent({ id, subagentId }: { id: number; subagentId: string }): Promise<void> {
    this.store.get(id);
    const agent = this.live.get(id);
    if (!agent || this.subagents.find(id, subagentId)?.status !== 'running') throw new UserError('That Subagent is not running.');
    if (!agent.stopSubagent) throw new UserError(`${this.store.get(id).agent} can't stop one Subagent on its own.`);
    await agent.stopSubagent(subagentId);
  }

  subscribeSubagents(id: number, listener: (list: Subagent[]) => void): () => void {
    this.store.get(id);
    return this.subagents.subscribeList(id, listener);
  }

  subscribeAgentCommands(id: number, listener: (commands: AgentCommand[] | null) => void): () => void {
    this.store.get(id);
    return this.agentCommandsOf(id).subscribe(listener);
  }

  private agentCommandsOf(id: number): Topic<AgentCommand[] | null> {
    let commands = this.agentCommands.get(id);
    if (!commands) this.agentCommands.set(id, (commands = new Topic<AgentCommand[] | null>(null)));
    return commands;
  }

  subscribeSubagentTranscript(id: number, subagentId: string, listener: (items: TranscriptItem[]) => void): () => void {
    this.store.get(id);
    return this.subagents.subscribeTranscript(id, subagentId, listener);
  }

  private interrupt(id: number, run: Run, interruption: Interruption): void {
    run.interruption = interruption;
    this.expireSiteAsks(id);
    this.options.browser.runStopped(id);
    this.delivering.get(id)?.abort();
    this.live.get(id)?.cancel();
  }

  private interrupted(id: number, { sendNow }: Interruption): void {
    this.endRun(id);
    const message = sendNow === undefined ? undefined : this.queue.dequeue(id, sendNow);
    this.transcripts.add(id, { kind: 'interruption', by: message ? 'send-now' : 'stop' });
    this.afterTurn(id);
    if (message) return this.sendNext(id, messageOf(message));
    this.runEnded(id, 'stopped');
  }

  private runEnded(id: number, reason: Extract<WaitingReason, 'finished' | 'stopped'>): void {
    if (this.runningInBackground(id) === 0) return this.setStatus(id, { status: 'waiting', waitingReason: reason });
    this.betweenRuns.set(id, { waitingReason: 'finished' });
    if (this.asks.has(id)) this.showLatestAsk(id);
    else this.setStatus(id, { status: 'working' });
    this.backgroundChanged(id);
  }

  private runningInBackground(id: number): number {
    return this.subagents.running(id) + (this.backgroundCommands.get(id) ?? 0);
  }

  private backgroundChanged(id: number): void {
    const running = this.subagents.running(id);
    const commands = this.backgroundCommands.get(id);
    const lastRun = this.betweenRuns.get(id);
    if (this.runningInBackground(id) === 0 && lastRun) {
      this.betweenRuns.delete(id);
      const sent = lastRun.waitingReason === 'error' && this.sendHeldByFailure(id);
      if (!sent && this.store.get(id).status === 'working') this.setStatus(id, { status: 'waiting', ...lastRun });
    }
    const session = this.store.get(id);
    const backgroundOnly = this.betweenRuns.has(id) ? (true as const) : undefined;
    if (session.runningSubagents !== (running || undefined) || session.backgroundCommands !== commands || session.backgroundOnly !== backgroundOnly) this.store.update(id, { runningSubagents: running || undefined, backgroundCommands: commands, backgroundOnly });
    this.watchIdle(id);
  }

  private sendHeldByFailure(id: number): boolean {
    const denyMessage = this.denyMessages.get(id);
    this.denyMessages.delete(id);
    if (denyMessage === undefined && this.store.get(id).status !== 'working') return false;
    return this.sendPending(id, denyMessage);
  }

  private expireAsks(id: number, subagentId: string): void {
    const asked = this.asks.get(id);
    const items = this.transcripts.loaded(id)?.value;
    if (!asked || !items) return;
    for (const seq of [...asked.keys()]) {
      const item = items[seq];
      if ((item?.kind !== 'question' && item?.kind !== 'approval') || item.subagent?.id !== subagentId) continue;
      asked.delete(seq);
      this.transcripts.replace(id, { ...item, state: 'expired' });
    }
    if (asked.size === 0) this.asks.delete(id);
    if (this.isOnLastRunsError(id)) return;
    if (asked.size > 0) return this.showLatestAsk(id);
    if (this.store.get(id).status === 'waiting') this.setStatus(id, { status: 'working' });
  }

  private isOnLastRunsError(id: number): boolean {
    return this.lastRunFailed(id) && this.store.get(id).waitingReason === 'error';
  }

  private lastRunFailed(id: number): boolean {
    return this.betweenRuns.get(id)?.waitingReason === 'error';
  }

  private backgroundGone(id: number): void {
    this.subagents.endAll(id);
    this.backgroundCommands.delete(id);
    this.betweenRuns.delete(id);
    this.backgroundChanged(id);
  }

  async sendNow({ id, queuedId }: { id: number; queuedId: number }): Promise<void> {
    this.store.get(id);
    await this.transcripts.load(id);
    await this.switched(id);
    const message = this.queue.queued(id, queuedId);
    const run = this.runs.get(id);
    if (run) return this.interrupt(id, run, { sendNow: message.id });
    this.reply(id, messageOf(message));
    this.queue.dequeue(id, message.id);
  }

  async steer({ id, queuedId }: { id: number; queuedId: number }): Promise<void> {
    this.store.get(id);
    await this.transcripts.load(id);
    await this.switched(id);
    const message = this.queue.queued(id, queuedId);
    const agent = this.live.get(id);
    const steerable = () => {
      const session = this.store.get(id);
      if (!this.adapterOf(session).canSteer || !agent?.steer) throw new UserError(`${session.agent} can't take a message mid-run: use Send now.`);
      if (this.store.get(id).status !== 'working' || this.runs.get(id)?.interruption || this.live.get(id) !== agent) throw new UserError('The agent is not working on this Session: use Send now.');
      return agent.steer.bind(agent);
    };
    steerable();
    const files = await this.deliver(id, message.attachments);
    const steer = steerable();
    const current = this.queue.queued(id, queuedId);
    this.queue.dequeue(id, current.id);
    let steered: Steered;
    try {
      steered = await steer({ text: this.agentTextOf(id, current), files });
    } catch (error) {
      if (this.store.isDeleted(id)) return;
      this.queue.put(id, current);
      if (this.store.get(id).status !== 'archived') throw error;
      return;
    }
    if (this.store.isDeleted(id)) return;
    if (steered === 'taken' && this.store.get(id).status !== 'archived') {
      this.transcripts.endStreaming(id);
      return this.transcripts.add(id, { kind: 'user', ...messageOf(current) });
    }
    this.queue.put(id, current);
    if (steered !== 'handed-back' || !this.betweenRunsOrFinished(id)) return;
    this.reply(id, messageOf(current));
    this.queue.dequeue(id, current.id);
  }

  private betweenRunsOrFinished(id: number): boolean {
    const { status, waitingReason } = this.store.get(id);
    return (status === 'working' && this.betweenRuns.has(id)) || (status === 'waiting' && waitingReason === 'finished');
  }

  async setModel({ id, ...pick }: { id: number } & AgentPick): Promise<void> {
    this.store.get(id);
    checkPick(pick);
    const before = this.switching.get(id);
    const change = (async () => {
      await before?.catch(() => {});
      await this.transcripts.load(id);
      await this.switchModel(id, pick);
    })();
    this.switching.set(id, change);
    try {
      await change;
    } finally {
      if (this.switching.get(id) === change) {
        this.switching.delete(id);
        this.watchIdle(id);
      }
    }
  }

  private async switched(id: number): Promise<void> {
    while (this.switching.has(id)) await this.switching.get(id)!.catch(() => {});
  }

  private async switchModel(id: number, { model, effort, primaryAgent }: AgentPick): Promise<void> {
    if (this.inRun(id)) throw new UserError('The model, Effort and primary agent change only between runs: wait for the agent to finish, or stop it.');
    if (!this.reopenable(id)) this.assertCanPrompt(id);
    const session = this.store.get(id);
    if (primaryAgent !== undefined && session.primaryAgentFixed) throw new UserError(`${session.agent}'s primary agent can't change once the Session has started.`);
    const { agentConfig } = session;
    const was = { model: agentConfig?.model, effort: agentConfig?.effort, primaryAgent: agentConfig?.primaryAgent };
    const running = { model: session.model ?? was.model, effort: session.effort ?? was.effort, primaryAgent: session.primaryAgent ?? was.primaryAgent };
    const newModel = model !== undefined && model !== running.model;
    const newEffort = effort !== undefined && (newModel || effort !== running.effort);
    const newPrimaryAgent = primaryAgent !== undefined && primaryAgent !== running.primaryAgent;
    if (!newModel && !newEffort && !newPrimaryAgent) return;
    const next: AgentPick = { model: newModel ? model : session.model, effort: newEffort ? effort : newModel ? undefined : session.effort, ...(newPrimaryAgent && { primaryAgent }) };
    const agent = this.live.get(id);
    if (agent) {
      try {
        await agent.configure(next);
      } catch (error) {
        await agent.configure(was).catch(() => {});
        throw error;
      }
    } else {
      await this.checkOffered(session.projectId, session.agent, { model: next.model ?? running.model, effort: next.effort, primaryAgent: agentConfig?.primaryAgents?.some((a) => a.id === primaryAgent) ? undefined : next.primaryAgent });
    }
    if (this.store.get(id).status === 'archived' && !this.reopenable(id)) return;
    this.store.update(id, next);
    this.transcripts.add(id, withoutUndefined({ kind: 'model' as const, model: newModel ? model : undefined, effort: newEffort ? effort : undefined, primaryAgent: newPrimaryAgent ? primaryAgentName(agentConfig?.primaryAgents, primaryAgent) : undefined }));
  }

  private async checkOffered(projectId: number, agent: string, { model, effort, primaryAgent }: AgentPick): Promise<void> {
    if (model === undefined && primaryAgent === undefined) return;
    const listed = await this.options.offered(projectId, agent).catch(() => undefined);
    if (!listed) return;
    const { models: offered, primaryAgents } = listed;
    if (primaryAgent !== undefined && primaryAgents.length > 0 && !primaryAgents.some((a) => a.id === primaryAgent)) throw new UserError(`${agent} offers no primary agent ${primaryAgent} in this Project.`);
    if (model === undefined) return;
    const found = offered.find((m) => m.id === model);
    if (!found) throw new UserError(`${agent} doesn't offer ${model} in this Project.`);
    if (effort !== undefined && found.efforts !== undefined && !found.efforts.includes(effort)) throw new UserError(`${agent} offers no Effort ${effort} for ${modelNameIn(offered, model) ?? model}.`);
  }

  private withCapabilities(session: Session): Session {
    const adapter = this.options.agents.find(session.agent)?.adapter;
    return { ...session, ...(adapter?.canSteer ? { canSteer: true } : {}), ...(adapter?.primaryAgentFixed ? { primaryAgentFixed: true as const } : {}) };
  }

  private adapterOf(session: Session) {
    return this.options.agents.get(session.agent).adapter;
  }

  async retry({ id }: { id: number }): Promise<void> {
    this.assertSetUp(id);
    const items = (await this.transcripts.load(id)).value;
    await this.switched(id);
    const session = this.store.get(id);
    if (session.worktreeMissing) throw new UserError("This Session's worktree is missing; it can only be archived.");
    const [, prompt] = lastOfConversation(items);
    if (goingOn(session, items) !== 'retry' || prompt?.kind !== 'user') throw new UserError('There is nothing to retry: send a new prompt instead.');
    this.assertCanPrompt(id);
    const environment = this.environmentOf(session);
    this.setStatus(id, { status: 'working' });
    environment.restart().catch(() => {});
    void this.run(id, messageOf({ text: this.agentTextOf(id, prompt), attachments: prompt.attachments }));
  }

  async continue({ id }: { id: number }): Promise<void> {
    this.assertSetUp(id);
    const items = (await this.transcripts.load(id)).value;
    await this.switched(id);
    const session = this.store.get(id);
    if (session.worktreeMissing) throw new UserError("This Session's worktree is missing; it can only be archived.");
    if (goingOn(session, items) !== 'continue') throw new UserError('There is nothing to continue: send a new prompt instead.');
    const [last] = lastOfConversation(items);
    const text =
      session.waitingReason === 'stopped' ? CONTINUE_AFTER_STOP_PROMPT : session.waitingReason === 'error' && last?.kind === 'error' ? continueAfterErrorPrompt(last.message) : CONTINUE_PROMPT;
    this.reply(id, { text });
  }

  async continueAtReset({ id, scheduled }: Commands['sessions.continueAtReset']['params']): Promise<void> {
    if (!scheduled) return this.limitContinues.cancel(id);
    const items = (await this.transcripts.load(id)).value;
    const limitResetsAt = awaitedLimitReset(this.store.get(id), items);
    if (limitResetsAt === undefined) throw new UserError('This Session is not waiting for a Subscription limit to reset.');
    this.limitContinues.schedule(id, limitResetsAt);
  }

  private async continueAtLimitReset(id: number): Promise<void> {
    const session = this.store.find(id);
    if (session?.continuesAt === undefined) return;
    try {
      await this.environmentOf(session).ready();
    } catch {
      return;
    }
    try {
      if (this.store.find(id)?.continuesAt === undefined) return;
      const items = (await this.transcripts.load(id)).value;
      if (goingOn(this.store.get(id), items) === 'retry') await this.retry({ id });
      else await this.continue({ id });
    } catch (error) {
      console.error(`could not continue Session ${id} once its Subscription limit reset:`, error);
      this.limitContinues.cancel(id);
    }
  }

  async requestMergeRequest({ id }: { id: number }): Promise<void> {
    const { kind } = mergeRequestForge(this.options.project(this.store.get(id).projectId)?.forge);
    const branch = await this.git.currentBranch(id);
    if (!branch) throw new UserError("This Session's working copy isn't on a branch.");
    if (branch === (await this.git.defaultBranch(id))) {
      throw new UserError(`This Session is on ${branch}, the default branch. A Merge request needs a branch of its own.`);
    }
    await this.sendForUser({ id, prompt: mergeRequestPrompt(FORGE_CLI[kind]) }, { carriesResults: false });
  }

  linkMergeRequest(params: { id: number; mergeRequest: string }): Promise<void> {
    return this.mergeRequests.link(params);
  }

  async answer({ id, itemId, answer }: { id: number; itemId: number; answer: Answer | null }): Promise<void> {
    this.store.get(id);
    const items = (await this.transcripts.load(id)).value;
    const item = items[itemId];
    if (item?.kind !== 'question') throw new Error('There is no such question in this Session.');
    const requestId = this.asks.get(id)?.get(itemId);
    if (item.state !== 'asked' || typeof requestId !== 'string') throw new UserError('The agent is no longer asking this question.');
    const values = answer === null ? null : checkAnswer(item.fields, answer);
    this.settleAsk(id, itemId, answer === null ? { ...item, state: 'dismissed' } : { ...item, state: 'answered', answer: values! });
    this.live.get(id)?.answer(requestId, { kind: 'question', answer: values });
  }

  async trust({ id, itemId, trusted }: { id: number; itemId: number; trusted: boolean }): Promise<void> {
    this.store.get(id);
    const item = (await this.transcripts.load(id)).value[itemId];
    if (item?.kind !== 'trust') throw new Error('There is no such trust request in this Session.');
    if (item.state !== 'asked' || !this.asks.get(id)?.has(itemId)) throw new UserError('The agent is no longer asking this.');
    const { projectId } = this.store.get(id);
    const saved = this.options.projectTrust.set(projectId, trusted);
    for (const [other, asked] of [...this.asks.entries()]) {
      if (this.store.get(other).projectId !== projectId) continue;
      for (const [seq, requestId] of [...asked.entries()]) {
        const card = this.transcripts.of(other).value[seq];
        if (card?.kind !== 'trust' || typeof requestId !== 'string') continue;
        this.settleAsk(other, seq, { ...card, state: trusted ? 'trusted' : 'untrusted' });
        this.live.get(other)?.answer(requestId, { kind: 'trust', trusted });
      }
    }
    await saved;
  }

  async approve({ id, itemId, decision, message }: { id: number; itemId: number; decision: ApprovalDecision; message?: string }): Promise<void> {
    this.store.get(id);
    const item = (await this.transcripts.load(id)).value[itemId];
    if (item?.kind !== 'approval') throw new Error('There is no such Approval request in this Session.');
    const asker = this.asks.get(id)?.get(itemId);
    if (item.state !== 'asked' || asker === undefined) throw new UserError('The agent is no longer asking for this approval.');
    if (decision !== 'once' && decision !== 'session' && decision !== 'always' && decision !== 'deny') throw new Error(`"${String(decision)}" is not a decision on an Approval request.`);
    if (decision === 'session' && item.defaultBranch) throw new UserError(`A push to ${item.defaultBranch}, the default branch, always asks: approve it once, or deny it.`);
    if (decision === 'session' && !item.category && item.actionKind !== 'site') throw new UserError("Loom can't tell what kind of action this is, so it can only be approved once.");
    if (decision === 'always' && !item.always) throw new UserError("The agent doesn't offer to always allow this: approve it once, or for this Session.");
    if (message !== undefined && typeof message !== 'string') throw new Error('A message to the agent must be text.');
    const agent = this.live.get(id);
    const said = message?.trim();
    if (typeof asker === 'function') {
      if (said) this.resetAutoPrompts(id);
      this.settleAsk(id, itemId, { ...item, state: APPROVAL_STATES[decision], ...(decision === 'deny' && said && { message: said }) });
      asker(decision === 'deny' ? { decision, message: said } : { decision });
      return;
    }
    if (decision === 'deny') {
      if (said) {
        this.denyMessages.set(id, [this.denyMessages.get(id), said].filter(Boolean).join('\n\n'));
        this.resetAutoPrompts(id);
      }
      this.settleAsk(id, itemId, { ...item, state: 'denied', ...(said ? { message: said } : {}) });
      agent?.answer(asker, { kind: 'approval', approved: false });
      return;
    }
    this.approveCall(id, item.toolCallId);
    this.settleAsk(id, itemId, { ...item, state: APPROVAL_STATES[decision] });
    agent?.answer(asker, { kind: 'approval', approved: true, ...(decision === 'always' && { always: true }) });
    if (decision !== 'session') return;
    const category = item.category!;
    const grants = this.grants.get(id) ?? new Set();
    grants.add(category);
    this.grants.set(id, grants);
  }

  private approveCall(id: number, toolCallId: string | undefined): void {
    if (toolCallId === undefined) return;
    let calls = this.approvedCalls.get(id);
    if (!calls) this.approvedCalls.set(id, (calls = new Set()));
    calls.add(toolCallId);
  }

  private async askApproval(id: number, requestId: string, action: ApprovalAction, subagent?: AskingSubagent): Promise<void> {
    const agent = this.live.get(id);
    const session = this.store.get(id);
    if (session.fullAccess) return agent?.answer(requestId, { kind: 'approval', approved: true });
    const environment = this.environmentOf(session);
    const context: ApprovalContext = {
      workingCopy: session.workingCopy.path,
      tempDir: environment.tempDir(),
      attachmentsDir: environment.attachmentsDir(),
      home: environment.home(),
      mergeRequest: session.mergeRequest?.number,
    };
    if (mayPush(action)) {
      context.currentBranch = await this.git.currentBranch(id).catch(() => undefined);
      context.defaultBranch = await this.git.defaultBranch(id).catch(() => undefined);
      if (this.live.get(id) !== agent) return;
      if (!subagent && !this.mayAsk(id)) return agent?.answer(requestId, { kind: 'approval', approved: false });
    }
    const goAhead = () => agent?.answer(requestId, { kind: 'approval', approved: true });
    if (action.toolCallId !== undefined && this.approvedCalls.get(id)?.has(action.toolCallId)) return goAhead();
    const policy = this.options.approvals();
    const goes = (v: ApprovalVerdict) => v.allowed || (!!v.category && !v.defaultBranch && (policy[v.category] === 'allow' || !!this.grants.get(id)?.has(v.category)));
    const verdicts = classifyApproval(action, context);
    const blocking = verdicts.find((v) => !goes(v));
    if (!blocking) return goAhead();
    const { category, defaultBranch } = blocking.allowed ? {} : blocking;
    const detail = action.command ?? (action.paths.join('\n') || action.title);
    this.ask(
      id,
      requestId,
      withoutUndefined({ kind: 'approval' as const, toolCallId: action.toolCallId, title: action.title, tool: action.tool, actionKind: actionKindOf(action), detail, folder: folderToShow(action, session.workingCopy.path), category, defaultBranch, always: category === undefined ? action.always : undefined, state: 'asked' as const, subagent }),
    );
  }

  askSite(id: number, site: string): Promise<SiteAnswer> {
    if (!this.inRun(id) || this.runs.get(id)?.interruption) return Promise.resolve({ decision: 'unasked' });
    return new Promise((answer) => {
      this.ask(id, answer, { kind: 'approval', title: `Use ${site} in the browser`, tool: 'Browser', actionKind: 'site', detail: site, always: true, state: 'asked' });
    });
  }

  private expireSiteAsks(id: number): void {
    for (const [seq, asker] of [...(this.asks.get(id) ?? [])]) {
      const card = this.transcripts.of(id).value[seq];
      if (card?.kind !== 'approval' || typeof asker !== 'function') continue;
      this.settleAsk(id, seq, { ...card, state: 'expired' });
      asker({ decision: 'unasked' });
    }
  }

  private denyApprovals(id: number): void {
    const asked = this.asks.get(id);
    if (!asked) return;
    const agent = this.live.get(id);
    for (const [seq, asker] of [...asked.entries()]) {
      const card = this.transcripts.of(id).value[seq];
      if (card?.kind !== 'approval') continue;
      asked.delete(seq);
      this.transcripts.replace(id, { ...card, state: 'denied' });
      if (typeof asker === 'function') asker({ decision: 'deny' });
      else agent?.answer(asker, { kind: 'approval', approved: false });
    }
    if (asked.size === 0) this.asks.delete(id);
  }

  private settleAsk(id: number, itemId: number, settled: TranscriptItem): void {
    const asked = this.asks.get(id);
    asked?.delete(itemId);
    if (asked?.size === 0) this.asks.delete(id);
    this.transcripts.replace(id, settled);
    if (this.asks.has(id)) return this.showLatestAsk(id);
    if (this.runs.has(id)) this.restartWorkingTime(id);
    this.setStatus(id, { status: 'working' });
  }

  private inRun(id: number): boolean {
    if (this.asks.has(id)) return true;
    return !this.betweenRuns.has(id) && (this.store.get(id).status === 'working' || this.isStuck(id));
  }

  private mayAsk(id: number): boolean {
    return this.inRun(id) || this.betweenRuns.has(id);
  }

  private isStuck(id: number): boolean {
    const { status, waitingReason } = this.store.get(id);
    return status === 'waiting' && waitingReason === 'stuck';
  }

  private assertCanReply(id: number): void {
    if (this.inRun(id)) throw new UserError("The agent is waiting for an answer to what it asked; answer or dismiss it first.");
    this.assertCanPrompt(id);
  }

  private assertCanPrompt(id: number): void {
    const session = this.store.get(id);
    if (session.status === 'archived') throw new UserError('This Session is archived.');
    if (session.worktreeMissing) throw new UserError("This Session's worktree is missing; it can only be archived.");
  }

  async archive({ id, discard = false, commitWork = false }: CloseSessionParams, options: ArchiveOptions = {}): Promise<ArchiveResult> {
    const session = this.store.get(id);
    if (awaitsWorktree(session)) {
      if (!setupFailed(session.setup!)) throw new UserError(SETTING_UP);
      await this.discardSetup({ id });
      return { archived: true };
    }
    if (this.deleting.has(id)) throw new UserError('This Session is being deleted.');
    if (this.reopening.has(id)) throw new UserError('This Session is being reopened.');
    return this.archiveTracked(id, { discard, commitWork }, options);
  }

  archiveAsUser(params: CloseSessionParams): Promise<ArchiveResult> {
    return this.archiveAsked(params, { parentHears: { kind: 'archived', by: 'user' } });
  }

  private async archiveAsked(params: CloseSessionParams, options?: ArchiveOptions): Promise<ArchiveResult> {
    this.assertSetUp(params.id);
    const result = await this.archive(params, options);
    if (result.archived && this.store.has(params.id)) {
      const { mergeRequest } = this.store.get(params.id);
      const card = (await this.transcripts.load(params.id)).value.findLast((item): item is MergeRequestEnded => item.kind === 'merge-request-ended');
      if (card && !card.archived && card.url === mergeRequest?.url) {
        const { unsavedWork: _, ...kept } = card;
        this.transcripts.replace(params.id, { ...kept, archived: true, archivedByUser: true });
      }
    }
    return result;
  }

  private async archiveTracked(id: number, unsaved: UnsavedHandling, progress?: ArchiveOptions): Promise<ArchiveResult> {
    const behindAnother = this.archiving.has(id);
    const tracked = progress && !behindAnother;
    while (this.archiving.has(id)) await this.archiving.get(id)!.catch(() => {});
    if (tracked) this.beginArchiveProgress(id, unsaved, progress.after?.steps ?? []);
    const wasArchived = this.store.find(id)?.status === 'archived';
    const archiving = this.archiveThen(id, unsaved, progress?.after);
    this.archiving.set(id, archiving);
    try {
      const result = await archiving;
      const parentHears = wasArchived ? withoutArchive(progress?.parentHears) : progress?.parentHears;
      if (result.archived && parentHears) this.tellParent(id, parentHears);
      if (tracked) {
        if (result.archived) this.archiveProgress.done(id);
        else this.archiveProgress.clear(id);
      } else if (result.archived && this.store.find(id)?.archiving?.error) this.archiveProgress.clear(id);
      return result;
    } catch (error) {
      if (tracked) this.archiveProgress.fail(id, error);
      throw error;
    } finally {
      this.archiving.delete(id);
    }
  }

  private tellParent(id: number, event: NestedSessionEvent): void {
    this.holdForParent(id, event);
    this.tellParentWhatIsHeld(id);
  }

  private holdForParent(id: number, event: NestedSessionEvent): void {
    const session = this.store.get(id);
    this.nestedSessionInbox.holdForParent(session, eventNotification(session, event));
  }

  private tellParentWhatIsHeld(id: number): void {
    const parentId = this.store.find(id)?.parentId;
    if (parentId !== undefined) this.nestedSessionInbox.waiting(parentId);
  }

  private async archiveThen(id: number, unsaved: UnsavedHandling, after: AfterArchive | undefined): Promise<ArchiveResult> {
    const result = await (this.hasNestedSessions(id) ? this.archiveParent(id, unsaved) : this.archiveSession(id, unsaved));
    if (result.archived && after) await after.run();
    return result;
  }

  private beginArchiveProgress(id: number, { discard, commitWork }: UnsavedHandling, after: ArchiveStep[]): void {
    const session = this.store.get(id);
    if (session.status === 'archived') return this.archiveProgress.clear(id);
    const removes = session.workingCopy.kind === 'worktree' && !this.worktreeShared(id, this.inTreeBelow(id));
    const nestedSessions = this.nestedStarts.has(id) || this.list().some((s) => s.parentId === id && s.status !== 'archived');
    const steps: ArchiveStep[] = [
      ...(removes || nestedSessions ? (['unsaved-work'] as const) : []),
      ...(nestedSessions ? (['nested-sessions'] as const) : []),
      ...(this.live.has(id) ? (['stop-agent'] as const) : []),
      ...(removes && commitWork ? (['commit-work'] as const) : []),
      ...(removes ? (['remove-worktree'] as const) : []),
      ...after,
    ];
    this.archiveProgress.begin(id, steps, steps[0] === 'unsaved-work' && discard ? 1 : 0);
  }

  async delete({ id, discard = false, commitWork = false }: CloseSessionParams): Promise<DeleteResult> {
    const discarding = this.deleting.get(id);
    if (discarding && !this.store.has(id)) {
      await discarding;
      return { deleted: true };
    }
    const session = this.store.get(id);
    if (awaitsWorktree(session)) {
      await this.discardSetup({ id });
      return { deleted: true };
    }
    if (this.deleting.has(id)) throw new UserError('This Session is already being deleted.');
    if (this.archiving.has(id)) throw new UserError('This Session is being archived.');
    if (this.reopening.has(id)) throw new UserError('This Session is being reopened.');
    const project = this.options.project(session.projectId);
    if (project && this.removing.has(project.id)) throw beingRemoved(project);
    const deleting = this.deleteSession(id, { discard, commitWork });
    this.deleting.set(id, deleting);
    try {
      return await deleting;
    } finally {
      if (this.deleting.get(id) === deleting) this.deleting.delete(id);
    }
  }

  async unsavedWork({ id }: { id: number }, closedFirst?: (other: Session) => boolean): Promise<UnsavedWork | null> {
    const session = this.store.get(id);
    if (session.workingCopy.kind !== 'worktree' || this.worktreeShared(id, closedFirst) || !this.options.project(session.projectId)) return null;
    const environment = this.environmentOf(session);
    if (!(await pathExists(environment, session.workingCopy.path))) return null;
    return (await unsavedWork(environment, session.workingCopy.path)) ?? null;
  }

  private hasNestedSessions(id: number): boolean {
    return this.nestedStarts.has(id) || this.list().some((s) => s.parentId === id);
  }

  private nestedSessionsBelow(id: number): Session[] {
    const children = this.list().filter((s) => s.parentId === id);
    return children.flatMap((child) => [child, ...this.nestedSessionsBelow(child.id)]);
  }

  private inTreeBelow(id: number): (other: Session) => boolean {
    const below = new Set(this.nestedSessionsBelow(id).map((s) => s.id));
    return (other) => below.has(other.id);
  }

  private async archiveParent(id: number, unsaved: UnsavedHandling): Promise<ArchiveResult> {
    const found = await this.unsavedBeforeClosingTree(id, unsaved);
    if (found.length) return { archived: false, ...heldBackTogether(found) };
    this.archiveProgress.reach(id, 'nested-sessions');
    const sessionsHeldBack = await this.closeNestedSessions(
      id,
      (session) => session.status !== 'archived',
      async (sessionId) => {
        const result = await this.archiveTracked(sessionId, unsaved, {});
        return result.archived ? undefined : result.unsavedWork;
      },
    );
    if (sessionsHeldBack.length) return { archived: false, ...(await this.parentHeldBack(id, sessionsHeldBack)) };
    const result = await this.archiveSession(id, unsaved);
    return result.archived ? result : { archived: false, ...heldBackTogether([this.heldBackSession(id, result.unsavedWork)]) };
  }

  private async deleteNestedSessions(id: number, unsaved: UnsavedHandling): Promise<DeleteResult | undefined> {
    const found = await this.unsavedBeforeClosingTree(id, unsaved);
    if (found.length) return { deleted: false, ...heldBackTogether(found) };
    const sessionsHeldBack = await this.closeNestedSessions(
      id,
      () => true,
      async (sessionId) => {
        const result = await this.delete({ id: sessionId, ...unsaved });
        return result.deleted ? undefined : result.unsavedWork;
      },
    );
    return sessionsHeldBack.length ? { deleted: false, ...(await this.parentHeldBack(id, sessionsHeldBack)) } : undefined;
  }

  private async unsavedBeforeClosingTree(id: number, { discard, commitWork }: UnsavedHandling): Promise<UnsavedSession[]> {
    if (discard || commitWork) return [];
    const unarchived = this.nestedSessionsBelow(id).filter((s) => s.status !== 'archived');
    const inTree = this.inTreeBelow(id);
    const onePerWorkingCopy = [this.store.get(id), ...unarchived].filter((s, i, all) => all.findIndex((o) => o.workingCopy.path === s.workingCopy.path) === i);
    const found = await Promise.all(
      onePerWorkingCopy.map(async ({ id: sessionId, title }) => {
        const work = await this.unsavedWork({ id: sessionId }, inTree);
        return work ? [{ sessionId, title, unsavedWork: work }] : [];
      }),
    );
    return found.flat();
  }

  private async closeNestedSessions(parentId: number, which: (session: Session) => boolean, close: (id: number) => Promise<UnsavedWork | undefined>): Promise<UnsavedSession[]> {
    await Promise.allSettled(this.nestedStarts.get(parentId) ?? []);
    const tried = new Set<number>();
    const heldBack: UnsavedSession[] = [];
    const next = () => this.list().find((s) => s.parentId === parentId && which(s) && !tried.has(s.id));
    for (let session = next(); session; session = next()) {
      tried.add(session.id);
      const work = await close(session.id);
      if (work) heldBack.push({ sessionId: session.id, title: session.title, unsavedWork: work });
    }
    return heldBack;
  }

  private async parentHeldBack(id: number, sessionsHeldBack: UnsavedSession[]): Promise<HeldBack> {
    const own = await this.unsavedWork({ id });
    return heldBackTogether(own ? [...sessionsHeldBack, this.heldBackSession(id, own)] : sessionsHeldBack);
  }

  private heldBackSession(id: number, unsavedWork: UnsavedWork): UnsavedSession {
    return { sessionId: id, title: this.store.get(id).title, unsavedWork };
  }

  private async deleteSession(id: number, unsaved: UnsavedHandling): Promise<DeleteResult> {
    if (this.hasNestedSessions(id)) {
      const held = await this.deleteNestedSessions(id, unsaved);
      if (held) return held;
    }
    const session = this.store.get(id);
    if (session.status === 'archived' && session.workingCopy.kind === 'worktree' && this.options.project(session.projectId)) {
      await pathExists(this.environmentOf(session), session.workingCopy.path);
    }
    const result = await this.archiveTracked(id, unsaved);
    if (!result.archived) return { deleted: false, unsavedWork: result.unsavedWork, ...(result.heldBack && { heldBack: result.heldBack }) };
    await this.afterTurns.get(id)?.catch(() => {});
    await this.removeCopies(id);
    await this.forget(id);
    return { deleted: true };
  }

  private async removeCopies(id: number): Promise<void> {
    try {
      const environment = this.environmentOf(this.store.get(id));
      await this.options.attachments.removeCopies(id, { request: environment.request, folder: environment.attachmentsDir() });
    } catch (error) {
      console.error(`could not remove the copies of Session ${id}'s attachments:`, error);
    }
  }

  private async forget(id: number): Promise<void> {
    this.scriptFailures.delete(id);
    this.transcripts.forget(id);
    this.perSession.forget(id);
    this.subagents.forget(id);
    this.agentCommands.delete(id);
    await this.store.delete(id);
    await this.options.attachments.remove(id).catch((error: unknown) => console.error(`could not remove Session ${id}'s attachments:`, error));
  }

  async removeProject(projectId: number, discard: boolean, hide: () => Promise<void>): Promise<RemoveProjectResult> {
    if (this.removing.has(projectId)) throw new UserError('This Project is already being removed.');
    this.removing.add(projectId);
    try {
      await Promise.allSettled(this.list().flatMap((s) => (s.projectId === projectId ? [this.reopening.get(s.id), this.deleting.get(s.id)].filter((p) => p !== undefined) : [])));
      const result = await this.archiveProject(projectId, discard);
      const late = result.removed && this.list().some((s) => s.projectId === projectId && s.status !== 'archived');
      const final = late ? await this.archiveProject(projectId, discard) : result;
      if (final.removed) await hide();
      return final;
    } finally {
      this.removing.delete(projectId);
    }
  }

  private async archiveProject(projectId: number, discard: boolean): Promise<RemoveProjectResult> {
    const open = () => this.list().filter((s) => s.projectId === projectId && s.status !== 'archived');
    if (!discard) {
      const unsaved: UnsavedSession[] = [];
      const looked = new Set<string>();
      for (const session of open()) {
        if (session.workingCopy.kind !== 'worktree' || looked.has(session.workingCopy.path) || !(await this.worktreeLeftOver(session))) continue;
        looked.add(session.workingCopy.path);
        const work = await unsavedWork(this.environmentOf(session), session.workingCopy.path);
        if (work) unsaved.push({ sessionId: session.id, title: session.title, unsavedWork: work });
      }
      if (unsaved.length) return { removed: false, unsaved };
    }
    const leftOver = await Promise.all(
      this.list()
        .filter((s) => s.projectId === projectId && s.status === 'archived')
        .map(async (s) => ((await this.worktreeLeftOver(s)) ? [s] : [])),
    );
    const unsaved: UnsavedSession[] = [];
    for (const session of [...open(), ...leftOver.flat()]) {
      if (!this.store.has(session.id)) continue;
      const result = await this.archive({ id: session.id, discard });
      if (!result.archived) unsaved.push({ sessionId: session.id, title: session.title, unsavedWork: result.unsavedWork });
    }
    return unsaved.length ? { removed: false, unsaved } : { removed: true };
  }

  private async worktreeLeftOver(session: Session): Promise<boolean> {
    if (session.workingCopy.kind !== 'worktree') return false;
    try {
      return await pathExists(this.environmentOf(session), session.workingCopy.path);
    } catch {
      return false;
    }
  }

  private async archiveSession(id: number, { discard, commitWork: keep }: UnsavedHandling): Promise<ArchiveResult> {
    this.store.get(id);
    await this.transcripts.load(id);
    const session = this.store.get(id);
    const worktree = session.workingCopy.kind === 'worktree' ? session.workingCopy.path : undefined;
    if (session.status === 'archived' && !(await this.worktreeLeftOver(session))) return { archived: true };
    const environment = worktree === undefined || this.worktreeShared(id) ? undefined : this.environmentOf(session);
    if (!environment || worktree === undefined) {
      this.denyApprovals(id);
      this.markArchived(id);
      this.archiveProgress.reach(id, 'stop-agent');
      await this.stopAgent(id);
      return { archived: true };
    }
    if (!discard && (await isWorkingTree(environment, worktree))) {
      const work = await unsavedWork(environment, worktree);
      if (work?.detached && keep) throw new UserError(NO_BRANCH_TO_COMMIT_TO);
      if (work && !keep) return { archived: false, unsavedWork: work };
    }
    const evenIfWaiting = this.inRun(id);
    this.denyApprovals(id);
    this.archiveProgress.reach(id, 'stop-agent');
    await this.stopAgent(id);
    if (keep && (await isWorkingTree(environment, worktree))) {
      this.archiveProgress.reach(id, 'commit-work');
      try {
        if ((await unsavedWork(environment, worktree))?.detached) throw new UserError(NO_BRANCH_TO_COMMIT_TO);
        await commitWork(environment, worktree, `WIP: ${session.title}`);
      } catch (error) {
        this.fail(id, `Loom stopped the agent to archive this Session, but couldn't commit its work, so the Session was not archived. ${(error as Error).message}`, { source: 'archive', evenIfWaiting });
        throw error;
      }
    }
    this.archiveProgress.reach(id, 'remove-worktree');
    if (!discard && (await isWorkingTree(environment, worktree))) {
      const work = await unsavedWork(environment, worktree);
      const keptOnBranch = keep && work && !work.uncommitted && !work.detached;
      if (work && !keptOnBranch) {
        this.fail(id, 'Loom stopped the agent to archive this Session, but it left unsaved work, so the Session was not archived.', { source: 'archive', evenIfWaiting });
        return { archived: false, unsavedWork: work };
      }
    }
    const checkout = this.options.project(session.projectId)!.checkout.path;
    try {
      const removed = await this.claims.inGitQueue(session.projectId, async () => {
        if (this.worktreeShared(id)) return false;
        await removeWorktree(environment, { checkout, path: worktree, force: discard });
        return true;
      });
      if (!removed) {
        this.archiveProgress.drop(id, 'remove-worktree');
        this.markArchived(id);
        return { archived: true };
      }
    } catch (error) {
      const message = `The worktree at ${worktree} is still there, so the Session isn't archived. ${(error as Error).message}`;
      this.fail(id, `Loom stopped the agent to archive this Session. ${message}`, { source: 'archive', evenIfWaiting });
      throw new Error(message, { cause: error });
    }
    this.markArchived(id);
    return { archived: true };
  }

  private markArchived(id: number): void {
    const was = this.store.get(id);
    if (was.status === 'archived') return;
    this.archivedFrom.set(id, inRunOrAsking(was) ? { waitingReason: 'stopped' } : { waitingReason: was.waitingReason ?? 'finished', error: was.error });
    this.endRun(id);
    this.nestedSessionInbox.drop(id);
    this.setStatus(id, { status: 'archived' });
    this.store.update(id, { worktreeMissing: undefined, diffStat: undefined, autoMerge: undefined });
    if (!this.deleting.has(id)) void this.mergeRequests.lookUpState(id);
    this.diffs.archived(id);
  }

  async transcriptItems(id: number): Promise<TranscriptItem[]> {
    return (await this.transcripts.load(id)).value;
  }

  setBabysit(id: number, status: BabysitStatus | undefined): void {
    this.store.update(id, { babysit: status });
  }

  setMergeRequestState(id: number, state: MergeRequestState): void {
    this.mergeRequests.setState(id, state);
  }

  async endMergeRequest(id: number, state: EndedMergeRequestState, head?: string): Promise<boolean> {
    await this.transcripts.load(id);
    if (this.shuttingDown) return false;
    if (this.inRun(id) || this.userCommands.isRunning(id)) return false;
    const ended = this.store.get(id).mergeRequest;
    await this.afterTurns.get(id)?.catch(() => {});
    if (this.deleting.has(id) || !this.store.has(id)) return true;
    const { status, mergeRequest } = this.store.get(id);
    if (this.shuttingDown || status === 'archived' || !ended || (mergeRequest && mergeRequest.url !== ended.url)) return true;
    if (this.inRun(id) || this.userCommands.isRunning(id)) return false;
    const branch = worktreeBranch(this.store.get(id));
    const card = { kind: 'merge-request-ended' as const, number: ended.number, url: ended.url, state, ...(branch && { branch }), ...(branch && state === 'merged' && head && { mergedHead: head }) };
    let branchDeleted: string | undefined;
    const deleteBranch: AfterArchive = {
      steps: this.mergeRequests.deletesMerged(id) && !this.worktreeShared(id, this.inTreeBelow(id)) ? ['delete-branch'] : [],
      run: async () => {
        this.archiveProgress.reach(id, 'delete-branch');
        branchDeleted = await this.mergeRequests.deleteMerged(id);
        if (!branchDeleted) this.archiveProgress.drop(id, 'delete-branch');
      },
    };
    let result: ArchiveResult;
    this.mergeRequestEnding.add(id);
    try {
      result = await this.archive({ id }, { ...(state === 'merged' && { after: deleteBranch }), parentHears: { kind: state, number: ended.number, archive: 'done' } });
    } catch (error) {
      if (this.shuttingDown) return false;
      const message = (error as Error).message;
      this.transcripts.add(id, { ...card, archived: false });
      this.transcripts.add(id, { kind: 'error', message, source: 'archive' });
      this.setStatus(id, { status: 'waiting', waitingReason: 'error', error: message });
      const session = this.store.get(id);
      this.nestedSessionInbox.tell(session, archiveFailedNotification(session, state, ended.number, message));
      return true;
    } finally {
      this.mergeRequestEnding.delete(id);
    }
    if (!result.archived) {
      this.transcripts.add(id, { ...card, archived: false, unsavedWork: result.unsavedWork });
      this.setStatus(id, { status: 'waiting', waitingReason: 'unsaved-work' });
      this.tellParent(id, { kind: state, number: ended.number, archive: 'unsaved-work' });
      return true;
    }
    this.transcripts.add(id, { ...card, archived: true, ...(branchDeleted && { branchDeleted }) });
    if (state === 'closed') this.writeUnread(id, true);
    return true;
  }

  endedBranch(params: Commands['sessions.endedBranch']['params']): Promise<EndedBranch> {
    return this.mergeRequests.endedBranch(params);
  }

  deleteEndedBranch(params: Commands['sessions.deleteEndedBranch']['params']): Promise<void> {
    return this.mergeRequests.deleteEndedBranch(params);
  }

  async deliverFeedback(id: number, { info, feedback }: FeedbackDelivery): Promise<boolean> {
    await this.transcripts.load(id);
    await this.switched(id);
    if (this.shuttingDown) return false;
    const session = this.store.get(id);
    if (session.status === 'archived') return true;
    const paused = !!session.autoPrompt && this.autoPromptsSoFar(id) >= MAX_AUTO_PROMPTS;
    const autoPrompt = !!feedback && !paused && canAutoPrompt(session);
    if (this.inRun(id) && !(autoPrompt && session.status === 'working')) return false;
    this.transcripts.endStreaming(id);
    for (const entry of info) this.transcripts.add(id, { kind: 'feedback-info', ...entry });
    if (!feedback) return true;
    if (autoPrompt) {
      this.transcripts.add(id, { kind: 'feedback', ...feedback, state: 'sent' });
      this.setAutoPrompts(id, this.autoPromptsSoFar(id) + 1);
      const message = { text: feedbackPrompt(feedback, this.forgeCli(id)) };
      if (this.inRun(id) || (session.status === 'working' && this.lastRunFailed(id))) this.queue.enqueue(id, message);
      else this.reply(id, message);
      return true;
    }
    this.transcripts.add(id, { kind: 'feedback', ...feedback, state: 'new', ...(paused ? { paused } : {}) });
    if (session.waitingReason === 'error' || session.waitingReason === 'interrupted') {
      this.snoozes.endSnooze(id);
      this.writeUnread(id, true);
      this.news(id, 'feedback');
    } else {
      this.setStatus(id, { status: 'waiting', waitingReason: 'feedback' });
    }
    return true;
  }

  async sendProblems(id: number, problems: { url: string; items: FeedbackItem[] }): Promise<void> {
    await this.sendForUser({ id, prompt: feedbackPrompt(problems, this.forgeCli(id)) }, { carriesResults: false });
  }

  async sendFeedback({ id, itemId }: { id: number; itemId: number }): Promise<void> {
    const card = (await this.transcripts.load(id)).value.find((item) => item.id === itemId);
    if (card?.kind !== 'feedback') throw new Error('There is no such feedback.');
    if (card.state === 'sent') throw new UserError('This feedback has already been sent to the agent.');
    this.transcripts.replace(id, { ...card, state: 'sent' });
    try {
      await this.sendForUser({ id, prompt: feedbackPrompt(card, this.forgeCli(id)) }, { carriesResults: false });
    } catch (error) {
      this.transcripts.replace(id, card);
      throw error;
    }
  }

  setBabysitting({ id, on }: Commands['sessions.setBabysitting']['params']): void {
    checkTrueOrFalse(on, 'Whether the Merge request is watched');
    if (this.store.get(id).status === 'archived') throw new UserError('This Session is archived.');
    this.store.update(id, on ? { babysitOff: undefined } : { babysitOff: true, autoMerge: undefined });
  }

  private async babysitMergeRequest(id: number): Promise<ToolAnswer> {
    let watched: ForgeLink | undefined;
    try {
      await this.options.findsGit(this.store.get(id).projectId);
      await Promise.all([this.afterTurns.get(id), this.linking.get(id)]);
      watched = await this.mergeRequests.linkOpen(id);
      if (watched) this.setBabysitting({ id, on: true });
    } catch (error) {
      return { text: `Loom couldn't look up this Session's Merge request, so Babysit is as it was. Call this again, or tell the user if it keeps failing. ${(error as Error).message}`, isError: true };
    }
    if (!watched) {
      return { text: "Loom found no open Merge request for the branch checked out in this Session. Check out its branch, open one, or link one from another branch with link_merge_request, then call this again.", isError: true };
    }
    const startsTurns = canAutoPrompt(this.store.get(id)) && this.autoPromptsSoFar(id) < MAX_AUTO_PROMPTS;
    const news = startsTurns ? 'starts your next turn' : 'tells the user, not you,';
    return { text: `Babysit is watching ${watched.url}. Loom ${news} when a check fails, a comment arrives or a rebase is needed. Don't poll it yourself: end your turn.`, isError: false };
  }

  setAutoPrompt({ id, on }: Commands['sessions.setAutoPrompt']['params']): void {
    checkTrueOrFalse(on, 'Whether auto-prompt is on');
    this.assertCanPrompt(id);
    this.store.update(id, { autoPrompt: on || undefined });
  }

  setAutoMerge({ id, on }: Commands['sessions.setAutoMerge']['params']): void {
    checkTrueOrFalse(on, 'Whether auto-merge is on');
    const session = this.store.get(id);
    if (session.status === 'archived') throw new UserError('This Session is archived.');
    if (on && session.mergeRequestState !== 'open') throw new UserError('This Session has no open Merge request.');
    if (on && session.babysitOff) throw new UserError('Auto-merge needs Babysit on.');
    this.store.update(id, { autoMerge: on || undefined });
  }

  async autoMergeFailed(id: number, message: string, { turnOff }: { turnOff: boolean }): Promise<void> {
    if (!this.store.has(id)) return;
    await this.transcripts.load(id);
    if (this.shuttingDown || !this.store.has(id)) return;
    if (turnOff) this.store.update(id, { autoMerge: undefined });
    this.transcripts.endStreaming(id);
    this.transcripts.add(id, { kind: 'error', message, source: 'auto-merge' });
    if (this.store.get(id).status !== 'archived' && !this.inRun(id)) this.setStatus(id, { status: 'waiting', waitingReason: 'error', error: message });
  }

  private autoPromptsSoFar(id: number): number {
    return this.autoPromptsInARow.get(id) ?? 0;
  }

  private setAutoPrompts(id: number, count: number): void {
    this.autoPromptsInARow.set(id, count);
    this.store.saveRowOnly(id, { auto_prompts_in_a_row: count });
  }

  private resetAutoPrompts(id: number): void {
    if (this.autoPromptsSoFar(id) > 0) this.setAutoPrompts(id, 0);
  }

  private forgeCli(id: number): string | undefined {
    const kind = this.options.project(this.store.get(id).projectId)?.forge.kind;
    return kind && FORGE_CLI[kind];
  }

  private async stopAgent(id: number): Promise<void> {
    await this.scripts.get(id)?.stop('loom');
    await this.userCommands.stopAll(id, 'loom');
    this.backgroundGone(id);
    this.endRun(id);
    const agent = this.live.get(id);
    this.live.delete(id);
    await agent?.close();
    await (await this.launching.get(id))?.close();
  }

  setUnread({ id, unread }: { id: number; unread: boolean }): boolean {
    const { status } = this.store.get(id);
    if (unread && (status === 'archived' || this.archiving.has(id))) return false;
    this.writeUnread(id, unread);
    return true;
  }

  private writeUnread(id: number, unread: boolean): void {
    this.store.update(id, { unread });
  }

  pin({ id, pinned }: Commands['sessions.pin']['params']): void {
    if (pinned && this.store.get(id).status === 'archived') throw new UserError("An archived Session can't be pinned.");
    this.store.update(id, { pinned: pinned || undefined });
  }

  rename({ id, title }: Commands['sessions.rename']['params']): void {
    const session = this.store.get(id);
    if (!this.options.project(session.projectId)) throw new UserError("This Session's Project was removed, so it can't be renamed.");
    const trimmed = typeof title === 'string' ? title.trim() : '';
    if (!trimmed) throw new UserError('A Session needs a title.');
    this.store.update(id, { title: trimmed });
  }

  loomToolsSwitched(): void {
    for (const id of this.live.keys()) this.restartIfToolsChanged(id);
  }

  nestedSessionsSwitched(): void {
    this.loomToolsSwitched();
    for (const { id } of this.list()) this.nestedSessionInbox.waiting(id);
  }

  private restartIfToolsChanged(id: number): void {
    if (this.toolsLaunched.get(id) === this.toolsOffered()) return;
    this.toolsChanged.add(id);
    this.restartForTools(id);
  }

  private toolsOffered(): string {
    return [this.options.nestedSessions() && 'nested sessions', this.options.browser.on() && 'browser'].filter(Boolean).join(', ');
  }

  private restartForTools(id: number, { startingRun = false } = {}): void {
    if (!this.toolsChanged.has(id)) return;
    if (!this.live.has(id)) return void this.toolsChanged.delete(id);
    if (!startingRun && (this.inRun(id) || this.betweenRuns.has(id))) return;
    if (this.switching.has(id) || this.runningInBackground(id) > 0) return;
    this.toolsChanged.delete(id);
    this.closeAgent(id, "restart its agent with Loom's tools switched");
  }

  linkIssue({ id, issue }: Commands['sessions.linkIssue']['params']): void {
    const session = this.store.get(id);
    if (!this.options.project(session.projectId)) throw new UserError("This Session's Project was removed, so it can't be linked to an issue.");
    checkIssue(issue);
    const link = { number: issue.number, url: issue.url };
    this.store.update(id, { issue: link });
  }

  unlinkIssue({ id }: Commands['sessions.unlinkIssue']['params']): void {
    const session = this.store.get(id);
    if (!this.options.project(session.projectId)) throw new UserError("This Session's Project was removed, so its issue can't be unlinked.");
    if (!session.issue) return;
    this.store.update(id, { issue: undefined });
  }

  snooze(params: Commands['sessions.snooze']['params']): void {
    this.assertSetUp(params.id);
    this.snoozes.snooze(params);
  }

  archiveLeftWaiting(): Promise<void> {
    return this.snoozes.archiveLeftWaiting();
  }

  private isLeftWaiting(session: Session): boolean {
    const { id, status, snoozedUntil, mergeRequestState } = session;
    if (status !== 'waiting' || inRunOrAsking(session) || snoozedUntil !== undefined || mergeRequestState === 'open' || awaitsWorktree(session) || this.userCommands.isRunning(id)) return false;
    return !this.archiving.has(id) && !this.deleting.has(id) && !this.reopening.has(id);
  }

  async lookUpBranches(environmentId: string): Promise<void> {
    await Promise.all(this.unarchivedIn(environmentId).map((id) => this.git.lookUpBranch(id)));
  }

  async lookUpGitOf(projectId: number): Promise<void> {
    const live = this.list().filter((s) => s.projectId === projectId && s.status !== 'archived');
    await Promise.all(live.map(({ id }) => this.lookUpGit(id)));
  }

  continueDueAtLimitResets(environmentId: string): void {
    this.limitContinues.continueDue(this.unarchivedIn(environmentId));
  }

  private unarchivedIn(environmentId: string): number[] {
    return this.list()
      .filter((s) => s.status !== 'archived' && this.options.project(s.projectId)?.checkout.environmentId === environmentId)
      .map((s) => s.id);
  }

  subscribeAgentRun(id: number, listener: (run: AgentRun | null) => void): () => void {
    return this.agentRunOf(id).subscribe(listener);
  }

  private agentRunOf(id: number): Topic<AgentRun | null> {
    const known = this.agentRuns.get(id);
    if (known) return known;
    const topic = new Topic<AgentRun | null>(null);
    this.agentRuns.set(id, topic);
    return topic;
  }

  private restartWorkingTime(id: number): void {
    const now = this.options.clock.now();
    this.agentRunOf(id).set({ workingSince: now, lastOutputAt: now });
  }

  private outputCame(id: number): void {
    const agentRun = this.agentRunOf(id);
    const now = this.options.clock.now();
    if (agentRun.value && now - agentRun.value.lastOutputAt >= OUTPUT_PUBLISHED_EVERY_MS) agentRun.set({ ...agentRun.value, lastOutputAt: now });
  }

  subscribeTranscript(id: number, listener: (items: TranscriptItem[]) => void): () => void {
    if (this.store.get(id).status !== 'archived') void this.git.lookUpBranch(id).then(() => this.diffs.lookUpStat(id));
    const loaded = this.transcripts.loaded(id);
    if (loaded) return loaded.subscribe(listener);
    let unsubscribe: (() => void) | undefined;
    let cancelled = false;
    this.transcripts.load(id).then(
      (topic) => {
        if (!cancelled) unsubscribe = topic.subscribe(listener);
      },
      (error: unknown) => console.error(`could not read Session ${id}'s transcript:`, error),
    );
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }

  environmentRestarted(environmentId: string): void {
    if (this.shuttingDown) return;
    for (const id of [...this.live.keys()]) {
      if (this.options.project(this.store.get(id).projectId)?.checkout.environmentId !== environmentId) continue;
      this.agentLost(id, ENVIRONMENT_RESTARTED, { source: 'environment', evenIfWaiting: true });
    }
  }

  private agentLost(id: number, error: string, failure: Failure): void {
    this.live.delete(id);
    this.subagents.endAll(id);
    this.fail(id, error, failure);
    this.backgroundGone(id);
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    await Promise.all([this.userCommands.shutdown(), ...[...this.scripts.values()].map((script) => script.stop('loom'))]);
    this.snoozes.shutdown();
    this.limitContinues.shutdown();
    for (const handle of this.idleStops.values()) this.options.clock.clearTimeout(handle);
    this.idleStops.clear();
    for (const handle of this.stuckWatches.values()) this.options.clock.clearTimeout(handle);
    this.stuckWatches.clear();
    this.transcripts.checkpointAll();
    this.subagents.checkpointAll();
    this.usage.shutdown(this.options.clock.now());
    await this.flush();
  }

  private async run(id: number, { text, attachments }: Message): Promise<void> {
    this.startRun(id);
    this.leaveBetweenRuns(id);
    this.restartForTools(id, { startingRun: true });
    let agent = this.live.get(id);
    if (!agent) {
      try {
        agent = await this.open(id);
      } catch (error) {
        if (!(error instanceof ResumeRefused)) return this.fail(id, (error as Error).message, { source: 'start' });
        this.store.update(id, { agentSessionId: undefined });
        return this.fail(id, `${error.message}. The next prompt starts a new conversation.`, { source: 'start' });
      }
    }
    await this.switched(id);
    if (!this.store.has(id)) return;
    const { model, effort, primaryAgent } = this.store.get(id);
    try {
      await agent.configure({ model, effort, primaryAgent });
    } catch (error) {
      this.fail(id, (error as Error).message, { source: 'start' });
      return;
    }
    this.keepPrimaryAgent(id);
    this.runModels.set(id, this.modelOf(id));
    let files: PromptFile[];
    let given: GivenContext | undefined;
    try {
      given = await this.forks.contextFor(id, text);
      files = await this.deliver(id, [...(attachments ?? []), ...(given?.file ? [given.file] : [])]);
    } catch (error) {
      const interruption = this.runs.get(id)?.interruption;
      if (interruption) return this.interrupted(id, interruption);
      this.fail(id, (error as Error).message, { source: 'start' });
      return;
    }
    const interruption = this.runs.get(id)?.interruption;
    if (interruption) return this.interrupted(id, interruption);
    this.runCards.prompted(id, text);
    if (given) this.forks.handedOver(id);
    agent.prompt({ ...(given && { context: given.textWith(given.file && files.at(-1)?.path) }), text, files });
  }

  private leaveBetweenRuns(id: number): void {
    if (!this.betweenRuns.delete(id)) return;
    this.backgroundChanged(id);
    this.watchStuck(id);
  }

  private async deliver(id: number, attachments: Attachment[] | undefined): Promise<PromptFile[]> {
    if (!attachments?.length) return [];
    const environment = this.environmentOf(this.store.get(id));
    const delivering = new AbortController();
    this.delivering.set(id, delivering);
    try {
      return await this.options.attachments.deliver(id, attachments, { request: environment.request, folder: environment.attachmentsDir(), local: environment.local }, delivering.signal);
    } catch (error) {
      throw new Error(`Loom could not give ${this.store.get(id).agent} the attachments: ${(error as Error).message}`, { cause: error });
    } finally {
      if (this.delivering.get(id) === delivering) this.delivering.delete(id);
    }
  }

  answerToolCall(call: ToolCall): Promise<ToolAnswer> {
    return this.nestedSessionTools.answer(call);
  }

  private loomToolsOf(session: Session, bridgeAddress: string | undefined): Pick<LoomTools, 'env' | 'instructions'> {
    this.toolsLaunched.set(session.id, this.toolsOffered());
    const usersInstructions = this.options.project(session.projectId)?.delegationInstructions || this.options.delegationInstructions() || undefined;
    const instructions = [
      SESSION_INSTRUCTIONS,
      ...(this.options.browser.on() ? [BROWSER_INSTRUCTIONS] : []),
      ...(this.options.nestedSessions() ? [delegationInstructions(usersInstructions)] : []),
    ].join('\n\n');
    return { ...(bridgeAddress && { env: this.nestedSessionTools.env(session, bridgeAddress) }), instructions };
  }

  private async open(id: number): Promise<AgentSession> {
    const session = this.store.get(id);
    const environment = this.environmentOf(session);
    await environment.ready();
    await this.closing.get(id);
    const launch = launchRecovering(environment, session.agent, () => this.launch(id, session, environment));
    const launched = launch.then(({ launched }) => launched.agent).catch(() => undefined);
    this.launching.set(id, launched);
    try {
      return await this.registered(id, session, await launch);
    } finally {
      if (this.launching.get(id) === launched) this.launching.delete(id);
    }
  }

  private async registered(id: number, session: Session, { launched: { agent, fork }, recovered }: { launched: Launched; recovered: boolean }): Promise<AgentSession> {
    while (this.archiving.has(id)) await this.archiving.get(id)!.catch(() => {});
    if (!this.store.has(id) || this.store.get(id).status === 'archived') {
      await agent.close();
      throw new UserError(this.store.has(id) ? 'This Session is archived.' : 'This Session was deleted.');
    }
    this.live.set(id, agent);
    if (this.toolsLaunched.get(id) !== this.toolsOffered()) this.toolsChanged.add(id);
    if (agent.id !== this.store.get(id).agentSessionId) this.usage.newConversation(id, fork?.costFrom);
    this.store.update(id, { agentSessionId: agent.id, canStopSubagents: agent.stopSubagent ? true : undefined });
    if (fork) this.forks.handedOver(id);
    if (recovered) this.options.onAgentRecovered?.({ sessionId: id, agent: session.agent });
    return agent;
  }

  private async launch(id: number, session: Session, environment: SessionEnvironment): Promise<Launched> {
    const fork = session.agentSessionId === undefined ? await this.forks.native(session) : undefined;
    if (!fork) return { agent: await this.openAgent(id, session, environment) };
    try {
      return { agent: await this.openAgent(id, session, environment, fork.conversation), fork };
    } catch (error) {
      if (!(error instanceof ForkRefused)) throw error;
      console.error(`could not fork the conversation of Session ${fork.sourceId} for Session ${id}, so it is told what was said:`, error);
      return { agent: await this.openAgent(id, session, environment) };
    }
  }

  private async openAgent(id: number, session: Session, environment: SessionEnvironment, fork?: ConversationFork): Promise<AgentSession> {
    let opened: AgentSession | undefined;
    const executable = environment.bridgeExecutable();
    const loomTools = this.loomToolsOf(session, environment.bridgeAddress());
    opened = await this.adapterOf(session).open({
      environment,
      workingCopy: session.workingCopy.path,
      tempDir: environment.tempDir(),
      attachmentsDir: environment.attachmentsDir(),
      approvals: this.options.approvals(),
      ...(executable ? { loomTools: { command: executable, args: ['mcp'], ...loomTools } } : {}),
      ...(session.primaryAgent ? { primaryAgent: session.primaryAgent } : {}),
      ...(session.agentSessionId ? { resume: session.agentSessionId } : {}),
      ...(fork ? { fork } : {}),
      onEvent: (event) => {
        if (!this.store.has(id) || (opened && this.live.get(id) !== opened)) return;
        this.onAgentEvent(id, event);
      },
    });
    return opened;
  }

  private onAgentEvent(id: number, event: AgentEvent): void {
    if (this.usage.record(id, event)) return;
    if (this.shuttingDown || this.store.get(id).status === 'archived') return;
    this.watchStuck(id);
    this.outputCame(id);
    if (this.isStuck(id) && !SETTLING_EVENTS.has(event.type)) this.setStatus(id, { status: 'working' });
    const interruption = this.runs.get(id)?.interruption;
    if (interruption && (event.type === 'question-asked' || event.type === 'trust-asked' || event.type === 'approval-asked') && !('subagentId' in event && event.subagentId)) return this.live.get(id)?.cancel();
    switch (event.type) {
      case 'run-started':
        if (!event.background || (event.background === 'expected' && this.lastRunFailed(id))) return;
        this.leaveBetweenRuns(id);
        if (!this.runs.has(id)) this.startRun(id, { background: true });
        this.runModels.set(id, this.modelOf(id));
        if (this.store.get(id).status !== 'working' && !this.asks.has(id)) this.setStatus(id, { status: 'working' });
        return;
      case 'subagent-status':
        if (!this.subagents.report(id, event.subagent)) return;
        if (event.subagent.status !== 'running') this.expireAsks(id, event.subagent.subagentId);
        return this.backgroundChanged(id);
      case 'background-commands':
        if (event.running === 0) this.backgroundCommands.delete(id);
        else this.backgroundCommands.set(id, event.running);
        return this.backgroundChanged(id);
      case 'subagent-event':
        return this.subagents.event(id, event.subagentId, 'toolCallId' in event.event ? this.browserCalls.told(id, event.event, event.subagentId) : event.event);
      case 'config':
        return this.configured(id, event.config);
      case 'commands':
        return this.agentCommandsOf(id).set(event.commands);
      case 'usage': {
        if (event.limits) this.usage.reportLimits(id, event.limits);
        this.runCards.contextUsed(id, event.used);
        return this.store.update(id, { context: { used: event.used, size: event.size } });
      }
      case 'text-delta':
        return this.appendText(id, 'agent', event.text, event.messageId);
      case 'thinking-delta':
        return this.appendText(id, 'thinking', event.text);
      case 'image':
        if (!this.inRun(id)) return;
        return this.agentImages.received(id, event.image);
      case 'plan':
        if (!this.inRun(id)) return;
        return this.runCards.plan(id, event.entries);
      case 'compaction':
        if (!this.inRun(id)) return;
        return this.runCards.compaction(id, event);
      case 'compaction-summary':
        if (!this.inRun(id)) return;
        return this.runCards.compactionSummary(id, event);
      case 'tool-started':
      case 'tool-updated':
        if (!this.inRun(id)) return;
        return this.toolReported(id, event);
      case 'question-asked': {
        const subagent = this.askingSubagent(id, event.subagentId);
        if (subagent === null || (!subagent && !this.mayAsk(id))) return this.live.get(id)?.answer(event.requestId, { kind: 'question', answer: null });
        return this.ask(id, event.requestId, withoutUndefined({ kind: 'question' as const, message: event.message, fields: event.fields, state: 'asked' as const, subagent }));
      }
      case 'trust-asked': {
        if (!this.inRun(id)) return;
        const trusted = this.options.projectTrust.get(this.store.get(id).projectId);
        if (trusted !== undefined) return void this.live.get(id)?.answer(event.requestId, { kind: 'trust', trusted });
        return this.ask(id, event.requestId, { kind: 'trust', message: event.message, state: 'asked' });
      }
      case 'approval-asked': {
        const subagent = this.askingSubagent(id, event.subagentId);
        if (subagent === null || (!subagent && !this.mayAsk(id))) return this.live.get(id)?.answer(event.requestId, { kind: 'approval', approved: false });
        return void this.askApproval(id, event.requestId, event.action, subagent).catch((error: unknown) => console.error(`could not ask Session ${id}'s approval:`, error));
      }
      case 'run-settled': {
        if (event.background && !this.runs.get(id)?.background) return;
        if (interruption) return this.interrupted(id, interruption);
        const followUp = this.denyMessages.get(id);
        this.endRun(id);
        this.transcripts.markRunEnd(id);
        this.afterTurn(id);
        if (this.sendPending(id, followUp)) return;
        return this.runEnded(id, 'finished');
      }
      case 'run-failed':
        if (interruption) return this.interrupted(id, interruption);
        this.fail(id, event.error, { source: 'run', limitResetsAt: event.limitResetsAt });
        return this.afterTurn(id);
      case 'closed':
        this.agentLost(id, event.error ?? `${this.store.get(id).agent} stopped`, { source: 'agent' });
    }
  }

  private askingSubagent(id: number, subagentId: string | undefined): AskingSubagent | undefined | null {
    if (subagentId === undefined) return undefined;
    const subagent = this.subagents.find(id, subagentId);
    return subagent?.status === 'running' ? { id: subagent.id, description: subagent.description } : null;
  }

  usageFiling(id: number): UsageFiling | undefined {
    return this.usage.filing(id);
  }

  addUsage(id: number, tokens: TokenCounts, cost: number | null): void {
    this.usage.add(id, tokens, cost);
  }

  addSubagentUsage(id: number, subagentId: string, tokens: TokenCounts): void {
    this.usage.addSubagent(id, subagentId, tokens);
  }

  private configured(id: number, agentConfig: AgentConfig): void {
    const before = this.store.get(id).agentConfig?.primaryAgent;
    this.store.update(id, { agentConfig });
    if (this.live.has(id) && before !== agentConfig.primaryAgent) this.keepPrimaryAgent(id);
  }

  private keepPrimaryAgent(id: number): void {
    const { agentConfig, primaryAgent, primaryAgentFixed } = this.store.get(id);
    const running = agentConfig?.primaryAgent;
    if (primaryAgentFixed || running === undefined || running === primaryAgent) return;
    this.store.update(id, { primaryAgent: running });
  }

  private modelOf(id: number): string {
    const session = this.store.get(id);
    return session.model ?? session.agentConfig?.model ?? DEFAULT_MODEL;
  }

  private afterTurn(id: number): void {
    const looking = this.options.findsGit(this.store.get(id).projectId).catch(() => {}).then(() => this.lookUpGit(id));
    this.afterTurns.set(id, looking);
    void looking.finally(() => {
      if (this.afterTurns.get(id) === looking) this.afterTurns.delete(id);
    });
  }

  private async lookUpGit(id: number): Promise<void> {
    await this.git.lookUpBranch(id);
    await Promise.all([this.diffs.lookUpStat(id), this.mergeRequests.lookUp(id)]);
  }

  private sendPending(id: number, denyMessage: string | undefined): boolean {
    const next = denyMessage ? { text: denyMessage } : this.queue.dequeue(id);
    if (next) this.sendNext(id, messageOf(next));
    return !!next;
  }

  private sendNext(id: number, message: Message): void {
    const notifications = isSlashCommand(message.text) ? [] : this.nestedSessionInbox.take(id);
    const prompt = { ...message, ...(notifications.length > 0 && { notifications }) };
    this.transcripts.add(id, { kind: 'user', ...prompt });
    this.setStatus(id, { status: 'working' });
    void this.run(id, { ...message, text: this.agentTextOf(id, prompt) });
  }

  private agentTextOf(id: number, prompt: Parameters<typeof promptTextOf>[0] & Pick<Message, 'userCommands'>): string {
    const { parentId } = this.store.get(id);
    const results = prompt.userCommands?.length ? this.userCommands.promptOf(id, prompt.userCommands) : '';
    const said = promptTextOf(prompt, parentId === undefined ? undefined : (this.store.find(parentId) ?? { id: parentId }));
    const text = [results, said].filter(Boolean).join('\n\n');
    const failure = this.scriptFailures.get(id);
    if (failure === undefined) return text;
    this.scriptFailures.delete(id);
    return `${scriptFailureNote(failure)}\n\n${text}`;
  }

  private reportTurn(parentId: number, report: DelegationReport): boolean {
    const lastStartOrEnd = this.transcripts.loaded(parentId)?.value.findLast((item) => item.kind === 'user' || (item.kind === 'agent' && item.endedRun));
    if (lastStartOrEnd?.kind !== 'user') return false;
    this.transcripts.replace(parentId, { ...lastStartOrEnd, report });
    return true;
  }

  private news(id: number, reason: WaitingReason): void {
    const session = this.store.get(id);
    if (withUserCommandsRunning(session) === session) this.options.onNews?.(id, reason);
    if (!this.mergeRequestEnding.has(id)) this.nestedSessionInbox.tell(session, notificationOf(session, reason, this.transcripts.loaded(id)?.value ?? []));
  }

  private takesNotifications(id: number): boolean {
    const session = this.store.find(id);
    if (!this.options.nestedSessions() || !session || session.status !== 'waiting' || session.worktreeMissing || endedEarly(session)) return false;
    return !this.inRun(id) && !this.archiving.has(id) && !this.deleting.has(id) && !this.removing.has(session.projectId);
  }

  private ask(id: number, asker: Asker, card: AskCard): void {
    this.transcripts.endStreaming(id);
    this.transcripts.add(id, card);
    const seq = this.transcripts.of(id).value.length - 1;
    let asked = this.asks.get(id);
    if (!asked) this.asks.set(id, (asked = new Map()));
    asked.set(seq, asker);
    this.setStatus(id, { status: 'waiting', ...askedBy(card) });
  }

  private showLatestAsk(id: number): void {
    const latest = [...(this.asks.get(id)?.keys() ?? [])].at(-1);
    const card = latest === undefined ? undefined : this.transcripts.of(id).value[latest];
    if (card?.kind === 'question' || card?.kind === 'trust' || card?.kind === 'approval') {
      this.limitContinues.clear(id);
      this.store.update(id, { ...askedBy(card), error: undefined, continuesAt: undefined });
    }
  }

  diff(id: number, scope: DiffScope = 'all'): Promise<DiffSummary> {
    return this.diffs.diff(id, scope);
  }

  diffFingerprint(id: number): Promise<string> {
    return this.diffs.fingerprint(id);
  }

  diffBases(id: number): Promise<string[]> {
    return this.diffs.bases(id);
  }

  setDiffBase(id: number, base: string): Promise<void> {
    return this.diffs.setBase(id, base);
  }

  diffFile(id: number, path: string, scope: DiffScope = 'all'): Promise<FileDiff | null> {
    return this.diffs.file(id, path, scope);
  }

  private toolReported(id: number, event: ToolEvent): void {
    this.pages.toolReported(id, this.browserCalls.told(id, event));
    this.linkCalls.notice(id, event);
  }

  private linkNamed(id: number, tool: LinkTool, named: string): void {
    const [linked, refusal] =
      tool === 'merge-request'
        ? [this.mergeRequests.link({ id, mergeRequest: named }), (reason: string): NewItem => ({ kind: 'merge-request-refused', mergeRequest: named, reason })]
        : [this.options.linkNamedIssue(id, named), (reason: string): NewItem => ({ kind: 'issue-refused', issue: named, reason })];
    const settled = linked.catch((error: unknown) => {
      if (this.shuttingDown || this.store.get(id).status === 'archived') return;
      this.transcripts.endStreaming(id);
      this.transcripts.add(id, refusal((error as Error).message));
    });
    if (tool === 'merge-request') this.linking.set(id, Promise.all([this.linking.get(id), settled]));
  }

  leftoverWorktrees(): Promise<LeftoverWorktree[]> {
    return this.claims.leftovers();
  }

  removeLeftover(params: Commands['worktrees.removeLeftover']['params']): Promise<RemoveLeftoverResult> {
    return this.claims.removeLeftover(params);
  }

  private environmentOf(session: Pick<Session, 'projectId'>): SessionEnvironment {
    const environmentId = this.options.project(session.projectId)?.checkout.environmentId;
    const environment = environmentId === undefined ? undefined : this.options.environment(environmentId);
    if (!environment) throw new Error(`unknown Environment "${environmentId}"`);
    return environment;
  }

  private fail(id: number, error: string, { source, evenIfWaiting = false, limitResetsAt }: Failure): void {
    if (this.shuttingDown || !this.store.has(id)) return;
    const { status } = this.store.get(id);
    const inRun = this.inRun(id) || (this.betweenRuns.has(id) && !this.isOnLastRunsError(id));
    if (!inRun && !(evenIfWaiting && status === 'waiting')) return;
    this.leaveBetweenRuns(id);
    this.endRun(id);
    this.transcripts.add(id, { kind: 'error', message: error, source, ...(inRun ? {} : { betweenRuns: true as const }), ...(limitResetsAt === undefined ? {} : { limitResetsAt }) });
    this.setStatus(id, { status: 'waiting', waitingReason: 'error', error });
    if (this.runningInBackground(id) === 0) return;
    this.betweenRuns.set(id, { waitingReason: 'error', error });
    this.backgroundChanged(id);
  }

  private appendText(id: number, kind: 'agent' | 'thinking', text: string, messageId?: string): void {
    this.transcripts.appendText(id, kind, text, () => {
      const model = this.runModels.get(id);
      const { agentConfig } = this.store.get(id);
      const running = agentConfig?.primaryAgent;
      return { ...(running ? { primaryAgent: primaryAgentName(agentConfig?.primaryAgents, running) } : {}), ...(model && model !== DEFAULT_MODEL ? { model } : {}) };
    }, messageId);
  }

  private startRun(id: number, run: Run = {}): void {
    this.runs.set(id, run);
    this.options.browser.runStarted(id);
    this.restartWorkingTime(id);
  }

  private endRun(id: number): void {
    this.runs.delete(id);
    this.agentRuns.get(id)?.set(null);
    this.transcripts.endStreaming(id);
    const items = this.transcripts.of(id).value;
    const asked = [...(this.asks.get(id) ?? [])];
    const kept = new Map(asked.filter(([seq]) => this.fromRunningSubagent(id, items[seq])));
    for (const [seq, asker] of asked) if (!kept.has(seq) && typeof asker === 'function') asker({ decision: 'unasked' });
    if (kept.size) this.asks.set(id, kept);
    else this.asks.delete(id);
    this.approvedCalls.delete(id);
    this.denyMessages.delete(id);
    this.linkCalls.endRun(id);
    this.pages.endRun(id);
    this.browserCalls.endRun(id);
    this.agentImages.endRun(id);
    this.runCards.endRun(id);
    this.transcripts.endGoingItems(id, kept);
  }

  private fromRunningSubagent(id: number, item: TranscriptItem | undefined): boolean {
    const subagent = (item?.kind === 'question' || item?.kind === 'approval') && item.state === 'asked' ? item.subagent : undefined;
    return !!subagent && this.subagents.find(id, subagent.id)?.status === 'running';
  }

  private setStatus(id: number, { status, waitingReason, asks, error }: StatusChange): void {
    const updatedAt = this.options.clock.now();
    const unread = status === 'waiting';
    const was = this.store.get(id);
    this.usage.statusChanged(id, status, waitingReason, updatedAt);
    if (status === 'waiting' && waitingReason === 'stuck' && !(was.status === 'waiting' && was.waitingReason === 'stuck')) {
      this.store.write((trx) => trx.updateTable('sessions').set((eb) => ({ stuck_count: eb('stuck_count', '+', 1) })).where('id', '=', id).execute());
    }
    if (status === 'archived' && was.status !== 'archived') this.store.saveRowOnly(id, { archived_at: updatedAt });
    if (status !== 'archived' && was.status === 'archived') {
      this.store.saveRowOnly(id, { archived_at: null });
      this.nestedSessionInbox.archiveUndone(was);
    }
    this.snoozes.clearWake(id);
    this.limitContinues.clear(id);
    const movesOn = status === 'working' || (was.status === 'archived' && status !== 'archived');
    if (!this.archiving.has(id) && (movesOn || !was.archiving?.error)) this.archiveProgress.clear(id);
    this.store.update(id, { status, waitingReason, asks, error, unread, updatedAt, snoozedUntil: undefined, continuesAt: undefined, ...(status === 'archived' ? { pinned: undefined } : {}) });
    this.watchIdle(id);
    this.watchStuck(id);
    const reason = waitingReason ?? 'finished';
    const again = was.status === 'waiting' && was.waitingReason === reason && reason !== 'feedback';
    if (status === 'waiting' && was.status !== 'archived' && !again) this.news(id, reason);
    if (status === 'waiting') this.nestedSessionInbox.waiting(id);
  }

  private watchStuck(id: number): void {
    const handle = this.stuckWatches.get(id);
    if (handle !== undefined) this.options.clock.clearTimeout(handle);
    this.stuckWatches.delete(id);
    if (this.shuttingDown || this.store.get(id).status !== 'working' || this.betweenRuns.has(id)) return;
    this.stuckWatches.set(
      id,
      this.options.clock.setTimeout(() => {
        this.stuckWatches.delete(id);
        if (!this.shuttingDown && this.store.get(id).status === 'working' && !this.asks.has(id)) this.setStatus(id, { status: 'waiting', waitingReason: 'stuck' });
      }, this.options.stuckAfterMs()),
    );
  }

  private watchIdle(id: number): void {
    const handle = this.idleStops.get(id);
    if (handle !== undefined) this.options.clock.clearTimeout(handle);
    this.idleStops.delete(id);
    if (!this.shuttingDown) this.restartForTools(id);
    if (this.shuttingDown || this.store.get(id).status !== 'waiting' || this.inRun(id) || !this.live.has(id) || this.runningInBackground(id) > 0) return;
    this.idleStops.set(id, this.options.clock.setTimeout(() => this.stopIdle(id), IDLE_STOP_MS));
  }

  private stopIdle(id: number): void {
    this.idleStops.delete(id);
    if (this.shuttingDown || this.store.get(id).status !== 'waiting' || this.inRun(id) || this.runningInBackground(id) > 0) return;
    if (this.switching.has(id)) return;
    this.closeAgent(id, 'stop its idle agent');
  }

  private closeAgent(id: number, why: string): void {
    const agent = this.live.get(id);
    if (!agent) return;
    this.live.delete(id);
    const closed = agent
      .close()
      .catch((error: unknown) => console.error(`could not ${why} in Session ${id}:`, error))
      .finally(() => {
        if (this.closing.get(id) === closed) this.closing.delete(id);
      });
    this.closing.set(id, closed);
  }

  flush(): Promise<void> {
    return this.store.flush();
  }
}

function canAutoPrompt(session: Session): boolean {
  return !!session.autoPrompt && !session.worktreeMissing && !endedEarly(session);
}

function endedEarly({ waitingReason }: Pick<Session, 'waitingReason'>): boolean {
  return waitingReason === 'stopped' || waitingReason === 'error' || waitingReason === 'interrupted';
}

function beingRemoved(project: Pick<Project, 'name'>): Error {
  return new UserError(`The Project "${project.name}" is being removed.`);
}
