// The Session service: every Session, its status, and its conversation with
// its agent. Adapters report facts (a run started, text arrived, the run
// settled or failed); this service derives each Session's status from them.
import type { Transaction } from 'kysely';
import { FORGE_CLI, hasNothingToSend, keepsWhenSaid, isApprovalMode, MAX_AUTO_PROMPTS, MAX_LISTED_FILES, modelNameIn, type Answer, type BabysitStatus, type EndedMergeRequestState, type MergeRequestState, type ApprovalCategory, type ApprovalDecision, type ApprovalMode, type ApprovalPolicy, type ArchiveResult, type Attachment, type CloseSessionParams, type DeleteResult, type Branches, type Commands, type ExistingBranch, type ExistingWorkingCopy, type MessageComment, type DiffFile, DIFF_SCOPES, type DiffScope, type DiffStat, type DiffSummary, type FileDiff, type ForgeLink, type HighlightCounts, type Issue, type ModelChoice, type ModelPick, type PlanEntry, type Project, type QueuedMessage, type RemoveProjectResult, type Session, type UnsavedSession, type UnsavedWork, type SessionStatus, type SessionUsage, type TokenCounts, totalTokens, type TranscriptItem, type WaitingReason, type WorkingCopyKind } from '../../shared/api';
import { issueBranch, suggestBranch } from '../../shared/branches';
import { ResumeRefused, type AgentEnvironment, type AgentEvent, type AgentSession, type ApprovalAction, type PromptFile, type ScriptCall } from '../agents/adapter';
import type { Clock, TimerHandle } from '../clock';
import { exec, type ExecResult } from '../environments/exec';
import { GIT_TIMEOUT_MS } from '../projects/forge';
import type { FeedbackDelivery } from './babysit';
import { diffCommentBlocks } from './diff-comment-prompt';
import { feedbackPrompt } from './feedback-prompt';
import { findMergeRequest, isPageOf, mergeRequestForge, mergeRequestNamed, viewMergeRequest, type FoundMergeRequest } from '../projects/merge-requests';
import type { LoomDatabase } from '../storage/database';
import type { EventsTable, Schema, SessionsTable } from '../storage/schema';
import { Topic } from '../topic';
import { WorkingCopyDiff } from './diff';
import { commitWork, createWorktree, findWorktree, listBranches, listFiles, pathExists, removeWorktree, unsavedWork, type GitEnvironment } from './working-copies';
import { capToolDiffs, capToolOutput } from './tool-output';
import { checkAnswer } from '../../shared/answers';
import { goingOn } from '../../shared/going-on';
import { classifyApproval, mayPush, type ApprovalContext, type ApprovalVerdict } from './approvals';
import { checkAttachments, type Attachments } from './attachments';
import { recordSpan, recordTurn } from '../usage/usage';
import { Subagents } from './subagents';
import type { AskingSubagent, NewAttachment, Subagent } from '../../shared/api';
import type { Agents } from '../agents/registry';

export interface SessionsOptions {
  db: LoomDatabase;
  clock: Clock;
  agents: Agents;
  project: (id: number) => Project | undefined;
  /** The Environment with this id, if Loom knows it. */
  environment: (id: string) => SessionEnvironment | undefined;
  /** The worktree root setting. */
  worktreeRoot: () => string;
  onChange: (sessions: Session[]) => void;
  /** How many untracked files a diff counts lines for; defaults to the diff service's limit. */
  maxUntrackedCounted?: number;
  /** Whether each Project's local files are trusted, as the user last said; undefined until asked. */
  projectTrust: {
    get(projectId: number): boolean | undefined;
    /** Takes effect for `get` at once; resolves once saved. */
    set(projectId: number, trusted: boolean): Promise<void>;
  };
  /** Whether a Session started now has auto-prompt on. */
  autoPromptDefault: () => boolean;
  /** The Approval mode of a Session started now without one picked. */
  approvalModeDefault: () => ApprovalMode;
  /** The approval settings, as they are now. */
  approvals: () => ApprovalPolicy;
  /** How long a Working Session's agent may say nothing before the Session is stuck, as the setting is now. */
  stuckAfterMs: () => number;
  /** The models `agent` offers in the Project's checkout (see `projects.models`); may reject when they can't be listed now. */
  models: (projectId: number, agent: string) => Promise<ModelChoice[]>;
  /** Where the files attached to messages are kept. */
  attachments: Attachments;
  /** A turn has ended, however it did: its transcript runs through item `throughItem`. For Session highlights. */
  onTurnEnded?: (id: number, throughItem: number) => void;
  /** Links the issue the agent named with Loom's `link_issue` tool (its number, `#12`, or its URL); rejects with why it can't. */
  linkNamedIssue: (id: number, issue: string) => Promise<void>;
  /**
   * The Session has news for the user: it went Waiting for `reason`, or new
   * feedback came while it waits on an error or an interrupted run. Not
   * called when the user reopens it. For desktop notifications.
   */
  onNews?: (id: number, reason: WaitingReason) => void;
  /**
   * Usage read from the agents' own records (ADR 0012): once they `cover` a
   * Session's agent in its Environment, what its runs report isn't counted,
   * and Loom is told whenever the Session's agent may have used more.
   */
  usage?: {
    covers(agent: string, environmentId: string): boolean;
    changed(agent: string, environmentId: string): void;
  };
}

/** What the Session service needs from an Environment: its agent's, and git. */
export interface SessionEnvironment extends AgentEnvironment, GitEnvironment {
  /** Resolves once the Environment is connected, waiting while it starts; rejects if it can't start. */
  ready(): Promise<void>;
  /** Starts the Environment again if it failed to start. */
  restart(): Promise<void>;
  /** Its temp directory, where agents work freely: `/tmp`, or `%TEMP%` on native Windows. */
  tempDir(): string;
  /** The folder attachments are copied into for the agent, where it works freely too. */
  attachmentsDir(): string;
  /** Whether its bridge runs on this machine, so it can copy from Loom's own files. */
  local: boolean;
  /** The bridge binary's path there, which runs Loom's MCP server; undefined if the bridge didn't say. */
  bridgeExecutable(): string | undefined;
}

/** What a Session whose agent ended with its Environment's bridge shows. */
export const ENVIRONMENT_RESTARTED = 'Environment restarted';

const MAX_TITLE_LENGTH = 80;

/** How often streaming agent text is checkpointed to the database. */
export const CHECKPOINT_MS = 1000;

/** What Continue sends the agent of a run Loom quit or crashed during. */
export const CONTINUE_PROMPT = 'Loom stopped while you were working. Continue where you left off.';

/** What Continue sends the agent after the user stopped its run. */
export const CONTINUE_AFTER_STOP_PROMPT = 'I stopped you partway. Continue where you left off.';

/** What Continue sends the agent after its run failed partway through, with `error`. */
export const continueAfterErrorPrompt = (error: string) => `Your last run failed (${error}). Continue where you left off.`;

/** How long a Session waits with nothing in flight before its agent's process is stopped; its next prompt resumes it. */
export const IDLE_STOP_MS = 10 * 60_000;

/** The longest a timer can wait: setTimeout's limit. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** What to do once a run the user interrupted has ended: send the queued message `sendNow`, or else stop. */
type Interruption = { sendNow?: number };
/**
 * The agent events that always set the Session's status themselves: a stuck
 * run they come in isn't Working again first. A trust or Approval request
 * isn't one: Loom may answer it itself, the agent going on.
 */
const SETTLING_EVENTS = new Set<AgentEvent['type']>(['run-settled', 'run-failed', 'closed', 'question-asked']);
type StatusChange = { status: SessionStatus; waitingReason?: WaitingReason; error?: string };
const NO_TOKENS: TokenCounts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
const NO_USAGE: SessionUsage = { tokens: 0, reportedCost: 0, workingMs: 0 };
/** The stretch of time a Session is in, for the dashboard: since when. */
type OpenSpan = { kind: 'run' | 'wait'; since: number; carried?: number };
type Write = (trx: Transaction<Schema>) => Promise<unknown>;
/** What the user sends the agent: text, and the files attached to it, stored already. */
type Message = { text: string; attachments?: Attachment[] };
/** What archiving does with a worktree's unsaved work: hold back (neither flag), discard it, or commit it to keep it. */
type UnsavedHandling = Required<Pick<CloseSessionParams, 'discard' | 'commitWork'>>;
const NO_BRANCH_TO_COMMIT_TO = "This Session's worktree is on no branch, so its work can't be committed to one.";
/** A transcript item before it has its place in the transcript. */
type NewItem = TranscriptItem extends infer I ? (I extends TranscriptItem ? Omit<I, 'id'> : never) : never;

export class Sessions {
  /**
   * Every map of what Loom holds of each Session while it runs, by Session id:
   * a deleted Session is dropped from each. A new one is made with
   * `perSession` (or `perSessionTimers`), never `new Map`, so it is too.
   * Archives, deletions and reopens running are left out: they end on their own.
   */
  private readonly perSessionMaps: Array<Map<number, unknown>> = [];
  /** The maps of each Session's pending timers, cleared as well as dropped. */
  private readonly perSessionTimerMaps: Array<Map<number, TimerHandle>> = [];
  private readonly sessions = this.perSession<Session>();
  /** Conversations read from the database or started since, by Session. */
  private readonly transcripts = this.perSession<Topic<TranscriptItem[]>>();
  /** Conversations being read from the database. */
  private readonly loading = this.perSession<Promise<Topic<TranscriptItem[]>>>();
  /** The pending checkpoint of each Session's streaming agent text. */
  private readonly checkpoints = this.perSessionTimers();
  /** The agent conversation of each Session whose agent process is running. */
  private readonly live = this.perSession<AgentSession>();
  /** The pending idle stop of each Waiting Session's agent (IDLE_STOP_MS). */
  private readonly idleStops = this.perSessionTimers();
  /** The stuck watchdog of each Working Session: it fires once the agent has said nothing for `stuckAfterMs`. */
  private readonly stuckWatches = this.perSessionTimers();
  /** Idle agents still closing, by Session: the next one opened for the Session waits for the process to exit, so two never share its conversation. */
  private readonly closing = this.perSession<Promise<void>>();
  /** The last diff summary worked out per Session and DiffScope, which `diffFile` looks its file up in. */
  private readonly diffSummaries = new Map<string, DiffSummary>();
  /**
   * Archives running, by Session: an agent that opens meanwhile waits for the
   * outcome, and is closed if the Session was archived; its closing isn't a failure.
   */
  private readonly archiving = new Map<number, Promise<unknown>>();
  /** Deletions running, by Session: archived first, then forgotten. */
  private readonly deleting = new Map<number, Promise<unknown>>();
  /** Sessions deleted since the Client started, whose late news is dropped; ids are never used again. */
  private readonly deleted = new Set<number>();
  /** Archived Sessions being reopened, by Session. */
  private readonly reopening = new Map<number, Promise<void>>();
  /** Why each Session archived since the Client started was Waiting, or would be once stopped: what undoing the archive brings back. */
  private readonly archivedFrom = this.perSession<WaitingReason>();
  /** Projects being removed, which no new Session may start on. */
  private readonly removing = new Set<number>();
  /** What each Session's agent asked and waits on: the agent's request id, by transcript item id. */
  private readonly asks = this.perSession<Map<number, string>>();
  /**
   * The approval categories the user approved for the rest of each Session
   * ("for this Session"), while the Client runs.
   */
  private readonly grants = this.perSession<Set<ApprovalCategory>>();
  /** The tool calls approved in each Session's current run: more asks for the same call go through. */
  private readonly approvedCalls = this.perSession<Set<string>>();
  /** What the user said on denying Approval requests, sent to the agent as the next prompt once its run ends. */
  private readonly denyMessages = this.perSession<string>();
  /** Model and Effort changes in flight, by Session: a prompt given meanwhile waits for them. */
  private readonly switching = this.perSession<Promise<void>>();
  /** The id the next queued message gets: ids are given here, so a message is queued at once. */
  private nextQueuedId = 1;
  /**
   * The runs the user interrupted, by Session, until they end: with Stop, or
   * to send the queued message `sendNow`.
   */
  private readonly interrupting = this.perSession<Interruption>();
  /** What stops the delivery of a run's attachments, while they go. */
  private readonly delivering = this.perSession<AbortController>();
  /** Writes made in this tick, committed together in one transaction. */
  private pending: Write[] = [];
  /** Transactions, one after another so they land in order. */
  private saving: Promise<void> = Promise.resolve();
  private shuttingDown = false;
  /** Worktrees being made, by Project, one after another so names can't race. */
  private creatingWorktree = new Map<number, Promise<unknown>>();
  /** Existing worktrees Sessions are starting in, by path, with how many, until their records exist: archiving another Session leaves them be. */
  private claimed = new Map<string, number>();
  /**
   * How each Session's Merge request was linked: on which branch, and whether
   * by hand (the user or the agent's tool) rather than found on the branch.
   */
  private readonly mergeRequestLinks = this.perSession<MergeRequestLinkage>();
  /** Each Session's latest Merge request lookup: an earlier one still going is stale. */
  private readonly mergeRequestLookups = this.perSession<number>();
  /** What is being looked up after each Session's last turn, until it is done. */
  private readonly afterTurns = this.perSession<Promise<unknown>>();
  /** The calls of Loom's link tools in each Session's run, by tool call id, with what each links, until they complete. */
  private readonly linkCalls = this.perSession<Map<string, LinkTool>>();
  /** The plan card of each Session's run, by its item id, once the agent has given one. */
  private readonly plans = this.perSession<number>();
  /** The cost each Session's agent last reported for its conversation, which its next turn's cost is counted from. */
  private readonly reportedCosts = this.perSession<number>();
  /** The auto-prompts each Session has been sent since the user's last message; none if absent. */
  private readonly autoPromptsInARow = this.perSession<number>();
  /** The model each Session's run goes with, as Loom set it. */
  private readonly runModels = this.perSession<string>();
  /** The run or wait each Session is in, while the Client runs (see spanOf). */
  private readonly spans = this.perSession<OpenSpan>();
  /** The pending wake of each Snoozed Session. */
  private readonly wakes = this.perSessionTimers();
  /**
   * The Sessions Working on their Subagents alone: their agent is between
   * runs (its run ended, or was stopped) while a Subagent goes on.
   */
  private readonly betweenRuns = this.perSession<true>();
  /** Every Session's Subagents and their transcripts. */
  private readonly subagents: Subagents;

  private constructor(private readonly options: SessionsOptions) {
    this.subagents = new Subagents({ db: options.db, clock: options.clock, write: (write) => this.write(write), checkpointMs: CHECKPOINT_MS });
  }

  /** A map of something held per Session, which a deleted Session is dropped from. */
  private perSession<V>(): Map<number, V> {
    const map = new Map<number, V>();
    this.perSessionMaps.push(map);
    return map;
  }

  /** A map of a timer per Session, which a deleted Session's is cleared and dropped from. */
  private perSessionTimers(): Map<number, TimerHandle> {
    const map = this.perSession<TimerHandle>();
    this.perSessionTimerMaps.push(map);
    return map;
  }

