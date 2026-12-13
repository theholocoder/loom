import { withoutUndefined } from '../../shared/objects';
import { randomBytes } from 'node:crypto';
import { UserError } from '../../shared/errors';
import type { Transaction } from 'kysely';
import { FORGE_CLI, hasNothingToSend, keepsWhenSaid, isApprovalMode, MAX_AUTO_PROMPTS, MAX_LISTED_FILES, modelNameIn, primaryAgentName, stopsBackgroundCommands, type AgentConfig, type Answer, type BabysitStatus, type EndedMergeRequestState, type MergeRequestState, type ApprovalCategory, type ApprovalDecision, type ApprovalMode, type ApprovalPolicy, type ArchiveResult, type AutoArchiveSettings, type CleanupNotice, type LeftoverWorktree, type RemoveLeftoverResult, type ReopenResult, type SendResult, type Attachment, type CloseSessionParams, type DeleteResult, type EndedBranch, type MergeRequestEnded, branchToOffer, type Branches, type Commands, type ExistingBranch, type ExistingWorktree, type ExistingWorkingCopy, type MessageComment, type DiffFile, DIFF_SCOPES, type DiffScope, type DiffStat, type DiffSummary, type FileDiff, type ForgeLink, type ForgeStatus, type Highlight, type HighlightCounts, type Issue, type LeadAction, type LeadNotification, type ModelChoice, type AgentPick, type PrimaryAgent, type PlanEntry, type Project, type QueuedMessage, type RemoveProjectResult, type Session, type UnsavedSession, type UnsavedWork, type SessionStatus, type SessionUsage, type TokenCounts, totalTokens, type TranscriptItem, type WaitingReason, type WorkingCopyKind } from '../../shared/api';
import { issueBranch, suggestBranch } from '../../shared/branches';
import { countText } from '../../shared/counted';
import { ResumeRefused, type AgentEnvironment, type AgentEvent, type AgentSession, type ApprovalAction, type LoomTools, type PromptFile, type ScriptCall, type Steered } from '../agents/adapter';
import { checkTrueOrFalse } from '../../shared/checks';
import type { Clock, TimerHandle } from '../clock';
import { exec, type ExecResult } from '../environments/exec';
import { GIT_TIMEOUT_MS } from '../projects/forge';
import type { FeedbackDelivery } from './babysit';
import { diffCommentBlocks } from './diff-comment-prompt';
import { feedbackPrompt } from './feedback-prompt';
import { findMergeRequest, isPageOf, mergeRequestForge, mergeRequestNamed, viewMergeRequest, type FoundMergeRequest } from '../projects/merge-requests';
import type { LoomDatabase } from '../storage/database';
import type { EventsTable, Schema, SessionKind, SessionsTable } from '../storage/schema';
import { Topic } from '../topic';
import { WorkingCopyDiff } from './diff';
import { branchWhere, commitWork, createWorktree, deleteBranch, keptBranch, expandRoot, worktreesUnder, findWorktree, listBranches, listFiles, pathExists, removeWorktree, unsavedWork, type GitEnvironment } from './working-copies';
import { pageDocument } from '../../shared/pages';
import { embedImages, imageReader, inputWithoutHtml, isRenderTool, renderedPage, type RenderedPage } from './pages';
import { capToolDiffs, capToolOutput } from './tool-output';
import { checkAnswer } from '../../shared/answers';
import { goingOn } from '../../shared/going-on';
import { classifyApproval, mayPush, type ApprovalContext, type ApprovalVerdict } from './approvals';
import { samePath } from '../../shared/paths';
import { checkAttachments, type Attachments } from './attachments';
import { recordSpan, recordTurn } from '../usage/usage';
import { Subagents } from './subagents';
import { LeadTools, type LeadsSessionRequest, type MessageDelivery, type StartedSession } from './lead-tools';
import { leadInstructions } from './lead-instructions';
import { messageNotification, notificationOf, notificationsPrompt, promptTextOf } from './lead-notifications';
import { LEAD_NOTIFIED_TURNS_MAX } from '../../shared/leads';
import type { LeadAnswer, LeadCall } from '../environments/bridge-connection';
import type { AskingSubagent, SubscriptionLimitReport, NewAttachment, Subagent } from '../../shared/api';
import type { Agents } from '../agents/registry';

export interface SessionsOptions {
  db: LoomDatabase;
  clock: Clock;
  agents: Agents;
  project: (id: number) => Project | undefined;
  projects: () => Project[];
  newSessionAgent: (projectId: number) => Promise<string>;
  adoptDefaultAgent: (projectId: number, agent: string) => Promise<void>;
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
  leadInstructions: () => string;
  leadRunningLimit: () => number;
  agentOn: (agent: string) => boolean;
  namedIssue: (projectId: number, issue: string) => Promise<Issue>;
  stuckAfterMs: () => number;
  offered: (projectId: number, agent: string) => Promise<{ models: ModelChoice[]; primaryAgents: PrimaryAgent[] }>;
  attachments: Attachments;
  onTurnEnded?: (id: number, throughItem: number) => void;
  linkNamedIssue: (id: number, issue: string) => Promise<void>;
  onNews?: (id: number, reason: WaitingReason) => void;
  usage?: {
    covers(agent: string, environmentId: string): boolean;
    changed(agent: string, environmentId: string): void;
  };
  onLimits?: (agent: string, environmentId: string, limits: SubscriptionLimitReport) => void;
  onCleanup?: (notice: CleanupNotice) => void;
  openHighlights: (id: number) => Highlight[];
  onLeadAction: (action: LeadAction) => void;
}

export interface SessionEnvironment extends AgentEnvironment, GitEnvironment {
  ready(): Promise<void>;
  restart(): Promise<void>;
  tempDir(): string;
  attachmentsDir(): string;
  local: boolean;
  bridgeExecutable(): string | undefined;
  bridgeAddress(): string | undefined;
}

export const ENVIRONMENT_RESTARTED = 'Environment restarted';

const MAX_TITLE_LENGTH = 80;

export const CHECKPOINT_MS = 1000;

export const CONTINUE_PROMPT = 'Loom stopped while you were working. Continue where you left off.';

export const CONTINUE_AFTER_STOP_PROMPT = 'I stopped you partway. Continue where you left off.';

export const continueAfterErrorPrompt = (error: string) => `Your last run failed (${error}). Continue where you left off.`;

export const IDLE_STOP_MS = 10 * 60_000;

const MAX_TIMER_MS = 2 ** 31 - 1;

const DAY_MS = 24 * 60 * 60_000;

export const AUTO_ARCHIVE_CHECK_MS = 60 * 60_000;

type Interruption = { sendNow?: number };
const SETTLING_EVENTS = new Set<AgentEvent['type']>(['run-settled', 'run-failed', 'closed', 'question-asked']);
type StatusChange = { status: SessionStatus; waitingReason?: WaitingReason; error?: string };
const NO_TOKENS: TokenCounts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
const NO_USAGE: SessionUsage = { tokens: 0, reportedCost: 0, workingMs: 0 };
type OpenSpan = { kind: 'run' | 'wait'; since: number; carried?: number };
type Write = (trx: Transaction<Schema>) => Promise<unknown>;
type Message = { text: string; attachments?: Attachment[] };
type UnsavedHandling = Required<Pick<CloseSessionParams, 'discard' | 'commitWork'>>;
const NO_BRANCH_TO_COMMIT_TO = "This Session's worktree is on no branch, so its work can't be committed to one.";
class BranchGone extends Error {
  constructor(readonly branch: string) {
    super(`The branch "${branch}" is gone, here and on origin.`);
  }
}

type NewItem = TranscriptItem extends infer I ? (I extends TranscriptItem ? Omit<I, 'id'> : never) : never;

export class Sessions {
  private readonly perSessionMaps: Array<Map<number, unknown>> = [];
  private readonly perSessionTimerMaps: Array<Map<number, TimerHandle>> = [];
  private readonly sessions = this.perSession<Session>();
  private readonly leadTools = new LeadTools({
    sessions: () => this.sessions.values(),
    runningLimit: () => this.options.leadRunningLimit(),
    start: (lead, request) => this.startLeadsSession(lead, request),
    transcript: (id) => this.transcriptItems(id),
    changes: (id) => this.diff(id),
    openHighlights: (id) => this.options.openHighlights(id),
    send: (id, text) => this.sendFromLead(id, text),
    stop: (id) => this.stop({ id }),
    archive: (id) => this.archiveAsUser({ id }),
    onAction: (action) => this.options.onLeadAction(action),
  });
  private readonly transcripts = this.perSession<Topic<TranscriptItem[]>>();
  private readonly loading = this.perSession<Promise<Topic<TranscriptItem[]>>>();
  private readonly checkpoints = this.perSessionTimers();
  private readonly live = this.perSession<AgentSession>();
  private readonly idleStops = this.perSessionTimers();
  private readonly stuckWatches = this.perSessionTimers();
  private readonly closing = this.perSession<Promise<void>>();
  private readonly diffSummaries = new Map<string, DiffSummary>();
  private readonly archiving = new Map<number, Promise<unknown>>();
  private readonly deleting = new Map<number, Promise<unknown>>();
  private readonly deleted = new Set<number>();
  private readonly reopening = new Map<number, Promise<void>>();
  private readonly archivedFrom = this.perSession<WaitingReason>();
  private readonly removing = new Set<number>();
  private readonly asks = this.perSession<Map<number, string>>();
  private readonly grants = this.perSession<Set<ApprovalCategory>>();
  private readonly approvedCalls = this.perSession<Set<string>>();
  private readonly denyMessages = this.perSession<string>();
  private readonly switching = this.perSession<Promise<void>>();
  private nextQueuedId = 1;
  private readonly interrupting = this.perSession<Interruption>();
  private readonly delivering = this.perSession<AbortController>();
  private pending: Write[] = [];
  private saving: Promise<void> = Promise.resolve();
  private shuttingDown = false;
  private autoArchiveCheck: TimerHandle | undefined;
  private autoArchiving: Promise<void> | undefined;
  private gitQueues = new Map<number, Promise<unknown>>();
  private claimed = new Map<string, number>();
  private readonly mergeRequestLinks = this.perSession<MergeRequestLinkage>();
  private readonly mergeRequestLookups = this.perSession<number>();
  private readonly afterTurns = this.perSession<Promise<unknown>>();
  private readonly renderCalls = this.perSession<Map<string, string | undefined>>();
  private readonly linkCalls = this.perSession<Map<string, LinkTool>>();
  private readonly plans = this.perSession<number>();
  private readonly compactionSummaries = this.perSession<CompactionSummary>();
  private readonly compactionsAwaitingAfter = this.perSession<number>();
  private readonly compactAsked = this.perSession<true>();
  private readonly reportedCosts = this.perSession<number>();
  private readonly costReportedThisTurn = this.perSession<true>();
  private readonly autoPromptsInARow = this.perSession<number>();
  private readonly heldNotifications = this.perSession<LeadNotification[]>();
  private readonly notifiedTurnsInARow = this.perSession<number>();
  private readonly runModels = this.perSession<string>();
  private readonly spans = this.perSession<OpenSpan>();
  private readonly wakes = this.perSessionTimers();
  private readonly wokeAt = this.perSession<number>();
  private readonly betweenRuns = this.perSession<true>();
  private readonly backgroundCommands = this.perSession<number>();
  private readonly subagents: Subagents;

  private constructor(private readonly options: SessionsOptions) {
    this.subagents = new Subagents({ db: options.db, clock: options.clock, write: (write) => this.write(write), checkpointMs: CHECKPOINT_MS });
  }

  private perSession<V>(): Map<number, V> {
    const map = new Map<number, V>();
    this.perSessionMaps.push(map);
    return map;
  }

  private perSessionTimers(): Map<number, TimerHandle> {
    const map = this.perSession<TimerHandle>();
    this.perSessionTimerMaps.push(map);
    return map;
  }

  static async load(options: SessionsOptions): Promise<Sessions> {
    const sessions = new Sessions(options);
    const rows = await options.db.selectFrom('sessions').selectAll().execute();
    for (const row of rows) {
      sessions.sessions.set(row.id, sessions.withCapabilities(fromRow(row)));
      if (row.merge_request_branch !== null) sessions.mergeRequestLinks.set(row.id, { branch: row.merge_request_branch, byHand: row.merge_request_by_hand === 1 });
      if (row.reported_cost !== null) sessions.reportedCosts.set(row.id, row.reported_cost);
      if (row.woke_at !== null) sessions.wokeAt.set(row.id, row.woke_at);
      if (row.auto_prompts_in_a_row > 0) sessions.autoPromptsInARow.set(row.id, row.auto_prompts_in_a_row);
      if (row.held_notifications !== null) sessions.heldNotifications.set(row.id, JSON.parse(row.held_notifications) as LeadNotification[]);
      if (row.notified_turns_in_a_row > 0) sessions.notifiedTurnsInARow.set(row.id, row.notified_turns_in_a_row);
    }
    await sessions.loadUsage();
    await sessions.subagents.load();
    const queued = await options.db.selectFrom('queued_messages').selectAll().orderBy('id').execute();
    for (const { id, session_id, text, attachments } of queued) {
      const session = sessions.sessions.get(session_id);
      const message: QueuedMessage = attachments ? { id, text, attachments: JSON.parse(attachments) as Attachment[] } : { id, text };
      if (session) sessions.sessions.set(session_id, { ...session, queue: [...(session.queue ?? []), message] });
      sessions.nextQueuedId = Math.max(sessions.nextQueuedId, id + 1);
    }
    const now = options.clock.now();
    const carried = new Map(rows.map((row) => [row.id, row.wait_carried_ms]));
    for (const session of sessions.list()) {
      if (spanOf(session.status, session.waitingReason) === 'wait') sessions.spans.set(session.id, { kind: 'wait', since: now, carried: carried.get(session.id) || undefined });
    }
    for (const session of sessions.list()) {
      if (!inRunOrAsking(session)) continue;
      await sessions.loadTranscript(session.id);
      sessions.endRun(session.id);
      sessions.addItem(session.id, { kind: 'interruption', by: 'quit' });
      sessions.setStatus(session.id, { status: 'waiting', waitingReason: 'interrupted' });
    }
    for (const session of sessions.list()) if (session.snoozedUntil !== undefined) sessions.watchWake(session.id);
    await sessions.flush();
    sessions.scheduleAutoArchiveCheck();
    return sessions;
  }

  private async loadUsage(): Promise<void> {
    const { db } = this.options;
    const [buckets, runs] = await Promise.all([
      db
        .selectFrom('usage_buckets')
        .select((eb) => [
          'session_id',
          eb.fn.sum<number>(eb(eb(eb(eb('input_tokens', '+', eb.ref('output_tokens')), '+', eb.ref('cache_read_tokens')), '+', eb.ref('cache_write_tokens')), '+', eb.ref('reasoning_tokens'))).as('tokens'),
          eb.fn.sum<number>('cost').as('cost'),
          eb.fn.max<number>(eb('cost', 'is', null)).as('costUnknown'),
        ])
        .groupBy('session_id')
        .execute(),
      db
        .selectFrom('session_spans')
        .select((eb) => ['session_id', eb.fn.sum<number>(eb('ended_at', '-', eb.ref('started_at'))).as('ms')])
        .where('kind', '=', 'run')
        .groupBy('session_id')
        .execute(),
    ]);
    const usage = new Map<number, SessionUsage>();
    const usageFor = (id: number) => usage.get(id) ?? usage.set(id, { ...NO_USAGE }).get(id)!;
    for (const b of buckets) Object.assign(usageFor(b.session_id), { tokens: Number(b.tokens), reportedCost: Number(b.cost), ...(Number(b.costUnknown) ? { costUnknown: true } : {}) });
    for (const r of runs) usageFor(r.session_id).workingMs = Number(r.ms);
    for (const [id, session] of this.sessions) this.sessions.set(id, { ...session, usage: usage.get(id) ?? { ...NO_USAGE } });
  }

  async branches(projectId: number): Promise<Branches> {
    const project = this.options.project(projectId);
    if (!project) throw new Error(`unknown Project ${projectId}`);
    const environment = this.environmentOf({ projectId });
    await environment.ready();
    const branches = await listBranches(environment, project.checkout.path, project.defaultBranch);
    return branches;
  }

  worktreeGoesOnClose(id: number): boolean {
    const session = this.get(id);
    return session.workingCopy.kind === 'worktree' && !this.worktreeShared(id) && !!this.options.project(session.projectId);
  }

  private worktreeShared(id: number): boolean {
    const { workingCopy } = this.get(id);
    if (workingCopy.kind !== 'worktree') return false;
    if (this.isClaimed(workingCopy.path)) return true;
    const inUse = (other: Session) => other.status !== 'archived' || this.reopening.has(other.id);
    return [...this.sessions.values()].some((other) => other.id !== id && inUse(other) && other.workingCopy.kind === 'worktree' && other.workingCopy.path === workingCopy.path);
  }

  attachment(id: number, attachment: Pick<Attachment, 'name' | 'hash'>): Promise<Uint8Array> {
    this.get(id);
    return this.options.attachments.read(id, attachment);
  }

  async page(id: number, itemId: number, key: string): Promise<string> {
    const { page, key: own } = await this.pageItem(id, itemId);
    if (!page || key !== own) throw new UserError('Loom has no page here.');
    return pageDocument(await this.options.attachments.readPage(id, page));
  }

  async pageSource(id: number, itemId: number): Promise<string> {
    const { source } = await this.pageItem(id, itemId);
    if (!source) throw new UserError('Loom has no page here.');
    return this.options.attachments.readPage(id, source);
  }

  private async pageItem(id: number, itemId: number): Promise<PageItem> {
    this.get(id);
    const item = (await this.loadTranscript(id)).value.find((i) => i.id === itemId);
    if (item?.kind !== 'html') throw new UserError('Loom has no page here.');
    return item;
  }

  files(id: number): Promise<string[]> {
    const session = this.get(id);
    if (this.reopenable(id)) {
      if (session.workingCopy.kind !== 'worktree') return this.listFilesIn(session.projectId, session.workingCopy.path);
      return session.branch ? this.projectFiles(session.projectId, session.branch) : Promise.resolve([]);
    }
    if (session.status === 'archived') throw new UserError('This Session is archived.');
    if (session.worktreeMissing) throw new UserError("This Session's worktree is missing; it can only be archived.");
    return this.listFilesIn(session.projectId, session.workingCopy.path);
  }

  agentPlace(id: number): { agent: string; projectId: number; path: string } {
    const { agent, projectId, workingCopy } = this.get(id);
    const project = this.options.project(projectId);
    if (!project) throw new Error(`unknown Project ${projectId}`);
    const worktreeGone = workingCopy.kind === 'worktree' && this.reopenable(id);
    return { agent, projectId, path: worktreeGone ? project.checkout.path : workingCopy.path };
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
    return listFiles(environment, path, MAX_LISTED_FILES, ref);
  }

  list(): Session[] {
    return [...this.sessions.values()].sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
  }

  async create(params: Commands['sessions.create']['params'], { title, leadId }: { title?: string; leadId?: number } = {}): Promise<Session> {
    const { projectId, workingCopy, issue } = params;
    const project = this.options.project(projectId);
    if (!project) throw new Error(`unknown Project ${projectId}`);
    if (this.removing.has(projectId)) throw beingRemoved(project);
    if (workingCopy !== 'checkout' && workingCopy !== 'worktree') throw new Error(`unsupported working copy "${workingCopy as string}"`);
    if (issue) checkIssue(issue);
    checkPick(params);
    if (params.approvalMode !== undefined && !isApprovalMode(params.approvalMode)) throw new Error(`"${String(params.approvalMode)}" is not an Approval mode`);
    if (params.lead !== undefined) checkTrueOrFalse(params.lead, 'Whether a Session is a Lead');
    const { existing } = params;
    if (existing !== undefined) {
      checkExisting(existing);
      if (workingCopy !== 'worktree') throw new Error('Only a worktree Session works on an existing branch or worktree.');
      if (params.branch !== undefined || params.base !== undefined) throw new Error("A Session on an existing branch or worktree doesn't name or base a new one.");
    }
    if (params.base !== undefined) checkBranch(params.base, 'A base');
    const agent = await this.agentFor(projectId, params.agent);
    await this.checkOffered(projectId, agent, params);
    const newAttachments = await checkAttachments(params.attachments);
    const text = promptText(issue ? [issuePrompt(issue), params.prompt.trim()].filter(Boolean).join('\n\n') : params.prompt, { attached: newAttachments.length > 0 });
    let path = project.checkout.path;
    let branch: string | null = null;
    if (existing && 'worktree' in existing) {
      const found = await this.inGitQueue(projectId, async () => {
        const worktree = await findWorktree(this.environmentOf({ projectId }), project.checkout.path, existing.worktree, project.name);
        this.claim(worktree.path);
        return worktree;
      });
      path = found.path;
      branch = found.branch ?? null;
    } else if (workingCopy === 'worktree') {
      const environment = this.environmentOf({ projectId });
      ({ path, branch } = await this.inGitQueue(projectId, async () => {
        const made = await createWorktree(environment, {
          checkout: project.checkout.path,
          projectName: project.name,
          branchPrefix: project.branchPrefix,
          ...this.projectDefaultBranch({ projectId }),
          branch: existing
            ? { existing: existing.branch }
            : {
                new: params.branch?.trim() || (issue ? issueBranch(project.branchPrefix, issue) : suggestBranch(project.branchPrefix, text)),
                ...(params.base !== undefined && { base: params.base }),
              },
          root: this.options.worktreeRoot(),
        });
        this.claim(made.path);
        return made;
      }));
    }
    const now = this.options.clock.now();
    const kind: SessionKind = params.lead ? 'lead' : 'session';
    const values = {
      project_id: projectId,
      title: titleOf(title ?? (text || newAttachments[0]!.name)),
      working_copy_kind: workingCopy,
      working_copy_path: path,
      agent,
      agent_session_id: null,
      status: 'working' as const,
      waiting_reason: null,
      error: null,
      unread: 0,
      snoozed_until: null,
      woke_at: null,
      branch,
      issue_number: issue?.number ?? null,
      issue_url: issue?.url ?? null,
      merge_request_number: null,
      merge_request_url: null,
      merge_request_branch: null,
      merge_request_by_hand: 0,
      model: params.model ?? null,
      effort: params.effort ?? null,
      primary_agent: params.primaryAgent ?? null,
      context_used: null,
      context_size: null,
      created_at: now,
      updated_at: now,
      reported_cost: 0,
      wait_carried_ms: 0,
      archived_at: null,
      stuck_count: 0,
      merge_request_state: null,
      auto_prompt: this.options.autoPromptDefault() ? 1 : 0,
      auto_prompts_in_a_row: 0,
      babysit_off: 0,
      approval_mode: params.approvalMode ?? this.options.approvalModeDefault(),
      kind,
      lead_id: leadId ?? null,
      held_notifications: null,
      notified_turns_in_a_row: 0,
    };
    let id: number;
    try {
      ({ id } = await this.options.db.insertInto('sessions').values(values).returning('id').executeTakeFirstOrThrow());
      this.sessions.set(id, { ...this.withCapabilities(fromRow({ id, ...values })), usage: { ...NO_USAGE, workingSince: now } });
      this.spans.set(id, { kind: 'run', since: now });
      this.reportedCosts.set(id, 0);
    } finally {
      if (workingCopy === 'worktree') this.unclaim(path);
    }
    let attachments: Attachment[] | undefined;
    try {
      if (newAttachments.length) attachments = await this.options.attachments.store(id, newAttachments);
    } catch (error) {
      this.sessions.delete(id);
      await this.options.db
        .deleteFrom('sessions')
        .where('id', '=', id)
        .execute()
        .catch((e: unknown) => console.error(`could not undo Session ${id}:`, e));
      await this.options.attachments.remove(id).catch(() => {});
      if (workingCopy === 'worktree' && !(existing && 'worktree' in existing)) await this.undoWorktree(projectId, path, existing ? undefined : branch);
      throw new Error(`Loom could not keep the attachments: ${(error as Error).message}`, { cause: error });
    }
    await this.options.adoptDefaultAgent(projectId, agent).catch((e: unknown) => console.error(`could not make ${agent} the default agent of Project ${projectId}:`, e));
    const message = messageOf({ text, attachments });
    this.transcripts.set(id, new Topic<TranscriptItem[]>([]));
    this.addItem(id, { kind: 'user', ...message });
    this.publish();
    void this.lookUpBranch(id);
    void this.run(id, message);
    return this.sessions.get(id)!;
  }

  private async startLeadsSession(lead: Session, request: LeadsSessionRequest): Promise<StartedSession> {
    const project = this.options.project(lead.projectId);
    if (!project) throw new UserError('Your Project was removed.');
    const issue = request.issue === undefined ? undefined : await this.options.namedIssue(project.id, request.issue);
    const agent = await this.agentFor(project.id, request.agent);
    const projectsModel = agent === project.defaultAgent && request.model === undefined ? project.defaultModel : undefined;
    const modelPick = withoutUndefined({ model: request.model ?? projectsModel?.model, effort: request.effort ?? projectsModel?.effort });
    const uncommitted = request.branch === 'new' && lead.workingCopy.kind === 'worktree' && (await this.hasUncommittedChanges(lead));
    const session = await this.create(
      { projectId: project.id, prompt: request.prompt, agent, ...modelPick, ...this.leadsSessionPlace(lead, request), ...(issue && { issue }), approvalMode: lead.fullAccess ? 'full' : 'supervised' },
      { title: request.title, leadId: lead.id },
    );
    return { session, uncommitted };
  }