  /**
   * The Session service, with the Sessions in the database. A Session that
   * was Working when the Client last stopped has lost its run: it is Waiting
   * as interrupted, its agent's last text as far as it was saved, and
   * nothing resumes it until the user says so (Continue, or a reply).
   */
  static async load(options: SessionsOptions): Promise<Sessions> {
    const sessions = new Sessions(options);
    const rows = await options.db.selectFrom('sessions').selectAll().execute();
    for (const row of rows) {
      sessions.sessions.set(row.id, sessions.withCapabilities(fromRow(row)));
      if (row.merge_request_branch !== null) sessions.mergeRequestLinks.set(row.id, { branch: row.merge_request_branch, byHand: row.merge_request_by_hand === 1 });
      if (row.reported_cost !== null) sessions.reportedCosts.set(row.id, row.reported_cost);
      if (row.auto_prompts_in_a_row > 0) sessions.autoPromptsInARow.set(row.id, row.auto_prompts_in_a_row);
    }
    await sessions.loadUsage();
    // A Subagent left running went with its agent's process.
    await sessions.subagents.load();
    const queued = await options.db.selectFrom('queued_messages').selectAll().orderBy('id').execute();
    for (const { id, session_id, text, attachments } of queued) {
      const session = sessions.sessions.get(session_id);
      const message: QueuedMessage = attachments ? { id, text, attachments: JSON.parse(attachments) as Attachment[] } : { id, text };
      if (session) sessions.sessions.set(session_id, { ...session, queue: [...(session.queue ?? []), message] });
      sessions.nextQueuedId = Math.max(sessions.nextQueuedId, id + 1);
    }
    // A wait for the user goes on from now, as the same wait, without the time Loom was closed: a
    // Session left finished is waiting again; one left on a question or Approval request ends its wait
    // as it's interrupted just below.
    const now = options.clock.now();
    const carried = new Map(rows.map((row) => [row.id, row.wait_carried_ms]));
    for (const session of sessions.list()) {
      if (spanOf(session.status, session.waitingReason) === 'wait') sessions.spans.set(session.id, { kind: 'wait', since: now, carried: carried.get(session.id) || undefined });
    }
    for (const session of sessions.list()) {
      // A Session waiting on a question or an Approval request, or stuck, was mid-run too: what the agent asked went with its process.
      if (!inRunOrAsking(session)) continue;
      await sessions.loadTranscript(session.id);
      sessions.endRun(session.id);
      sessions.addItem(session.id, { kind: 'interruption', by: 'quit' });
      sessions.setStatus(session.id, { status: 'waiting', waitingReason: 'interrupted' });
    }
    // One whose time came while Loom was closed comes back now.
    for (const session of sessions.list()) if (session.snoozedUntil !== undefined) sessions.watchWake(session.id);
    await sessions.flush();
    return sessions;
  }