  private leadsSessionPlace(lead: Session, { branch, base }: LeadsSessionRequest): Pick<Commands['sessions.create']['params'], 'workingCopy' | 'existing' | 'base'> {
    const inWorktree = lead.workingCopy.kind === 'worktree';
    if (branch === 'lead') return inWorktree ? { workingCopy: 'worktree', existing: { worktree: lead.workingCopy.path } } : { workingCopy: 'checkout' };
    const from = base ?? (inWorktree ? lead.branch : undefined);
    return { workingCopy: 'worktree', ...(from && { base: baseNamed(from) }) };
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

  private claim(path: string): void {
    this.claimed.set(path, (this.claimed.get(path) ?? 0) + 1);
  }

  private isClaimed(path: string): boolean {
    return [...this.claimed.keys()].some((claimed) => samePath(claimed, path));
  }

  private unclaim(path: string): void {
    const left = (this.claimed.get(path) ?? 1) - 1;
    if (left > 0) this.claimed.set(path, left);
    else this.claimed.delete(path);
  }

  private async undoWorktree(projectId: number, path: string, newBranch: string | null | undefined): Promise<void> {
    const environment = this.environmentOf({ projectId });
    const checkout = this.options.project(projectId)!.checkout.path;
    try {
      await removeWorktree(environment, { checkout, path, force: true });
      if (newBranch) await exec(environment.request, 'git', ['-C', checkout, 'branch', '-D', newBranch], GIT_TIMEOUT_MS);
    } catch (error) {
      console.error(`could not remove the worktree at ${path}:`, error);
    }
  }

  async send(params: Commands['sessions.send']['params']): Promise<SendResult> {
    const { id, prompt, attachments: attached, comments, startFresh = false } = params;
    const newAttachments = await checkAttachments(attached);
    const text = promptText(prompt, { attached: newAttachments.length > 0, comments });
    this.get(id);
    await this.loadTranscript(id);
    if (this.get(id).status !== 'archived') {
      await this.prompt(id, text, newAttachments);
      this.tellLead(this.get(id), messageNotification(this.get(id), text));
      return { sent: true };
    }
    const running = this.reopening.get(id);
    if (running) {
      await running.catch(() => {});
      return this.send(params);
    }
    const gone = await this.reopen(id, startFresh, () => this.prompt(id, text, newAttachments, { reopening: true }));
    if (gone) return { sent: false, branchGone: gone };
    this.tellLead(this.get(id), messageNotification(this.get(id), text));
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
    this.get(id);
    await this.loadTranscript(id);
    const running = this.reopening.get(id);
    if (running) {
      await running.catch(() => {});
      if (this.get(id).status !== 'archived') return { reopened: true };
    }
    if (this.get(id).status !== 'archived') throw new UserError('This Session is not archived.');
    const gone = await this.reopen(id, startFresh, () => {
      this.assertCanReopen(id);
      this.setStatus(id, { status: 'waiting', waitingReason: this.archivedFrom.get(id) ?? 'finished' });
      this.archivedFrom.delete(id);
    });
    return gone ? { reopened: false, branchGone: gone } : { reopened: true };
  }

  private async prompt(id: number, text: string, newAttachments: NewAttachment[], { reopening = false, byLead = false } = {}): Promise<MessageDelivery> {
    await this.switched(id);
    const queues = () => (byLead ? this.inRun(id) : (this.get(id).status === 'working' && !this.betweenRuns.has(id)) || this.isStuck(id));
    if (reopening) this.assertCanReopen(id);
    else if (!queues()) this.assertCanReply(id);
    const attachments = newAttachments.length ? await this.options.attachments.store(id, newAttachments) : undefined;
    const message = messageOf({ text, attachments });
    this.resetAutoPrompts(id);
    if (!byLead) this.resetNotifiedTurns(id);
    if (reopening) {
      this.assertCanReopen(id);
      this.reply(id, message, { reopening });
      return 'sent';
    }
    if (!queues()) {
      this.reply(id, message);
      return 'sent';
    }
    const queued = this.enqueue(id, message);
    if (!byLead && this.isStuck(id) && this.interrupting.get(id)?.sendNow === undefined) this.interrupt(id, { sendNow: queued.id });
    return 'queued';
  }

  private async sendFromLead(id: number, text: string): Promise<MessageDelivery> {
    this.get(id);
    await this.loadTranscript(id);
    return this.prompt(id, text, [], { byLead: true });
  }

  private reopenable(id: number): boolean {
    const session = this.get(id);
    return session.status === 'archived' && this.options.project(session.projectId) !== undefined;
  }

  private assertCanReopen(id: number): void {
    const session = this.get(id);
    const project = this.options.project(session.projectId);
    if (!project) throw new UserError("This Session's Project was removed, so it can't be reopened.");
    if (this.removing.has(project.id)) throw beingRemoved(project);
    if (this.archiving.has(id)) throw new UserError('This Session is being archived.');
    if (this.deleting.has(id)) throw new UserError('This Session is being deleted.');
    if (session.status !== 'archived') throw new UserError('This Session is no longer archived.');
  }

  private async prepareReopen(id: number, startFresh: boolean): Promise<void> {
    this.assertCanReopen(id);
    const session = this.get(id);
    const project = this.options.project(session.projectId)!;
    if (session.workingCopy.kind === 'worktree') {
      const environment = this.environmentOf(session);
      const { path } = session.workingCopy;
      const name = session.branch;
      if (await pathExists(environment, path)) {
        const head = await exec(environment.request, 'git', ['-C', path, 'rev-parse', '--abbrev-ref', 'HEAD'], GIT_TIMEOUT_MS).catch(() => undefined);
        const now = head?.exitCode === 0 ? head.stdout.trim() : undefined;
        if (!name || now !== name) {
          const sharer = [...this.sessions.values()].find((other) => other.id !== id && other.status !== 'archived' && other.workingCopy.kind === 'worktree' && other.workingCopy.path === path);
          if (sharer && name && now) throw new UserError(`The Session "${sharer.title}" works in ${path}, now on "${now}"; switch it back to "${name}", or archive that Session, to reopen this one.`);
          throw new UserError(`${path} isn't this Session's worktree on "${name ?? 'its branch'}"; move it away to reopen the Session.`);
        }
      } else {
        if (!name) throw new UserError("This Session's worktree was on no branch, so it can't be reopened.");
        await this.inGitQueue(project.id, async () => {
          const where = await branchWhere(environment, project.checkout.path, name);
          if (where === 'gone' && !startFresh) throw new BranchGone(name);
          await createWorktree(environment, {
            checkout: project.checkout.path,
            projectName: project.name,
            branchPrefix: project.branchPrefix,
            root: this.options.worktreeRoot(),
            ...this.projectDefaultBranch({ projectId: project.id }),
            branch: where === 'gone' ? { new: name } : { existing: { name, remote: where === 'origin' } },
            at: path,
          });
        });
      }
    }
    if (session.mergeRequestState === 'open') await this.lookUpMergeRequestState(id);
  }

  private reply(id: number, message: Message, { reopening = false } = {}): void {
    if (!reopening) this.assertCanReply(id);
    this.sendNext(id, message);
  }

  removeQueued({ id, queuedId }: { id: number; queuedId: number }): void {
    if (!this.dequeue(id, queuedId)) throw new UserError('There is no such queued message.');
  }

  editQueued({ id, queuedId, text }: { id: number; queuedId: number; text: string }): void {
    const message = this.queued(id, queuedId);
    if (hasNothingToSend({ text, attachments: message.attachments })) throw new UserError('A queued message needs something to send: remove it instead.');
    const edited = { ...message, text };
    this.update(id, { queue: this.get(id).queue!.map((m) => (m === message ? edited : m)) });
    this.write((trx) => trx.updateTable('queued_messages').set({ text }).where('id', '=', queuedId).execute());
  }

  async stop({ id }: { id: number }): Promise<void> {
    this.get(id);
    await this.loadTranscript(id);
    await this.switched(id);
    if (this.inRun(id)) return this.interrupt(id, {});
    if (!stopsBackgroundCommands(this.get(id))) throw new UserError('The agent is not working on this Session.');
    this.addItem(id, { kind: 'interruption', by: 'stop' });
    this.closeAgent(id, 'stop its Background commands');
    this.backgroundGone(id);
    this.setStatus(id, { status: 'waiting', waitingReason: 'stopped' });
  }

  async stopSubagent({ id, subagentId }: { id: number; subagentId: string }): Promise<void> {
    this.get(id);
    const agent = this.live.get(id);
    if (!agent || this.subagents.find(id, subagentId)?.status !== 'running') throw new UserError('That Subagent is not running.');
    if (!agent.stopSubagent) throw new UserError(`${this.get(id).agent} can't stop one Subagent on its own.`);
    await agent.stopSubagent(subagentId);
  }

  subscribeSubagents(id: number, listener: (list: Subagent[]) => void): () => void {
    this.get(id);
    return this.subagents.subscribeList(id, listener);
  }

  subscribeSubagentTranscript(id: number, subagentId: string, listener: (items: TranscriptItem[]) => void): () => void {
    this.get(id);
    return this.subagents.subscribeTranscript(id, subagentId, listener);
  }

  private interrupt(id: number, interruption: Interruption): void {
    this.interrupting.set(id, interruption);
    this.delivering.get(id)?.abort();
    this.live.get(id)?.cancel();
  }

  private interrupted(id: number): void {
    const { sendNow } = this.interrupting.get(id)!;
    this.denyMessages.delete(id);
    this.endRun(id);
    const message = sendNow === undefined ? undefined : this.dequeue(id, sendNow);
    this.addItem(id, { kind: 'interruption', by: message ? 'send-now' : 'stop' });
    this.afterTurn(id);
    if (message) return this.sendNext(id, messageOf(message));
    this.runEnded(id, 'stopped');
  }

  private runEnded(id: number, reason: Extract<WaitingReason, 'finished' | 'stopped'>): void {
    if (this.runningInBackground(id) === 0) return this.setStatus(id, { status: 'waiting', waitingReason: reason });
    this.betweenRuns.set(id, true);
    if (!this.asks.has(id)) this.setStatus(id, { status: 'working' });
    this.backgroundChanged(id);
  }

  private runningInBackground(id: number): number {
    return this.subagents.running(id) + (this.backgroundCommands.get(id) ?? 0);
  }

  private backgroundChanged(id: number): void {
    const running = this.subagents.running(id);
    const commands = this.backgroundCommands.get(id);
    if (this.runningInBackground(id) === 0 && this.betweenRuns.has(id)) {
      this.betweenRuns.delete(id);
      if (this.get(id).status === 'working') this.setStatus(id, { status: 'waiting', waitingReason: 'finished' });
    }
    const session = this.get(id);
    const backgroundOnly = this.betweenRuns.has(id) ? (true as const) : undefined;
    if (session.runningSubagents !== (running || undefined) || session.backgroundCommands !== commands || session.backgroundOnly !== backgroundOnly) this.update(id, { runningSubagents: running || undefined, backgroundCommands: commands, backgroundOnly });
    this.watchIdle(id);
  }

  private expireAsks(id: number, subagentId: string): void {
    const asked = this.asks.get(id);
    const items = this.transcripts.get(id)?.value;
    if (!asked || !items) return;
    for (const seq of [...asked.keys()]) {
      const item = items[seq];
      if ((item?.kind !== 'question' && item?.kind !== 'approval') || item.subagent?.id !== subagentId) continue;
      asked.delete(seq);
      this.replaceItem(id, { ...item, state: 'expired' });
    }
    if (asked.size > 0) return;
    this.asks.delete(id);
    if (this.get(id).status === 'waiting') this.setStatus(id, { status: 'working' });
  }

  private backgroundGone(id: number): void {
    this.subagents.endAll(id);
    this.backgroundCommands.delete(id);
    this.betweenRuns.delete(id);
    this.backgroundChanged(id);
  }

  async sendNow({ id, queuedId }: { id: number; queuedId: number }): Promise<void> {
    this.get(id);
    await this.loadTranscript(id);
    await this.switched(id);
    const message = this.queued(id, queuedId);
    if (this.inRun(id)) return this.interrupt(id, { sendNow: message.id });
    this.reply(id, messageOf(message));
    this.dequeue(id, message.id);
  }

  private queued(id: number, queuedId: number): QueuedMessage {
    const message = this.get(id).queue?.find((m) => m.id === queuedId);
    if (!message) throw new UserError('There is no such queued message.');
    return message;
  }

  async steer({ id, queuedId }: { id: number; queuedId: number }): Promise<void> {
    this.get(id);
    await this.loadTranscript(id);
    await this.switched(id);
    const message = this.queued(id, queuedId);
    const agent = this.live.get(id);
    const steerable = () => {
      const session = this.get(id);
      if (!this.adapterOf(session).canSteer || !agent?.steer) throw new UserError(`${session.agent} can't take a message mid-run: use Send now.`);
      if (this.get(id).status !== 'working' || this.interrupting.has(id) || this.live.get(id) !== agent) throw new UserError('The agent is not working on this Session: use Send now.');
      return agent.steer.bind(agent);
    };
    steerable();
    const files = await this.deliver(id, message.attachments);
    const steer = steerable();
    const current = this.queued(id, queuedId);
    this.dequeue(id, current.id);
    let steered: Steered;
    try {
      steered = await steer({ text: current.text, files });
    } catch (error) {
      if (this.deleted.has(id)) return;
      this.putInQueue(id, current);
      if (this.get(id).status !== 'archived') throw error;
      return;
    }
    if (this.deleted.has(id)) return;
    if (steered === 'taken' && this.get(id).status !== 'archived') {
      this.endStreaming(id);
      return this.addItem(id, { kind: 'user', ...messageOf(current) });
    }
    this.putInQueue(id, current);
    if (steered !== 'handed-back' || !this.betweenRunsOrFinished(id)) return;
    this.reply(id, messageOf(current));
    this.dequeue(id, current.id);
  }

  private betweenRunsOrFinished(id: number): boolean {
    const { status, waitingReason } = this.get(id);
    return (status === 'working' && this.betweenRuns.has(id) && !this.interrupting.has(id)) || (status === 'waiting' && waitingReason === 'finished');
  }

  async setModel({ id, ...pick }: { id: number } & AgentPick): Promise<void> {
    this.get(id);
    checkPick(pick);
    const before = this.switching.get(id);
    const change = (async () => {
      await before?.catch(() => {});
      await this.loadTranscript(id);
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
    const session = this.get(id);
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
    if (this.get(id).status === 'archived' && !this.reopenable(id)) return;
    this.update(id, next);
    this.save(id, { model: next.model ?? null, effort: next.effort ?? null, ...(newPrimaryAgent && { primary_agent: primaryAgent }) });
    this.addItem(id, withoutUndefined({ kind: 'model' as const, model: newModel ? model : undefined, effort: newEffort ? effort : undefined, primaryAgent: newPrimaryAgent ? primaryAgentName(agentConfig?.primaryAgents, primaryAgent) : undefined }));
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

  private enqueue(id: number, { text, attachments }: Message): QueuedMessage {
    const message: QueuedMessage = withoutUndefined({ id: this.nextQueuedId++, text, attachments });
    this.putInQueue(id, message);
    return message;
  }

  private putInQueue(id: number, message: QueuedMessage): void {
    this.update(id, { queue: [...(this.get(id).queue ?? []), message].sort((a, b) => a.id - b.id) });
    const { text, attachments } = message;
    const row = { id: message.id, session_id: id, text, attachments: attachments ? JSON.stringify(attachments) : null, created_at: this.options.clock.now() };
    this.write((trx) => trx.insertInto('queued_messages').values(row).execute());
  }

  private dequeue(id: number, queuedId?: number): QueuedMessage | undefined {
    const queue = this.get(id).queue ?? [];
    const message = queuedId === undefined ? queue[0] : queue.find((m) => m.id === queuedId);
    if (!message) return undefined;
    const rest = queue.filter((m) => m !== message);
    this.update(id, { queue: rest.length ? rest : undefined });
    this.write((trx) => trx.deleteFrom('queued_messages').where('id', '=', message.id).execute());
    return message;
  }

  private withCapabilities(session: Session): Session {
    const adapter = this.options.agents.find(session.agent)?.adapter;
    return { ...session, ...(adapter?.canSteer ? { canSteer: true } : {}), ...(adapter?.primaryAgentFixed ? { primaryAgentFixed: true as const } : {}) };
  }

  private adapterOf(session: Session) {
    return this.options.agents.get(session.agent).adapter;
  }

  async retry({ id }: { id: number }): Promise<void> {
    this.get(id);
    const items = (await this.loadTranscript(id)).value;
    await this.switched(id);
    const session = this.get(id);
    if (session.worktreeMissing) throw new UserError("This Session's worktree is missing; it can only be archived.");
    const prompt = items.at(-2);
    if (goingOn(session, items) !== 'retry' || prompt?.kind !== 'user') throw new UserError('There is nothing to retry: send a new prompt instead.');
    this.assertCanPrompt(id);
    const environment = this.environmentOf(session);
    this.setStatus(id, { status: 'working' });
    environment.restart().catch(() => {});
    void this.run(id, messageOf({ text: promptTextOf(prompt), attachments: prompt.attachments }));
  }

  async continue({ id }: { id: number }): Promise<void> {
    this.get(id);
    const items = (await this.loadTranscript(id)).value;
    await this.switched(id);
    const session = this.get(id);
    if (session.worktreeMissing) throw new UserError("This Session's worktree is missing; it can only be archived.");
    if (goingOn(session, items) !== 'continue') throw new UserError('There is nothing to continue: send a new prompt instead.');
    const last = items.at(-1);
    const text =
      session.waitingReason === 'stopped' ? CONTINUE_AFTER_STOP_PROMPT : session.waitingReason === 'error' && last?.kind === 'error' ? continueAfterErrorPrompt(last.message) : CONTINUE_PROMPT;
    this.reply(id, { text });
  }

  async requestMergeRequest({ id }: { id: number }): Promise<void> {
    const { kind } = mergeRequestForge(this.options.project(this.get(id).projectId)?.forge);
    const branch = await this.currentBranch(id);
    if (!branch) throw new UserError("This Session's working copy isn't on a branch.");
    if (branch === (await this.defaultBranch(id))) {
      throw new UserError(`This Session is on ${branch}, the default branch. A Merge request needs a branch of its own.`);
    }
    await this.send({ id, prompt: mergeRequestPrompt(FORGE_CLI[kind]) });
  }

  async linkMergeRequest({ id, mergeRequest }: { id: number; mergeRequest: string }): Promise<void> {
    const session = this.get(id);
    if (session.status === 'archived') throw new UserError('This Session is archived.');
    const forge = this.options.project(session.projectId)?.forge;
    mergeRequestForge(forge);
    const named = mergeRequestNamed(mergeRequest);
    if (!named) throw new UserError('Name a Merge request by its number, such as 12, or by its URL.');
    const branch = await this.currentBranch(id);
    if (branch && branch === (await this.defaultBranch(id))) throw new UserError(`This Session is on ${branch}, the default branch, which has no Merge request.`);
    const found = await viewMergeRequest(this.environmentOf(session).request, forge, session.workingCopy.path, named.number);
    if (named.url && !isPageOf(named.url, found.url)) throw new UserError(`${named.url} isn't a Merge request of this Project's repository.`);
    if (found.state !== 'open') throw new UserError(`That Merge request is ${found.state}: only an open one can be linked.`);
    await this.loadTranscript(id);
    if (this.get(id).status === 'archived') return;
    this.setMergeRequest(id, found, { branch: branch ?? found.branch, byHand: true });
  }

  async answer({ id, itemId, answer }: { id: number; itemId: number; answer: Answer | null }): Promise<void> {
    this.get(id);
    const items = (await this.loadTranscript(id)).value;
    const item = items[itemId];
    if (item?.kind !== 'question') throw new Error('There is no such question in this Session.');
    const requestId = this.asks.get(id)?.get(itemId);
    if (item.state !== 'asked' || requestId === undefined) throw new UserError('The agent is no longer asking this question.');
    const values = answer === null ? null : checkAnswer(item.fields, answer);
    this.settleAsk(id, itemId, answer === null ? { ...item, state: 'dismissed' } : { ...item, state: 'answered', answer: values! });
    this.live.get(id)?.answer(requestId, { kind: 'question', answer: values });
  }

  async trust({ id, itemId, trusted }: { id: number; itemId: number; trusted: boolean }): Promise<void> {
    this.get(id);
    const item = (await this.loadTranscript(id)).value[itemId];
    if (item?.kind !== 'trust') throw new Error('There is no such trust request in this Session.');
    if (item.state !== 'asked' || !this.asks.get(id)?.has(itemId)) throw new UserError('The agent is no longer asking this.');
    const { projectId } = this.get(id);
    const saved = this.options.projectTrust.set(projectId, trusted);
    for (const [other, asked] of [...this.asks.entries()]) {
      if (this.get(other).projectId !== projectId) continue;
      for (const [seq, requestId] of [...asked.entries()]) {
        const card = this.transcript(other).value[seq];
        if (card?.kind !== 'trust') continue;
        this.settleAsk(other, seq, { ...card, state: trusted ? 'trusted' : 'untrusted' });
        this.live.get(other)?.answer(requestId, { kind: 'trust', trusted });
      }
    }
    await saved;
  }

  async approve({ id, itemId, decision, message }: { id: number; itemId: number; decision: ApprovalDecision; message?: string }): Promise<void> {
    this.get(id);
    const item = (await this.loadTranscript(id)).value[itemId];
    if (item?.kind !== 'approval') throw new Error('There is no such Approval request in this Session.');
    const requestId = this.asks.get(id)?.get(itemId);
    if (item.state !== 'asked' || requestId === undefined) throw new UserError('The agent is no longer asking for this approval.');
    if (decision !== 'once' && decision !== 'session' && decision !== 'always' && decision !== 'deny') throw new Error(`"${String(decision)}" is not a decision on an Approval request.`);
    if (decision === 'session' && item.defaultBranch) throw new UserError(`A push to ${item.defaultBranch}, the default branch, always asks: approve it once, or deny it.`);
    if (decision === 'session' && !item.category) throw new UserError("Loom can't tell what kind of action this is, so it can only be approved once.");
    if (decision === 'always' && !item.always) throw new UserError("The agent doesn't offer to always allow this: approve it once, or for this Session.");
    if (message !== undefined && typeof message !== 'string') throw new Error('A message to the agent must be text.');
    const agent = this.live.get(id);
    if (decision === 'deny') {
      const said = message?.trim();
      if (said) {
        this.denyMessages.set(id, [this.denyMessages.get(id), said].filter(Boolean).join('\n\n'));
        this.resetAutoPrompts(id);
      }
      this.settleAsk(id, itemId, { ...item, state: 'denied', ...(said ? { message: said } : {}) });
      agent?.answer(requestId, { kind: 'approval', approved: false });
      return;
    }
    this.approveCall(id, item.toolCallId);
    const state = decision === 'session' ? 'approved-session' : decision === 'always' ? 'approved-always' : 'approved';
    this.settleAsk(id, itemId, { ...item, state });
    agent?.answer(requestId, { kind: 'approval', approved: true, ...(decision === 'always' && { always: true }) });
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
    const session = this.get(id);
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
      context.currentBranch = await this.currentBranch(id).catch(() => undefined);
      context.defaultBranch = await this.defaultBranch(id).catch(() => undefined);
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
      withoutUndefined({ kind: 'approval' as const, toolCallId: action.toolCallId, title: action.title, tool: action.tool, detail, category, defaultBranch, always: category === undefined ? action.always : undefined, state: 'asked' as const, subagent }),
      'approval',
    );
  }

  private denyApprovals(id: number): void {
    const asked = this.asks.get(id);
    if (!asked) return;
    const agent = this.live.get(id);
    for (const [seq, requestId] of [...asked.entries()]) {
      const card = this.transcript(id).value[seq];
      if (card?.kind !== 'approval') continue;
      asked.delete(seq);
      this.replaceItem(id, { ...card, state: 'denied' });
      agent?.answer(requestId, { kind: 'approval', approved: false });
    }
    if (asked.size === 0) this.asks.delete(id);
  }

  private settleAsk(id: number, itemId: number, settled: TranscriptItem): void {
    const asked = this.asks.get(id);
    asked?.delete(itemId);
    if (asked?.size === 0) this.asks.delete(id);
    this.replaceItem(id, settled);
    if (!this.asks.has(id)) this.setStatus(id, { status: 'working' });
  }

  private inRun(id: number): boolean {
    if (this.asks.has(id)) return true;
    return !this.betweenRuns.has(id) && (this.get(id).status === 'working' || this.isStuck(id));
  }

  private mayAsk(id: number): boolean {
    return this.inRun(id) || this.betweenRuns.has(id);
  }

  private isStuck(id: number): boolean {
    const { status, waitingReason } = this.get(id);
    return status === 'waiting' && waitingReason === 'stuck';
  }

  private assertCanReply(id: number): void {
    if (this.inRun(id)) throw new UserError("The agent is waiting for an answer to what it asked; answer or dismiss it first.");
    this.assertCanPrompt(id);
  }

  private assertCanPrompt(id: number): void {
    const session = this.get(id);
    if (session.status === 'archived') throw new UserError('This Session is archived.');
    if (session.worktreeMissing) throw new UserError("This Session's worktree is missing; it can only be archived.");
  }

  async archive({ id, discard = false, commitWork = false }: CloseSessionParams): Promise<ArchiveResult> {
    if (this.deleting.has(id)) throw new UserError('This Session is being deleted.');
    return this.archiveTracked(id, { discard, commitWork });
  }

  /** Archives the Session as the user asked, saying so on the card of its Merge request that ended without Loom archiving it. */
  async archiveAsUser(params: CloseSessionParams): Promise<ArchiveResult> {
    const result = await this.archive(params);
    if (result.archived && this.sessions.has(params.id)) {
      const { mergeRequest } = this.get(params.id);
      const card = (await this.loadTranscript(params.id)).value.findLast((item): item is MergeRequestEnded => item.kind === 'merge-request-ended');
      if (card && !card.archived && card.url === mergeRequest?.url) {
        const { unsavedWork: _, ...kept } = card;
        this.replaceItem(params.id, { ...kept, archived: true, archivedByUser: true });
      }
    }
    return result;
  }

  private async archiveTracked(id: number, unsaved: UnsavedHandling): Promise<ArchiveResult> {
    const archiving = this.archiveSession(id, unsaved);
    this.archiving.set(id, archiving);
    try {
      return await archiving;
    } finally {
      if (this.archiving.get(id) === archiving) this.archiving.delete(id);
    }
  }

  async delete({ id, discard = false, commitWork = false }: CloseSessionParams): Promise<DeleteResult> {
    const session = this.get(id);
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

  async unsavedWork({ id }: { id: number }): Promise<UnsavedWork | null> {
    const session = this.get(id);
    if (session.workingCopy.kind !== 'worktree' || this.worktreeShared(id) || !this.options.project(session.projectId)) return null;
    const environment = this.environmentOf(session);
    if (!(await pathExists(environment, session.workingCopy.path))) return null;
    return (await unsavedWork(environment, session.workingCopy.path)) ?? null;
  }

  private async deleteSession(id: number, unsaved: UnsavedHandling): Promise<DeleteResult> {
    const session = this.get(id);
    if (session.status === 'archived' && session.workingCopy.kind === 'worktree' && this.options.project(session.projectId)) {
      await pathExists(this.environmentOf(session), session.workingCopy.path);
    }
    const result = await this.archiveTracked(id, unsaved);
    if (!result.archived) return { deleted: false, unsavedWork: result.unsavedWork };
    await this.afterTurns.get(id)?.catch(() => {});
    await this.removeCopies(id);
    await this.forget(id);
    return { deleted: true };
  }

  private async removeCopies(id: number): Promise<void> {
    try {
      const environment = this.environmentOf(this.get(id));
      await this.options.attachments.removeCopies(id, { request: environment.request, folder: environment.attachmentsDir() });
    } catch (error) {
      console.error(`could not remove the copies of Session ${id}'s attachments:`, error);
    }
  }

  private async forget(id: number): Promise<void> {
    for (const timers of this.perSessionTimerMaps) {
      const handle = timers.get(id);
      if (handle !== undefined) this.options.clock.clearTimeout(handle);
    }
    for (const map of this.perSessionMaps) map.delete(id);
    this.subagents.forget(id);
    this.deleted.add(id);
    this.write((trx) => trx.deleteFrom('sessions').where('id', '=', id).execute());
    this.publish();
    await this.flush();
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
      if (!this.sessions.has(session.id)) continue;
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
    this.get(id);
    await this.loadTranscript(id);
    const session = this.get(id);
    const worktree = session.workingCopy.kind === 'worktree' ? session.workingCopy.path : undefined;
    if (session.status === 'archived' && !(await this.worktreeLeftOver(session))) return { archived: true };
    const environment = worktree === undefined || this.worktreeShared(id) ? undefined : this.environmentOf(session);
    if (!environment || worktree === undefined) {
      this.denyApprovals(id);
      this.markArchived(id);
      await this.stopAgent(id);
      return { archived: true };
    }
    if (!discard && (await pathExists(environment, worktree))) {
      const work = await unsavedWork(environment, worktree);
      if (work?.detached && keep) throw new UserError(NO_BRANCH_TO_COMMIT_TO);
      if (work && !keep) return { archived: false, unsavedWork: work };
    }
    const evenIfWaiting = this.inRun(id);
    this.denyApprovals(id);
    await this.stopAgent(id);
    if (keep && (await pathExists(environment, worktree))) {
      try {
        if ((await unsavedWork(environment, worktree))?.detached) throw new UserError(NO_BRANCH_TO_COMMIT_TO);
        await commitWork(environment, worktree, `WIP: ${session.title}`);
      } catch (error) {
        this.fail(id, `Loom stopped the agent to archive this Session, but couldn't commit its work, so the Session was not archived. ${(error as Error).message}`, { evenIfWaiting });
        throw error;
      }
    }
    if (!discard && (await pathExists(environment, worktree))) {
      const work = await unsavedWork(environment, worktree);
      const keptOnBranch = keep && work && !work.uncommitted && !work.detached;
      if (work && !keptOnBranch) {
        this.fail(id, 'Loom stopped the agent to archive this Session, but it left unsaved work, so the Session was not archived.', { evenIfWaiting });
        return { archived: false, unsavedWork: work };
      }
    }
    const checkout = this.options.project(session.projectId)!.checkout.path;
    try {
      const removed = await this.inGitQueue(session.projectId, async () => {
        if (this.worktreeShared(id)) return false;
        await removeWorktree(environment, { checkout, path: worktree, force: discard });
        return true;
      });
      if (!removed) {
        this.markArchived(id);
        return { archived: true };
      }
    } catch (error) {
      const message = `The worktree at ${worktree} is still there, so the Session isn't archived. ${(error as Error).message}`;
      this.fail(id, `Loom stopped the agent to archive this Session. ${message}`, { evenIfWaiting });
      throw new Error(message, { cause: error });
    }
    this.markArchived(id);
    return { archived: true };
  }

  private markArchived(id: number): void {
    const was = this.get(id);
    if (was.status === 'archived') return;
    this.archivedFrom.set(id, inRunOrAsking(was) ? 'stopped' : (was.waitingReason ?? 'finished'));
    this.endRun(id);
    this.denyMessages.delete(id);
    this.holdNotifications(id, []);
    this.setStatus(id, { status: 'archived' });
    this.update(id, { worktreeMissing: undefined, diffStat: undefined });
    if (!this.deleting.has(id)) void this.lookUpMergeRequestState(id);
    for (const scope of DIFF_SCOPES) this.diffSummaries.delete(summaryKey(id, scope));
  }

  async transcriptItems(id: number): Promise<TranscriptItem[]> {
    return (await this.loadTranscript(id)).value;
  }

  setHighlightCounts(id: number, counts: HighlightCounts | undefined): void {
    if (!this.sessions.has(id)) return;
    const was = this.get(id).highlights;
    if (was?.count === counts?.count && was?.unseen === counts?.unseen) return;
    this.update(id, { highlights: counts });
  }

  setBabysit(id: number, status: BabysitStatus | undefined): void {
    this.update(id, { babysit: status });
  }

  setMergeRequestState(id: number, state: MergeRequestState): void {
    this.save(id, { merge_request_state: state });
    this.update(id, { mergeRequestState: state });
  }

  async endMergeRequest(id: number, state: EndedMergeRequestState, head?: string): Promise<boolean> {
    await this.loadTranscript(id);
    if (this.shuttingDown) return false;
    if (this.inRun(id)) return false;
    const ended = this.get(id).mergeRequest;
    await this.afterTurns.get(id)?.catch(() => {});
    if (this.deleting.has(id) || !this.sessions.has(id)) return true;
    const { status, mergeRequest } = this.get(id);
    if (this.shuttingDown || status === 'archived' || !ended || (mergeRequest && mergeRequest.url !== ended.url)) return true;
    if (this.inRun(id)) return false;
    const branch = worktreeBranch(this.get(id));
    const card = { kind: 'merge-request-ended' as const, number: ended.number, url: ended.url, state, ...(branch && { branch }), ...(branch && state === 'merged' && head && { mergedHead: head }) };
    let result: ArchiveResult;
    try {
      result = await this.archive({ id });
    } catch (error) {
      if (this.shuttingDown) return false;
      const message = (error as Error).message;
      this.addItem(id, { ...card, archived: false });
      this.addItem(id, { kind: 'error', message });
      this.setStatus(id, { status: 'waiting', waitingReason: 'error', error: message });
      return true;
    }
    if (!result.archived) {
      this.addItem(id, { ...card, archived: false, unsavedWork: result.unsavedWork });
      this.setStatus(id, { status: 'waiting', waitingReason: 'unsaved-work' });
      return true;
    }
    const branchDeleted = state === 'merged' ? await this.deleteMergedBranch(id) : undefined;
    this.addItem(id, { ...card, archived: true, ...(branchDeleted && { branchDeleted }) });
    if (state === 'closed') this.writeUnread(id, true);
    return true;
  }

  private async deleteMergedBranch(id: number): Promise<string | undefined> {
    const session = this.get(id);
    const project = this.options.project(session.projectId);
    const name = worktreeBranch(session);
    if (!this.options.deleteMergedBranches() || !name || !project) return undefined;
    try {
      const deleted = await this.inGitQueue(project.id, () => deleteBranch(this.environmentOf(session), project.checkout.path, name));
      if (!deleted) return undefined;
      this.options.onCleanup?.({ kind: 'branch-deleted', sessionId: id, branch: name });
      return name;
    } catch (error) {
      console.error(`could not delete the merged branch ${name}:`, error);
      return undefined;
    }
  }

  async endedBranch({ id, itemId }: Commands['sessions.endedBranch']['params']): Promise<EndedBranch> {
    const { card, session, project, name } = await this.endedBranchOf(id, itemId);
    return keptBranch(this.environmentOf(session), project.checkout.path, name, card.mergedHead);
  }

  async deleteEndedBranch({ id, itemId }: Commands['sessions.deleteEndedBranch']['params']): Promise<void> {
    const { card, session, project, name } = await this.endedBranchOf(id, itemId);
    if (session.status !== 'archived') throw new UserError('Archive this Session before deleting its branch.');
    const environment = this.environmentOf(session);
    const deleted = await this.inGitQueue(project.id, async () => {
      const kept = await keptBranch(environment, project.checkout.path, name, card.mergedHead);
      if (kept.state === 'checked-out') throw new UserError(`The branch ${name} is checked out in a worktree still.`);
      if (kept.state === 'kept' && kept.unpushedCommits) throw new UserError(`The branch ${name} has ${countText(kept.unpushedCommits, 'commit')} on no remote branch, which deleting it would lose. Push them first.`);
      return kept.state === 'kept' && (await deleteBranch(environment, project.checkout.path, name));
    });
    if (deleted) this.replaceItem(id, { ...card, branchDeleted: name });
  }

  private async endedBranchOf(id: number, itemId: number) {
    const card = (await this.loadTranscript(id)).value.find((item) => item.id === itemId);
    const session = this.get(id);
    const name = card?.kind === 'merge-request-ended' ? branchToOffer(card, session) : undefined;
    if (card?.kind !== 'merge-request-ended' || !name) throw new UserError("This card's branch is no longer this Session's to delete.");
    const project = this.options.project(session.projectId);
    if (!project) throw new UserError("This Session's Project was removed.");
    return { card, session, project, name };
  }

  async deliverFeedback(id: number, { info, feedback }: FeedbackDelivery): Promise<boolean> {
    await this.loadTranscript(id);
    await this.switched(id);
    if (this.shuttingDown) return false;
    const session = this.get(id);
    if (session.status === 'archived') return true;
    const paused = !!session.autoPrompt && this.autoPromptsSoFar(id) >= MAX_AUTO_PROMPTS;
    const autoPrompt = !!feedback && !paused && canAutoPrompt(session);
    if (this.inRun(id) && !(autoPrompt && session.status === 'working')) return false;
    this.endStreaming(id);
    for (const entry of info) this.addItem(id, { kind: 'feedback-info', ...entry });
    if (!feedback) return true;
    if (autoPrompt) {
      this.addItem(id, { kind: 'feedback', ...feedback, state: 'sent' });
      this.setAutoPrompts(id, this.autoPromptsSoFar(id) + 1);
      const message = { text: feedbackPrompt(feedback, this.forgeCli(id)) };
      if (session.status === 'working') this.enqueue(id, message);
      else this.reply(id, message);
      return true;
    }
    this.addItem(id, { kind: 'feedback', ...feedback, state: 'new', ...(paused ? { paused } : {}) });
    if (session.waitingReason === 'error' || session.waitingReason === 'interrupted') {
      this.endSnooze(id);
      this.writeUnread(id, true);
      this.news(id, 'feedback');
    } else {
      this.setStatus(id, { status: 'waiting', waitingReason: 'feedback' });
    }
    return true;
  }

  async sendFeedback({ id, itemId }: { id: number; itemId: number }): Promise<void> {
    const card = (await this.loadTranscript(id)).value.find((item) => item.id === itemId);
    if (card?.kind !== 'feedback') throw new Error('There is no such feedback.');
    if (card.state === 'sent') throw new UserError('This feedback has already been sent to the agent.');
    this.replaceItem(id, { ...card, state: 'sent' });
    try {
      await this.send({ id, prompt: feedbackPrompt(card, this.forgeCli(id)) });
    } catch (error) {
      this.replaceItem(id, card);
      throw error;
    }
  }

  setBabysitting({ id, on }: Commands['sessions.setBabysitting']['params']): void {
    checkTrueOrFalse(on, 'Whether the Merge request is watched');
    if (this.get(id).status === 'archived') throw new UserError('This Session is archived.');
    this.update(id, { babysitOff: on ? undefined : true });
    this.save(id, { babysit_off: on ? 0 : 1 });
  }

  setAutoPrompt({ id, on }: Commands['sessions.setAutoPrompt']['params']): void {
    checkTrueOrFalse(on, 'Whether auto-prompt is on');
    this.assertCanPrompt(id);
    this.update(id, { autoPrompt: on || undefined });
    this.save(id, { auto_prompt: on ? 1 : 0 });
  }

  private autoPromptsSoFar(id: number): number {
    return this.autoPromptsInARow.get(id) ?? 0;
  }

  private setAutoPrompts(id: number, count: number): void {
    this.autoPromptsInARow.set(id, count);
    this.save(id, { auto_prompts_in_a_row: count });
  }

  private resetAutoPrompts(id: number): void {
    if (this.autoPromptsSoFar(id) > 0) this.setAutoPrompts(id, 0);
  }

  private forgeCli(id: number): string | undefined {
    const kind = this.options.project(this.get(id).projectId)?.forge.kind;
    return kind && FORGE_CLI[kind];
  }

  private async lookUpMergeRequestState(id: number): Promise<void> {
    const session = this.get(id);
    const project = this.options.project(session.projectId);
    if (!session.mergeRequest || project?.forge.state !== 'available') return;
    try {
      const found = await viewMergeRequest(this.environmentOf(session).request, project.forge, project.checkout.path, session.mergeRequest.number);
      if (this.shuttingDown || found.url !== session.mergeRequest.url) return;
      this.save(id, { merge_request_state: found.state });
      this.update(id, { mergeRequestState: found.state });
    } catch {
      return;
    }
  }

  private async stopAgent(id: number): Promise<void> {
    this.endRun(id);
    const agent = this.live.get(id);
    this.live.delete(id);
    await agent?.close();
  }

  setUnread({ id, unread }: { id: number; unread: boolean }): boolean {
    const { status } = this.get(id);
    if (unread && (status === 'archived' || this.archiving.has(id))) return false;
    this.writeUnread(id, unread);
    return true;
  }

  private writeUnread(id: number, unread: boolean): void {
    this.update(id, { unread });
    this.save(id, { unread: unread ? 1 : 0 });
  }

  rename({ id, title }: Commands['sessions.rename']['params']): void {
    const session = this.get(id);
    if (!this.options.project(session.projectId)) throw new UserError("This Session's Project was removed, so it can't be renamed.");
    const trimmed = typeof title === 'string' ? title.trim() : '';
    if (!trimmed) throw new UserError('A Session needs a title.');
    this.update(id, { title: trimmed });
    this.save(id, { title: trimmed });
  }

  linkIssue({ id, issue }: Commands['sessions.linkIssue']['params']): void {
    const session = this.get(id);
    if (!this.options.project(session.projectId)) throw new UserError("This Session's Project was removed, so it can't be linked to an issue.");
    checkIssue(issue);
    const link = { number: issue.number, url: issue.url };
    this.update(id, { issue: link });
    this.save(id, { issue_number: link.number, issue_url: link.url });
  }

  unlinkIssue({ id }: Commands['sessions.unlinkIssue']['params']): void {
    const session = this.get(id);
    if (!this.options.project(session.projectId)) throw new UserError("This Session's Project was removed, so its issue can't be unlinked.");
    if (!session.issue) return;
    this.update(id, { issue: undefined });
    this.save(id, { issue_number: null, issue_url: null });
  }

  snooze({ id, until }: Commands['sessions.snooze']['params']): void {
    const session = this.get(id);
    if (until === null) {
      this.endSnooze(id);
      return;
    }
    if (typeof until !== 'number' || !Number.isFinite(until)) throw new Error('A snooze needs a time to wake at.');
    if (until <= this.options.clock.now()) throw new UserError('A snooze must end in the future.');
    if (session.status !== 'waiting') throw new UserError('Only a Waiting Session can be snoozed.');
    if (session.worktreeMissing) throw new UserError("This Session's worktree is missing; it can only be archived.");
    this.update(id, { snoozedUntil: until });
    this.save(id, { snoozed_until: until });
    this.watchWake(id);
  }

  private endSnooze(id: number, wake = false): void {
    this.clearWake(id);
    if (this.get(id).snoozedUntil === undefined) return;
    this.update(id, { snoozedUntil: undefined, ...(wake ? { unread: true } : {}) });
    const now = this.options.clock.now();
    this.save(id, { snoozed_until: null, ...(wake ? { unread: 1, woke_at: now } : {}) });
    if (wake) this.wokeAt.set(id, now);
  }

  archiveLeftWaiting(): Promise<void> {
    const check = (this.autoArchiving ?? Promise.resolve()).catch(() => {}).then(() => this.archiveLeftWaitingNow());
    this.autoArchiving = check;
    return check;
  }

  private async archiveLeftWaitingNow(): Promise<void> {
    const { on, days } = this.options.autoArchive();
    if (!on || this.shuttingDown) return;
    const cutoff = this.options.clock.now() - days * DAY_MS;
    const archived: number[] = [];
    for (const { id } of this.list()) {
      const session = this.sessions.get(id);
      if (!session || !this.isLeftWaitingSince(session, cutoff)) continue;
      try {
        const result = await this.archive({ id });
        if (!result.archived) continue;
        this.addItem(id, { kind: 'auto-archived', days });
        archived.push(id);
      } catch (error) {
        console.error(`could not auto-archive Session ${id}:`, error);
      }
    }
    if (archived.length) this.options.onCleanup?.({ kind: 'auto-archived', sessionIds: archived, days });
  }

  private isLeftWaitingSince(session: Session, since: number): boolean {
    const { id, status, snoozedUntil, mergeRequestState, updatedAt } = session;
    if (status !== 'waiting' || inRunOrAsking(session) || snoozedUntil !== undefined || mergeRequestState === 'open') return false;
    if (this.archiving.has(id) || this.deleting.has(id) || this.reopening.has(id)) return false;
    return Math.max(updatedAt, this.wokeAt.get(id) ?? 0) <= since;
  }

  private scheduleAutoArchiveCheck(): void {
    if (this.shuttingDown) return;
    this.autoArchiveCheck = this.options.clock.setTimeout(() => {
      this.scheduleAutoArchiveCheck();
      void this.archiveLeftWaiting();
    }, AUTO_ARCHIVE_CHECK_MS);
  }

  private watchWake(id: number): void {
    this.clearWake(id);
    const until = this.get(id).snoozedUntil;
    if (until === undefined || this.shuttingDown) return;
    const left = until - this.options.clock.now();
    if (left <= 0) {
      this.endSnooze(id, true);
      return;
    }
    this.wakes.set(
      id,
      this.options.clock.setTimeout(() => {
        this.wakes.delete(id);
        if (!this.shuttingDown) this.watchWake(id);
      }, Math.min(left, MAX_TIMER_MS)),
    );
  }

  private clearWake(id: number): void {
    const handle = this.wakes.get(id);
    if (handle !== undefined) this.options.clock.clearTimeout(handle);
    this.wakes.delete(id);
  }

  async lookUpBranches(environmentId: string): Promise<void> {
    const ids = this.list()
      .filter((s) => s.status !== 'archived' && this.options.project(s.projectId)?.checkout.environmentId === environmentId)
      .map((s) => s.id);
    await Promise.all(ids.map((id) => this.lookUpBranch(id)));
  }

  subscribeTranscript(id: number, listener: (items: TranscriptItem[]) => void): () => void {
    if (this.get(id).status !== 'archived') void this.lookUpBranch(id).then(() => this.lookUpDiffStat(id));
    const loaded = this.transcripts.get(id);
    if (loaded) return loaded.subscribe(listener);
    let unsubscribe: (() => void) | undefined;
    let cancelled = false;
    this.loadTranscript(id).then(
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
      if (this.options.project(this.get(id).projectId)?.checkout.environmentId !== environmentId) continue;
      this.live.delete(id);
      this.fail(id, ENVIRONMENT_RESTARTED, { evenIfWaiting: true });
      this.backgroundGone(id);
    }
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    if (this.autoArchiveCheck !== undefined) this.options.clock.clearTimeout(this.autoArchiveCheck);
    for (const handle of this.idleStops.values()) this.options.clock.clearTimeout(handle);
    this.idleStops.clear();
    for (const handle of this.stuckWatches.values()) this.options.clock.clearTimeout(handle);
    this.stuckWatches.clear();
    for (const handle of this.wakes.values()) this.options.clock.clearTimeout(handle);
    this.wakes.clear();
    for (const id of [...this.checkpoints.keys()]) this.checkpoint(id);
    this.subagents.checkpointAll();
    const now = this.options.clock.now();
    for (const [id, span] of [...this.spans]) {
      if (span.kind === 'run') this.trackSpan(id, undefined, now);
      else this.save(id, { wait_carried_ms: (span.carried ?? 0) + now - span.since });
    }
    this.spans.clear();
    await this.flush();
  }

  private async run(id: number, { text, attachments }: Message): Promise<void> {
    this.leaveBetweenRuns(id);
    let agent = this.live.get(id);
    if (!agent) {
      try {
        agent = await this.open(id);
      } catch (error) {
        if (!(error instanceof ResumeRefused)) return this.fail(id, (error as Error).message);
        this.update(id, { agentSessionId: undefined });
        this.save(id, { agent_session_id: null });
        return this.fail(id, `${error.message}. The next prompt starts a new conversation.`);
      }
    }
    await this.switched(id);
    const { model, effort, primaryAgent } = this.get(id);
    try {
      await agent.configure({ model, effort, primaryAgent });
    } catch (error) {
      this.fail(id, (error as Error).message);
      return;
    }
    this.keepPrimaryAgent(id);
    this.runModels.set(id, this.modelOf(id));
    let files: PromptFile[];
    try {
      files = await this.deliver(id, attachments);
    } catch (error) {
      if (this.interrupting.has(id)) return this.interrupted(id);
      this.fail(id, (error as Error).message);
      return;
    }
    if (this.interrupting.has(id)) return this.interrupted(id);
    if (asksToCompact(text)) this.compactAsked.set(id, true);
    else this.compactAsked.delete(id);
    agent.prompt({ text, files });
  }

  private leaveBetweenRuns(id: number): void {
    if (!this.betweenRuns.delete(id)) return;
    this.backgroundChanged(id);
    this.watchStuck(id);
  }

  private async deliver(id: number, attachments: Attachment[] | undefined): Promise<PromptFile[]> {
    if (!attachments?.length) return [];
    const environment = this.environmentOf(this.get(id));
    const delivering = new AbortController();
    this.delivering.set(id, delivering);
    try {
      return await this.options.attachments.deliver(id, attachments, { request: environment.request, folder: environment.attachmentsDir(), local: environment.local }, delivering.signal);
    } catch (error) {
      throw new Error(`Loom could not give ${this.get(id).agent} the attachments: ${(error as Error).message}`, { cause: error });
    } finally {
      if (this.delivering.get(id) === delivering) this.delivering.delete(id);
    }
  }

  answerLeadCall(call: LeadCall): Promise<LeadAnswer> {
    return this.leadTools.answer(call);
  }

  private leadsLoomToolsOf(lead: Session, bridgeAddress: string | undefined): Pick<LoomTools, 'env' | 'instructions'> {
    const usersInstructions = this.options.project(lead.projectId)?.leadInstructions || this.options.leadInstructions() || undefined;
    return { ...(bridgeAddress && { env: this.leadTools.env(lead.id, bridgeAddress) }), instructions: leadInstructions(usersInstructions) };
  }

  private async open(id: number): Promise<AgentSession> {
    const session = this.get(id);
    const environment = this.environmentOf(session);
    await environment.ready();
    await this.closing.get(id);
    let opened: AgentSession | undefined;
    const executable = environment.bridgeExecutable();
    const leadsLoomTools = session.lead ? this.leadsLoomToolsOf(session, environment.bridgeAddress()) : {};
    const agent = await this.adapterOf(session).open({
      environment,
      workingCopy: session.workingCopy.path,
      tempDir: environment.tempDir(),
      attachmentsDir: environment.attachmentsDir(),
      approvals: this.options.approvals(),
      ...(executable ? { loomTools: { command: executable, args: ['mcp'], ...leadsLoomTools } } : {}),
      ...(session.primaryAgent ? { primaryAgent: session.primaryAgent } : {}),
      ...(session.agentSessionId ? { resume: session.agentSessionId } : {}),
      onEvent: (event) => {
        if (opened && this.live.get(id) !== opened) return;
        this.onAgentEvent(id, event);
      },
    });
    opened = agent;
    while (this.archiving.has(id)) await this.archiving.get(id)!.catch(() => {});
    if (this.get(id).status === 'archived') {
      await agent.close();
      throw new UserError('This Session is archived.');
    }
    this.live.set(id, agent);
    if (agent.id !== this.get(id).agentSessionId) {
      this.reportedCosts.set(id, 0);
      this.save(id, { reported_cost: 0 });
    }
    this.update(id, { agentSessionId: agent.id, canStopSubagents: agent.stopSubagent ? true : undefined });
    this.save(id, { agent_session_id: agent.id });
    return agent;
  }

  private onAgentEvent(id: number, event: AgentEvent): void {
    const fromRecords = this.usageFromRecords(id);
    if (event.type === 'run-started') this.costReportedThisTurn.delete(id);
    if (event.type === 'usage' && event.cost !== undefined) this.recordCost(id, event.cost, fromRecords);
    if (event.type === 'turn-usage') return fromRecords ? undefined : this.recordUsage(id, event.tokens, this.turnCost(id, event.tokens));
    if (event.type === 'subagent-usage') {
      if (fromRecords) return;
      this.recordUsage(id, event.tokens, this.subagentCost(id));
      return this.addSubagentUsage(id, event.subagentId, event.tokens);
    }
    if (event.type === 'run-settled' || event.type === 'run-failed' || event.type === 'closed' || (event.type === 'subagent-status' && event.subagent.status !== 'running')) this.usageChanged(id);
    if (event.type === 'closed' && this.archiving.has(id)) {
      this.live.delete(id);
      return this.backgroundGone(id);
    }
    if (this.shuttingDown || this.get(id).status === 'archived') return;
    this.watchStuck(id);
    if (this.isStuck(id) && !SETTLING_EVENTS.has(event.type)) this.setStatus(id, { status: 'working' });
    if (this.interrupting.has(id) && (event.type === 'question-asked' || event.type === 'trust-asked' || event.type === 'approval-asked') && !('subagentId' in event && event.subagentId)) return this.live.get(id)?.cancel();
    switch (event.type) {
      case 'run-started':
        if (!event.background) return;
        this.leaveBetweenRuns(id);
        this.runModels.set(id, this.modelOf(id));
        if (this.get(id).status !== 'working' && !this.asks.has(id)) this.setStatus(id, { status: 'working' });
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
        return this.subagents.event(id, event.subagentId, event.event);
      case 'config':
        return this.configured(id, event.config);
      case 'commands':
        return this.update(id, { agentCommands: event.commands });
      case 'usage': {
        if (event.limits) this.reportLimits(id, event.limits);
        const context = { used: event.used, size: event.size };
        this.noteContextAfterCompaction(id, event.used);
        this.update(id, { context });
        return this.save(id, { context_used: context.used, context_size: context.size });
      }
      case 'text-delta':
        return this.appendText(id, 'agent', event.text);
      case 'thinking-delta':
        return this.appendText(id, 'thinking', event.text);
      case 'plan':
        if (!this.inRun(id)) return;
        return this.recordPlan(id, event.entries);
      case 'compaction':
        if (!this.inRun(id)) return;
        return this.recordCompaction(id, event);
      case 'compaction-summary':
        if (!this.inRun(id)) return;
        return this.streamCompactionSummary(id, event);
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
        const trusted = this.options.projectTrust.get(this.get(id).projectId);
        if (trusted !== undefined) return void this.live.get(id)?.answer(event.requestId, { kind: 'trust', trusted });
        return this.ask(id, event.requestId, { kind: 'trust', message: event.message, state: 'asked' });
      }
      case 'approval-asked': {
        const subagent = this.askingSubagent(id, event.subagentId);
        if (subagent === null || (!subagent && !this.mayAsk(id))) return this.live.get(id)?.answer(event.requestId, { kind: 'approval', approved: false });
        return void this.askApproval(id, event.requestId, event.action, subagent).catch((error: unknown) => console.error(`could not ask Session ${id}'s approval:`, error));
      }
      case 'run-settled': {
        if (this.interrupting.has(id)) return this.interrupted(id);
        const followUp = this.denyMessages.get(id);
        this.denyMessages.delete(id);
        this.endRun(id);
        this.markRunEnd(id);
        this.afterTurn(id);
        if (followUp) return this.sendNext(id, { text: followUp });
        const next = this.dequeue(id);
        if (next) return this.sendNext(id, messageOf(next));
        return this.runEnded(id, 'finished');
      }
      case 'run-failed':
        if (this.interrupting.has(id)) return this.interrupted(id);
        this.fail(id, event.error);
        return this.afterTurn(id);
      case 'closed':
        this.live.delete(id);
        this.fail(id, event.error ?? `${this.get(id).agent} stopped`);
        this.backgroundGone(id);
        return this.turnEnded(id);
    }
  }

  private askingSubagent(id: number, subagentId: string | undefined): AskingSubagent | undefined | null {
    if (subagentId === undefined) return undefined;
    const subagent = this.subagents.find(id, subagentId);
    return subagent?.status === 'running' ? { id: subagent.id, description: subagent.description } : null;
  }

  private recordCost(id: number, reported: number, fromRecords: boolean): void {
    const before = this.reportedCosts.get(id);
    if (reported === before) return;
    this.reportedCosts.set(id, reported);
    this.save(id, { reported_cost: reported });
    if (fromRecords) return;
    this.costReportedThisTurn.set(id, true);
    if (before !== undefined && reported > before) this.recordUsage(id, NO_TOKENS, reported - before);
  }

  private turnCost(id: number, tokens: TokenCounts): number | null {
    return this.costReportedThisTurn.has(id) || totalTokens(tokens) === 0 ? 0 : null;
  }

  private subagentCost(id: number): number | null {
    return (this.reportedCosts.get(id) ?? 0) > 0 ? 0 : null;
  }

  private reportLimits(id: number, limits: SubscriptionLimitReport): void {
    const key = this.usageKey(id);
    if (key) this.options.onLimits?.(key.agent, key.environmentId, limits);
  }

  private usageKey(id: number): { agent: string; environmentId: string } | undefined {
    const session = this.get(id);
    const environmentId = this.options.project(session.projectId)?.checkout.environmentId;
    return environmentId === undefined ? undefined : { agent: session.agent, environmentId };
  }

  private usageFromRecords(id: number): boolean {
    const key = this.usageKey(id);
    return !!key && !!this.options.usage?.covers(key.agent, key.environmentId);
  }

  private usageChanged(id: number): void {
    const key = this.usageKey(id);
    if (key) this.options.usage?.changed(key.agent, key.environmentId);
  }

  usageFiling(id: number): { projectId: number; projectName: string; modelName: (agent: string, model: string) => string | undefined } | undefined {
    const session = this.sessions.get(id);
    if (!session) return undefined;
    return {
      projectId: session.projectId,
      projectName: this.options.project(session.projectId)?.name ?? `Project ${session.projectId}`,
      modelName: (agent, model) => (agent === session.agent ? modelNameIn(session.agentConfig?.models, model) : undefined),
    };
  }

  addUsage(id: number, tokens: TokenCounts, cost: number | null): void {
    if (!this.sessions.has(id)) return;
    const usage = this.usageOf(id);
    this.update(id, { usage: { ...usage, tokens: usage.tokens + totalTokens(tokens), reportedCost: usage.reportedCost + (cost ?? 0), ...(cost === null ? { costUnknown: true } : {}) } });
  }

  addSubagentUsage(id: number, subagentId: string, tokens: TokenCounts): void {
    this.subagents.addTokens(id, subagentId, totalTokens(tokens));
  }

  private recordUsage(id: number, tokens: TokenCounts, cost: number | null): void {
    const session = this.get(id);
    const model = this.runModels.get(id) ?? this.modelOf(id);
    const turn = {
      sessionId: id,
      projectId: session.projectId,
      projectName: this.options.project(session.projectId)?.name ?? `Project ${session.projectId}`,
      model,
      modelName: modelNameIn(session.agentConfig?.models, model),
      endedAt: this.options.clock.now(),
      tokens,
      cost,
    };
    this.write((trx) => recordTurn(trx, turn));
    this.addUsage(id, tokens, cost);
  }

  private usageOf(id: number): SessionUsage {
    return this.get(id).usage ?? NO_USAGE;
  }

  private configured(id: number, agentConfig: AgentConfig): void {
    const before = this.get(id).agentConfig?.primaryAgent;
    this.update(id, { agentConfig });
    if (this.live.has(id) && before !== agentConfig.primaryAgent) this.keepPrimaryAgent(id);
  }

  private keepPrimaryAgent(id: number): void {
    const { agentConfig, primaryAgent, primaryAgentFixed } = this.get(id);
    const running = agentConfig?.primaryAgent;
    if (primaryAgentFixed || running === undefined || running === primaryAgent) return;
    this.update(id, { primaryAgent: running });
    this.save(id, { primary_agent: running });
  }

  private modelOf(id: number): string {
    const session = this.get(id);
    return session.model ?? session.agentConfig?.model ?? DEFAULT_MODEL;
  }

  private afterTurn(id: number): void {
    this.turnEnded(id);
    const looking = this.lookUpBranch(id).then(() => Promise.all([this.lookUpDiffStat(id), this.lookUpMergeRequest(id)]));
    this.afterTurns.set(id, looking);
    void looking.finally(() => {
      if (this.afterTurns.get(id) === looking) this.afterTurns.delete(id);
    });
  }

  private turnEnded(id: number): void {
    const through = this.transcripts.get(id)?.value.at(-1)?.id;
    if (through !== undefined) this.options.onTurnEnded?.(id, through);
  }

  private sendNext(id: number, message: Message): void {
    const notifications = this.takeNotifications(id);
    this.addItem(id, { kind: 'user', ...message, ...(notifications.length > 0 && { notifications }) });
    this.setStatus(id, { status: 'working' });
    void this.run(id, notifications.length > 0 ? { ...message, text: notificationsPrompt(notifications, message.text) } : message);
  }

  private news(id: number, reason: WaitingReason): void {
    this.options.onNews?.(id, reason);
    const session = this.get(id);
    this.tellLead(session, notificationOf(session, reason, this.transcripts.get(id)?.value ?? []));
  }

  private tellLead({ leadId }: Session, notification: LeadNotification | undefined): void {
    const lead = leadId === undefined ? undefined : this.sessions.get(leadId);
    if (!notification || !lead?.lead || lead.status === 'archived') return;
    this.holdNotifications(lead.id, [...(this.heldNotifications.get(lead.id) ?? []), notification]);
    this.scheduleNotifications(lead.id);
  }

  private holdNotifications(id: number, notifications: LeadNotification[]): void {
    if (notifications.length === 0 && !this.heldNotifications.has(id)) return;
    if (notifications.length > 0) this.heldNotifications.set(id, notifications);
    else this.heldNotifications.delete(id);
    this.save(id, { held_notifications: notifications.length > 0 ? JSON.stringify(notifications) : null });
  }

  private takeNotifications(id: number): LeadNotification[] {
    const held = this.heldNotifications.get(id) ?? [];
    this.holdNotifications(id, []);
    return held;
  }

  private scheduleNotifications(id: number): void {
    void Promise.resolve()
      .then(() => this.deliverNotifications(id))
      .catch((error: unknown) => console.error(`could not tell Lead ${id} what happened to its Sessions:`, error));
  }

  private async deliverNotifications(id: number): Promise<void> {
    if (!this.sessions.has(id)) return;
    await this.loadTranscript(id);
    await this.switched(id);
    if (this.shuttingDown || !this.heldNotifications.has(id) || !this.takesNotifications(id)) return;
    if (this.notifiedTurns(id) >= LEAD_NOTIFIED_TURNS_MAX) return this.pauseNotifications(id);
    this.setNotifiedTurns(id, this.notifiedTurns(id) + 1);
    this.sendNext(id, { text: '' });
  }

  private takesNotifications(id: number): boolean {
    const lead = this.sessions.get(id);
    if (!lead || lead.status !== 'waiting' || lead.worktreeMissing || endedEarly(lead)) return false;
    return !this.inRun(id) && !this.archiving.has(id) && !this.deleting.has(id) && !this.removing.has(lead.projectId);
  }

  private pauseNotifications(id: number): void {
    const said = this.transcript(id).value.findLast((item) => item.kind === 'user' || item.kind === 'notifications-paused');
    if (said?.kind === 'notifications-paused') return;
    this.addItem(id, { kind: 'notifications-paused', turns: LEAD_NOTIFIED_TURNS_MAX });
    this.writeUnread(id, true);
  }

  private notifiedTurns(id: number): number {
    return this.notifiedTurnsInARow.get(id) ?? 0;
  }

  private setNotifiedTurns(id: number, count: number): void {
    this.notifiedTurnsInARow.set(id, count);
    this.save(id, { notified_turns_in_a_row: count });
  }

  private resetNotifiedTurns(id: number): void {
    if (this.notifiedTurns(id) > 0) this.setNotifiedTurns(id, 0);
  }

  private ask(id: number, requestId: string, card: NewItem, reason: Extract<WaitingReason, 'question' | 'approval'> = 'question'): void {
    this.endStreaming(id);
    this.addItem(id, card);
    const seq = this.transcript(id).value.length - 1;
    let asked = this.asks.get(id);
    if (!asked) this.asks.set(id, (asked = new Map()));
    asked.set(seq, requestId);
    this.setStatus(id, { status: 'waiting', waitingReason: reason });
  }

  private async lookUpBranch(id: number): Promise<void> {
    let branch: string | undefined;
    try {
      if (!(await this.lookUpWorktree(id))) return;
      branch = await this.currentBranch(id);
      if (!branch) {
        const detached = await this.git(id, 'rev-parse', '--short', 'HEAD');
        if (detached.exitCode === 0) branch = detached.stdout.trim();
      }
    } catch {
      return;
    }
    if (!branch || this.shuttingDown || branch === this.get(id).branch) return;
    this.update(id, { branch });
    this.save(id, { branch });
  }

  async diff(id: number, scope: DiffScope = 'all'): Promise<DiffSummary> {
    checkScope(scope);
    const diff = await this.diffOf(id);
    if (!diff) return { available: false, reason: 'No diff available' };
    const live = this.get(id).status !== 'archived';
    const [summary, counts] = await Promise.all([diff.summary(scope), live ? diff.counts().catch(() => undefined) : undefined]);
    this.diffSummaries.set(summaryKey(id, scope), summary);
    if (scope === 'all' && live) this.recordDiffStat(id, WorkingCopyDiff.stat(filesOf(summary)));
    return summary.available && counts ? { ...summary, counts } : summary;
  }

  async diffFingerprint(id: number): Promise<string> {
    const diff = await this.diffOf(id);
    return diff ? diff.fingerprint() : '';
  }

  async diffBases(id: number): Promise<string[]> {
    return (await this.liveDiffOf(id)).bases();
  }

  async setDiffBase(id: number, base: string): Promise<void> {
    if (typeof base !== 'string') throw new Error('A diff base needs a name.');
    await (await this.liveDiffOf(id)).setBase(base);
    void this.lookUpDiffStat(id);
  }

  private async liveDiffOf(id: number): Promise<WorkingCopyDiff> {
    if (this.get(id).status === 'archived') throw new UserError("An archived Session's diff base can't change.");
    const diff = await this.diffOf(id);
    if (!diff) throw new UserError('No diff available');
    return diff;
  }

  async diffFile(id: number, path: string, scope: DiffScope = 'all'): Promise<FileDiff | null> {
    checkScope(scope);
    const diff = await this.diffOf(id);
    if (!diff) throw new UserError('No diff available');
    const key = summaryKey(id, scope);
    const known = this.diffSummaries.get(key);
    const listed = known && filesOf(known).find((f) => f.path === path);
    if (listed) {
      const found = await diff.file(listed, scope);
      if (found.text || found.truncated || listed.binary) return found;
    }
    const summary = await diff.summary(scope);
    this.diffSummaries.set(key, summary);
    const file = filesOf(summary).find((f) => f.path === path);
    return file ? diff.file(file, scope) : null;
  }

  private async diffOf(id: number): Promise<WorkingCopyDiff | undefined> {
    const session = this.get(id);
    if (session.status === 'archived' && !this.options.project(session.projectId)) return undefined;
    const environment = this.environmentOf(session);
    if (session.status !== 'archived') return session.worktreeMissing ? undefined : this.workingCopyDiff(session);
    if (session.workingCopy.kind !== 'worktree' || !session.branch) return undefined;
    const checkout = this.options.project(session.projectId)?.checkout.path;
    if (!checkout) return undefined;
    const found = await exec(environment.request, 'git', ['-C', checkout, 'rev-parse', '--verify', '--quiet', `refs/heads/${session.branch}`], GIT_TIMEOUT_MS);
    return found.exitCode === 0 ? new WorkingCopyDiff(environment, { repo: checkout, branch: session.branch, ...this.projectDefaultBranch(session) }, this.options.maxUntrackedCounted) : undefined;
  }

  private workingCopyDiff(session: Session): WorkingCopyDiff {
    return new WorkingCopyDiff(this.environmentOf(session), { repo: session.workingCopy.path, ...this.projectDefaultBranch(session) }, this.options.maxUntrackedCounted);
  }

  private projectDefaultBranch({ projectId }: { projectId: number }): { defaultBranch?: string } {
    const defaultBranch = this.options.project(projectId)?.defaultBranch;
    return defaultBranch ? { defaultBranch } : {};
  }

  private async lookUpDiffStat(id: number): Promise<void> {
    try {
      const session = this.get(id);
      if (session.status === 'archived' || session.worktreeMissing) return;
      const diff = this.workingCopyDiff(session);
      const summary = await diff.summary();
      this.diffSummaries.set(summaryKey(id, 'all'), summary);
      this.recordDiffStat(id, WorkingCopyDiff.stat(filesOf(summary)));
    } catch {
      return;
    }
  }

  private async lookUpMergeRequest(id: number): Promise<void> {
    const lookup = (this.mergeRequestLookups.get(id) ?? 0) + 1;
    this.mergeRequestLookups.set(id, lookup);
    const session = this.get(id);
    const forge = this.options.project(session.projectId)?.forge;
    if (session.status === 'archived' || session.worktreeMissing || forge?.state !== 'available') return;
    let branch: string | undefined;
    let onDefault = false;
    let found: FoundMergeRequest | undefined;
    try {
      branch = await this.currentBranch(id);
      if (!branch) return;
      onDefault = branch === (await this.defaultBranch(id));
      if (!onDefault) found = await this.findBranchMergeRequest(session, forge, branch);
    } catch {
      return;
    }
    await this.loadTranscript(id);
    if (this.shuttingDown || this.get(id).status === 'archived' || this.mergeRequestLookups.get(id) !== lookup) return;
    const linked = this.get(id).mergeRequest && this.mergeRequestLinks.get(id);
    if (onDefault) return this.setMergeRequest(id, undefined);
    if (linked?.branch === branch && (linked.byHand || !found)) return;
    this.setMergeRequest(id, found, found && { branch, byHand: false });
  }

  private async findBranchMergeRequest(session: Session, forge: ForgeStatus, branch: string): Promise<FoundMergeRequest | undefined> {
    const findFrom = (source: string) => findMergeRequest(this.environmentOf(session).request, forge, session.workingCopy.path, source);
    const found = await findFrom(branch);
    if (found) return found;
    const otherName = await this.pushedUnderOtherName(session, branch);
    return otherName ? findFrom(otherName) : undefined;
  }

  private async pushedUnderOtherName(session: Session, branch: string): Promise<string | undefined> {
    const result = await this.git(session.id, 'for-each-ref', '--format=%(upstream:remotename) %(upstream:remoteref)', `refs/heads/${branch}`);
    if (result.exitCode !== 0) throw new Error(`git for-each-ref failed: ${result.stderr}`);
    const upstream = /^origin refs\/heads\/(.+)$/.exec(result.stdout.trim())?.[1];
    if (!upstream || upstream === branch) return undefined;
    const bases = await this.workingCopyDiff(session).possibleBaseBranches();
    return bases.includes(upstream) ? undefined : upstream;
  }

  private setMergeRequest(id: number, mergeRequest: ForgeLink | undefined, linkage?: MergeRequestLinkage): void {
    const known = this.get(id).mergeRequest;
    const link = mergeRequest && linkage && { number: mergeRequest.number, url: mergeRequest.url };
    const same = known?.number === link?.number && known?.url === link?.url;
    const was = this.mergeRequestLinks.get(id);
    if (same && was?.branch === linkage?.branch && was?.byHand === linkage?.byHand) return;
    if (link) this.mergeRequestLinks.set(id, linkage!);
    else this.mergeRequestLinks.delete(id);
    this.save(id, {
      merge_request_number: link?.number ?? null,
      merge_request_url: link?.url ?? null,
      merge_request_branch: link ? linkage!.branch : null,
      merge_request_by_hand: link && linkage!.byHand ? 1 : 0,
      merge_request_state: link ? 'open' : null,
      ...(same ? {} : { babysit_off: 0 }),
    });
    if (same) return;
    this.update(id, { mergeRequest: link, mergeRequestState: link ? 'open' : undefined, babysitOff: undefined });
    if (link) {
      this.endStreaming(id);
      this.addItem(id, { kind: 'merge-request', ...link });
    }
  }

  private toolReported(id: number, event: ToolEvent): void {
    const pages = this.pagesRendered(id, event);
    const rendering = this.renderCalls.get(id)?.has(event.toolCallId);
    this.recordTool(id, rendering && event.input !== undefined ? { ...event, input: inputWithoutHtml(event.input) } : event);
    if (rendering && (event.status === 'completed' || event.status === 'failed')) this.renderCalls.get(id)?.set(event.toolCallId, undefined);
    for (const page of pages) this.showPage(id, page);
    this.noticeLinkCall(id, event);
  }

  private pagesRendered(id: number, { toolCallId, name, title, status, input, scriptCalls }: ToolEvent): RenderedPage[] {
    if (this.transcript(id).value.some((i) => i.kind === 'tool' && i.toolCallId === toolCallId && i.status !== 'running')) return [];
    const calls = this.renderCalls.get(id) ?? new Map<string, string | undefined>();
    if (isRenderTool(name ?? '') || isRenderTool(title ?? '') || calls.has(toolCallId)) {
      calls.set(toolCallId, input ?? calls.get(toolCallId));
      this.renderCalls.set(id, calls);
      if (status !== 'completed') return [];
      const page = renderedPage(calls.get(toolCallId));
      return page ? [page] : [];
    }
    if (status !== 'completed' && status !== 'failed') return [];
    return (scriptCalls ?? []).flatMap((call) => {
      const page = call.status === 'completed' && isRenderTool(call.name) ? renderedPage(call.input) : undefined;
      return page ?? [];
    });
  }

  private showPage(id: number, { title, html }: RenderedPage): void {
    this.endStreaming(id);
    const itemId = this.transcript(id).value.length;
    this.addItem(id, { kind: 'html', title, key: randomBytes(16).toString('hex') });
    const settle = (change: Partial<PageItem>) => {
      const item = this.transcripts.get(id)?.value[itemId];
      if (item?.kind === 'html' && !this.shuttingDown) this.replaceItem(id, { ...item, ...change });
    };
    void this.keepPage(id, html).then(settle, (error: unknown) => {
      console.error(`could not keep a page of Session ${id}:`, error);
      settle({ error: "Loom couldn't keep this page." });
    });
  }

  private async keepPage(id: number, html: string): Promise<Pick<PageItem, 'source' | 'page'>> {
    const { attachments } = this.options;
    const session = this.get(id);
    const environment = this.environmentOf(session);
    try {
      const source = await attachments.storePage(id, html);
      const shown = await embedImages(html, imageReader(environment.request, [session.workingCopy.path, environment.tempDir()]));
      return { source, page: shown === html || this.deleted.has(id) ? source : await attachments.storePage(id, shown) };
    } finally {
      if (this.deleted.has(id)) await attachments.remove(id);
    }
  }

  private noticeLinkCall(id: number, { toolCallId, name, title, status, scriptCalls }: ToolEvent): void {
    if (scriptCalls && (status === 'completed' || status === 'failed')) this.noticeScriptLinks(id, scriptCalls);
    let calls = this.linkCalls.get(id);
    const tool = linkToolOf(name ?? '') ?? linkToolOf(title ?? '');
    if (tool) {
      if (!calls) this.linkCalls.set(id, (calls = new Map()));
      calls.set(toolCallId, tool);
    }
    const linking = calls?.get(toolCallId);
    if (!calls || !linking || (status !== 'completed' && status !== 'failed')) return;
    calls.delete(toolCallId);
    if (calls.size === 0) this.linkCalls.delete(id);
    if (status === 'failed') return;
    const card = this.transcript(id).value.findLast((i) => i.kind === 'tool' && i.toolCallId === toolCallId);
    const named = card?.kind === 'tool' ? linkToolInput(card.input) : undefined;
    if (named) this.linkNamed(id, linking, named);
  }

  private noticeScriptLinks(id: number, scriptCalls: ScriptCall[]): void {
    for (const call of scriptCalls) {
      const tool = linkToolOf(call.name);
      const named = tool && call.status === 'completed' ? linkToolInput(call.input) : undefined;
      if (tool && named) this.linkNamed(id, tool, named);
    }
  }

  private linkNamed(id: number, tool: LinkTool, named: string): void {
    const [linked, refusal] =
      tool === 'merge-request'
        ? [this.linkMergeRequest({ id, mergeRequest: named }), (reason: string): NewItem => ({ kind: 'merge-request-refused', mergeRequest: named, reason })]
        : [this.options.linkNamedIssue(id, named), (reason: string): NewItem => ({ kind: 'issue-refused', issue: named, reason })];
    linked.catch((error: unknown) => {
      if (this.shuttingDown || this.get(id).status === 'archived') return;
      this.endStreaming(id);
      this.addItem(id, refusal((error as Error).message));
    });
  }

  private recordDiffStat(id: number, diffStat: DiffStat): void {
    if (this.shuttingDown || this.get(id).status === 'archived') return;
    const known = this.get(id).diffStat;
    if (known && known.files === diffStat.files && known.added === diffStat.added && known.removed === diffStat.removed) return;
    this.update(id, { diffStat });
  }

  private async lookUpWorktree(id: number): Promise<boolean> {
    const session = this.get(id);
    if (session.workingCopy.kind !== 'worktree') return true;
    const exists = await pathExists(this.environmentOf(session), session.workingCopy.path);
    const current = this.get(id);
    if (this.shuttingDown || current.status === 'archived') return false;
    if (exists === !current.worktreeMissing) return exists;
    this.update(id, { worktreeMissing: exists ? undefined : true });
    return exists;
  }

  private async currentBranch(id: number): Promise<string | undefined> {
    const result = await this.git(id, 'symbolic-ref', '--quiet', '--short', 'HEAD');
    return result.exitCode === 0 ? result.stdout.trim() : undefined;
  }

  private async defaultBranch(id: number): Promise<string | undefined> {
    const result = await this.git(id, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD');
    return result.exitCode === 0 ? result.stdout.trim().replace(/^origin\//, '') : undefined;
  }

  private git(id: number, ...args: string[]): Promise<ExecResult> {
    const session = this.get(id);
    return exec(this.environmentOf(session).request, 'git', ['-C', session.workingCopy.path, ...args], GIT_TIMEOUT_MS);
  }

  async leftoverWorktrees(): Promise<LeftoverWorktree[]> {
    const found = await Promise.all(
      this.options.projects().map((project) =>
        this.leftoversOf(project).catch((error: unknown) => {
          console.error(`could not look for leftover worktrees of ${project.name}:`, error);
          return [];
        }),
      ),
    );
    return found.flat();
  }

  private leftoversOf(project: Project): Promise<LeftoverWorktree[]> {
    const environment = this.environmentOf({ projectId: project.id });
    return this.inGitQueue(project.id, async () => {
      const unused = (await this.worktreesUnderRoot(project, environment)).filter((worktree) => !this.worktreeInUse(worktree.path));
      return Promise.all(
        unused.map(async (worktree) => {
          const work = await unsavedWork(environment, worktree.path);
          return { projectId: project.id, ...worktree, ...(work && { unsavedWork: work }) };
        }),
      );
    });
  }

  async removeLeftover({ projectId, path, discard = false }: Commands['worktrees.removeLeftover']['params']): Promise<RemoveLeftoverResult> {
    const project = this.options.project(projectId);
    if (!project) throw new UserError('There is no such Project.');
    const environment = this.environmentOf({ projectId });
    return this.inGitQueue(projectId, async () => {
      const listed = await this.worktreesUnderRoot(project, environment);
      if (!listed.some((worktree) => samePath(worktree.path, path)) || this.worktreeInUse(path)) throw new UserError(`${path} isn't a leftover worktree of "${project.name}".`);
      if (!discard) {
        const work = await unsavedWork(environment, path);
        if (work && (work.uncommitted || work.detached)) return { removed: false, unsavedWork: work };
      }
      await removeWorktree(environment, { checkout: project.checkout.path, path, force: discard });
      return { removed: true };
    });
  }

  private worktreesUnderRoot(project: Project, environment: SessionEnvironment): Promise<ExistingWorktree[]> {
    return worktreesUnder(environment, project.checkout.path, expandRoot(environment, this.options.worktreeRoot()));
  }

  private worktreeInUse(path: string): boolean {
    if (this.isClaimed(path)) return true;
    return [...this.sessions.values()].some((session) => (session.status !== 'archived' || this.reopening.has(session.id)) && samePath(session.workingCopy.path, path));
  }

  private inGitQueue<T>(projectId: number, task: () => Promise<T>): Promise<T> {
    const run = (this.gitQueues.get(projectId) ?? Promise.resolve()).catch(() => {}).then(task);
    this.gitQueues.set(projectId, run);
    return run;
  }

  private environmentOf(session: Pick<Session, 'projectId'>): SessionEnvironment {
    const environmentId = this.options.project(session.projectId)?.checkout.environmentId;
    const environment = environmentId === undefined ? undefined : this.options.environment(environmentId);
    if (!environment) throw new Error(`unknown Environment "${environmentId}"`);
    return environment;
  }

  private fail(id: number, error: string, { evenIfWaiting = false } = {}): void {
    if (this.shuttingDown) return;
    const { status } = this.get(id);
    const inRun = this.inRun(id) || this.betweenRuns.has(id);
    if (!inRun && !(evenIfWaiting && status === 'waiting')) return;
    this.leaveBetweenRuns(id);
    this.endRun(id);
    this.denyMessages.delete(id);
    this.addItem(id, { kind: 'error', message: error, ...(inRun ? {} : { betweenRuns: true as const }) });
    this.setStatus(id, { status: 'waiting', waitingReason: 'error', error });
  }

  private appendText(id: number, kind: 'agent' | 'thinking', text: string): void {
    const items = this.transcript(id).value;
    const last = items.at(-1);
    if (last?.kind === kind && last.streaming) {
      this.transcript(id).set([...items.slice(0, -1), { ...last, text: last.text + text }]);
      if (!this.checkpoints.has(id)) this.checkpoints.set(id, this.options.clock.setTimeout(() => this.checkpoint(id), CHECKPOINT_MS));
    } else {
      this.endStreaming(id);
      const model = this.runModels.get(id);
      const { agentConfig } = this.get(id);
      const running = agentConfig?.primaryAgent;
      this.addItem(id, { kind, text, streaming: true, ...(running ? { primaryAgent: primaryAgentName(agentConfig?.primaryAgents, running) } : {}), ...(model && model !== DEFAULT_MODEL ? { model } : {}) });
    }
  }

  private checkpoint(id: number): void {
    this.cancelCheckpoint(id);
    const last = this.transcript(id).value.at(-1);
    if (isStreamingText(last)) this.writeItem(id, last);
  }

  private cancelCheckpoint(id: number): void {
    const handle = this.checkpoints.get(id);
    if (handle === undefined) return;
    this.options.clock.clearTimeout(handle);
    this.checkpoints.delete(id);
  }

  private endStreaming(id: number): void {
    const items = this.transcript(id).value;
    const last = items.at(-1);
    if (!isStreamingText(last)) return;
    this.cancelCheckpoint(id);
    const ended = { ...last, streaming: false };
    this.transcript(id).set([...items.slice(0, -1), ended]);
    this.writeItem(id, ended);
  }

  private endRun(id: number): void {
    this.interrupting.delete(id);
    this.endStreaming(id);
    const items = this.transcript(id).value;
    const kept = new Map([...(this.asks.get(id) ?? [])].filter(([seq]) => this.fromRunningSubagent(id, items[seq])));
    if (kept.size) this.asks.set(id, kept);
    else this.asks.delete(id);
    this.approvedCalls.delete(id);
    this.linkCalls.delete(id);
    this.renderCalls.delete(id);
    this.plans.delete(id);
    this.compactionSummaries.delete(id);
    this.compactionsAwaitingAfter.delete(id);
    this.compactAsked.delete(id);
    const ends = (i: TranscriptItem): i is GoingItem => leftGoing(i) && !kept.has(i.id);
    if (!items.some(ends)) return;
    const ended = items.map((i) => (ends(i) ? endedItem(i) : i));
    this.transcript(id).set(ended);
    for (const [seq, item] of ended.entries()) if (item !== items[seq]) this.writeItem(id, item);
  }

  private markRunEnd(id: number): void {
    const items = this.transcript(id).value;
    const last = items.findLast((i) => i.kind === 'agent' || i.kind === 'user');
    if (last?.kind === 'agent' && !last.endedRun) this.replaceItem(id, { ...last, endedRun: { at: this.options.clock.now(), lastItem: items.at(-1)!.id } });
  }

  private fromRunningSubagent(id: number, item: TranscriptItem | undefined): boolean {
    const subagent = (item?.kind === 'question' || item?.kind === 'approval') && item.state === 'asked' ? item.subagent : undefined;
    return !!subagent && this.subagents.find(id, subagent.id)?.status === 'running';
  }

  private recordTool(id: number, { type: _type, scriptCalls: _scriptCalls, ...call }: ToolEvent): void {
    const input = call.input === undefined ? undefined : capToolOutput(call.input);
    const output = call.output === undefined ? undefined : capToolOutput(call.output);
    const diffs = call.diffs === undefined ? undefined : capToolDiffs(call.diffs);
    const changes = withoutUndefined({ ...call, input: input?.text, output: output?.text, diffs: diffs?.diffs });
    const items = this.transcript(id).value;
    const at = items.findLastIndex((i) => i.kind === 'tool' && i.toolCallId === call.toolCallId);
    const card = items[at];
    const truncated = (card?.kind === 'tool' && card.truncated) || input?.truncated || output?.truncated || diffs?.truncated;
    if (card?.kind !== 'tool') {
      this.endStreaming(id);
      return this.addItem(id, { kind: 'tool', title: 'Tool call', status: 'running', ...changes, ...(truncated ? { truncated } : {}) });
    }
    this.replaceItem(id, { ...card, ...changes, ...(truncated ? { truncated } : {}) });
  }

  private recordCompaction(id: number, { compactionId, status, summary, error }: Extract<AgentEvent, { type: 'compaction' }>): void {
    const streamed = this.compactionSummaries.get(id);
    const kept = summary ?? (streamed?.compactionId === compactionId ? streamed.text.trim() || undefined : undefined);
    if (status !== 'running') this.compactionSummaries.delete(id);
    const ending = withoutUndefined({ status, summary: status === 'completed' ? kept : undefined, error: status === 'failed' ? error : undefined });
    const items = this.transcript(id).value;
    const card = items.findLast((i) => i.kind === 'compaction' && i.compactionId === compactionId);
    if (card?.kind === 'compaction') {
      if (card.status !== 'running' || status === 'running') return;
      this.replaceItem(id, { ...card, ...ending });
    } else {
      this.endStreaming(id);
      const before = this.get(id).context?.used;
      const manual = this.compactAsked.has(id);
      this.compactAsked.delete(id);
      this.addItem(id, { kind: 'compaction', compactionId, ...ending, ...(manual ? { manual: true as const } : {}), ...(before ? { before } : {}) });
    }
    if (status === 'completed') this.compactionsAwaitingAfter.set(id, card?.id ?? items.length);
  }

  private streamCompactionSummary(id: number, { compactionId, text }: CompactionSummary): void {
    const streamed = this.compactionSummaries.get(id);
    this.compactionSummaries.set(id, { compactionId, text: (streamed?.compactionId === compactionId ? streamed.text : '') + text });
  }

  private noteContextAfterCompaction(id: number, used: number): void {
    const seq = this.compactionsAwaitingAfter.get(id);
    if (seq === undefined || used === 0) return;
    this.compactionsAwaitingAfter.delete(id);
    const card = this.transcript(id).value[seq];
    if (card?.kind === 'compaction') this.replaceItem(id, { ...card, after: used });
  }

  private recordPlan(id: number, entries: PlanEntry[]): void {
    const card = this.plans.get(id);
    if (card !== undefined) return this.replaceItem(id, { kind: 'plan', id: card, entries });
    if (entries.length === 0) return;
    this.endStreaming(id);
    this.plans.set(id, this.transcript(id).value.length);
    this.addItem(id, { kind: 'plan', entries });
  }

  private replaceItem(id: number, item: TranscriptItem): void {
    this.transcript(id).set(this.transcript(id).value.map((i) => (i.id === item.id ? item : i)));
    this.writeItem(id, item);
  }

  private addItem(id: number, item: NewItem): void {
    const items = this.transcript(id).value;
    const added = { ...item, ...(keepsWhenSaid(item) ? { at: this.options.clock.now() } : {}), id: items.length } as TranscriptItem;
    this.transcript(id).set([...items, added]);
    this.writeItem(id, added);
  }

  private writeItem(id: number, { id: seq, kind, ...data }: TranscriptItem): void {
    if (this.deleted.has(id)) return;
    const row: EventsTable = { session_id: id, seq, kind, data: JSON.stringify(data) };
    this.write((trx) =>
      trx
        .insertInto('events')
        .values(row)
        .onConflict((oc) => oc.columns(['session_id', 'seq']).doUpdateSet({ kind: row.kind, data: row.data }))
        .execute(),
    );
  }

  private transcript(id: number): Topic<TranscriptItem[]> {
    const topic = this.transcripts.get(id);
    if (!topic) throw new Error(`Session ${id}'s transcript hasn't been read`);
    return topic;
  }

  private loadTranscript(id: number): Promise<Topic<TranscriptItem[]>> {
    const loaded = this.transcripts.get(id);
    if (loaded) return Promise.resolve(loaded);
    let loading = this.loading.get(id);
    if (!loading) {
      loading = this.options.db
        .selectFrom('events')
        .selectAll()
        .where('session_id', '=', id)
        .orderBy('seq')
        .execute()
        .then((rows) => {
          const topic = new Topic(rows.map(itemOf));
          this.transcripts.set(id, topic);
          return topic;
        })
        .finally(() => this.loading.delete(id));
      this.loading.set(id, loading);
    }
    return loading;
  }

  private setStatus(id: number, { status, waitingReason, error }: StatusChange): void {
    const updatedAt = this.options.clock.now();
    const unread = status === 'waiting';
    const was = this.get(id);
    this.trackSpan(id, spanOf(status, waitingReason), updatedAt);
    if (status === 'waiting' && waitingReason === 'stuck' && !(was.status === 'waiting' && was.waitingReason === 'stuck')) {
      this.write((trx) => trx.updateTable('sessions').set((eb) => ({ stuck_count: eb('stuck_count', '+', 1) })).where('id', '=', id).execute());
    }
    if (status === 'archived' && was.status !== 'archived') this.save(id, { archived_at: updatedAt });
    if (status !== 'archived' && was.status === 'archived') this.save(id, { archived_at: null });
    this.clearWake(id);
    this.update(id, { status, waitingReason, error, unread, updatedAt, snoozedUntil: undefined });
    this.save(id, { status, waiting_reason: waitingReason ?? null, error: error ?? null, unread: unread ? 1 : 0, updated_at: updatedAt, snoozed_until: null });
    this.watchIdle(id);
    this.watchStuck(id);
    const reason = waitingReason ?? 'finished';
    const again = was.status === 'waiting' && was.waitingReason === reason && reason !== 'feedback';
    if (status === 'waiting' && was.status !== 'archived' && !again) this.news(id, reason);
    if (status === 'waiting' && this.heldNotifications.has(id)) this.scheduleNotifications(id);
  }

  private watchStuck(id: number): void {
    const handle = this.stuckWatches.get(id);
    if (handle !== undefined) this.options.clock.clearTimeout(handle);
    this.stuckWatches.delete(id);
    if (this.shuttingDown || this.get(id).status !== 'working' || this.betweenRuns.has(id)) return;
    this.stuckWatches.set(
      id,
      this.options.clock.setTimeout(() => {
        this.stuckWatches.delete(id);
        if (!this.shuttingDown && this.get(id).status === 'working' && !this.asks.has(id)) this.setStatus(id, { status: 'waiting', waitingReason: 'stuck' });
      }, this.options.stuckAfterMs()),
    );
  }

  private trackSpan(id: number, kind: OpenSpan['kind'] | undefined, now: number): void {
    const open = this.spans.get(id);
    if (open && open.kind === kind) return;
    if (open) {
      const started = open.since - (open.carried ?? 0);
      this.write((trx) => recordSpan(trx, { session_id: id, kind: open.kind, started_at: started, ended_at: now }));
      if (open.carried) this.save(id, { wait_carried_ms: 0 });
    }
    if (kind) this.spans.set(id, { kind, since: now });
    else this.spans.delete(id);
    this.trackWorkingTime(id, open, kind, now);
  }

  private trackWorkingTime(id: number, open: OpenSpan | undefined, kind: OpenSpan['kind'] | undefined, now: number): void {
    const session = this.sessions.get(id);
    if (!session || (open?.kind !== 'run' && kind !== 'run')) return;
    const usage = this.usageOf(id);
    const workingMs = usage.workingMs + (open?.kind === 'run' ? Math.max(0, now - open.since) : 0);
    this.sessions.set(id, { ...session, usage: withoutUndefined({ ...usage, workingMs, workingSince: kind === 'run' ? now : undefined }) });
  }

  private watchIdle(id: number): void {
    const handle = this.idleStops.get(id);
    if (handle !== undefined) this.options.clock.clearTimeout(handle);
    this.idleStops.delete(id);
    if (this.shuttingDown || this.get(id).status !== 'waiting' || this.inRun(id) || !this.live.has(id) || this.runningInBackground(id) > 0) return;
    this.idleStops.set(id, this.options.clock.setTimeout(() => this.stopIdle(id), IDLE_STOP_MS));
  }

  private stopIdle(id: number): void {
    this.idleStops.delete(id);
    if (this.shuttingDown || this.get(id).status !== 'waiting' || this.inRun(id) || this.runningInBackground(id) > 0) return;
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

  private update(id: number, change: Partial<Session>): void {
    if (this.deleted.has(id)) return;
    this.sessions.set(id, withoutUndefined({ ...this.get(id), ...change }));
    this.publish();
  }

  private save(id: number, change: Partial<Omit<SessionsTable, 'id'>>): void {
    this.write((trx) => trx.updateTable('sessions').set(change).where('id', '=', id).execute());
  }

  private write(write: Write): void {
    this.pending.push(write);
    if (this.pending.length === 1) queueMicrotask(() => this.commit());
  }

  private commit(): void {
    const writes = this.pending;
    if (!writes.length) return;
    this.pending = [];
    this.saving = this.saving
      .then(() =>
        this.options.db.transaction().execute(async (trx) => {
          for (const write of writes) await write(trx);
        }),
      )
      .catch((error: unknown) => console.error('could not save Sessions:', error));
  }

  async flush(): Promise<void> {
    this.commit();
    await this.saving;
  }

  private get(id: number): Session {
    const session = this.sessions.get(id);
    if (!session) throw new Error(`unknown Session ${id}`);
    return session;
  }

  private publish(): void {
    this.options.onChange(this.list());
  }
}

function inRunOrAsking({ status, waitingReason }: Pick<Session, 'status' | 'waitingReason'>): boolean {
  return status === 'working' || (status === 'waiting' && (waitingReason === 'question' || waitingReason === 'approval' || waitingReason === 'stuck'));
}

function spanOf(status: SessionStatus, waitingReason: WaitingReason | undefined): OpenSpan['kind'] | undefined {
  if (status === 'working') return 'run';
  if (status === 'waiting' && (waitingReason === 'question' || waitingReason === 'approval' || waitingReason === 'finished')) return 'wait';
  return undefined;
}

function promptText(prompt: string, { attached = false, comments }: { attached?: boolean; comments?: MessageComment[] } = {}): string {
  if (typeof prompt !== 'string') throw new Error('A prompt must be text.');
  const text = [prompt.trim(), ...diffCommentBlocks(comments)].filter(Boolean).join('\n\n');
  if (!text && !attached) throw new UserError('A prompt needs some text.');
  return text;
}

function messageOf({ text, attachments }: Message): Message {
  return withoutUndefined({ text, attachments });
}

function checkIssue(issue: ForgeLink): void {
  if (typeof issue !== 'object' || issue === null || !Number.isInteger(issue.number) || issue.number <= 0 || !/^https?:\/\//i.test(issue.url ?? '')) {
    throw new Error('An issue needs a number and an http(s) link.');
  }
}

function checkPick({ model, effort, primaryAgent }: { [K in keyof AgentPick]?: unknown }): void {
  if (primaryAgent !== undefined && (typeof primaryAgent !== 'string' || !primaryAgent)) throw new Error('A primary agent needs a name.');
  if (model !== undefined && (typeof model !== 'string' || !model)) throw new Error('A model needs a name.');
  if (effort !== undefined && (typeof effort !== 'string' || !effort)) throw new Error('An Effort level needs a name.');
}

function checkExisting(existing: ExistingWorkingCopy): void {
  if (typeof existing !== 'object' || existing === null) throw new Error('An existing working copy needs a branch or a worktree.');
  if ('worktree' in existing) {
    if (typeof existing.worktree !== 'string' || !existing.worktree) throw new Error('An existing worktree needs its path.');
    return;
  }
  checkBranch(existing.branch, 'An existing branch');
}

function checkBranch(branch: ExistingBranch | undefined, what: string): void {
  if (typeof branch?.name !== 'string' || !branch.name || branch.name.startsWith('-') || typeof branch.remote !== 'boolean') {
    throw new Error(`${what} needs a name, and whether it is on origin.`);
  }
}

function issuePrompt(issue: Issue): string {
  const heading = `#${issue.number} ${(issue.title ?? '').trim()}`.trimEnd();
  return [`${heading}\n${issue.url}`, (issue.body ?? '').trim()].filter(Boolean).join('\n\n');
}

interface MergeRequestLinkage {
  branch: string;
  byHand: boolean;
}

type LinkTool = 'merge-request' | 'issue';

function linkToolOf(title: string): LinkTool | undefined {
  const tool = /^(?:mcp__)?loom(?:__|[_.:-])link_(merge_request|issue)$/i.exec(title.trim())?.[1]?.toLowerCase();
  return tool === 'merge_request' ? 'merge-request' : tool === 'issue' ? 'issue' : undefined;
}

function linkToolInput(input: string | undefined): string | undefined {
  try {
    const { number, url } = JSON.parse(input ?? '') as { number?: unknown; url?: unknown };
    if ((typeof number === 'number' || typeof number === 'string') && String(number).trim()) return String(number).trim();
    return typeof url === 'string' && url.trim() ? url.trim() : undefined;
  } catch {
    return undefined;
  }
}

function mergeRequestPrompt(cli: string): string {
  return `Open a Merge request for this branch with ${cli}, or update it if one is already open: push the branch, then write its title and description from our conversation.`;
}

function canAutoPrompt(session: Session): boolean {
  return !!session.autoPrompt && !session.worktreeMissing && !endedEarly(session);
}

function endedEarly({ waitingReason }: Pick<Session, 'waitingReason'>): boolean {
  return waitingReason === 'stopped' || waitingReason === 'error' || waitingReason === 'interrupted';
}

function baseNamed(name: string): ExistingBranch {
  return name.startsWith('origin/') ? { name: name.slice('origin/'.length), remote: true } : { name, remote: false };
}

function titleOf(prompt: string): string {
  const line = prompt.split('\n', 1)[0]!.trim();
  return line.length > MAX_TITLE_LENGTH ? `${line.slice(0, MAX_TITLE_LENGTH - 1).trimEnd()}…` : line;
}

function fromRow(row: Omit<SessionsTable, 'id'> & { id: number }): Session {
  return withoutUndefined({
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    workingCopy: { kind: row.working_copy_kind, path: row.working_copy_path },
    agent: row.agent,
    agentSessionId: row.agent_session_id ?? undefined,
    branch: row.branch ?? undefined,
    issue: linkOf(row.issue_number, row.issue_url),
    mergeRequest: linkOf(row.merge_request_number, row.merge_request_url),
    mergeRequestState: row.merge_request_number === null ? undefined : (row.merge_request_state ?? undefined),
    model: row.model ?? undefined,
    effort: row.effort ?? undefined,
    primaryAgent: row.primary_agent ?? undefined,
    context: row.context_used === null || row.context_size === null ? undefined : { used: row.context_used, size: row.context_size },
    status: row.status,
    waitingReason: row.waiting_reason ?? undefined,
    error: row.error ?? undefined,
    unread: row.unread !== 0,
    snoozedUntil: row.snoozed_until ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    autoPrompt: row.auto_prompt !== 0 || undefined,
    babysitOff: row.babysit_off !== 0 || undefined,
    fullAccess: row.approval_mode === 'full' || undefined,
    lead: row.kind === 'lead' || undefined,
    leadId: row.lead_id ?? undefined,
  });
}

type ToolEvent = Extract<AgentEvent, { type: 'tool-started' | 'tool-updated' }>;

type PageItem = Extract<TranscriptItem, { kind: 'html' }>;

type GoingItem = Extract<TranscriptItem, { kind: 'tool' | 'compaction' | 'question' | 'trust' | 'approval' }>;

function leftGoing(item: TranscriptItem): item is GoingItem {
  return ((item.kind === 'tool' || item.kind === 'compaction') && item.status === 'running') || ((item.kind === 'question' || item.kind === 'trust' || item.kind === 'approval') && item.state === 'asked');
}

function endedItem(item: GoingItem): TranscriptItem {
  if (item.kind === 'tool') return { ...item, status: 'failed' };
  if (item.kind === 'compaction') return { ...item, status: 'cancelled' };
  return { ...item, state: 'expired' };
}

type CompactionSummary = Omit<Extract<AgentEvent, { type: 'compaction-summary' }>, 'type'>;

function asksToCompact(text: string): boolean {
  return /^\/compact(\s|$)/.test(text.trim());
}

function isStreamingText(item: TranscriptItem | undefined): item is Extract<TranscriptItem, { kind: 'agent' | 'thinking' }> {
  return (item?.kind === 'agent' || item?.kind === 'thinking') && item.streaming;
}

const DEFAULT_MODEL = 'default';

function itemOf(row: EventsTable): TranscriptItem {
  const item = { ...(JSON.parse(row.data) as object), kind: row.kind, id: row.seq } as TranscriptItem;
  return item.kind === 'html' && !item.page ? { ...item, error: item.error ?? 'Loom quit before it had kept this page.' } : item;
}

function linkOf(number: number | null, url: string | null): ForgeLink | undefined {
  return number === null || url === null ? undefined : { number, url };
}

function summaryKey(id: number, scope: DiffScope): string {
  return `${id}:${scope}`;
}

function checkScope(scope: DiffScope): void {
  if (!DIFF_SCOPES.includes(scope)) throw new Error(`${String(scope)} isn't a diff scope.`);
}

function filesOf(summary: DiffSummary): DiffFile[] {
  return summary.available ? summary.files : [];
}

function beingRemoved(project: Pick<Project, 'name'>): Error {
  return new UserError(`The Project "${project.name}" is being removed.`);
}

/** The branch a worktree Session is on: a checkout Session's is the checkout's, not its own. */
function worktreeBranch(session: Session): string | undefined {
  return session.workingCopy.kind === 'worktree' ? session.branch : undefined;
}