  /** Each Session's usage so far, from its usage buckets and its runs. */
  private async loadUsage(): Promise<void> {
    const { db } = this.options;
    const [buckets, runs] = await Promise.all([
      db
        .selectFrom('usage_buckets')
        // totalTokens, in SQL.
        .select((eb) => [
          'session_id',
          eb.fn.sum<number>(eb(eb(eb(eb('input_tokens', '+', eb.ref('output_tokens')), '+', eb.ref('cache_read_tokens')), '+', eb.ref('cache_write_tokens')), '+', eb.ref('reasoning_tokens'))).as('tokens'),
          eb.fn.sum<number>('cost').as('cost'),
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
    for (const b of buckets) Object.assign(usageFor(b.session_id), { tokens: Number(b.tokens), reportedCost: Number(b.cost) });
    for (const r of runs) usageFor(r.session_id).workingMs = Number(r.ms);
    for (const [id, session] of this.sessions) this.sessions.set(id, { ...session, usage: usage.get(id) ?? { ...NO_USAGE } });
  }

  /**
   * What a worktree Session on the Project can start from, once `origin` is
   * fetched; a worktree other Sessions work in is listed too, to share.
   */
  async branches(projectId: number): Promise<Branches> {
    const project = this.options.project(projectId);
    if (!project) throw new Error(`unknown Project ${projectId}`);
    const environment = this.environmentOf({ projectId });
    await environment.ready();
    const branches = await listBranches(environment, project.checkout.path, project.defaultBranch);
    return branches;
  }

  /**
   * Whether another Session than `id` works in the Session's worktree, or
   * is starting in it: archiving the Session then leaves the worktree be.
   */
  private worktreeShared(id: number): boolean {
    const { workingCopy } = this.get(id);
    if (workingCopy.kind !== 'worktree') return false;
    if (this.claimed.has(workingCopy.path)) return true;
    // An archived Session being reopened is about to work in it again.
    const inUse = (other: Session) => other.status !== 'archived' || this.reopening.has(other.id);
    return [...this.sessions.values()].some((other) => other.id !== id && inUse(other) && other.workingCopy.kind === 'worktree' && other.workingCopy.path === workingCopy.path);
  }

  /** The files in the Session's working copy, for @-mentions. */
  files(id: number): Promise<string[]> {
    const session = this.get(id);
    if (this.reopenable(id)) {
      // Its worktree is gone until it is reopened: its branch has the same files.
      if (session.workingCopy.kind !== 'worktree') return this.listFilesIn(session.projectId, session.workingCopy.path);
      return session.branch ? this.projectFiles(session.projectId, session.branch) : Promise.resolve([]);
    }
    if (session.status === 'archived') throw new Error('This Session is archived.');
    if (session.worktreeMissing) throw new Error("This Session's worktree is missing; it can only be archived.");
    return this.listFilesIn(session.projectId, session.workingCopy.path);
  }

  /**
   * The files in the Project's checkout, or at `ref` there (a branch, as git
   * names it), for @-mentions before a Session exists.
   */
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

  /** Newest first. */
  list(): Session[] {
    return [...this.sessions.values()].sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
  }

  async create(params: Commands['sessions.create']['params']): Promise<Session> {
    const { projectId, workingCopy, issue } = params;
    const project = this.options.project(projectId);
    if (!project) throw new Error(`unknown Project ${projectId}`);
    if (this.removing.has(projectId)) throw beingRemoved(project);
    if (workingCopy !== 'checkout' && workingCopy !== 'worktree') throw new Error(`unsupported working copy "${workingCopy as string}"`);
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
    const agent = this.agentFor(projectId, params.agent);
    const newAttachments = await checkAttachments(params.attachments);
    const text = promptText(issue ? [issuePrompt(issue), params.prompt.trim()].filter(Boolean).join('\n\n') : params.prompt, { attached: newAttachments.length > 0 });
    let path = project.checkout.path;
    let branch: string | null = null;
    if (existing && 'worktree' in existing) {
      const found = await this.oneAtATime(projectId, async () => {
        const worktree = await findWorktree(this.environmentOf({ projectId }), project.checkout.path, existing.worktree, project.name);
        // Claimed until this Session's record exists, so archiving a Session sharing it can't remove it meanwhile.
        this.claimed.set(worktree.path, (this.claimed.get(worktree.path) ?? 0) + 1);
        return worktree;
      });
      path = found.path;
      branch = found.branch ?? null;
    } else if (workingCopy === 'worktree') {
      const environment = this.environmentOf({ projectId });
      ({ path, branch } = await this.oneAtATime(projectId, () =>
        createWorktree(environment, {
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
        }),
      ));
    }
    const now = this.options.clock.now();
    const values = {
      project_id: projectId,
      title: titleOf(text || newAttachments[0]!.name),
      working_copy_kind: workingCopy,
      working_copy_path: path,
      agent,
      agent_session_id: null,
      status: 'working' as const,
      waiting_reason: null,
      error: null,
      unread: 0,
      snoozed_until: null,
      branch,
      issue_number: issue?.number ?? null,
      issue_url: issue?.url ?? null,
      merge_request_number: null,
      merge_request_url: null,
      merge_request_branch: null,
      merge_request_by_hand: 0,
      model: params.model ?? null,
      // An Effort level is the model's: without a model picked, it is the agent's default model's.
      effort: params.effort ?? null,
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
    };
    let id: number;
    try {
      ({ id } = await this.options.db.insertInto('sessions').values(values).returning('id').executeTakeFirstOrThrow());
      this.sessions.set(id, { ...this.withCapabilities(fromRow({ id, ...values })), usage: { ...NO_USAGE, workingSince: now } });
      this.spans.set(id, { kind: 'run', since: now });
      this.reportedCosts.set(id, 0);
    } finally {
      if (existing && 'worktree' in existing) this.unclaim(path);
    }
    let attachments: Attachment[] | undefined;
    try {
      if (newAttachments.length) attachments = await this.options.attachments.store(id, newAttachments);
    } catch (error) {
      // A Session without its first message would be nothing to come back to: undone, with the worktree made for it.
      this.sessions.delete(id);
      await this.options.db
        .deleteFrom('sessions')
        .where('id', '=', id)
        .execute()
        .catch((e: unknown) => console.error(`could not undo Session ${id}:`, e));
      await this.options.attachments.remove(id).catch(() => {});
      if (workingCopy === 'worktree' && !(existing && 'worktree' in existing)) await this.undoWorktree(projectId, path, existing ? undefined : branch);
      throw new Error(`Loom could not keep the attachments: ${(error as Error).message}`);
    }
    const message = messageOf({ text, attachments });
    this.transcripts.set(id, new Topic<TranscriptItem[]>([]));
    this.addItem(id, { kind: 'user', ...message });
    this.publish();
    void this.lookUpBranch(id);
    void this.run(id, message);
    return this.sessions.get(id)!;
  }

  private agentFor(projectId: number, name: unknown): string {
    if (name === undefined) return this.options.agents.forNewSessions.name;
    if (typeof name !== 'string' || !this.options.agents.find(name)) throw new Error(`Loom can't run ${String(name)}.`);
    const environment = this.environmentOf({ projectId });
    if (environment.agentStatus?.(name)?.state !== 'ready') throw new Error(`${name} isn't ready in ${environment.label}.`);
    return name;
  }

  /** Lets go of one claim on an existing worktree a Session was starting in. */
  private unclaim(path: string): void {
    const left = (this.claimed.get(path) ?? 1) - 1;
    if (left > 0) this.claimed.set(path, left);
    else this.claimed.delete(path);
  }

  /** Removes a worktree made for a Session that couldn't start, and the branch made with it, if any. */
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

  async send({ id, prompt, attachments: attached, comments }: Commands['sessions.send']['params']): Promise<void> {
    const newAttachments = await checkAttachments(attached);
    const text = promptText(prompt, { attached: newAttachments.length > 0, comments });
    this.get(id);
    await this.loadTranscript(id);
    if (this.get(id).status !== 'archived') return this.prompt(id, text, newAttachments);
    // A message to an archived Session reopens it; one sent meanwhile goes once it has.
    const running = this.reopening.get(id);
    if (running) {
      await running.catch(() => {});
      return this.send({ id, prompt, attachments: attached, comments });
    }
    await this.reopen(id, () => this.prompt(id, text, newAttachments, { reopening: true }));
  }

  /** Reopens the archived Session (see `prepareReopen`), then runs `then` on it, tracked as one reopen. */
  private async reopen(id: number, then: () => Promise<void> | void): Promise<void> {
    const reopening = (async () => {
      await this.prepareReopen(id);
      await then();
    })();
    this.reopening.set(id, reopening);
    try {
      await reopening;
    } finally {
      if (this.reopening.get(id) === reopening) this.reopening.delete(id);
    }
  }

  /**
   * Undoes an archive: reopens the Session as a message would (see
   * `prepareReopen`), but sends none, so that it is Waiting again, as it was
   * before; Stopped if it was archived mid-run or while it waited on an
   * answer, which archiving denied.
   */
  async unarchive({ id }: { id: number }): Promise<void> {
    this.get(id);
    await this.loadTranscript(id);
    const running = this.reopening.get(id);
    if (running) {
      await running.catch(() => {});
      if (this.get(id).status !== 'archived') return;
    }
    if (this.get(id).status !== 'archived') throw new Error('This Session is not archived.');
    await this.reopen(id, () => {
      // Asked again: the Project may have started being removed meanwhile.
      this.assertCanReopen(id);
      this.setStatus(id, { status: 'waiting', waitingReason: this.archivedFrom.get(id) ?? 'finished' });
      this.archivedFrom.delete(id);
    });
  }

  /** Sends a prompt to the Session, or queues it; `reopening`, to an archived Session made ready by `prepareReopen`. */
  private async prompt(id: number, text: string, newAttachments: NewAttachment[], { reopening = false } = {}): Promise<void> {
    // A change of model or Effort made just before goes first: the marker, then this prompt on it.
    await this.switched(id);
    // A prompt that can't go is turned down before its attachments are kept.
    if (reopening) this.assertCanReopen(id);
    else if ((this.get(id).status !== 'working' || this.betweenRuns.has(id)) && !this.isStuck(id)) this.assertCanReply(id);
    const attachments = newAttachments.length ? await this.options.attachments.store(id, newAttachments) : undefined;
    const message = messageOf({ text, attachments });
    this.resetAutoPrompts(id);
    if (reopening) {
      // Asked again with the reply: the Project may have started being removed meanwhile.
      this.assertCanReopen(id);
      return this.reply(id, message, { reopening });
    }
    // Working on its Subagents alone, the agent takes the message now.
    if (this.get(id).status === 'working' && !this.betweenRuns.has(id)) return void this.enqueue(id, message);
    // A stuck run gives way to the message, as with Send now; one sent meanwhile waits its turn behind it.
    if (this.isStuck(id)) {
      const queued = this.enqueue(id, message);
      if (this.interrupting.get(id)?.sendNow !== undefined) return;
      return this.interrupt(id, { sendNow: queued.id });
    }
    this.reply(id, message);
  }

  /** Whether the archived Session can be reopened by a message: its Project is still there. */
  private reopenable(id: number): boolean {
    const session = this.get(id);
    return session.status === 'archived' && this.options.project(session.projectId) !== undefined;
  }

  /** Throws unless the archived Session can be reopened now. */
  private assertCanReopen(id: number): void {
    const session = this.get(id);
    const project = this.options.project(session.projectId);
    if (!project) throw new Error("This Session's Project was removed, so it can't be reopened.");
    if (this.removing.has(project.id)) throw beingRemoved(project);
    if (this.archiving.has(id)) throw new Error('This Session is being archived.');
    if (this.deleting.has(id)) throw new Error('This Session is being deleted.');
    if (session.status !== 'archived') throw new Error('This Session is no longer archived.');
  }

  /**
   * Readies an archived Session to be reopened, leaving it archived: a
   * worktree Session gets its worktree again, where it was, on the branch
   * archiving kept; its Merge request is looked up again, as it may have
   * ended meanwhile (Babysit then leaves it be). Turned down when its Project
   * was removed, its branch is gone, or something else is where its worktree was.
   */
  private async prepareReopen(id: number): Promise<void> {
    this.assertCanReopen(id);
    const session = this.get(id);
    const project = this.options.project(session.projectId)!;
    if (session.workingCopy.kind === 'worktree') {
      const environment = this.environmentOf(session);
      const { path } = session.workingCopy;
      const name = session.branch;
      if (await pathExists(environment, path)) {
        // Left over from an archive that didn't finish, it is used as it is, if it is the Session's.
        const head = await exec(environment.request, 'git', ['-C', path, 'rev-parse', '--abbrev-ref', 'HEAD'], GIT_TIMEOUT_MS).catch(() => undefined);
        const now = head?.exitCode === 0 ? head.stdout.trim() : undefined;
        if (!name || now !== name) {
          // Another Session works in it: moving it away would take it from that Session too.
          const sharer = [...this.sessions.values()].find((other) => other.id !== id && other.status !== 'archived' && other.workingCopy.kind === 'worktree' && other.workingCopy.path === path);
          if (sharer && name && now) throw new Error(`The Session "${sharer.title}" works in ${path}, now on "${now}"; switch it back to "${name}", or archive that Session, to reopen this one.`);
          throw new Error(`${path} isn't this Session's worktree on "${name ?? 'its branch'}"; move it away to reopen the Session.`);
        }
      } else {
        if (!name) throw new Error("This Session's worktree was on no branch, so it can't be reopened.");
        await this.oneAtATime(project.id, () =>
          createWorktree(environment, {
            checkout: project.checkout.path,
            projectName: project.name,
            branchPrefix: project.branchPrefix,
            root: this.options.worktreeRoot(),
            branch: { existing: { name, remote: false } },
            at: path,
          }),
        );
      }
    }
    if (session.mergeRequestState === 'open') await this.lookUpMergeRequestState(id);
  }

  /**
   * Sends `message` to a Waiting Session as the user's reply, or, `reopening`,
   * to an archived one: it becomes Working. Its transcript must be read.
   */
  private reply(id: number, message: Message, { reopening = false } = {}): void {
    if (!reopening) this.assertCanReply(id);
    this.addItem(id, { kind: 'user', ...message });
    this.setStatus(id, { status: 'working' });
    void this.run(id, message);
  }

  /** Drops a message from the Session's queue. */
  removeQueued({ id, queuedId }: { id: number; queuedId: number }): void {
    if (!this.dequeue(id, queuedId)) throw new Error('There is no such queued message.');
  }

  /** Changes the text of a queued message, which keeps its place and attachments. */
  editQueued({ id, queuedId, text }: { id: number; queuedId: number; text: string }): void {
    const message = this.queued(id, queuedId);
    if (hasNothingToSend({ text, attachments: message.attachments })) throw new Error('A queued message needs something to send: remove it instead.');
    const edited = { ...message, text };
    this.update(id, { queue: this.get(id).queue!.map((m) => (m === message ? edited : m)) });
    this.write((trx) => trx.updateTable('queued_messages').set({ text }).where('id', '=', queuedId).execute());
  }

  /**
   * Interrupts the Session's run without sending its queue: once the run
   * ends, the Session is Waiting (stopped), its queue kept.
   */
  async stop({ id }: { id: number }): Promise<void> {
    this.get(id);
    await this.loadTranscript(id);
    if (!this.inRun(id)) throw new Error('The agent is not working on this Session.');
    this.interrupt(id, {});
  }

  /** Stops one of the Session's Subagents, and only it, if its agent can. */
  async stopSubagent({ id, subagentId }: { id: number; subagentId: string }): Promise<void> {
    this.get(id);
    const agent = this.live.get(id);
    if (!agent || this.subagents.find(id, subagentId)?.status !== 'running') throw new Error('That Subagent is not running.');
    if (!agent.stopSubagent) throw new Error(`${this.get(id).agent} can't stop one Subagent on its own.`);
    await agent.stopSubagent(subagentId);
  }

  /** Calls `listener` with the Session's Subagents, then as they change. */
  subscribeSubagents(id: number, listener: (list: Subagent[]) => void): () => void {
    this.get(id);
    return this.subagents.subscribeList(id, listener);
  }

  /** Calls `listener` with a Subagent's transcript, read from the database, then as it changes. */
  subscribeSubagentTranscript(id: number, subagentId: string, listener: (items: TranscriptItem[]) => void): () => void {
    this.get(id);
    return this.subagents.subscribeTranscript(id, subagentId, listener);
  }

  /**
   * Asks the Session's agent to end its run; what happens once it has is
   * `interruption`. An agent still starting is never prompted.
   */
  private interrupt(id: number, interruption: Interruption): void {
    this.interrupting.set(id, interruption);
    this.delivering.get(id)?.abort();
    // Asked again each time: the user stopping twice may be an agent that didn't hear it.
    this.live.get(id)?.cancel();
  }

  /** Ends the run the user interrupted: sends the message they asked for, or else waits as stopped. */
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

  /**
   * The Session's agent is between runs, its run having ended without
   * error: Waiting (`reason`), unless a Subagent of its goes on, which keeps
   * it Working (or Waiting on what that one asked).
   */
  private runEnded(id: number, reason: Extract<WaitingReason, 'finished' | 'stopped'>): void {
    if (this.subagents.running(id) === 0) return this.setStatus(id, { status: 'waiting', waitingReason: reason });
    this.betweenRuns.set(id, true);
    if (!this.asks.has(id)) this.setStatus(id, { status: 'working' });
    this.subagentsChanged(id);
  }

  /**
   * Keeps the Session's view of its Subagents: how many run, and whether it
   * works on them alone. Once the last has ended with its agent between
   * runs, it is Waiting (finished).
   */
  private subagentsChanged(id: number): void {
    const running = this.subagents.running(id);
    if (running === 0 && this.betweenRuns.has(id)) {
      this.betweenRuns.delete(id);
      if (this.get(id).status === 'working') this.setStatus(id, { status: 'waiting', waitingReason: 'finished' });
    }
    const session = this.get(id);
    const subagentsOnly = this.betweenRuns.has(id) ? (true as const) : undefined;
    if (session.runningSubagents !== (running || undefined) || session.subagentsOnly !== subagentsOnly) this.update(id, { runningSubagents: running || undefined, subagentsOnly });
    // An idle agent may be stopped once none runs.
    this.watchIdle(id);
  }

  /** Expires what a Subagent that ended still asked: nothing waits on the answer any more. */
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
    // Its agent goes on with its run, or its Subagents do; with neither, it is Waiting once they're counted.
    if (this.get(id).status === 'waiting') this.setStatus(id, { status: 'working' });
  }

  /** The agent's process ended, and its Subagents with it. */
  private subagentsGone(id: number): void {
    this.subagents.endAll(id);
    this.betweenRuns.delete(id);
    this.subagentsChanged(id);
  }

  /**
   * Sends the queued message `queuedId` now: a run going is interrupted
   * first, and the message sent once it has ended; a Waiting Session is sent
   * it as its reply. The rest of the queue stays.
   */
  async sendNow({ id, queuedId }: { id: number; queuedId: number }): Promise<void> {
    this.get(id);
    await this.loadTranscript(id);
    await this.switched(id);
    const message = this.queued(id, queuedId);
    if (this.inRun(id)) return this.interrupt(id, { sendNow: message.id });
    this.reply(id, messageOf(message));
    this.dequeue(id, message.id);
  }

  /** The queued message `queuedId`, which must be there. */
  private queued(id: number, queuedId: number): QueuedMessage {
    const message = this.get(id).queue?.find((m) => m.id === queuedId);
    if (!message) throw new Error('There is no such queued message.');
    return message;
  }

  /** Gives the queued message `queuedId` to the agent in the run going, for an agent that can be steered. */
  async steer({ id, queuedId }: { id: number; queuedId: number }): Promise<void> {
    this.get(id);
    await this.loadTranscript(id);
    const message = this.queued(id, queuedId);
    const agent = this.live.get(id);
    /** The agent's steer, throwing unless it can take the message now. */
    const steerable = () => {
      const session = this.get(id);
      if (!this.adapterOf(session).canSteer || !agent?.steer) throw new Error(`${session.agent} can't take a message mid-run: use Send now.`);
      if (this.get(id).status !== 'working' || this.interrupting.has(id) || this.live.get(id) !== agent) throw new Error('The agent is not working on this Session: use Send now.');
      return agent.steer.bind(agent);
    };
    // Checked before writing the files, which may take a while, and again after.
    steerable();
    const files = await this.deliver(id, message.attachments);
    // The run may have ended, or the message gone, while the files were written.
    const steer = steerable();
    // Throws if it's gone; its text as it is now, which may have been edited meanwhile.
    const current = this.queued(id, queuedId);
    this.dequeue(id, current.id);
    this.endStreaming(id);
    this.addItem(id, { kind: 'user', ...messageOf(current) });
    steer({ text: current.text, files });
  }

  /**
   * Changes the model or Effort the Session's prompts run with, from the
   * next one, between runs only, with a marker in its timeline. A running
   * agent is switched at once, so it can turn down what it doesn't offer
   * before anything changes, and so offers the new model's Effort levels;
   * with none running, the change is checked against the checkout's models.
   * Changes go one at a time, and a prompt given meanwhile waits for them.
   */
  async setModel({ id, model, effort }: { id: number } & ModelPick): Promise<void> {
    this.get(id);
    checkPick({ model, effort });
    // Claimed at once, after the change before it, so changes go in the order they were made.
    const before = this.switching.get(id);
    const change = (async () => {
      await before?.catch(() => {});
      await this.loadTranscript(id);
      await this.switchModel(id, { model, effort });
    })();
    this.switching.set(id, change);
    try {
      await change;
    } finally {
      if (this.switching.get(id) === change) {
        this.switching.delete(id);
        // Talking to the agent counts as use: its 10 minutes start again.
        this.watchIdle(id);
      }
    }
  }

  /** Resolves once the Session's model and Effort changes in flight are done, however they end. */
  private async switched(id: number): Promise<void> {
    while (this.switching.has(id)) await this.switching.get(id)!.catch(() => {});
  }

  private async switchModel(id: number, { model, effort }: ModelPick): Promise<void> {
    if (this.inRun(id)) throw new Error('The model and Effort change only between runs: wait for the agent to finish, or stop it.');
    // A change that could never apply is refused, as the prompt it would apply to is; an archived Session's applies once it is reopened.
    if (!this.reopenable(id)) this.assertCanPrompt(id);
    const session = this.get(id);
    const was = { model: session.agentConfig?.model, effort: session.agentConfig?.effort };
    const running = { model: session.model ?? was.model, effort: session.effort ?? was.effort };
    const newModel = model !== undefined && model !== running.model;
    // A new model starts on its own default Effort, unless one is picked with it.
    const newEffort = effort !== undefined && (newModel || effort !== running.effort);
    if (!newModel && !newEffort) return;
    const next: ModelPick = { model: newModel ? model : session.model, effort: newEffort ? effort : newModel ? undefined : session.effort };
    const agent = this.live.get(id);
    if (agent) {
      try {
        await agent.configure(next);
      } catch (error) {
        // Switched to the model but not to its Effort: back to what it ran with, so it shows what the Session runs.
        // Should that fail too, the next prompt still sets what the Session runs, if a model was picked before.
        await agent.configure(was).catch(() => {});
        throw error;
      }
    } else {
      // An Effort level alone is checked against the model the Session runs on.
      await this.checkOffered(session.projectId, session.agent, { model: next.model ?? running.model, effort: next.effort });
    }
    if (this.get(id).status === 'archived' && !this.reopenable(id)) return;
    this.update(id, { model: next.model, effort: next.effort });
    this.save(id, { model: next.model ?? null, effort: next.effort ?? null });
    this.addItem(id, withoutUndefined({ kind: 'model' as const, model: newModel ? model : undefined, effort: newEffort ? effort : undefined }));
  }

  /**
   * Rejects a model, or a model's Effort level, the agent doesn't offer in
   * the Project's checkout. What can't be known (the models can't be listed,
   * or the agent's own default model) is left for the agent to turn down.
   */
  private async checkOffered(projectId: number, agent: string, { model, effort }: ModelPick): Promise<void> {
    if (model === undefined) return;
    const offered = await this.options.models(projectId, agent).catch(() => undefined);
    if (!offered) return;
    const found = offered.find((m) => m.id === model);
    if (!found) throw new Error(`${agent} doesn't offer ${model} in this Project.`);
    if (effort !== undefined && found.efforts !== undefined && !found.efforts.includes(effort)) throw new Error(`${agent} offers no Effort ${effort} for ${modelNameIn(offered, model) ?? model}.`);
  }

  /** Puts a message at the end of the Session's queue. */
  private enqueue(id: number, { text, attachments }: Message): QueuedMessage {
    const message: QueuedMessage = withoutUndefined({ id: this.nextQueuedId++, text, attachments });
    this.update(id, { queue: [...(this.get(id).queue ?? []), message] });
    const row = { id: message.id, session_id: id, text, attachments: attachments ? JSON.stringify(attachments) : null, created_at: this.options.clock.now() };
    this.write((trx) => trx.insertInto('queued_messages').values(row).execute());
    return message;
  }

  /** Takes the message `queuedId` (or else the first) out of the Session's queue; undefined if there is none. */
  private dequeue(id: number, queuedId?: number): QueuedMessage | undefined {
    const queue = this.get(id).queue ?? [];
    const message = queuedId === undefined ? queue[0] : queue.find((m) => m.id === queuedId);
    if (!message) return undefined;
    const rest = queue.filter((m) => m !== message);
    this.update(id, { queue: rest.length ? rest : undefined });
    this.write((trx) => trx.deleteFrom('queued_messages').where('id', '=', message.id).execute());
    return message;
  }

  /** The Session, with what its agent can do. */
  private withCapabilities(session: Session): Session {
    return this.options.agents.find(session.agent)?.adapter.canSteer ? { ...session, canSteer: true } : session;
  }

  private adapterOf(session: Session) {
    return this.options.agents.get(session.agent).adapter;
  }

  /**
   * Sends a Session Waiting on an error its last prompt again, if that went
   * unanswered, starting its Environment again first if that failed to start.
   */
  async retry({ id }: { id: number }): Promise<void> {
    this.get(id);
    const items = (await this.loadTranscript(id)).value;
    await this.switched(id);
    const session = this.get(id);
    if (session.worktreeMissing) throw new Error("This Session's worktree is missing; it can only be archived.");
    const prompt = items.at(-2);
    if (goingOn(session, items) !== 'retry' || prompt?.kind !== 'user') throw new Error('There is nothing to retry: send a new prompt instead.');
    this.assertCanPrompt(id);
    const environment = this.environmentOf(session);
    this.setStatus(id, { status: 'working' });
    // Starting again sets the Environment starting at once, so the run waits for it.
    environment.restart().catch(() => {});
    void this.run(id, messageOf(prompt));
  }

  /**
   * Has the agent go on with the run that ended early, resuming its
   * conversation: one Loom quit during (CONTINUE_PROMPT), the user stopped
   * (CONTINUE_AFTER_STOP_PROMPT), or that failed partway through its answer
   * (continueAfterErrorPrompt).
   */
  async continue({ id }: { id: number }): Promise<void> {
    this.get(id);
    const items = (await this.loadTranscript(id)).value;
    await this.switched(id);
    const session = this.get(id);
    if (session.worktreeMissing) throw new Error("This Session's worktree is missing; it can only be archived.");
    if (goingOn(session, items) !== 'continue') throw new Error('There is nothing to continue: send a new prompt instead.');
    const last = items.at(-1);
    const text =
      session.waitingReason === 'stopped' ? CONTINUE_AFTER_STOP_PROMPT : session.waitingReason === 'error' && last?.kind === 'error' ? continueAfterErrorPrompt(last.message) : CONTINUE_PROMPT;
    this.reply(id, { text });
  }

  /** Sends the agent the Merge request prompt shortcut. */
  async requestMergeRequest({ id }: { id: number }): Promise<void> {
    const { kind } = mergeRequestForge(this.options.project(this.get(id).projectId)?.forge);
    const branch = await this.currentBranch(id);
    if (!branch) throw new Error("This Session's working copy isn't on a branch.");
    if (branch === (await this.defaultBranch(id))) {
      throw new Error(`This Session is on ${branch}, the default branch. A Merge request needs a branch of its own.`);
    }
    await this.send({ id, prompt: mergeRequestPrompt(FORGE_CLI[kind]) });
  }

  /**
   * Links the Merge request `mergeRequest` names (its number, `#12`, `!12`, or
   * its URL) to the Session, once the Forge says it is open.
   */
  async linkMergeRequest({ id, mergeRequest }: { id: number; mergeRequest: string }): Promise<void> {
    const session = this.get(id);
    if (session.status === 'archived') throw new Error('This Session is archived.');
    const forge = this.options.project(session.projectId)?.forge;
    // Checked before anything runs: a Forge that's off says so first.
    mergeRequestForge(forge);
    const named = mergeRequestNamed(mergeRequest);
    if (!named) throw new Error('Name a Merge request by its number, such as 12, or by its URL.');
    const branch = await this.currentBranch(id);
    if (branch && branch === (await this.defaultBranch(id))) throw new Error(`This Session is on ${branch}, the default branch, which has no Merge request.`);
    const found = await viewMergeRequest(this.environmentOf(session).request, forge, session.workingCopy.path, named.number);
    if (named.url && !isPageOf(named.url, found.url)) throw new Error(`${named.url} isn't a Merge request of this Project's repository.`);
    if (found.state !== 'open') throw new Error(`That Merge request is ${found.state}: only an open one can be linked.`);
    await this.loadTranscript(id);
    if (this.get(id).status === 'archived') return;
    this.setMergeRequest(id, found, { branch: branch ?? found.branch, byHand: true });
  }

  /**
   * Answers the agent's question in transcript item `itemId`, or dismisses it
   * when `answer` is null. The Session is Working again once the agent waits
   * on nothing else.
   */
  async answer({ id, itemId, answer }: { id: number; itemId: number; answer: Answer | null }): Promise<void> {
    this.get(id);
    const items = (await this.loadTranscript(id)).value;
    const item = items[itemId];
    if (item?.kind !== 'question') throw new Error('There is no such question in this Session.');
    const requestId = this.asks.get(id)?.get(itemId);
    if (item.state !== 'asked' || requestId === undefined) throw new Error('The agent is no longer asking this question.');
    const values = answer === null ? null : checkAnswer(item.fields, answer);
    this.settleAsk(id, itemId, answer === null ? { ...item, state: 'dismissed' } : { ...item, state: 'answered', answer: values! });
    this.live.get(id)?.answer(requestId, { kind: 'question', answer: values });
  }

  /**
   * Answers the agent's trust request in transcript item `itemId`. The
   * Project keeps the answer, which also answers the requests other Sessions
   * of the Project are waiting on.
   */
  async trust({ id, itemId, trusted }: { id: number; itemId: number; trusted: boolean }): Promise<void> {
    this.get(id);
    const item = (await this.loadTranscript(id)).value[itemId];
    if (item?.kind !== 'trust') throw new Error('There is no such trust request in this Session.');
    if (item.state !== 'asked' || !this.asks.get(id)?.has(itemId)) throw new Error('The agent is no longer asking this.');
    const { projectId } = this.get(id);
    // Recorded before anything else can answer, so the Project keeps the answer its cards show.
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

  /**
   * Decides the Approval request in transcript item `itemId`: approves it
   * once, or approves it and its category for the rest of the Session, whose
   * later requests Loom then answers itself, or, where Loom has no category,
   * approves it by the agent's own "always" option, kept by the agent as it
   * does; or denies it, `message` going to the agent once its run ends.
   */
  async approve({ id, itemId, decision, message }: { id: number; itemId: number; decision: ApprovalDecision; message?: string }): Promise<void> {
    this.get(id);
    const item = (await this.loadTranscript(id)).value[itemId];
    if (item?.kind !== 'approval') throw new Error('There is no such Approval request in this Session.');
    const requestId = this.asks.get(id)?.get(itemId);
    if (item.state !== 'asked' || requestId === undefined) throw new Error('The agent is no longer asking for this approval.');
    if (decision !== 'once' && decision !== 'session' && decision !== 'always' && decision !== 'deny') throw new Error(`"${String(decision)}" is not a decision on an Approval request.`);
    if (decision === 'session' && item.defaultBranch) throw new Error(`A push to ${item.defaultBranch}, the default branch, always asks: approve it once, or deny it.`);
    if (decision === 'session' && !item.category) throw new Error("Loom can't tell what kind of action this is, so it can only be approved once.");
    if (decision === 'always' && !item.always) throw new Error("The agent doesn't offer to always allow this: approve it once, or for this Session.");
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

  /** Records that the user approved tool call `toolCallId`'s card: more asks for it go ahead. */
  private approveCall(id: number, toolCallId: string | undefined): void {
    if (toolCallId === undefined) return;
    let calls = this.approvedCalls.get(id);
    if (!calls) this.approvedCalls.set(id, (calls = new Set()));
    calls.add(toolCallId);
  }

  /**
   * The agent asks approval for `action`. Loom answers it itself, once, when
   * its policy allows it: the Session has Full access, the category is set
   * to Allow or approved for the Session, or it is part of a tool call
   * already approved. Otherwise it is an Approval request card: Waiting
   * (approval), with no timeout.
   */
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
      // The run may have ended while git answered.
      if (this.live.get(id) !== agent) return;
      if (!subagent && !this.mayAsk(id)) return agent?.answer(requestId, { kind: 'approval', approved: false });
    }
    const goAhead = () => agent?.answer(requestId, { kind: 'approval', approved: true });
    // The user approved this call's card, which showed all of it.
    if (action.toolCallId !== undefined && this.approvedCalls.get(id)?.has(action.toolCallId)) return goAhead();
    const policy = this.options.approvals();
    const goes = (v: ApprovalVerdict) => v.allowed || (!!v.category && !v.defaultBranch && (policy[v.category] === 'allow' || !!this.grants.get(id)?.has(v.category)));
    const verdicts = classifyApproval(action, context);
    // Most asking first: the card is about the first part that can't go ahead.
    const blocking = verdicts.find((v) => !goes(v));
    if (!blocking) return goAhead();
    const { category, defaultBranch } = blocking.allowed ? {} : blocking;
    const detail = action.command ?? (action.paths.join('\n') || action.title);
    this.ask(
      id,
      requestId,
      // The agent's "always" only where Loom has no category: its rules for Loom's categories would let through what Loom asks (a push to the default branch).
      withoutUndefined({ kind: 'approval' as const, toolCallId: action.toolCallId, title: action.title, tool: action.tool, detail, category, defaultBranch, always: category === undefined ? action.always : undefined, state: 'asked' as const, subagent }),
      'approval',
    );
  }

  /** Denies the Session's Approval requests still asked, as archiving it does. */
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

  /** Records the user's response to an ask; with nothing else asked, the Session is Working again. */
  private settleAsk(id: number, itemId: number, settled: TranscriptItem): void {
    const asked = this.asks.get(id);
    asked?.delete(itemId);
    if (asked?.size === 0) this.asks.delete(id);
    this.replaceItem(id, settled);
    if (!this.asks.has(id)) this.setStatus(id, { status: 'working' });
  }

  /** Whether the Session's agent is mid-run: working, stuck, or waiting on the user's answer to something it (or a Subagent) asked. */
  private inRun(id: number): boolean {
    // Working on its Subagents alone, its agent is between runs; what one of them asked is still waited on.
    if (this.asks.has(id)) return true;
    return !this.betweenRuns.has(id) && (this.get(id).status === 'working' || this.isStuck(id));
  }

  /**
   * Whether the Session's agent may ask the user something of its own: mid-run,
   * or between runs while its Subagents work, when what it asks may be theirs.
   */
  private mayAsk(id: number): boolean {
    return this.inRun(id) || this.betweenRuns.has(id);
  }

  /** Whether the Session is Waiting as stuck: its run is still going, as far as Loom knows, but its agent has said nothing for a while. */
  private isStuck(id: number): boolean {
    const { status, waitingReason } = this.get(id);
    return status === 'waiting' && waitingReason === 'stuck';
  }

  /** Throws unless the Session can take a reply: its agent waits on no answer, and can be prompted. */
  private assertCanReply(id: number): void {
    if (this.inRun(id)) throw new Error("The agent is waiting for an answer to what it asked; answer or dismiss it first.");
    this.assertCanPrompt(id);
  }

  /** Throws if the Session can take no prompt: it is archived, or its worktree is gone. */
  private assertCanPrompt(id: number): void {
    const session = this.get(id);
    if (session.status === 'archived') throw new Error('This Session is archived.');
    if (session.worktreeMissing) throw new Error("This Session's worktree is missing; it can only be archived.");
  }

  /**
   * Archives the Session and stops its agent. A checkout Session's checkout is
   * left as it is. A worktree Session's worktree is removed and its branch
   * kept; unsaved work there holds the archive back unless `discard`. The
   * Session counts as archived only once its worktree is gone, so a removal
   * that fails can be tried again.
   */
  async archive({ id, discard = false, commitWork = false }: CloseSessionParams): Promise<ArchiveResult> {
    if (this.deleting.has(id)) throw new Error('This Session is being deleted.');
    return this.archiveTracked(id, { discard, commitWork });
  }

  private async archiveTracked(id: number, unsaved: UnsavedHandling): Promise<ArchiveResult> {
    // An agent still starting up for this Session waits for this, and is closed if the Session is archived.
    const archiving = this.archiveSession(id, unsaved);
    this.archiving.set(id, archiving);
    try {
      return await archiving;
    } finally {
      if (this.archiving.get(id) === archiving) this.archiving.delete(id);
    }
  }

  /**
   * Deletes the Session for good: archives it first, as `archive` does
   * (its agent stopped, its worktree removed, its branch kept, unsaved work
   * holding it back unless `discard`), then forgets it: its record, its
   * conversation, its queue and its attachments. Its usage stays.
   */
  async delete({ id, discard = false, commitWork = false }: CloseSessionParams): Promise<DeleteResult> {
    const session = this.get(id);
    if (this.deleting.has(id)) throw new Error('This Session is already being deleted.');
    if (this.archiving.has(id)) throw new Error('This Session is being archived.');
    if (this.reopening.has(id)) throw new Error('This Session is being reopened.');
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

  /** What archiving or deleting the Session would ask about: its own worktree's unsaved work, if it has any. */
  async unsavedWork({ id }: { id: number }): Promise<UnsavedWork | null> {
    const session = this.get(id);
    if (session.workingCopy.kind !== 'worktree' || this.worktreeShared(id) || !this.options.project(session.projectId)) return null;
    const environment = this.environmentOf(session);
    if (!(await pathExists(environment, session.workingCopy.path))) return null;
    return (await unsavedWork(environment, session.workingCopy.path)) ?? null;
  }

  private async deleteSession(id: number, unsaved: UnsavedHandling): Promise<DeleteResult> {
    const session = this.get(id);
    // An archived worktree Session's worktree may be left over: its Environment must say, or the worktree would outlive the Session.
    if (session.status === 'archived' && session.workingCopy.kind === 'worktree' && this.options.project(session.projectId)) {
      await pathExists(this.environmentOf(session), session.workingCopy.path);
    }
    const result = await this.archiveTracked(id, unsaved);
    if (!result.archived) return { deleted: false, unsavedWork: result.unsavedWork };
    // What was being looked up after its last turn ends before it is forgotten.
    await this.afterTurns.get(id)?.catch(() => {});
    await this.removeCopies(id);
    await this.forget(id);
    return { deleted: true };
  }

  /** Removes the copies of the Session's attachments in its Environment, if it is there to ask. */
  private async removeCopies(id: number): Promise<void> {
    try {
      const environment = this.environmentOf(this.get(id));
      await this.options.attachments.removeCopies(id, { request: environment.request, folder: environment.attachmentsDir() });
    } catch (error) {
      console.error(`could not remove the copies of Session ${id}'s attachments:`, error);
    }
  }

  /** Forgets an archived Session: everything Loom keeps of it but its usage. */
  private async forget(id: number): Promise<void> {
    for (const timers of this.perSessionTimerMaps) {
      const handle = timers.get(id);
      if (handle !== undefined) this.options.clock.clearTimeout(handle);
    }
    for (const map of this.perSessionMaps) map.delete(id);
    this.subagents.forget(id);
    this.deleted.add(id);
    // After the writes made before, in order; its events, queue and Babysit record go with it.
    this.write((trx) => trx.deleteFrom('sessions').where('id', '=', id).execute());
    this.publish();
    await this.flush();
    await this.options.attachments.remove(id).catch((error: unknown) => console.error(`could not remove Session ${id}'s attachments:`, error));
  }

  /**
   * Removes a Project: archives every one of its Sessions, as `archive`
   * would, then calls `hide` while no new Session can start on it. With any
   * worktree's work unsaved, archives none and says which, unless `discard`.
   */
  async removeProject(projectId: number, discard: boolean, hide: () => Promise<void>): Promise<RemoveProjectResult> {
    if (this.removing.has(projectId)) throw new Error('This Project is already being removed.');
    this.removing.add(projectId);
    try {
      // A reopen under way either gets its Session Working first, to be archived again here, or is turned down; a deletion under way ends first.
      await Promise.allSettled(this.list().flatMap((s) => (s.projectId === projectId ? [this.reopening.get(s.id), this.deleting.get(s.id)].filter((p) => p !== undefined) : [])));
      const result = await this.archiveProject(projectId, discard);
      // A Session that was starting as the removal began has started by now.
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
      // A worktree Sessions share is reported once, as the first of them.
      const looked = new Set<string>();
      for (const session of open()) {
        if (session.workingCopy.kind !== 'worktree' || looked.has(session.workingCopy.path) || !(await this.worktreeLeftOver(session))) continue;
        looked.add(session.workingCopy.path);
        const work = await unsavedWork(this.environmentOf(session), session.workingCopy.path);
        if (work) unsaved.push({ sessionId: session.id, title: session.title, unsavedWork: work });
      }
      if (unsaved.length) return { removed: false, unsaved };
    }
    // An archive left over from before is retried here too, so no worktree of the Project stays behind.
    const leftOver = await Promise.all(
      this.list()
        .filter((s) => s.projectId === projectId && s.status === 'archived')
        .map(async (s) => ((await this.worktreeLeftOver(s)) ? [s] : [])),
    );
    const unsaved: UnsavedSession[] = [];
    for (const session of [...open(), ...leftOver.flat()]) {
      // Deleted meanwhile: nothing of it is left to archive.
      if (!this.sessions.has(session.id)) continue;
      const result = await this.archive({ id: session.id, discard });
      // The agent wrote in its last moment.
      if (!result.archived) unsaved.push({ sessionId: session.id, title: session.title, unsavedWork: result.unsavedWork });
    }
    return unsaved.length ? { removed: false, unsaved } : { removed: true };
  }

  private async worktreeLeftOver(session: Session): Promise<boolean> {
    if (session.workingCopy.kind !== 'worktree') return false;
    try {
      return await pathExists(this.environmentOf(session), session.workingCopy.path);
    } catch {
      return false; // Environment gone or offline: nothing left to do
    }
  }

  private async archiveSession(id: number, { discard, commitWork: keep }: UnsavedHandling): Promise<ArchiveResult> {
    // Ending the agent's text needs the transcript, so it is read first.
    this.get(id);
    await this.loadTranscript(id);
    const session = this.get(id);
    const worktree = session.workingCopy.kind === 'worktree' ? session.workingCopy.path : undefined;
    // An archived Session is only retried while its worktree is still on disk; never fail on one.
    if (session.status === 'archived' && !(await this.worktreeLeftOver(session))) return { archived: true };
    // Another Session works in its worktree, which stays theirs: archived as a checkout Session is.
    const environment = worktree === undefined || this.worktreeShared(id) ? undefined : this.environmentOf(session);
    if (!environment || worktree === undefined) {
      // Archiving counts as Deny: the agent hears it before it stops.
      this.denyApprovals(id);
      this.markArchived(id);
      await this.stopAgent(id);
      return { archived: true };
    }
    // The check runs with the agent alive, so Cancel on the warning leaves the Session as it was.
    if (!discard && (await pathExists(environment, worktree))) {
      const work = await unsavedWork(environment, worktree);
      if (work?.detached && keep) throw new Error(NO_BRANCH_TO_COMMIT_TO);
      if (work && !keep) return { archived: false, unsavedWork: work };
    }
    // Confirmed: stop the agent, then look again in case it wrote in its last moment.
    // A run waiting on the user's answer ends here too, so it fails like a Working one.
    const evenIfWaiting = this.inRun(id);
    this.denyApprovals(id);
    await this.stopAgent(id);
    if (keep && (await pathExists(environment, worktree))) {
      try {
        // On no branch since the check, its commit would be lost with the worktree.
        if ((await unsavedWork(environment, worktree))?.detached) throw new Error(NO_BRANCH_TO_COMMIT_TO);
        await commitWork(environment, worktree, `WIP: ${session.title}`);
      } catch (error) {
        this.fail(id, `Loom stopped the agent to archive this Session, but couldn't commit its work, so the Session was not archived. ${(error as Error).message}`, { evenIfWaiting });
        throw error;
      }
    }
    if (!discard && (await pathExists(environment, worktree))) {
      const work = await unsavedWork(environment, worktree);
      // Kept, its unpushed commits are on its local branch, which archiving keeps.
      const keptOnBranch = keep && work && !work.uncommitted && !work.detached;
      if (work && !keptOnBranch) {
        this.fail(id, 'Loom stopped the agent to archive this Session, but it left unsaved work, so the Session was not archived.', { evenIfWaiting });
        return { archived: false, unsavedWork: work };
      }
    }
    const checkout = this.options.project(session.projectId)!.checkout.path;
    try {
      // Along with Sessions starting in existing worktrees, so none can take this one while it goes; one that did meanwhile keeps it.
      const removed = await this.oneAtATime(session.projectId, async () => {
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
      throw new Error(message);
    }
    this.markArchived(id);
    return { archived: true };
  }

  private markArchived(id: number): void {
    // Also guards a concurrent archive of the same Session: it was archived while this one waited.
    const was = this.get(id);
    if (was.status === 'archived') return;
    // Asked again, a run or a question doesn't come back: the agent is stopped, and what it asked denied.
    this.archivedFrom.set(id, inRunOrAsking(was) ? 'stopped' : (was.waitingReason ?? 'finished'));
    this.endRun(id);
    this.denyMessages.delete(id);
    // Its queue is kept for when it reopens: then a reply goes first, and the queue after it, as after a Stop.
    this.setStatus(id, { status: 'archived' });
    this.update(id, { worktreeMissing: undefined, diffStat: undefined });
    if (!this.deleting.has(id)) void this.lookUpMergeRequestState(id);
    for (const scope of DIFF_SCOPES) this.diffSummaries.delete(summaryKey(id, scope));
  }

  /** The Session's conversation so far. */
  async transcriptItems(id: number): Promise<TranscriptItem[]> {
    return (await this.loadTranscript(id)).value;
  }

  /** Records how many Highlights the Session has, as the Highlights service counts them; undefined while its Panel means nothing. */
  setHighlightCounts(id: number, counts: HighlightCounts | undefined): void {
    if (!this.sessions.has(id)) return;
    const was = this.get(id).highlights;
    if (was?.count === counts?.count && was?.unseen === counts?.unseen) return;
    this.update(id, { highlights: counts });
  }

  /** Says what Babysit last saw of the Session's Merge request. */
  setBabysit(id: number, status: BabysitStatus | undefined): void {
    this.update(id, { babysit: status });
  }

  /** Records the Merge request's state, as Babysit found it. */
  setMergeRequestState(id: number, state: MergeRequestState): void {
    this.save(id, { merge_request_state: state });
    this.update(id, { mergeRequestState: state });
  }

  /**
   * Archives the Session, its Merge request merged or closed as Babysit
   * found it, with a card saying so; one closed without merging is left
   * unread, for the user to notice. A worktree with uncommitted changes or
   * unpushed commits holds the archive back: the Session goes Waiting
   * (`unsaved-work`) instead. A checkout Session's checkout is never looked
   * at, as for any archive. False if it must wait: the agent is mid-run, or
   * asking the user.
   */
  async endMergeRequest(id: number, state: EndedMergeRequestState): Promise<boolean> {
    await this.loadTranscript(id);
    if (this.shuttingDown) return false;
    if (this.inRun(id)) return false;
    // The turn just ended may have opened another Merge request on the branch, which takes over.
    const ended = this.get(id).mergeRequest;
    await this.afterTurns.get(id)?.catch(() => {});
    // Being deleted, or gone already: nothing is left to archive.
    if (this.deleting.has(id) || !this.sessions.has(id)) return true;
    const { status, mergeRequest } = this.get(id);
    // Unlinked meanwhile, on the default branch, it still ended for this Session.
    if (this.shuttingDown || status === 'archived' || !ended || (mergeRequest && mergeRequest.url !== ended.url)) return true;
    if (this.inRun(id)) return false;
    const card = { kind: 'merge-request-ended' as const, number: ended.number, url: ended.url, state };
    let result: ArchiveResult;
    try {
      result = await this.archive({ id });
    } catch (error) {
      // The worktree couldn't be removed: the Session stays, saying why.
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
    this.addItem(id, { ...card, archived: true });
    if (state === 'closed') this.writeUnread(id, true);
    return true;
  }

  /**
   * Adds what Babysit has for the Session to its transcript: quiet info cards,
   * and feedback. With auto-prompt on, the feedback goes to the agent as one
   * message, queued behind a run going, unless the Session can't be given it
   * unattended (see canAutoPrompt). Otherwise a feedback card makes the
   * Session Waiting (feedback). A Session waiting on an error or an
   * interrupted run stays so, for its Retry or Continue, with the card to
   * see. False, with nothing added, if it must wait: the agent is mid-run, or
   * asking the user.
   */
  async deliverFeedback(id: number, { info, feedback }: FeedbackDelivery): Promise<boolean> {
    await this.loadTranscript(id);
    // A change of model or Effort made just before goes first, as for any prompt.
    await this.switched(id);
    if (this.shuttingDown) return false;
    const session = this.get(id);
    if (session.status === 'archived') return true;
    const paused = !!session.autoPrompt && this.autoPromptsSoFar(id) >= MAX_AUTO_PROMPTS;
    const autoPrompt = !!feedback && !paused && canAutoPrompt(session);
    if (this.inRun(id) && !(autoPrompt && session.status === 'working')) return false;
    // A card landing mid-reply: what the agent says next starts below it.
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
      this.options.onNews?.(id, 'feedback');
    } else {
      this.setStatus(id, { status: 'waiting', waitingReason: 'feedback' });
    }
    return true;
  }

  /** Sends the agent the feedback on a card, and marks it sent. */
  async sendFeedback({ id, itemId }: { id: number; itemId: number }): Promise<void> {
    const card = (await this.loadTranscript(id)).value.find((item) => item.id === itemId);
    if (card?.kind !== 'feedback') throw new Error('There is no such feedback.');
    if (card.state === 'sent') throw new Error('This feedback has already been sent to the agent.');
    // Marked first: a second click must not send it twice.
    this.replaceItem(id, { ...card, state: 'sent' });
    try {
      await this.send({ id, prompt: feedbackPrompt(card, this.forgeCli(id)) });
    } catch (error) {
      this.replaceItem(id, card);
      throw error;
    }
  }

  /** Starts or stops Babysit watching the Session's Merge request. */
  setBabysitting({ id, on }: Commands['sessions.setBabysitting']['params']): void {
    if (typeof on !== 'boolean') throw new Error('Whether the Merge request is watched must be true or false.');
    if (this.get(id).status === 'archived') throw new Error('This Session is archived.');
    this.update(id, { babysitOff: on ? undefined : true });
    this.save(id, { babysit_off: on ? 0 : 1 });
  }

  /** Turns auto-prompt on or off for the Session, from the next feedback on. */
  setAutoPrompt({ id, on }: Commands['sessions.setAutoPrompt']['params']): void {
    if (typeof on !== 'boolean') throw new Error('Whether auto-prompt is on must be true or false.');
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

  /** A message from the user: auto-prompt may go again. */
  private resetAutoPrompts(id: number): void {
    if (this.autoPromptsSoFar(id) > 0) this.setAutoPrompts(id, 0);
  }

  /** The CLI to the Session's Forge, if its Project has one. */
  private forgeCli(id: number): string | undefined {
    const kind = this.options.project(this.get(id).projectId)?.forge.kind;
    return kind && FORGE_CLI[kind];
  }

  /**
   * Records what became of the archived Session's Merge request, merged,
   * closed or still open, as its Forge says, for the dashboard; keeps what
   * was known if the Forge can't say.
   */
  private async lookUpMergeRequestState(id: number): Promise<void> {
    const session = this.get(id);
    const project = this.options.project(session.projectId);
    if (!session.mergeRequest || project?.forge.state !== 'available') return;
    try {
      // In the Project's checkout: the worktree is gone.
      const found = await viewMergeRequest(this.environmentOf(session).request, project.forge, project.checkout.path, session.mergeRequest.number);
      if (this.shuttingDown || found.url !== session.mergeRequest.url) return;
      this.save(id, { merge_request_state: found.state });
      this.update(id, { mergeRequestState: found.state });
    } catch {
      return;
    }
  }

  /** Closes the Session's agent, if it has one. */
  private async stopAgent(id: number): Promise<void> {
    this.endRun(id);
    const agent = this.live.get(id);
    this.live.delete(id);
    await agent?.close();
  }

  /** The user marks the Session read or unread: not unread once archived, nor while archiving. */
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

  /** Gives the Session a title of the user's, whatever its status, while its Project is there. */
  rename({ id, title }: Commands['sessions.rename']['params']): void {
    const session = this.get(id);
    if (!this.options.project(session.projectId)) throw new Error("This Session's Project was removed, so it can't be renamed.");
    const trimmed = typeof title === 'string' ? title.trim() : '';
    if (!trimmed) throw new Error('A Session needs a title.');
    this.update(id, { title: trimmed });
    this.save(id, { title: trimmed });
  }

  /** Links the Session to `issue`, in place of any it had, while its Project is there. */
  linkIssue({ id, issue }: Commands['sessions.linkIssue']['params']): void {
    const session = this.get(id);
    if (!this.options.project(session.projectId)) throw new Error("This Session's Project was removed, so it can't be linked to an issue.");
    checkIssue(issue);
    const link = { number: issue.number, url: issue.url };
    this.update(id, { issue: link });
    this.save(id, { issue_number: link.number, issue_url: link.url });
  }

  /** Unlinks the Session's issue, if it has one, while its Project is there. */
  unlinkIssue({ id }: Commands['sessions.unlinkIssue']['params']): void {
    const session = this.get(id);
    if (!this.options.project(session.projectId)) throw new Error("This Session's Project was removed, so its issue can't be unlinked.");
    if (!session.issue) return;
    this.update(id, { issue: undefined });
    this.save(id, { issue_number: null, issue_url: null });
  }

  /** Snoozes the Waiting Session until `until`, or ends its snooze (`null`). */
  snooze({ id, until }: Commands['sessions.snooze']['params']): void {
    const session = this.get(id);
    if (until === null) {
      this.endSnooze(id);
      return;
    }
    if (typeof until !== 'number' || !Number.isFinite(until)) throw new Error('A snooze needs a time to wake at.');
    if (until <= this.options.clock.now()) throw new Error('A snooze must end in the future.');
    if (session.status !== 'waiting') throw new Error('Only a Waiting Session can be snoozed.');
    if (session.worktreeMissing) throw new Error("This Session's worktree is missing; it can only be archived.");
    this.update(id, { snoozedUntil: until });
    this.save(id, { snoozed_until: until });
    this.watchWake(id);
  }

  /** Ends the Session's snooze, if it has one; `wake` brings it back unread. */
  private endSnooze(id: number, wake = false): void {
    this.clearWake(id);
    if (this.get(id).snoozedUntil === undefined) return;
    this.update(id, { snoozedUntil: undefined, ...(wake ? { unread: true } : {}) });
    this.save(id, { snoozed_until: null, ...(wake ? { unread: 1 } : {}) });
  }

  /**
   * Sets the Snoozed Session to wake at its time: at once if it has come.
   * A timer can't wait more than about 24 days, so a longer snooze waits in
   * steps.
   */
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

  /** Cancels the Session's pending wake, if any. */
  private clearWake(id: number): void {
    const handle = this.wakes.get(id);
    if (handle !== undefined) this.options.clock.clearTimeout(handle);
    this.wakes.delete(id);
  }

  /**
   * Reads again which branch each Session's working copy has, for the
   * Sessions that aren't archived in the Environment `environmentId`.
   */
  async lookUpBranches(environmentId: string): Promise<void> {
    const ids = this.list()
      .filter((s) => s.status !== 'archived' && this.options.project(s.projectId)?.checkout.environmentId === environmentId)
      .map((s) => s.id);
    await Promise.all(ids.map((id) => this.lookUpBranch(id)));
  }

  /**
   * Calls `listener` with the Session's conversation, replayed from the
   * database, and then as it changes. Opening it also reads its branch again,
   * which the user may have switched.
   */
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

  /**
   * The bridge of the Environment `environmentId` died, and with it the
   * agents running there: their Sessions go Waiting (error), and their next
   * prompt resumes the agent's conversation.
   */
  environmentRestarted(environmentId: string): void {
    if (this.shuttingDown) return;
    for (const id of [...this.live.keys()]) {
      if (this.options.project(this.get(id).projectId)?.checkout.environmentId !== environmentId) continue;
      this.live.delete(id);
      this.fail(id, ENVIRONMENT_RESTARTED, { evenIfWaiting: true });
      this.subagentsGone(id);
    }
  }

  /**
   * Stops reacting to agents, whose processes end with their Environment,
   * and waits for status changes and transcripts, streaming text included,
   * to be written.
   */
  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    for (const handle of this.idleStops.values()) this.options.clock.clearTimeout(handle);
    this.idleStops.clear();
    for (const handle of this.stuckWatches.values()) this.options.clock.clearTimeout(handle);
    this.stuckWatches.clear();
    for (const handle of this.wakes.values()) this.options.clock.clearTimeout(handle);
    this.wakes.clear();
    for (const id of [...this.checkpoints.keys()]) this.checkpoint(id);
    this.subagents.checkpointAll();
    // Time while Loom is closed counts for nothing: a wait goes on once it starts again, a run is over.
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
        // That conversation is gone for good: the next prompt starts a new one rather than fail the same way.
        this.update(id, { agentSessionId: undefined });
        this.save(id, { agent_session_id: null });
        return this.fail(id, `${error.message}. The next prompt starts a new conversation.`);
      }
    }
    // The model and Effort picked apply from this prompt; an agent already on them isn't asked.
    await this.switched(id);
    const { model, effort } = this.get(id);
    try {
      await agent.configure({ model, effort });
    } catch (error) {
      this.fail(id, (error as Error).message);
      return;
    }
    // Usage is filed under the model the run goes with: the one picked, or else the agent's own.
    this.runModels.set(id, this.modelOf(id));
    let files: PromptFile[];
    try {
      files = await this.deliver(id, attachments);
    } catch (error) {
      if (this.interrupting.has(id)) return this.interrupted(id);
      this.fail(id, (error as Error).message);
      return;
    }
    // Interrupted while the agent started: the prompt never goes.
    if (this.interrupting.has(id)) return this.interrupted(id);
    agent.prompt({ text, files });
  }

  /** A run of the Session's agent starts: it no longer works on its Subagents alone. */
  private leaveBetweenRuns(id: number): void {
    if (!this.betweenRuns.delete(id)) return;
    this.subagentsChanged(id);
    // Its run can be stuck again.
    this.watchStuck(id);
  }

  /** Writes the attachments into the Session's Environment, for its agent to read. */
  private async deliver(id: number, attachments: Attachment[] | undefined): Promise<PromptFile[]> {
    if (!attachments?.length) return [];
    const environment = this.environmentOf(this.get(id));
    const delivering = new AbortController();
    this.delivering.set(id, delivering);
    try {
      return await this.options.attachments.deliver(id, attachments, { request: environment.request, folder: environment.attachmentsDir(), local: environment.local }, delivering.signal);
    } catch (error) {
      throw new Error(`Loom could not give ${this.get(id).agent} the attachments: ${(error as Error).message}`);
    } finally {
      if (this.delivering.get(id) === delivering) this.delivering.delete(id);
    }
  }

  /**
   * Starts the Session's agent in its working copy, resuming the agent's
   * conversation if it has one, and records the agent's id for it.
   */
  private async open(id: number): Promise<AgentSession> {
    const session = this.get(id);
    const environment = this.environmentOf(session);
    await environment.ready();
    await this.closing.get(id);
    let opened: AgentSession | undefined;
    const executable = environment.bridgeExecutable();
    const agent = await this.adapterOf(session).open({
      environment,
      workingCopy: session.workingCopy.path,
      tempDir: environment.tempDir(),
      attachmentsDir: environment.attachmentsDir(),
      approvals: this.options.approvals(),
      ...(executable ? { loomTools: { command: executable, args: ['mcp'] } } : {}),
      ...(session.agentSessionId ? { resume: session.agentSessionId } : {}),
      // An agent the Session has moved on from, as after a restart, no longer counts.
      onEvent: (event) => {
        if (opened && this.live.get(id) !== opened) return;
        this.onAgentEvent(id, event);
      },
    });
    opened = agent;
    // An archive held back by unsaved work leaves the Session as it was, so its agent carries on.
    while (this.archiving.has(id)) await this.archiving.get(id)!.catch(() => {});
    if (this.get(id).status === 'archived') {
      await agent.close();
      throw new Error('This Session is archived.');
    }
    this.live.set(id, agent);
    // A new conversation's reported cost starts again from nothing.
    if (agent.id !== this.get(id).agentSessionId) {
      this.reportedCosts.set(id, 0);
      this.save(id, { reported_cost: 0 });
    }
    // Whether one Subagent can be stopped alone is what this agent said it can do.
    this.update(id, { agentSessionId: agent.id, canStopSubagents: agent.stopSubagent ? true : undefined });
    this.save(id, { agent_session_id: agent.id });
    return agent;
  }

  private onAgentEvent(id: number, event: AgentEvent): void {
    // Usage counts however the run ended: cancelled, or by Archive. The agent's own records count it once they cover the Session.
    const fromRecords = this.usageFromRecords(id);
    if (event.type === 'usage' && event.cost !== undefined) this.recordCost(id, event.cost, fromRecords);
    if (event.type === 'turn-usage') return fromRecords ? undefined : this.recordUsage(id, event.tokens, 0);
    // A Subagent's tokens count as the Session's, as its agent spent them.
    if (event.type === 'subagent-usage') return fromRecords ? undefined : this.recordUsage(id, event.tokens, 0);
    // The agent may have used more: once a run, or a Subagent, ends, and once it closes.
    if (event.type === 'run-settled' || event.type === 'run-failed' || event.type === 'closed' || (event.type === 'subagent-status' && event.subagent.status !== 'running')) this.usageChanged(id);
    // The agent closing is Archive's own doing; Archive reports it if the Session stays.
    if (event.type === 'closed' && this.archiving.has(id)) {
      this.live.delete(id);
      return this.subagentsGone(id);
    }
    // An archived Session's agent is on its way out; nothing it says counts.
    if (this.shuttingDown || this.get(id).status === 'archived') return;
    // The agent said something: its stuck watchdog starts again, and a stuck run is going again.
    this.watchStuck(id);
    if (this.isStuck(id) && !SETTLING_EVENTS.has(event.type)) this.setStatus(id, { status: 'working' });
    // What an interrupted run asks is withdrawn as soon as it's asked.
    if (this.interrupting.has(id) && (event.type === 'question-asked' || event.type === 'trust-asked' || event.type === 'approval-asked') && !('subagentId' in event && event.subagentId)) return this.live.get(id)?.cancel();
    switch (event.type) {
      case 'run-started':
        // A run the agent started on its own, as on a Subagent's result: the Session is Working on it.
        if (!event.background) return;
        this.leaveBetweenRuns(id);
        this.runModels.set(id, this.modelOf(id));
        if (this.get(id).status !== 'working' && !this.asks.has(id)) this.setStatus(id, { status: 'working' });
        return;
      case 'subagent-status':
        if (!this.subagents.report(id, event.subagent)) return;
        if (event.subagent.status !== 'running') this.expireAsks(id, event.subagent.subagentId);
        return this.subagentsChanged(id);
      case 'subagent-event':
        return this.subagents.event(id, event.subagentId, event.event);
      case 'config':
        return this.update(id, { agentConfig: event.config });
      case 'commands':
        return this.update(id, { agentCommands: event.commands });
      case 'usage': {
        const context = { used: event.used, size: event.size };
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
      case 'tool-started':
      case 'tool-updated':
        // A run's cards are settled when it ends; what comes after can't reopen them.
        if (!this.inRun(id)) return;
        this.recordTool(id, event);
        return this.noticeLinkCall(id, event);
      case 'question-asked': {
        const subagent = this.askingSubagent(id, event.subagentId);
        // What no one is there to answer is declined at once: left unanswered, the agent would wait on it for good.
        if (subagent === null || (!subagent && !this.mayAsk(id))) return this.live.get(id)?.answer(event.requestId, { kind: 'question', answer: null });
        return this.ask(id, event.requestId, withoutUndefined({ kind: 'question' as const, message: event.message, fields: event.fields, state: 'asked' as const, subagent }));
      }
      case 'trust-asked': {
        if (!this.inRun(id)) return;
        const trusted = this.options.projectTrust.get(this.get(id).projectId);
        // Asked once per Project: its answer stands for every Session after.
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
        this.afterTurn(id);
        // What the user said on denying goes to the agent as the next prompt.
        if (followUp) return this.sendNext(id, { text: followUp });
        // Then the queue, one message per run.
        const next = this.dequeue(id);
        if (next) return this.sendNext(id, messageOf(next));
        return this.runEnded(id, 'finished');
      }
      case 'run-failed':
        // An agent may fail the run it was asked to end; that's still the user's interruption.
        if (this.interrupting.has(id)) return this.interrupted(id);
        this.fail(id, event.error);
        return this.afterTurn(id);
      case 'closed':
        this.live.delete(id);
        this.fail(id, event.error ?? `${this.get(id).agent} stopped`);
        this.subagentsGone(id);
        // A run it ended is a turn that ended; with none, Session highlights finds nothing new to check.
        return this.turnEnded(id);
    }
  }

  /**
   * The Subagent a question or Approval request came from, as its card names
   * it: undefined for the Session's agent's own, null for one of a Subagent
   * Loom doesn't know or that no longer runs.
   */
  private askingSubagent(id: number, subagentId: string | undefined): AskingSubagent | undefined | null {
    if (subagentId === undefined) return undefined;
    const subagent = this.subagents.find(id, subagentId);
    return subagent?.status === 'running' ? { id: subagent.id, description: subagent.description } : null;
  }

  /**
   * Adds what the agent's reported cost went up by, now, to the Session's
   * usage: a cost reported cumulatively is counted as it changes, whichever
   * turn it came with and however that turn ended.
   */
  private recordCost(id: number, reported: number, fromRecords: boolean): void {
    const before = this.reportedCosts.get(id);
    if (reported === before) return;
    this.reportedCosts.set(id, reported);
    this.save(id, { reported_cost: reported });
    // Unknown before (a conversation from before Loom kept it): counted from here. One that went down was corrected: nothing to add.
    if (!fromRecords && before !== undefined && reported > before) this.recordUsage(id, NO_TOKENS, reported - before);
  }

  /** The Session's agent and Environment, as its usage is counted. */
  private usageKey(id: number): { agent: string; environmentId: string } | undefined {
    const session = this.get(id);
    const environmentId = this.options.project(session.projectId)?.checkout.environmentId;
    return environmentId === undefined ? undefined : { agent: session.agent, environmentId };
  }

  /** Whether the Session's usage is counted from its agent's own records, rather than from what its runs report. */
  private usageFromRecords(id: number): boolean {
    const key = this.usageKey(id);
    return !!key && !!this.options.usage?.covers(key.agent, key.environmentId);
  }

  /** Tells Loom the Session's agent may have used more than its records counted so far. */
  private usageChanged(id: number): void {
    const key = this.usageKey(id);
    if (key) this.options.usage?.changed(key.agent, key.environmentId);
  }

  /** What the Session's usage is filed under, for usage read from its agent's records: undefined for a Session Loom doesn't have. */
  usageFiling(id: number): { projectId: number; projectName: string; modelName: (model: string) => string | undefined } | undefined {
    const session = this.sessions.get(id);
    if (!session) return undefined;
    return {
      projectId: session.projectId,
      projectName: this.options.project(session.projectId)?.name ?? `Project ${session.projectId}`,
      modelName: (model) => modelNameIn(session.agentConfig?.models, model),
    };
  }

  /** Adds usage read from the agent's records, already saved, to the Session's own. */
  addUsage(id: number, tokens: TokenCounts, cost: number): void {
    if (!this.sessions.has(id)) return;
    const usage = this.usageOf(id);
    this.update(id, { usage: { ...usage, tokens: usage.tokens + totalTokens(tokens), reportedCost: usage.reportedCost + cost } });
  }

  /** Adds tokens and cost to the Session's bucket for today and the model its run went with. */
  private recordUsage(id: number, tokens: TokenCounts, cost: number): void {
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
    const usage = this.usageOf(id);
    this.update(id, { usage: { ...usage, tokens: usage.tokens + totalTokens(tokens), reportedCost: usage.reportedCost + cost } });
  }

  private usageOf(id: number): SessionUsage {
    return this.get(id).usage ?? NO_USAGE;
  }

  /** The model the Session runs with: the one picked, or else the agent's own. */
  private modelOf(id: number): string {
    const session = this.get(id);
    return session.model ?? session.agentConfig?.model ?? DEFAULT_MODEL;
  }

  /** Once a turn has ended, however it did: reads the branch again, then the diff and the Merge request on it. */
  private afterTurn(id: number): void {
    this.turnEnded(id);
    const looking = this.lookUpBranch(id).then(() => Promise.all([this.lookUpDiffStat(id), this.lookUpMergeRequest(id)]));
    this.afterTurns.set(id, looking);
    void looking.finally(() => {
      if (this.afterTurns.get(id) === looking) this.afterTurns.delete(id);
    });
  }

  /** Tells Session highlights a turn ended, with where its transcript runs through. */
  private turnEnded(id: number): void {
    const through = this.transcripts.get(id)?.value.at(-1)?.id;
    if (through !== undefined) this.options.onTurnEnded?.(id, through);
  }

  /** Sends `message` as the next run, the Session staying Working. */
  private sendNext(id: number, message: Message): void {
    this.addItem(id, { kind: 'user', ...message });
    this.setStatus(id, { status: 'working' });
    void this.run(id, message);
  }

  /** Shows what the agent asked as a card, and waits on the user: Waiting (question, or approval). */
  private ask(id: number, requestId: string, card: NewItem, reason: Extract<WaitingReason, 'question' | 'approval'> = 'question'): void {
    this.endStreaming(id);
    this.addItem(id, card);
    const seq = this.transcript(id).value.length - 1;
    let asked = this.asks.get(id);
    if (!asked) this.asks.set(id, (asked = new Map()));
    asked.set(seq, requestId);
    this.setStatus(id, { status: 'waiting', waitingReason: reason });
  }

  /**
   * Records the branch the Session's working copy has checked out, which the
   * agent or the user may have changed, or its short commit id on a detached
   * HEAD. Keeps the last one known if git can't say. Flags a worktree that is
   * gone as missing.
   */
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

  /**
   * Works out the Session's diff of `scope`, with how many files each scope
   * holds while it isn't archived, and the Glance strip's diff stat with
   * the whole diff.
   */
  async diff(id: number, scope: DiffScope = 'all'): Promise<DiffSummary> {
    checkScope(scope);
    const diff = await this.diffOf(id);
    if (!diff) return { available: false, reason: 'No diff available' };
    const live = this.get(id).status !== 'archived';
    // Counting is a nicety: the diff shows without it.
    const [summary, counts] = await Promise.all([diff.summary(scope), live ? diff.counts().catch(() => undefined) : undefined]);
    this.diffSummaries.set(summaryKey(id, scope), summary);
    if (scope === 'all' && live) this.recordDiffStat(id, WorkingCopyDiff.stat(filesOf(summary)));
    return summary.available && counts ? { ...summary, counts } : summary;
  }

  /** What the Session's working copy holds now, as a string that changes whenever its diff may have. */
  async diffFingerprint(id: number): Promise<string> {
    const diff = await this.diffOf(id);
    return diff ? diff.fingerprint() : '';
  }

  /** The `origin/…` branches the Session's diff can be against, as the local refs have them. */
  async diffBases(id: number): Promise<string[]> {
    return (await this.liveDiffOf(id)).bases();
  }

  /** Records the start base the Session's diff is against, for its current branch. */
  async setDiffBase(id: number, base: string): Promise<void> {
    if (typeof base !== 'string') throw new Error('A diff base needs a name.');
    await (await this.liveDiffOf(id)).setBase(base);
    void this.lookUpDiffStat(id);
  }

  /** The diff of a Session that isn't archived, whose base can still change. */
  private async liveDiffOf(id: number): Promise<WorkingCopyDiff> {
    if (this.get(id).status === 'archived') throw new Error("An archived Session's diff base can't change.");
    const diff = await this.diffOf(id);
    if (!diff) throw new Error('No diff available');
    return diff;
  }

  /** One file of the Session's diff; the renderer names the path, what git is asked about it is worked out here. */
  async diffFile(id: number, path: string, scope: DiffScope = 'all'): Promise<FileDiff> {
    checkScope(scope);
    const diff = await this.diffOf(id);
    if (!diff) throw new Error('No diff available');
    const key = summaryKey(id, scope);
    const known = this.diffSummaries.get(key);
    let file = known && filesOf(known).find((f) => f.path === path);
    if (!file) {
      const summary = await diff.summary(scope);
      this.diffSummaries.set(key, summary);
      file = filesOf(summary).find((f) => f.path === path);
    }
    if (!file) throw new Error(`${path} isn't in this diff`);
    return diff.file(file, scope);
  }

  /**
   * The Session's working copy to diff; for an archived worktree Session, its
   * branch in the Project's checkout while it still exists. None for an
   * archived checkout Session or a missing worktree.
   */
  private async diffOf(id: number): Promise<WorkingCopyDiff | undefined> {
    const session = this.get(id);
    // A removed Project's Sessions have no checkout left to diff in.
    if (session.status === 'archived' && !this.options.project(session.projectId)) return undefined;
    const environment = this.environmentOf(session);
    if (session.status !== 'archived') return session.worktreeMissing ? undefined : new WorkingCopyDiff(environment, { repo: session.workingCopy.path, ...this.projectDefaultBranch(session) }, this.options.maxUntrackedCounted);
    if (session.workingCopy.kind !== 'worktree' || !session.branch) return undefined;
    const checkout = this.options.project(session.projectId)?.checkout.path;
    if (!checkout) return undefined;
    const found = await exec(environment.request, 'git', ['-C', checkout, 'rev-parse', '--verify', '--quiet', `refs/heads/${session.branch}`], GIT_TIMEOUT_MS);
    return found.exitCode === 0 ? new WorkingCopyDiff(environment, { repo: checkout, branch: session.branch, ...this.projectDefaultBranch(session) }, this.options.maxUntrackedCounted) : undefined;
  }

  /** The Project's own default branch, if the user set one: for a new branch's base, and a diff's. */
  private projectDefaultBranch({ projectId }: { projectId: number }): { defaultBranch?: string } {
    const defaultBranch = this.options.project(projectId)?.defaultBranch;
    return defaultBranch ? { defaultBranch } : {};
  }

  /** Records the Glance strip's diff stat; keeps the last one known if git can't say. */
  private async lookUpDiffStat(id: number): Promise<void> {
    try {
      const session = this.get(id);
      if (session.status === 'archived' || session.worktreeMissing) return;
      const diff = new WorkingCopyDiff(this.environmentOf(session), { repo: session.workingCopy.path, ...this.projectDefaultBranch(session) }, this.options.maxUntrackedCounted);
      const summary = await diff.summary();
      this.diffSummaries.set(summaryKey(id, 'all'), summary);
      this.recordDiffStat(id, WorkingCopyDiff.stat(filesOf(summary)));
    } catch {
      return;
    }
  }

  /**
   * Links the open Merge request of the Session's current branch, after each
   * turn: it follows the branch, and there is none on the default branch. A
   * link stays while its branch does: one linked by hand (by the user or the
   * agent's tool) whatever is found there, one found there until another open
   * one is (one just merged or closed is Babysit's). Keeps the link as it is
   * if git or the Forge can't say, and on a detached HEAD. Only the latest
   * lookup counts.
   */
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
      if (!onDefault) found = await findMergeRequest(this.environmentOf(session).request, forge, session.workingCopy.path, branch);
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

  /** Links `mergeRequest` to the Session as `linkage` says, with a card when it is a new one; or unlinks it. */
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
      // Only an open one is ever linked; Archive looks again.
      merge_request_state: link ? 'open' : null,
      // A new Merge request is watched, whatever became of the last one's.
      ...(same ? {} : { babysit_off: 0 }),
    });
    if (same) return;
    this.update(id, { mergeRequest: link, mergeRequestState: link ? 'open' : undefined, babysitOff: undefined });
    if (link) {
      this.endStreaming(id);
      this.addItem(id, { kind: 'merge-request', ...link });
    }
  }

  /**
   * Links the Merge request or issue the agent named with Loom's
   * `link_merge_request` or `link_issue` tool, once the call has completed:
   * Loom's MCP server only answers it. The agent calls it itself, or from a
   * script it ran (OpenCode's Code Mode), which names its calls once it ends.
   */
  private noticeLinkCall(id: number, { toolCallId, name, title, status, scriptCalls }: Extract<AgentEvent, { type: 'tool-started' | 'tool-updated' }>): void {
    if (scriptCalls && (status === 'completed' || status === 'failed')) this.noticeScriptLinks(id, scriptCalls);
    let calls = this.linkCalls.get(id);
    const tool = [name, title].reduce<LinkTool | undefined>((found, named) => found ?? (named === undefined ? undefined : linkToolOf(named)), undefined);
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

  /** Links what each of a script's completed calls of Loom's link tools named, once the script has ended: whatever became of the script. */
  private noticeScriptLinks(id: number, scriptCalls: ScriptCall[]): void {
    for (const call of scriptCalls) {
      const tool = linkToolOf(call.name);
      const named = tool && call.status === 'completed' ? linkToolInput(call.input) : undefined;
      if (tool && named) this.linkNamed(id, tool, named);
    }
  }

  /** Links what a call of Loom's link tool `tool` named; the user sees why when it can't be. */
  private linkNamed(id: number, tool: LinkTool, named: string): void {
    const [linked, refusal] =
      tool === 'merge-request'
        ? [this.linkMergeRequest({ id, mergeRequest: named }), (reason: string): NewItem => ({ kind: 'merge-request-refused', mergeRequest: named, reason })]
        : [this.options.linkNamedIssue(id, named), (reason: string): NewItem => ({ kind: 'issue-refused', issue: named, reason })];
    // The agent was only told Loom checks it; the user sees why it wasn't linked.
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

  /** Flags or clears a worktree Session's worktree as missing; resolves with whether it exists. */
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

  /** The branch the Session's working copy has checked out; undefined on a detached HEAD. */
  private async currentBranch(id: number): Promise<string | undefined> {
    const result = await this.git(id, 'symbolic-ref', '--quiet', '--short', 'HEAD');
    return result.exitCode === 0 ? result.stdout.trim() : undefined;
  }

  /** The default branch, as the working copy's `origin/HEAD` names it; undefined if git doesn't know it. */
  private async defaultBranch(id: number): Promise<string | undefined> {
    const result = await this.git(id, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD');
    return result.exitCode === 0 ? result.stdout.trim().replace(/^origin\//, '') : undefined;
  }

  /** Runs git in the Session's working copy. */
  private git(id: number, ...args: string[]): Promise<ExecResult> {
    const session = this.get(id);
    return exec(this.environmentOf(session).request, 'git', ['-C', session.workingCopy.path, ...args], GIT_TIMEOUT_MS);
  }

  /** Runs `task` once the Project's earlier ones have finished. */
  private oneAtATime<T>(projectId: number, task: () => Promise<T>): Promise<T> {
    const run = (this.creatingWorktree.get(projectId) ?? Promise.resolve()).catch(() => {}).then(task);
    this.creatingWorktree.set(projectId, run);
    return run;
  }

  /** The Environment the Session's agent and git run in: its Project's checkout's. */
  private environmentOf(session: Pick<Session, 'projectId'>): SessionEnvironment {
    const environmentId = this.options.project(session.projectId)?.checkout.environmentId;
    const environment = environmentId === undefined ? undefined : this.options.environment(environmentId);
    if (!environment) throw new Error(`unknown Environment "${environmentId}"`);
    return environment;
  }

  /** Puts a Working Session (or, `evenIfWaiting`, a Waiting one) in Waiting (error), showing why in its conversation. */
  private fail(id: number, error: string, { evenIfWaiting = false } = {}): void {
    const { status } = this.get(id);
    // Working on its Subagents alone, the Session has something going that failed too.
    const inRun = this.inRun(id) || this.betweenRuns.has(id);
    if (!inRun && !(evenIfWaiting && status === 'waiting')) return;
    this.leaveBetweenRuns(id);
    this.endRun(id);
    this.denyMessages.delete(id);
    this.addItem(id, { kind: 'error', message: error, ...(inRun ? {} : { betweenRuns: true as const }) });
    this.setStatus(id, { status: 'waiting', waitingReason: 'error', error });
  }

  /**
   * Streaming text (the agent's reply or its thinking) stays in memory,
   * written about once a second, so a crash loses at most that much of it.
   * Text of another kind, or after a tool call, is a new item.
   */
  private appendText(id: number, kind: 'agent' | 'thinking', text: string): void {
    const items = this.transcript(id).value;
    const last = items.at(-1);
    if (last?.kind === kind && last.streaming) {
      this.transcript(id).set([...items.slice(0, -1), { ...last, text: last.text + text }]);
      if (!this.checkpoints.has(id)) this.checkpoints.set(id, this.options.clock.setTimeout(() => this.checkpoint(id), CHECKPOINT_MS));
    } else {
      this.endStreaming(id);
      // Which model said it: the one the run goes with, when Loom knows it.
      const model = this.runModels.get(id);
      this.addItem(id, { kind, text, streaming: true, ...(model && model !== DEFAULT_MODEL ? { model } : {}) });
    }
  }

  /** Writes the Session's streaming text as it is now. */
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

  /** Finishes the Session's streaming text, if any, and writes it. */
  private endStreaming(id: number): void {
    const items = this.transcript(id).value;
    const last = items.at(-1);
    if (!isStreamingText(last)) return;
    this.cancelCheckpoint(id);
    const ended = { ...last, streaming: false };
    this.transcript(id).set([...items.slice(0, -1), ended]);
    this.writeItem(id, ended);
  }

  /**
   * Finishes what the Session's run left going: its streaming text, its
   * tool calls still running, which can't finish any more and so failed, and
   * what it asked, which can't be answered any more.
   */
  private endRun(id: number): void {
    this.interrupting.delete(id);
    this.endStreaming(id);
    const items = this.transcript(id).value;
    // What a running Subagent asks outlives the run of the Session's agent.
    const kept = new Map([...(this.asks.get(id) ?? [])].filter(([seq]) => this.fromRunningSubagent(id, items[seq])));
    if (kept.size) this.asks.set(id, kept);
    else this.asks.delete(id);
    this.approvedCalls.delete(id);
    this.linkCalls.delete(id);
    this.plans.delete(id);
    const ends = (i: TranscriptItem): i is Extract<TranscriptItem, { kind: 'tool' | 'question' | 'trust' | 'approval' }> => leftGoing(i) && !kept.has(i.id);
    if (!items.some(ends)) return;
    const ended = items.map((i) => (!ends(i) ? i : i.kind === 'tool' ? { ...i, status: 'failed' as const } : { ...i, state: 'expired' as const }));
    this.transcript(id).set(ended);
    for (const [seq, item] of ended.entries()) if (item !== items[seq]) this.writeItem(id, item);
  }

  /** Whether a transcript item is what a Subagent still running asked. */
  private fromRunningSubagent(id: number, item: TranscriptItem | undefined): boolean {
    const subagent = (item?.kind === 'question' || item?.kind === 'approval') && item.state === 'asked' ? item.subagent : undefined;
    return !!subagent && this.subagents.find(id, subagent.id)?.status === 'running';
  }

  /**
   * Adds a tool call's card, or updates the one with its id wherever it is in
   * the transcript, writing it at once. Its input, output and diffs are capped.
   */
  private recordTool(id: number, { type: _type, scriptCalls: _scriptCalls, ...call }: Extract<AgentEvent, { type: 'tool-started' | 'tool-updated' }>): void {
    const input = call.input === undefined ? undefined : capToolOutput(call.input);
    const output = call.output === undefined ? undefined : capToolOutput(call.output);
    const diffs = call.diffs === undefined ? undefined : capToolDiffs(call.diffs);
    const changes = withoutUndefined({ ...call, input: input?.text, output: output?.text, diffs: diffs?.diffs });
    const items = this.transcript(id).value;
    const at = items.findLastIndex((i) => i.kind === 'tool' && i.toolCallId === call.toolCallId);
    const card = items[at];
    // A card stays marked once cut: what's kept of it is still partial.
    const truncated = (card?.kind === 'tool' && card.truncated) || input?.truncated || output?.truncated || diffs?.truncated;
    if (card?.kind !== 'tool') {
      this.endStreaming(id);
      return this.addItem(id, { kind: 'tool', title: 'Tool call', status: 'running', ...changes, ...(truncated ? { truncated } : {}) });
    }
    this.replaceItem(id, { ...card, ...changes, ...(truncated ? { truncated } : {}) });
  }

  /**
   * Adds the run's plan card, or, the run having one, updates it: each plan
   * the agent gives is the whole of it. An empty plan before any is no card.
   */
  private recordPlan(id: number, entries: PlanEntry[]): void {
    const card = this.plans.get(id);
    if (card !== undefined) return this.replaceItem(id, { kind: 'plan', id: card, entries });
    if (entries.length === 0) return;
    this.endStreaming(id);
    this.plans.set(id, this.transcript(id).value.length);
    this.addItem(id, { kind: 'plan', entries });
  }

  /** Puts `item` in place of the transcript item with its id, and writes it. */
  private replaceItem(id: number, item: TranscriptItem): void {
    this.transcript(id).set(this.transcript(id).value.map((i) => (i.id === item.id ? item : i)));
    this.writeItem(id, item);
  }

  /** Appends an event to the Session's transcript and writes it; its id is its place there. */
  private addItem(id: number, item: NewItem): void {
    const items = this.transcript(id).value;
    const added = { ...item, ...(keepsWhenSaid(item) ? { at: this.options.clock.now() } : {}), id: items.length } as TranscriptItem;
    this.transcript(id).set([...items, added]);
    this.writeItem(id, added);
  }

  private writeItem(id: number, { id: seq, kind, ...data }: TranscriptItem): void {
    // Its row is gone: the event would fail the whole transaction it is in.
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

  /** The conversation of a Session whose transcript has been read. */
  private transcript(id: number): Topic<TranscriptItem[]> {
    const topic = this.transcripts.get(id);
    if (!topic) throw new Error(`Session ${id}'s transcript hasn't been read`);
    return topic;
  }

  /** Reads the Session's transcript from the database, once. */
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

  /** Changes the Session's status. Going Waiting brings news for the user; anything else means they've seen it. */
  private setStatus(id: number, { status, waitingReason, error }: StatusChange): void {
    const updatedAt = this.options.clock.now();
    const unread = status === 'waiting';
    const was = this.get(id);
    this.trackSpan(id, spanOf(status, waitingReason), updatedAt);
    if (status === 'waiting' && waitingReason === 'stuck' && !(was.status === 'waiting' && was.waitingReason === 'stuck')) {
      this.write((trx) => trx.updateTable('sessions').set((eb) => ({ stuck_count: eb('stuck_count', '+', 1) })).where('id', '=', id).execute());
    }
    if (status === 'archived' && was.status !== 'archived') this.save(id, { archived_at: updatedAt });
    // Reopened: it is archived no longer.
    if (status !== 'archived' && was.status === 'archived') this.save(id, { archived_at: null });
    // Snoozed only while nothing happens: news, or a reply, ends it.
    this.clearWake(id);
    this.update(id, { status, waitingReason, error, unread, updatedAt, snoozedUntil: undefined });
    this.save(id, { status, waiting_reason: waitingReason ?? null, error: error ?? null, unread: unread ? 1 : 0, updated_at: updatedAt, snoozed_until: null });
    this.watchIdle(id);
    this.watchStuck(id);
    // Reopening is the user's doing, not news; nor is another ask while one is pending. New feedback always is.
    const reason = waitingReason ?? 'finished';
    const again = was.status === 'waiting' && was.waitingReason === reason && reason !== 'feedback';
    if (status === 'waiting' && was.status !== 'archived' && !again) this.options.onNews?.(id, reason);
  }

  /**
   * Sets a Working Session to go Waiting (stuck) once its agent has said
   * nothing for `stuckAfterMs`, from now: called on each status change and
   * each agent event, which also cancels the watch set before. A Session
   * Waiting, on a question or Approval request among others, is never watched.
   */
  private watchStuck(id: number): void {
    const handle = this.stuckWatches.get(id);
    if (handle !== undefined) this.options.clock.clearTimeout(handle);
    this.stuckWatches.delete(id);
    // Working on its Subagents alone, its agent has no run to be stuck in.
    if (this.shuttingDown || this.get(id).status !== 'working' || this.betweenRuns.has(id)) return;
    this.stuckWatches.set(
      id,
      this.options.clock.setTimeout(() => {
        this.stuckWatches.delete(id);
        if (!this.shuttingDown && this.get(id).status === 'working' && !this.asks.has(id)) this.setStatus(id, { status: 'waiting', waitingReason: 'stuck' });
      }, this.options.stuckAfterMs()),
    );
  }

  /** Ends the run or wait the Session was in, unless it goes on in `kind`, recording it, and starts the next. */
  private trackSpan(id: number, kind: OpenSpan['kind'] | undefined, now: number): void {
    const open = this.spans.get(id);
    if (open && open.kind === kind) return;
    if (open) {
      // A wait carried over from before Loom last closed counts its earlier time too, as if it had all been in a row.
      const started = open.since - (open.carried ?? 0);
      this.write((trx) => recordSpan(trx, { session_id: id, kind: open.kind, started_at: started, ended_at: now }));
      if (open.carried) this.save(id, { wait_carried_ms: 0 });
    }
    if (kind) this.spans.set(id, { kind, since: now });
    else this.spans.delete(id);
    this.trackWorkingTime(id, open, kind, now);
  }

  /**
   * Keeps the Session's Working time as its span changes from `open` to
   * `kind`: its runs so far, and when the one going on started. Published
   * with the status change that caused it.
   */
  private trackWorkingTime(id: number, open: OpenSpan | undefined, kind: OpenSpan['kind'] | undefined, now: number): void {
    const session = this.sessions.get(id);
    // An undone Session is gone already.
    if (!session || (open?.kind !== 'run' && kind !== 'run')) return;
    const usage = this.usageOf(id);
    const workingMs = usage.workingMs + (open?.kind === 'run' ? Math.max(0, now - open.since) : 0);
    this.sessions.set(id, { ...session, usage: withoutUndefined({ ...usage, workingMs, workingSince: kind === 'run' ? now : undefined }) });
  }

  /**
   * Sets the Session's agent to stop once it has been Waiting IDLE_STOP_MS
   * with nothing in flight (no run, question or Approval request), from now:
   * called on each status change, which also cancels the stop set before.
   */
  private watchIdle(id: number): void {
    const handle = this.idleStops.get(id);
    if (handle !== undefined) this.options.clock.clearTimeout(handle);
    this.idleStops.delete(id);
    // A Subagent running would go with the agent.
    if (this.shuttingDown || this.get(id).status !== 'waiting' || this.inRun(id) || !this.live.has(id) || this.subagents.running(id) > 0) return;
    this.idleStops.set(id, this.options.clock.setTimeout(() => this.stopIdle(id), IDLE_STOP_MS));
  }

  /** Stops the idle Session's agent, unless something is in flight after all. */
  private stopIdle(id: number): void {
    this.idleStops.delete(id);
    if (this.shuttingDown || this.get(id).status !== 'waiting' || this.inRun(id) || this.subagents.running(id) > 0) return;
    // A model change talks to the agent: the wait starts again once it is done (see setModel).
    if (this.switching.has(id)) return;
    const agent = this.live.get(id);
    if (!agent) return;
    // Out of `live` first, so its closing is no failure.
    this.live.delete(id);
    const closed = agent
      .close()
      .catch((error: unknown) => console.error(`could not stop Session ${id}'s idle agent:`, error))
      .finally(() => {
        if (this.closing.get(id) === closed) this.closing.delete(id);
      });
    this.closing.set(id, closed);
  }

  private update(id: number, change: Partial<Session>): void {
    // A deleted Session is gone: late news of it counts for nothing.
    if (this.deleted.has(id)) return;
    this.sessions.set(id, withoutUndefined({ ...this.get(id), ...change }));
    this.publish();
  }

  private save(id: number, change: Partial<Omit<SessionsTable, 'id'>>): void {
    this.write((trx) => trx.updateTable('sessions').set(change).where('id', '=', id).execute());
  }

  /**
   * Queues a write. Writes made in the same tick, such as a status change and
   * the events that caused it, are committed in one transaction.
   */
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

  /** Commits the pending writes and waits for every write so far. */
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

/**
 * The stretch of time a status is, for the dashboard: a `run` while Working;
 * a `wait` for the user while Waiting on a question or Approval request, or
 * finished and unanswered; none otherwise.
 */
/** Whether the Session's agent is mid-run: Working, or Waiting on what it asked (a question, an Approval request) or stuck. */
function inRunOrAsking({ status, waitingReason }: Pick<Session, 'status' | 'waitingReason'>): boolean {
  return status === 'working' || (status === 'waiting' && (waitingReason === 'question' || waitingReason === 'approval' || waitingReason === 'stuck'));
}

function spanOf(status: SessionStatus, waitingReason: WaitingReason | undefined): OpenSpan['kind'] | undefined {
  if (status === 'working') return 'run';
  if (status === 'waiting' && (waitingReason === 'question' || waitingReason === 'approval' || waitingReason === 'finished')) return 'wait';
  return undefined;
}

/** The prompt's text, trimmed; it may be empty only with files attached. */
function promptText(prompt: string, { attached = false, comments }: { attached?: boolean; comments?: MessageComment[] } = {}): string {
  if (typeof prompt !== 'string') throw new Error('A prompt must be text.');
  const text = [prompt.trim(), ...diffCommentBlocks(comments)].filter(Boolean).join('\n\n');
  if (!text && !attached) throw new Error('A prompt needs some text.');
  return text;
}

/** What is sent of a queued message or a user's transcript item: its text and attachments. */
function messageOf({ text, attachments }: Message): Message {
  return withoutUndefined({ text, attachments });
}

/** Rejects an issue Loom couldn't link to, or open in the browser. */
function checkIssue(issue: ForgeLink): void {
  if (typeof issue !== 'object' || issue === null || !Number.isInteger(issue.number) || issue.number <= 0 || !/^https?:\/\//i.test(issue.url ?? '')) {
    throw new Error('An issue needs a number and an http(s) link.');
  }
}

function checkPick({ model, effort }: { [K in keyof ModelPick]?: unknown }): void {
  if (model !== undefined && (typeof model !== 'string' || !model)) throw new Error('A model needs a name.');
  if (effort !== undefined && (typeof effort !== 'string' || !effort)) throw new Error('An Effort level needs a name.');
}

/** Rejects an existing working copy that isn't a plain branch name, or a worktree's path. */
function checkExisting(existing: ExistingWorkingCopy): void {
  if (typeof existing !== 'object' || existing === null) throw new Error('An existing working copy needs a branch or a worktree.');
  if ('worktree' in existing) {
    if (typeof existing.worktree !== 'string' || !existing.worktree) throw new Error('An existing worktree needs its path.');
    return;
  }
  checkBranch(existing.branch, 'An existing branch');
}

/** Checks a branch named in a request: `what` needs a name, and whether it is on origin. */
function checkBranch(branch: ExistingBranch | undefined, what: string): void {
  if (typeof branch?.name !== 'string' || !branch.name || branch.name.startsWith('-') || typeof branch.remote !== 'boolean') {
    throw new Error(`${what} needs a name, and whether it is on origin.`);
  }
}

/** The start of a first prompt from an issue: its number and title, URL, then body. */
function issuePrompt(issue: Issue): string {
  const heading = `#${issue.number} ${(issue.title ?? '').trim()}`.trimEnd();
  return [`${heading}\n${issue.url}`, (issue.body ?? '').trim()].filter(Boolean).join('\n\n');
}

/** How a Session's Merge request was linked: on which branch, and whether by hand rather than found there. */
interface MergeRequestLinkage {
  branch: string;
  byHand: boolean;
}

/** What one of Loom's link tools links. */
type LinkTool = 'merge-request' | 'issue';

/**
 * Which of Loom's link tools `title` names, as agents name them: prefixed
 * with its server's name, `loom_` for OpenCode (`loom.` in its Code Mode
 * scripts), `mcp__loom__` for some others.
 */
function linkToolOf(title: string): LinkTool | undefined {
  const tool = /^(?:mcp__)?loom(?:__|[_.:-])link_(merge_request|issue)$/i.exec(title.trim())?.[1]?.toLowerCase();
  return tool === 'merge_request' ? 'merge-request' : tool === 'issue' ? 'issue' : undefined;
}

/** What the agent gave one of Loom's link tools, as `linkMergeRequest` and `linkNamedIssue` take it: the number, or else the URL. */
function linkToolInput(input: string | undefined): string | undefined {
  try {
    const { number, url } = JSON.parse(input ?? '') as { number?: unknown; url?: unknown };
    if ((typeof number === 'number' || typeof number === 'string') && String(number).trim()) return String(number).trim();
    return typeof url === 'string' && url.trim() ? url.trim() : undefined;
  } catch {
    return undefined;
  }
}

/** The prompt shortcut asking the agent to open or update its branch's Merge request. */
function mergeRequestPrompt(cli: string): string {
  return `Open a Merge request for this branch with ${cli}, or update it if one is already open: push the branch, then write its title and description from our conversation.`;
}

/** Whether the Session's agent may be sent feedback unattended: not after the user stopped it, nor over a Retry or Continue the user has to give. */
function canAutoPrompt({ autoPrompt, worktreeMissing, waitingReason }: Session): boolean {
  return !!autoPrompt && !worktreeMissing && waitingReason !== 'stopped' && waitingReason !== 'error' && waitingReason !== 'interrupted';
}

/** A Session's title: the first line of its first prompt, shortened. */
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
  });
}

/** What a run leaves going until it ends: a tool call still running, or a question, trust or Approval request still asked. */
function leftGoing(item: TranscriptItem): item is Extract<TranscriptItem, { kind: 'tool' | 'question' | 'trust' | 'approval' }> {
  return (item.kind === 'tool' && item.status === 'running') || ((item.kind === 'question' || item.kind === 'trust' || item.kind === 'approval') && item.state === 'asked');
}


/** Text the agent is still adding to: its reply or its thinking. */
function isStreamingText(item: TranscriptItem | undefined): item is Extract<TranscriptItem, { kind: 'agent' | 'thinking' }> {
  return (item?.kind === 'agent' || item?.kind === 'thinking') && item.streaming;
}

/** What usage is filed under when neither the user nor the agent named a model. */
const DEFAULT_MODEL = 'default';

function itemOf(row: EventsTable): TranscriptItem {
  return { ...(JSON.parse(row.data) as object), kind: row.kind, id: row.seq } as TranscriptItem;
}

function linkOf(number: number | null, url: string | null): ForgeLink | undefined {
  return number === null || url === null ? undefined : { number, url };
}

/** Drops absent optional fields, so a Session compares equal however it was built. */
function withoutUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

/** Where a Session's last summary of a scope is kept. */
function summaryKey(id: number, scope: DiffScope): string {
  return `${id}:${scope}`;
}

/** Rejects what isn't a DiffScope, as the renderer may send anything. */
function checkScope(scope: DiffScope): void {
  if (!DIFF_SCOPES.includes(scope)) throw new Error(`${String(scope)} isn't a diff scope.`);
}

function filesOf(summary: DiffSummary): DiffFile[] {
  return summary.available ? summary.files : [];
}

/** Why nothing new may happen on a Project being removed. */
function beingRemoved(project: Pick<Project, 'name'>): Error {
  return new Error(`The Project "${project.name}" is being removed.`);
}
