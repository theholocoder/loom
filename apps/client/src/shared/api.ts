import type { MachineNumber } from './machine-ids';
import type { LinkMachineParams, MachineInView, Machines } from './machines';
import type { Appearance } from './appearance';
import type { AlertAnswer, BrowserPage, Control, PageSize, PickedElement, Point, PointedElement, Rect } from './browser';
import type { CloneElsewhere, CloneElsewhereParams, CloneFolder, ClonedProject, IgnoredFileChunk, IgnoredFiles, ProjectClone } from './clones';
import type { DateSettings } from './dates';
import type { LayoutSettings, PanelArea, PanelDimension, PanelKind, PanelStack, SessionPanels } from './panels';
import type { ProjectColor } from './projects';
import type { Schedule, ScheduleDraft } from './schedules';
import type { SettingsChange } from './settings';
import type { KeybindingSettings, Shortcut, ShortcutName } from './shortcuts';
import type { InboxSettings } from './window';

export interface BridgeInfo {
  protocolVersion: number;
  version: string;
  os: string;
  arch: string;
  home: string;
  executable?: string;
  address?: string;
}

export type EnvironmentState = 'idle' | 'starting' | 'connected' | 'unresponsive' | 'disconnected' | 'failed';

export type ShellEnvironmentSource = 'interactive' | 'login' | 'bridge';

export const OPENCODE_NAME = 'OpenCode';

export const CLAUDE_CODE_NAME = 'Claude Code';

export type AgentState = 'unknown' | 'missing' | 'unsupported' | 'signed-out' | 'installing' | 'ready' | 'error';

export interface AgentInstall {
  step: 'downloading' | 'copying';
  progress?: number;
}

export interface AgentStatus {
  name: string;
  state: AgentState;
  checking: boolean;
  minVersion?: string;
  version?: string;
  path?: string;
  binaryPath?: string;
  error?: string;
  install?: AgentInstall;
}

export interface AgentBilling {
  plan?: string;
}

export interface ModelChoice {
  id: string;
  name: string;
  efforts?: string[];
  default?: true;
}

export function modelNameIn(models: readonly ModelChoice[] | undefined, id: string): string | undefined {
  const name = models?.find((m) => m.id === id)?.name;
  return name && name !== id ? name : undefined;
}

export interface ModelPick {
  model?: string;
  effort?: string;
}

export interface PrimaryAgent {
  id: string;
  name: string;
  description?: string;
}

export function primaryAgentName(offered: readonly PrimaryAgent[] | undefined, id: string): string {
  return offered?.find((a) => a.id === id)?.name ?? id;
}

export interface AgentPick extends ModelPick {
  primaryAgent?: string;
}

export const DEFAULT_EFFORT = 'default';

export interface AgentCommand {
  kind: 'command' | 'skill';
  name: string;
  description?: string;
  source?: SkillSource;
}

export interface SubagentType {
  name: string;
  mention: string;
  description?: string;
}

export type SkillSource = 'project' | 'personal' | 'built-in';

/**
 * What a skill the agent loaded said: its text, for an agent that keeps it
 * apart from the call (Claude Code's call says only that it launched), or
 * gone once that's no longer to be had; else in the call's own output, as
 * OpenCode's skill tool answers with it.
 */
export type SkillText = { text: string } | { gone: true } | { inCall: true };

export interface AgentConfig {
  model?: string;
  models: ModelChoice[];
  effort?: string;
  efforts: string[];
  primaryAgent?: string;
  primaryAgents?: PrimaryAgent[];
}

export interface ContextUsage {
  used: number;
  size: number;
}

export interface SubscriptionLimit {
  used: number;
  resetsAt: number;
}

export interface SubscriptionLimitReport {
  fiveHour?: SubscriptionLimit;
  weekly?: SubscriptionLimit;
  fableWeekly?: SubscriptionLimit;
}

export const SUBSCRIPTION_LIMIT_KEYS = ['fiveHour', 'weekly', 'fableWeekly'] as const;
export type SubscriptionLimitKey = (typeof SUBSCRIPTION_LIMIT_KEYS)[number];
export type UsageChipLimit = 'auto' | SubscriptionLimitKey;
export const isUsageChipLimit = (value: unknown): value is UsageChipLimit => value === 'auto' || SUBSCRIPTION_LIMIT_KEYS.includes(value as SubscriptionLimitKey);

export function limitsOn(model: string | undefined, { fiveHour, weekly, fableWeekly }: SubscriptionLimitReport): SubscriptionLimit[] {
  const onFable = model !== undefined && /fable/i.test(model);
  return [fiveHour, weekly, onFable ? fableWeekly : undefined].filter((limit) => limit !== undefined);
}

export interface SubscriptionLimits extends SubscriptionLimitReport {
  agent: string;
  environmentId: string;
}

export interface EnvironmentStatus {
  id: string;
  label: string;
  distro?: string;
  state: EnvironmentState;
  installing?: boolean;
  bridge?: BridgeInfo;
  error?: string;
  lastSeenAt?: number;
  shellEnvironment?: ShellEnvironmentSource;
  agents?: AgentStatus[];
  agentsOff?: string[];
  smartNames?: true;
}

export interface Checkout {
  environmentId: string;
  path: string;
  noGit?: true;
}

export type ForgeKind = 'github' | 'gitlab';

export function mergeRequestRef(kind: ForgeKind | undefined, number: number): string {
  return `${kind === 'gitlab' ? '!' : '#'}${number}`;
}

export function squashTitle(kind: ForgeKind | undefined, { title, number }: { title: string; number: number }): string {
  return kind === 'github' ? `${title} (#${number})` : title;
}

export const FORGE_NAMES: Record<ForgeKind, string> = { github: 'GitHub', gitlab: 'GitLab' };

export function forgeName(kind: ForgeKind | undefined): string {
  return kind ? FORGE_NAMES[kind] : 'the Forge';
}

export const FORGE_CLI: Record<ForgeKind, 'gh' | 'glab'> = { github: 'gh', gitlab: 'glab' };

export const GLAB_MIN_VERSION = '1.37.0';

export type ForgeState = 'unknown' | 'available' | 'no-remote' | 'unsupported' | 'cli-missing' | 'cli-outdated' | 'signed-out' | 'error';

export interface ForgeStatus {
  state: ForgeState;
  checking: boolean;
  kind?: ForgeKind;
  host?: string;
  repository?: string;
  remote?: string;
  cliVersion?: string;
  error?: string;
}

export interface Project {
  id: number;
  name: string;
  color: ProjectColor;
  avatar?: string;
  avatarImage?: string;
  defaultAgent?: string;
  defaultModel?: ModelPick;
  defaultWorkingCopy?: WorkingCopyChoice;
  offDashboard?: true;
  branchPrefix: string;
  defaultBranch?: string;
  delegationInstructions?: string;
  worktreeScript?: string;
  checkout: Checkout;
  forge: ForgeStatus;
}

export interface ProjectEdit {
  id: number;
  name?: string;
  color?: ProjectColor;
  avatar?: string | null;
  /** Only null, which removes the avatar's image: `projects.chooseAvatarImage` sets one. */
  avatarImage?: null;
  defaultAgent?: string;
  defaultModel?: ModelPick | null;
  defaultWorkingCopy?: WorkingCopyChoice;
  offDashboard?: boolean;
  defaultBranch?: string | null;
  delegationInstructions?: string | null;
  worktreeScript?: string | null;
}

export interface RemovedProject {
  id: number;
  name: string;
  color: ProjectColor;
}

export interface RestorableProject {
  id: number;
  name: string;
  sessions: number;
}

export type RemoveProjectResult = { removed: true } | { removed: false; unsaved: UnsavedSession[] };

export interface UnsavedSession {
  sessionId: number;
  title: string;
  unsavedWork: UnsavedWork;
}

export const DEFAULT_BRANCH_PREFIX = 'loom';

export type SessionStatus = 'working' | 'waiting' | 'archived';

export type WaitingReason = 'finished' | 'stopped' | 'question' | 'approval' | 'stuck' | 'error' | 'interrupted' | 'feedback' | 'unsaved-work';

export type WorkingCopyKind = 'worktree' | 'checkout';

export type SetupStepKind = 'name' | 'fetch' | 'worktree' | 'script' | 'agent';

export interface SetupStep {
  kind: SetupStepKind;
  state: 'waiting' | 'running' | 'done' | 'failed';
  branch?: string;
  unfetched?: string;
  error?: string;
}

export interface SessionSetup {
  steps: SetupStep[];
}

export function setupFailed(setup: SessionSetup): boolean {
  return setup.steps.some((step) => step.state === 'failed' && step.kind !== 'script');
}

export function usesGit(session: Pick<Session, 'workingCopy' | 'branch'>, project: Pick<Project, 'checkout'> | undefined): boolean {
  if (project) return !project.checkout.noGit;
  return session.workingCopy.kind === 'worktree' || session.branch !== undefined;
}

export function withoutGitDetails(session: Session): Session {
  return { ...session, branch: undefined, diffStat: undefined, issue: undefined, mergeRequest: undefined, mergeRequestState: undefined, babysit: undefined };
}

export function awaitsWorktree({ setup }: Pick<Session, 'setup'>): boolean {
  return !!setup?.steps.some((step) => step.kind === 'worktree' && step.state !== 'done');
}

export type WorkingCopyChoice = 'worktree' | 'existing' | 'checkout';

export const WORKING_COPY_CHOICES: readonly WorkingCopyChoice[] = ['worktree', 'existing', 'checkout'];

export interface AvatarImage {
  type: string;
  data: Uint8Array;
}

export type MergeRequestState = 'open' | 'merged' | 'closed';

export type EndedMergeRequestState = Exclude<MergeRequestState, 'open'>;

export type BabysitCi = 'pending' | 'passed' | 'failed';

export type BabysitCheckState = BabysitCi | 'not-run';

export interface BabysitCheck {
  name: string;
  state: BabysitCheckState;
  url?: string;
}

export type UnreadableCi = { error: string };
export type ReadCi = { status?: BabysitCi; checks: BabysitCheck[] };
export type MergeRequestCi = ReadCi | UnreadableCi;

export function readCiOf(ci: MergeRequestCi | undefined): ReadCi | undefined {
  return ci && !('error' in ci) ? ci : undefined;
}

export function failedChecks(ci: MergeRequestCi | undefined): BabysitCheck[] {
  return readCiOf(ci)?.checks.filter((check) => check.state === 'failed') ?? [];
}

export function ciErrorOf(ci: MergeRequestCi | undefined): string | undefined {
  return ci && 'error' in ci ? ci.error : undefined;
}

export interface BabysitStatus {
  ci?: MergeRequestCi;
  lastPollAt?: number;
  stale: boolean;
  reviews?: ReviewCount;
  forgeMerges?: boolean;
  autoMergeHold?: AutoMergeHold;
  olderReviewUrls?: string[];
}

export type AutoMergeHold =
  | { on: 'agent' | 'draft' | 'conflicts' | 'behind' | 'changes-requested' | 'checks-failed' | 'checks-unreadable' | 'checks-missing' | 'first-check' | 'reviews-unreadable' | 'forge-rules' | 'forge-merge' }
  | { on: 'threads' | 'checks-pending'; count: number };

export interface ReviewThreadComment {
  author: string;
  body: string;
  at?: number;
  url: string;
}

export interface ReviewThread {
  id: string;
  path: string;
  line?: number;
  side: 'old' | 'new';
  code?: string;
  changesRequested?: boolean;
  comments: ReviewThreadComment[];
  canResolve: boolean;
}

export interface ReviewCount {
  reviews: number;
  comments: number;
  changesRequested: boolean;
}

export type ReviewVerdict = 'approved' | 'changes-requested' | 'commented' | 'dismissed';

export interface MergeRequestReview {
  author: string;
  verdict: ReviewVerdict;
  at?: number;
  url: string;
}

export interface ForgeComment {
  author: string;
  body: string;
  path?: string;
  line?: number;
  at?: number;
  url: string;
}

export interface CommentThread extends ForgeComment {
  replies: ForgeComment[];
}

export type TimelineEventKind = 'people' | 'label' | 'milestone' | 'mention' | 'title' | 'commits' | 'branch' | 'draft' | 'review' | 'closed' | 'reopened' | 'merged' | 'other';

export interface TimelineEvent {
  kind: TimelineEventKind;
  actor: string;
  text: string;
  link?: { label: string; url: string };
  at?: number;
}

export interface TimelineReview extends MergeRequestReview {
  body: string;
  comments: CommentThread[];
}

export type TimelineEntry = ({ type: 'comment' } & CommentThread) | ({ type: 'review' } & TimelineReview) | ({ type: 'event' } & TimelineEvent);

export interface Timeline {
  entries: TimelineEntry[];
  missing?: 'older' | 'unread' | 'replies';
  updatedAt?: number;
}

export type BranchProblem = 'conflicts' | 'behind';

export const MERGE_REQUEST_PROBLEMS = ['checks', 'conflicts', 'behind', 'reviews', 'older-reviews'] as const;

export type MergeRequestProblem = (typeof MERGE_REQUEST_PROBLEMS)[number];

export interface ApprovalNeed {
  needs: 'nothing' | 'approval' | 'changes';
  missing?: number;
}

export interface MergeRequestDetails extends ForgeLink {
  title: string;
  state: MergeRequestState;
  draft: boolean;
  sourceBranch: string;
  targetBranch: string;
  head?: string;
  author: string;
  description: string;
  reviewers: string[];
  commits: number;
  moreCommits?: boolean;
  files: number;
  moreFiles?: boolean;
  added: number;
  removed: number;
  ci: MergeRequestCi;
  branch: BranchProblem | 'mergeable' | 'unknown';
  approval: ApprovalNeed;
  reviews: MergeRequestReview[];
  updatedAt?: number;
}

export interface MergeRequestDiffFile extends DiffFile, FileDiff {}

export interface MergeRequestDiff {
  files: MergeRequestDiffFile[];
  moreFiles?: boolean;
}

export interface FeedbackComment {
  path: string;
  line?: number;
  excerpt: string;
  url: string;
}

export interface FeedbackCheck {
  name: string;
  url?: string;
}

export function codePlace({ path, line }: { path?: string; line?: number }): string {
  return `${path ?? ''}${line ? `:${line}` : ''}`;
}

export type FeedbackItem =
  | { kind: 'review'; author: string; verdict: 'changes-requested' | 'commented'; excerpt: string; url: string; comments: FeedbackComment[] }
  | { kind: 'comment'; author: string; path?: string; line?: number; excerpt: string; url: string }
  | { kind: 'ci-failed'; checks: FeedbackCheck[] }
  | { kind: 'conflicts'; target?: string }
  | { kind: 'behind'; target: string };

export type FeedbackInfo = { event: 'approved'; author: string; url: string } | { event: 'ci-passed'; url: string };

export interface ForgeLink {
  number: number;
  url: string;
}

export interface Issue extends ForgeLink {
  title: string;
  body: string;
}

export interface ForgeAccount {
  kind: ForgeKind;
  host: string;
  user: string;
  environmentId: string;
}

export function sameAccount(a: ForgeAccount, b: ForgeAccount): boolean {
  return a.kind === b.kind && a.host === b.host && a.user === b.user;
}

export type MergeRequestRole = 'authored' | 'assigned' | 'review-requested';

export const MERGE_REQUEST_ROLE_FILTERS = { all: 'All', 'review-requested': 'To review', authored: 'Mine', assigned: 'Assigned' } as const satisfies Record<MergeRequestRole | 'all', string>;

export type MergeRequestRoleFilter = keyof typeof MERGE_REQUEST_ROLE_FILTERS;

export type ChecksState = 'passed' | 'failed' | 'pending';

export interface MyMergeRequest extends ForgeLink {
  account: ForgeAccount;
  repository: string;
  title: string;
  author: string;
  draft: boolean;
  createdAt: number;
  updatedAt: number;
  roles: MergeRequestRole[];
  sourceBranch: string;
  fromFork: boolean;
  checks?: ChecksState;
  approved: boolean;
  changesRequested: boolean;
  conflicts: boolean;
}

export interface ForgeAccountFailure {
  kind: ForgeKind;
  host: string;
  user?: string;
  environmentId: string;
  error: string;
}

export interface MyMergeRequests {
  accounts: ForgeAccount[];
  mergeRequests: MyMergeRequest[];
  failures: ForgeAccountFailure[];
}

export const FORGE_LIST_SORTS = { updated: 'Recently updated', newest: 'Newest created', oldest: 'Oldest created', repository: 'Repository / number' } as const;

export type ForgeListSort = keyof typeof FORGE_LIST_SORTS;

export type Either = 'any' | 'yes' | 'no';

export const CHECKS_FILTERS = { passed: 'Passing', failed: 'Failing', pending: 'Pending', none: 'No checks' } as const;

export type ChecksFilter = keyof typeof CHECKS_FILTERS;

export interface MyMergeRequestsView {
  sort: ForgeListSort;
  role: MergeRequestRoleFilter;
  draft: Either;
  checks: ChecksFilter[];
  approved: Either;
  conflicts: Either;
  linkedSession: Either;
  hiddenGroups: string[];
  hiddenAccounts: string[];
}

export const DEFAULT_MY_MERGE_REQUESTS_VIEW: MyMergeRequestsView = {
  sort: 'updated',
  role: 'all',
  draft: 'any',
  checks: ['passed', 'failed', 'pending', 'none'],
  approved: 'any',
  conflicts: 'any',
  linkedSession: 'any',
  hiddenGroups: [],
  hiddenAccounts: [],
};

export function accountKey({ kind, host, user }: Pick<ForgeAccount, 'kind' | 'host' | 'user'>): string {
  return `${kind}:${host}:${user}`;
}

export interface ForgeItemRef {
  account: ForgeAccount;
  repository: string;
  number: number;
}

export interface MyIssue extends ForgeLink {
  account: ForgeAccount;
  repository: string;
  title: string;
  author: string;
  createdAt: number;
  updatedAt: number;
  labels: string[];
  milestone?: string;
}

export interface MyIssues {
  accounts: ForgeAccount[];
  issues: MyIssue[];
  failures: ForgeAccountFailure[];
}

export const NO_MILESTONE = '';

export interface MyIssuesView {
  sort: ForgeListSort;
  linkedSession: Either;
  labels: string[];
  milestones: string[];
  hiddenGroups: string[];
  hiddenAccounts: string[];
}

export const DEFAULT_MY_ISSUES_VIEW: MyIssuesView = {
  sort: 'updated',
  linkedSession: 'any',
  labels: [],
  milestones: [],
  hiddenGroups: [],
  hiddenAccounts: [],
};

export interface IssueDetails extends ForgeLink {
  title: string;
  state: 'open' | 'closed';
  labels: string[];
  author: string;
  at?: number;
  body: string;
  commentCount: number;
}

export interface Branches {
  defaultBase?: ExistingBranch;
  bases: ExistingBranch[];
  existing: ExistingBranch[];
  worktrees: ExistingWorktree[];
  checkoutBranch?: string;
  fetchError?: string;
}

export interface ExistingWorktree {
  path: string;
  branch?: string;
}

export interface ExistingBranch {
  name: string;
  remote: boolean;
}

export type ExistingWorkingCopy = { branch: ExistingBranch } | { worktree: string };

export interface WorkingCopy {
  kind: WorkingCopyKind;
  path: string;
}

export interface UnsavedWork {
  uncommitted: boolean;
  unpushedCommits: number;
  detached: boolean;
}

export interface CloseSessionParams {
  id: number;
  discard?: boolean;
  commitWork?: boolean;
  stopServers?: boolean;
}

export type Server =
  | { kind: 'container'; key: string; id: string; name: string; service?: string; image: string; ports: number[]; startedAt?: number }
  | { kind: 'local'; key: string; name: string; pid: number; command: string; ports: number[]; startedAt?: number };

export type EndedBranch = { state: 'gone' } | { state: 'checked-out' } | { state: 'kept'; unpushedCommits: number };
export type ArchiveResult = { archived: true } | { archived: false; unsavedWork: UnsavedWork; heldBack?: UnsavedSession[] };

export type ArchiveStep = 'unsaved-work' | 'nested-sessions' | 'stop-agent' | 'commit-work' | 'remove-worktree' | 'delete-branch';

export const ARCHIVE_STEPS: Record<ArchiveStep, { doing: string; failed: string }> = {
  'unsaved-work': { doing: 'Checking for unsaved work', failed: "Couldn't check for unsaved work" },
  'nested-sessions': { doing: 'Archiving its Nested sessions', failed: "Couldn't archive its Nested sessions" },
  'stop-agent': { doing: 'Stopping the agent', failed: "Couldn't stop the agent" },
  'commit-work': { doing: 'Committing the work', failed: "Couldn't commit the work" },
  'remove-worktree': { doing: 'Removing the worktree', failed: "Couldn't remove the worktree" },
  'delete-branch': { doing: 'Deleting the merged branch', failed: "Couldn't delete the merged branch" },
};

/**
 * How far archiving a Session has got, while it runs and after it fails; never
 * stored. `done` of its `steps` have ended, so `steps[done]` runs, or failed
 * with `error` ("Couldn't remove the worktree: …"); all of them done, the
 * Session is archived and its card leaves.
 */
export interface ArchiveProgress {
  steps: ArchiveStep[];
  done: number;
  error?: string;
  before: Pick<Session, 'status' | 'waitingReason' | 'snoozedUntil' | 'pinned' | 'updatedAt'>;
  startedAt: number;
}

export interface LeftoverWorktree {
  projectId: number;
  path: string;
  branch?: string;
  unsavedWork?: UnsavedWork;
}

export type RemoveLeftoverResult = { removed: true } | { removed: false; unsavedWork: UnsavedWork };

export type ReopenResult = { reopened: true } | { reopened: false; branchGone: string };

export type SendResult = { sent: true } | { sent: false; branchGone: string };

export type DeleteResult = { deleted: true } | { deleted: false; unsavedWork: UnsavedWork; heldBack?: UnsavedSession[] };

export interface ConversationMatch {
  id: number;
  itemId: number;
  words: string[];
  excerpt: string;
}

export interface Session {
  id: number;
  projectId: number;
  title: string;
  workingCopy: WorkingCopy;
  agent: string;
  agentSessionId?: string;
  branch?: string;
  issue?: ForgeLink;
  mergeRequest?: ForgeLink;
  mergeRequestState?: MergeRequestState;
  babysit?: BabysitStatus;
  babysitOff?: boolean;
  autoPrompt?: boolean;
  autoMerge?: boolean;
  fullAccess?: boolean;
  parentId?: number;
  treeId?: number;
  scheduleId?: number;
  status: SessionStatus;
  setup?: SessionSetup;
  worktreeMissing?: boolean;
  archiving?: ArchiveProgress;
  diffStat?: DiffStat;
  queue?: QueuedMessage[];
  canSteer?: boolean;
  canStopSubagents?: true;
  runningSubagents?: number;
  backgroundCommands?: number;
  backgroundOnly?: true;
  runningUserCommands?: number;
  model?: string;
  effort?: string;
  primaryAgent?: string;
  primaryAgentFixed?: true;
  agentConfig?: AgentConfig;
  context?: ContextUsage;
  usage?: SessionUsage;
  waitingReason?: WaitingReason;
  asks?: string;
  error?: string;
  unread: boolean;
  pinned?: true;
  snoozedUntil?: number;
  continuesAt?: number;
  createdAt: number;
  updatedAt: number;
}

export function canRunUserCommands({ status, setup, worktreeMissing }: Pick<Session, 'status' | 'setup' | 'worktreeMissing'>): boolean {
  return status !== 'archived' && !worktreeMissing && !setup?.steps.some((step) => (step.kind === 'worktree' || step.kind === 'script') && (step.state === 'waiting' || step.state === 'running')) && !(setup && setupFailed(setup));
}

export function withUserCommandsRunning(session: Session): Session {
  const { waitingReason, ...rest } = session;
  const settled = session.status === 'waiting' && (waitingReason === 'finished' || waitingReason === 'stopped');
  return session.runningUserCommands && settled ? { ...rest, status: 'working', backgroundOnly: true } : session;
}

export function stopsBackgroundCommands({ status, backgroundOnly, backgroundCommands, runningSubagents }: Session): boolean {
  return status === 'working' && backgroundOnly === true && (backgroundCommands ?? 0) > 0 && !runningSubagents;
}

export interface HelperModelSettings {
  on: boolean;
  agent?: string;
  model?: string;
  effort?: string;
}

export function helperModelOn({ on, agent }: HelperModelSettings, agentOn: (name: string) => boolean): boolean {
  return on && !!agent && agentOn(agent);
}

export type SmartNamesSettings = HelperModelSettings;

export const DEFAULT_SMART_NAMES: SmartNamesSettings = { on: false };

export const NOTIFICATION_KINDS = ['finished', 'question', 'approval', 'feedback', 'stuck'] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export function isNotificationKind(value: unknown): value is NotificationKind {
  return typeof value === 'string' && (NOTIFICATION_KINDS as readonly string[]).includes(value);
}

export type NotificationSettings = Record<NotificationKind, boolean>;

export const DEFAULT_NOTIFICATIONS: NotificationSettings = { finished: false, question: false, approval: false, feedback: false, stuck: false };

export function notificationKindOf(reason: WaitingReason): NotificationKind | undefined {
  switch (reason) {
    case 'finished':
    case 'error':
      return 'finished';
    case 'question':
    case 'approval':
    case 'feedback':
    case 'stuck':
      return reason;
    case 'unsaved-work':
      return 'feedback';
    case 'stopped':
    case 'interrupted':
      return undefined;
  }
}

export interface SessionUsage {
  tokens: number;
  reportedCost: number;
  /** Some of its usage has no known cost, which reportedCost leaves out. */
  costUnknown?: true;
  workingMs: number;
  workingSince?: number;
}

export interface QueuedMessage {
  id: number;
  text: string;
  attachments?: Attachment[];
  userCommands?: number[];
  byParent?: true;
}

export function hasNothingToSend({ text, attachments, userCommands }: Pick<QueuedMessage, 'text' | 'attachments' | 'userCommands'>): boolean {
  return !text.trim() && !attachments?.length && !userCommands?.length;
}

export type NewAttachment = {
  name: string;
  mimeType?: string;
} & ({ path: string } | { data: Uint8Array });

export interface DiffComment {
  path: string;
  start: number;
  end: number;
  lines: string[];
  note: string;
}

export interface ConversationComment {
  quote: string;
  note: string;
}

export interface ElementComment {
  element: PickedElement;
}

export type MessageComment = DiffComment | ConversationComment | ElementComment;

export function isElementComment(comment: MessageComment): comment is ElementComment {
  return 'element' in comment;
}

export function isConversationComment(comment: MessageComment): comment is ConversationComment {
  return 'quote' in comment;
}

export function diffCommentRange({ path, start, end }: Pick<DiffComment, 'path' | 'start' | 'end'>): string {
  return start === end ? `${path}:${start}` : `${path}:${start}-${end}`;
}

export interface Attachment {
  name: string;
  mimeType: string;
  size: number;
  hash: string;
}

export interface AgentAttachment extends Attachment {
  /** The path the agent named it by; none for one sent as data. */
  path?: string;
  caption?: string;
  inline?: true;
  kept?: true;
}

export function attachmentFileName(name: string): string {
  const last = name.split(/[\\/]/).at(-1) ?? '';
  // eslint-disable-next-line no-control-regex
  return last.replace(/[\u0000-\u001f<>:"|?*]/g, '_').replace(/^\.+/, '').trim().slice(0, 200);
}

export function attachmentReference(name: string): string {
  return `[${name}]`;
}

export function isImage(mimeType: string): boolean {
  return mimeType.startsWith('image/');
}

const TEXT_MEDIA_TYPE = /^text\/|^application\/(?:json|yaml|x-yaml|xml|sql|toml|javascript|x-javascript|typescript|x-sh|x-shellscript|x-php|graphql)$|\+(?:json|xml|yaml)$/;
const TEXT_EXTENSION =
  /\.(?:txt|log|md|mdx|csv|tsv|json|jsonc|jsonl|ya?ml|toml|ini|cfg|conf|env|properties|xml|html?|css|s[ac]ss|less|[cm]?[jt]sx?|vue|svelte|py|rb|go|rs|java|kts?|swift|c|h|cc|cpp|hpp|cs|php|lua|pl|r|scala|dart|ex|exs|erl|hs|clj|sql|graphql|proto|sh|bash|zsh|fish|ps1|bat|tf|gradle|lock|diff|patch|rst|adoc|tex|nix|zig)$/i;
const TEXT_NAME = /^\.?(?:dockerfile|makefile|justfile|gemfile|rakefile|procfile|jenkinsfile|license|readme|changelog|gitignore|gitattributes|gitconfig|dockerignore|editorconfig|npmrc|prettierrc|eslintrc|env)$/i;

export type PreviewKind = 'image' | 'text';

export function previewKind({ name, mimeType, size }: Pick<Attachment, 'name' | 'mimeType' | 'size'>): PreviewKind | undefined {
  if (isImage(mimeType)) return size <= MAX_PREVIEW_BYTES ? 'image' : undefined;
  if (TEXT_MEDIA_TYPE.test(mimeType) || TEXT_EXTENSION.test(name) || TEXT_NAME.test(name)) return size <= MAX_TEXT_PREVIEW_BYTES ? 'text' : undefined;
  return undefined;
}

export const MAX_LISTED_FILES = 20_000;

export const MAX_ATTACHMENTS = 10;
export const MAX_ATTACHMENT_BYTES = 1024 * 1024 * 1024;
export const MAX_PASTED_ATTACHMENT_BYTES = 32 * 1024 * 1024;
export const MAX_MESSAGE_ATTACHMENT_BYTES = 2 * 1024 * 1024 * 1024;
export const MAX_PREVIEW_BYTES = 10 * 1024 * 1024;
export const MAX_TEXT_PREVIEW_BYTES = 1024 * 1024;
export const MAX_INLINE_IMAGE_BYTES = 3.75 * 1024 * 1024;

export function bytesLabel(bytes: number): string {
  return bytes >= 1024 * 1024 * 1024 ? `${bytes / (1024 * 1024 * 1024)} GB` : `${bytes / (1024 * 1024)} MB`;
}

export interface DiffStat {
  files: number;
  added: number;
  removed: number;
}

export type DiffFileStatus = 'committed' | 'modified' | 'untracked';

export type DiffFileChange = 'deleted' | 'renamed';

export type DiffScope = 'all' | 'committed' | 'uncommitted';

export const DIFF_SCOPES: readonly DiffScope[] = ['all', 'committed', 'uncommitted'];

export type DiffCounts = Partial<Record<DiffScope, number>>;

export interface DiffFile {
  path: string;
  oldPath?: string;
  status: DiffFileStatus;
  change?: DiffFileChange;
  added: number;
  removed: number;
  binary: boolean;
  uncounted?: boolean;
}

export type DiffSummary =
  | { available: false; reason: string }
  | { available: true; readOnly: boolean; base: string; baseSource?: DiffBaseSource; files: DiffFile[]; counts?: DiffCounts };

export type DiffBaseSource = 'recorded' | 'created-from' | 'project' | 'default' | 'local';

export interface FileDiff {
  text: string;
  truncated: boolean;
}

export interface Settings extends Appearance, DateSettings {
  worktreeRoot: string;
  projectsRoot: string;
  editorCommand: string;
  terminalCommand: string;
  diffCollapsedPatterns: string[];
  approvals: ApprovalPolicy;
  stuckAfterMinutes: number;
  autoPromptDefault: boolean;
  autoArchive: AutoArchiveSettings;
  deleteMergedBranches: boolean;
  approvalModeDefault: ApprovalMode;
  defaultAgent?: string;
  agentsOff: string[];
  agentPaths: Record<string, Record<string, string>>;
  layout: LayoutSettings;
  inbox: InboxSettings;
  groupByProject: boolean;
  showEssentials: boolean;
  lastSession?: number;
  lastMachines: Record<string, MachineNumber>;
  diffView: DiffViewSettings;
  smartNames: SmartNamesSettings;
  notifications: NotificationSettings;
  keybindings: KeybindingSettings;
  modelPrices: Record<string, ModelPrice>;
  usageChipLimit: UsageChipLimit;
  dashboardRange: UsageRange;
  myMergeRequests: MyMergeRequestsView;
  myIssues: MyIssuesView;
  nestedSessions: boolean;
  browser: boolean;
  browserSites: string[];
  delegationInstructions: string;
  preReleases: boolean;
}

export interface AutoArchiveSettings {
  on: boolean;
  days: number;
}

export const DEFAULT_AUTO_ARCHIVE: AutoArchiveSettings = { on: false, days: 7 };

export interface DiffViewSettings {
  fileList: boolean;
  wrap: boolean;
  sideBySide: boolean;
}

export const DEFAULT_DIFF_VIEW: DiffViewSettings = { fileList: true, wrap: false, sideBySide: false };

export type ApprovalCategory = 'ownPush' | 'ownMergeRequest' | 'mcp' | 'writeElsewhere' | 'otherPush' | 'forge' | 'system';

export type ApprovalSetting = 'allow' | 'ask';

export type ApprovalMode = 'supervised' | 'full';

export const APPROVAL_MODES: Record<ApprovalMode, { label: string; description: string }> = {
  supervised: { label: 'Supervised', description: 'Asks you before what the approval settings say Ask.' },
  full: { label: 'Full access', description: 'Approves everything the agent asks, a push to the default branch included.' },
};

export function isApprovalMode(value: unknown): value is ApprovalMode {
  return typeof value === 'string' && Object.hasOwn(APPROVAL_MODES, value);
}

export type ApprovalPolicy = Record<ApprovalCategory, ApprovalSetting>;

export const APPROVAL_CATEGORIES: Record<ApprovalCategory, { label: string; scope: string; description: string; default: ApprovalSetting }> = {
  ownPush: { label: "Push the Session's own branch", scope: "pushes to the Session's own branch", description: 'A plain push of the branch the working copy has checked out.', default: 'allow' },
  ownMergeRequest: { label: "Open or update the Session's own Merge request", scope: "the Session's own Merge request", description: 'gh pr create or edit, glab mr create or update.', default: 'allow' },
  mcp: { label: 'MCP and extension tools', scope: 'MCP and extension tools', description: "Tools from your MCP servers and your agent's plugins.", default: 'allow' },
  writeElsewhere: { label: 'Files outside the working copy', scope: 'files outside the working copy', description: 'Writing or deleting files outside the working copy and the temp directory.', default: 'ask' },
  otherPush: {
    label: 'Force push, push another branch',
    scope: 'force pushes and pushes to other branches, the default branch aside',
    description: "Force pushes, pushes to other branches and deleting remote branches or tags. A push to the Project's default branch always asks.",
    default: 'ask',
  },
  forge: { label: 'Other Forge changes', scope: 'other Forge changes', description: 'gh and glab actions that change the Forge: merging or closing, comments, issues, releases.', default: 'ask' },
  system: { label: 'sudo and global installs', scope: 'sudo and global installs', description: 'sudo, and installing packages or tools for the whole machine.', default: 'ask' },
};

export const DEFAULT_APPROVALS = Object.fromEntries(Object.entries(APPROVAL_CATEGORIES).map(([category, { default: setting }]) => [category, setting])) as ApprovalPolicy;

export function isApprovalCategory(value: unknown): value is ApprovalCategory {
  return typeof value === 'string' && Object.hasOwn(APPROVAL_CATEGORIES, value);
}

export const DEFAULT_DIFF_COLLAPSED_PATTERNS = [
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'Cargo.lock',
  'go.sum',
  'poetry.lock',
  'composer.lock',
  'Gemfile.lock',
  '*.lock',
];

export const MAX_AUTO_PROMPTS = 3;

export type ToolStatus = 'running' | 'completed' | 'failed';

export type SubagentStatus = 'running' | 'completed' | 'failed' | 'interrupted';

export interface Subagent {
  id: string;
  parentId?: string;
  depth: number;
  toolCallId?: string;
  agent?: string;
  description: string;
  prompt?: string;
  model?: string;
  tokens?: number;
  status: SubagentStatus;
  error?: string;
  startedAt: number;
  endedAt?: number;
}

export type ToolDiff = FileChange | { path: string; tooLarge: true };

export interface FileChange {
  path: string;
  oldText?: string;
  newText: string;
}

export interface QuestionOption {
  value: string;
  label: string;
  description?: string;
}

interface FieldBase {
  key: string;
  title?: string;
  description?: string;
  required: boolean;
}

export type QuestionField =
  | (FieldBase & { type: 'text'; default?: string; minLength?: number; maxLength?: number; pattern?: string; format?: 'email' | 'uri' | 'date' | 'date-time' })
  | (FieldBase & { type: 'select'; options: QuestionOption[]; default?: string })
  | (FieldBase & { type: 'multiselect'; options: QuestionOption[]; default?: string[]; minItems?: number; maxItems?: number })
  | (FieldBase & { type: 'number'; integer: boolean; default?: number; minimum?: number; maximum?: number })
  | (FieldBase & { type: 'boolean'; default?: boolean });

export type AnswerValue = string | number | boolean | string[];

export type Answer = Record<string, AnswerValue>;

export type QuestionState = 'asked' | 'answered' | 'dismissed' | 'expired';

export type TrustState = 'asked' | 'trusted' | 'untrusted' | 'expired';

export type ApprovalState = 'asked' | 'approved' | 'approved-session' | 'approved-always' | 'denied' | 'expired';

export type ApprovalDecision = 'once' | 'session' | 'always' | 'deny';

export function toolLine(call: Pick<ToolItem, 'name' | 'toolKind' | 'command' | 'subject' | 'title'>): { tool: string; what?: string } {
  const tool = call.name ?? call.toolKind ?? 'tool';
  const what = call.command ?? call.subject ?? (call.title === tool ? undefined : call.title);
  return what === undefined ? { tool } : { tool, what };
}

export type CompactionStatus = 'running' | 'completed' | 'failed' | 'cancelled';

export type PlanStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled';

export interface PlanEntry {
  content: string;
  status: PlanStatus;
}

export interface AskingSubagent {
  id: string;
  description: string;
}

export type NestedSessionEvent =
  | { kind: 'finished' | 'failed' | 'question' | 'approval' | 'babysit' | 'message'; detail?: string }
  | { kind: EndedMergeRequestState; number: number; archive?: 'done' | 'unsaved-work' }
  | { kind: 'archived'; by: 'user' | 'loom' };

export type NestedSessionNotificationKind = NestedSessionEvent['kind'];

export type NestedSessionNotification = { sessionId: number; title: string } & NestedSessionEvent;

export const REPORT_ATTENTIONS = ['none', 'update', 'needs'] as const;
export type ReportAttention = (typeof REPORT_ATTENTIONS)[number];

export interface DelegationReport {
  attention: ReportAttention;
  note: string;
}

export type QuestionItem = { kind: 'question'; id: number; message: string; fields: QuestionField[]; state: QuestionState; answer?: Answer; subagent?: AskingSubagent };

export type ApprovalActionKind = 'site' | 'command' | 'change' | 'delete' | 'move' | 'read' | 'tool';

export type ApprovalItem = {
  kind: 'approval';
  id: number;
  toolCallId?: string;
  title: string;
  tool: string;
  actionKind?: ApprovalActionKind;
  detail: string;
  folder?: string;
  category?: ApprovalCategory;
  defaultBranch?: string;
  always?: true;
  state: ApprovalState;
  message?: string;
  subagent?: AskingSubagent;
};

export type Ask = QuestionItem | ApprovalItem;

export type ErrorSource = 'run' | 'start' | 'agent' | 'environment' | 'worktree-script' | 'archive' | 'auto-merge';

export type SessionAskItem = { kind: 'session-ask'; id: number; sessionId: number; title: string; ask: Ask };

export interface ForkPoint {
  sessionId: number;
  itemId: number;
}

export type UserCommandOutcome = { kind: 'exited'; exitCode: number } | { kind: 'failed'; error: string } | { kind: 'stopped' } | { kind: 'timed-out' } | { kind: 'quit' };

export type UserCommandDelivery = 'held' | 'excluded' | 'sent';

export interface UserCommandItem {
  kind: 'user-command';
  id: number;
  command: string;
  output: string;
  ended?: { outcome: UserCommandOutcome; delivery: UserCommandDelivery };
}

export const USER_COMMAND_TIMEOUT_MINUTES = 10;

export function userCommandOutcomeText(outcome: UserCommandOutcome): string {
  switch (outcome.kind) {
    case 'exited':
      return `exit code ${outcome.exitCode}`;
    case 'failed':
      return `failed: ${outcome.error}`;
    case 'stopped':
      return 'stopped before it finished';
    case 'timed-out':
      return `stopped after ${USER_COMMAND_TIMEOUT_MINUTES} minutes`;
    case 'quit':
      return 'cut short: Loom quit';
  }
}

export type TranscriptItem =
  | { kind: 'user'; id: number; text: string; attachments?: Attachment[]; userCommands?: number[]; byParent?: true; at?: number; notifications?: NestedSessionNotification[]; report?: DelegationReport }
  | { kind: 'agent'; id: number; text: string; streaming: boolean; messageId?: string; model?: string; primaryAgent?: string; at?: number; endedRun?: { at: number; lastItem: number }; attachments?: AgentAttachment[] }
  | { kind: 'plan'; id: number; entries: PlanEntry[] }
  | { kind: 'compaction'; id: number; compactionId: string; status: CompactionStatus; manual?: true; before?: number; after?: number; summary?: string; error?: string }
  | { kind: 'thinking'; id: number; text: string; streaming: boolean; model?: string; primaryAgent?: string; at?: number }
  | {
      kind: 'tool';
      id: number;
      toolCallId: string;
      title: string;
      toolKind?: string;
      name?: string;
      command?: string;
      subject?: string;
      status: ToolStatus;
      input?: string;
      output?: string;
      diffs?: ToolDiff[];
      truncated?: boolean;
      subagentId?: string;
      images?: Attachment[];
    }
  | QuestionItem
  | { kind: 'trust'; id: number; message: string; state: TrustState }
  | ApprovalItem
  | SessionAskItem
  | { kind: 'error'; id: number; message: string; source?: ErrorSource; betweenRuns?: true; limitResetsAt?: number }
  | { kind: 'interruption'; id: number; by: 'stop' | 'send-now' | 'quit' }
  | UserCommandItem
  | { kind: 'model'; id: number; model?: string; effort?: string; primaryAgent?: string }
  | { kind: 'forked'; id: number; sessionId: number; title: string; length: number; handedOver?: true }
  | { kind: 'html'; id: number; title: string; key: string; source?: string; page?: string; error?: string }
  | { kind: 'merge-request'; id: number; number: number; url: string }
  | { kind: 'merge-request-refused'; id: number; mergeRequest: string; reason: string }
  | { kind: 'issue-refused'; id: number; issue: string; reason: string }
  | { kind: 'feedback'; id: number; number: number; url: string; items: FeedbackItem[]; ci?: BabysitCi; state: 'new' | 'sent'; paused?: boolean }
  | ({ kind: 'feedback-info'; id: number } & FeedbackInfo)
  | { kind: 'auto-archived'; id: number; days: number }
  | { kind: 'model-gone'; id: number; model: string; used?: string }
  | { kind: 'notifications-paused'; id: number; turns: number }
  | { kind: 'merge-request-ended'; id: number; number: number; url: string; state: EndedMergeRequestState; archived: boolean; unsavedWork?: UnsavedWork; archivedByUser?: boolean; branch?: string; mergedHead?: string; branchDeleted?: string };

export type MergeRequestEnded = Extract<TranscriptItem, { kind: 'merge-request-ended' }>;

export type ToolItem = Extract<TranscriptItem, { kind: 'tool' }>;

export function subagentOfCall(item: ToolItem, subagents: readonly Subagent[]): Subagent | undefined {
  return subagents.find((s) => s.id === item.subagentId) ?? subagents.find((s) => s.toolCallId === item.toolCallId && s.depth >= 1);
}

export function startsSubagent(item: ToolItem, subagents: readonly Subagent[]): boolean {
  return subagentOfCall(item, subagents) !== undefined;
}

export function branchToOffer(card: MergeRequestEnded, session: Pick<Session, 'mergeRequest'>): string | undefined {
  return card.state === 'merged' && !card.branchDeleted && session.mergeRequest?.url === card.url ? card.branch : undefined;
}

export function keepsWhenSaid<I extends { kind: TranscriptItem['kind'] }>(item: I): item is I & { kind: 'user' | 'agent' | 'thinking' } {
  return item.kind === 'user' || item.kind === 'agent' || item.kind === 'thinking';
}

export const USAGE_RANGES = [7, 30, 90] as const;
export type UsageRange = (typeof USAGE_RANGES)[number];
export const isUsageRange = (value: unknown): value is UsageRange => USAGE_RANGES.includes(value as UsageRange);

export interface TokenCounts {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
}

export function totalTokens(tokens: TokenCounts): number {
  return tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite + tokens.reasoning;
}

export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export const MODEL_PRICE_KINDS = ['input', 'output', 'cacheRead', 'cacheWrite'] as const satisfies ReadonlyArray<keyof ModelPrice>;

export function modelKey(model: string): string {
  return model.slice(model.lastIndexOf('/') + 1).replace(/-\d{8}$/, '');
}

export interface UsageCost {
  reported: number;
  estimated: number;
  apiEquivalent: number;
  unknownTokens: number;
}

export interface PricedModel {
  model: string;
  name?: string;
  builtIn?: ModelPrice;
  own?: ModelPrice;
}

export type SessionOutcome = 'merged' | 'closed' | 'archived' | 'open';

export interface TopSession {
  sessionId: number;
  title: string;
  projectId: number;
  project: string;
  projectRemoved?: true;
  issue?: ForgeLink;
  mergeRequest?: ForgeLink;
  model: string;
  modelName?: string;
  tokens: number;
  cost: UsageCost;
  workingMs: number;
  outcome: SessionOutcome;
}

export interface UsageDashboard {
  days: UsageRange;
  perDay: Array<{ day: string; tokens: number; byPlace: Record<string, number> }>;
  tokens: number;
  cost: UsageCost;
  plans: string[];
  sessionsStarted: number;
  outsideConversationsStarted: number;
  mergeRequestsMerged: number;
  medianRunMs?: number;
  medianWaitMs?: number;
  perPlace: UsagePlace[];
  perModel: Array<{ model: string; name?: string; tokens: number; cost: UsageCost }>;
  mix: TokenCounts;
  cacheHitRate?: number;
  outcomes: Record<SessionOutcome, number> & { stuck: number };
  topSessions: TopSession[];
}

export interface UsagePlace {
  key: string;
  projectId?: number;
  label: string;
  folder?: string;
  color?: ProjectColor;
  tokens: number;
  removed?: true;
}

export interface UsageStatus {
  counting: boolean;
  revision: number;
}

export const TOP_SESSIONS = 10;

export type UpdateStatus = { state: 'off' } | { state: 'none' } | { state: 'ready'; version: string };

export interface About {
  version: string;
  updated: boolean;
}

export type FeedbackKind = 'bug' | 'idea';

export interface Feedback {
  kind: FeedbackKind;
  message: string;
  email?: string;
}

export type DatabaseStatus =
  | { state: 'ok' }
  | {
      state: 'damaged';
      path: string;
      problem: string;
      snapshots: string[];
    };

export interface TerminalInfo {
  id: number;
  sessionId: number;
  title: string;
}

export interface TerminalSize {
  cols: number;
  rows: number;
}

export interface TerminalOutput {
  data: Uint8Array;
  replay?: boolean;
}

export interface Commands {
  'environments.list': { params: void; result: EnvironmentStatus[] };
  'environments.detect': { params: void; result: void };
  'environments.start': { params: { id: string }; result: void };
  'environments.reload': { params: { id: string }; result: void };
  'links.open': { params: { url: string }; result: void };
  'dialogs.chooseFolder': { params: { environmentId?: string } | void; result: string | null };
  'projects.list': { params: void; result: Project[] };
  'projects.link': { params: { path: string; environmentId?: string; restore?: number }; result: Project };
  'projects.restorable': { params: { path: string; environmentId?: string }; result: RestorableProject | null };
  'projects.cloneSource': { params: { id: number }; result: { url: string } };
  'projects.ignoredFiles': { params: { id: number; folder?: string }; result: IgnoredFiles };
  'projects.readIgnoredFile': { params: { id: number; path: string; offset: number }; result: IgnoredFileChunk };
  'projects.cloneFolder': { params: { environmentId: string; url: string; path?: string }; result: CloneFolder };
  'projects.clone': { params: { id: string; environmentId: string; url: string; path: string; project: ClonedProject; awaitsFiles: boolean }; result: void };
  'projects.writeClonedFile': { params: { id: string; path: string; offset: number; data: Uint8Array; executable?: boolean }; result: { written: boolean } };
  'projects.finishClone': { params: { id: string }; result: void };
  'projects.cancelClone': { params: { id: string }; result: void };
  'projects.remove': { params: { id: number; discard?: boolean }; result: RemoveProjectResult };
  'projects.setBranchPrefix': { params: { id: number; branchPrefix: string }; result: Project };
  'projects.edit': { params: ProjectEdit; result: Project };
  'projects.chooseAvatarImage': { params: { id: number }; result: Project | null };
  'projects.avatarImage': { params: { id: number }; result: AvatarImage | null };
  'projects.issues': { params: { id: number; search?: string }; result: Issue[] };
  'projects.branches': { params: { id: number }; result: Branches };
  'forge.myMergeRequests': { params: void; result: MyMergeRequests };
  'forge.mergeRequest': { params: ForgeItemRef; result: MergeRequestDetails };
  'forge.mergeRequestTimeline': { params: ForgeItemRef; result: Timeline };
  'forge.mergeRequestDiff': { params: ForgeItemRef; result: MergeRequestDiff };
  'forge.myIssues': { params: void; result: MyIssues };
  'forge.issue': { params: ForgeItemRef; result: IssueDetails };
  'forge.issueTimeline': { params: ForgeItemRef; result: Timeline };
  'projects.check': { params: void; result: void };
  'projects.initGit': { params: { id: number }; result: Project };
  'projects.models': { params: { id: number; agent?: string }; result: ModelChoice[] };
  'projects.primaryAgents': { params: { id: number; agent?: string }; result: PrimaryAgent[] };
  'projects.commands': { params: { id: number; agent?: string; fresh?: boolean }; result: AgentCommand[] };
  'projects.subagentTypes': { params: { id: number; agent?: string; fresh?: boolean }; result: SubagentType[] };
  'projects.files': { params: { id: number; ref?: string }; result: string[] };
  'sessions.check': { params: void; result: void };
  'settings.set': { params: SettingsChange; result: Settings };
  'settings.setAgentOn': { params: { agent: string; on: boolean }; result: Settings };
  'settings.setAgentPath': { params: { agent: string; environmentId: string; path: string }; result: Settings };
  'settings.setKeybinding': { params: { name: ShortcutName; shortcut: Shortcut | null | 'default' }; result: Settings };
  'settings.setBrowserSite': { params: { site: string; allowed: boolean }; result: Settings };
  'settings.setSingleKeyShortcuts': { params: { on: boolean }; result: Settings };
  'settings.resetKeybindings': { params: void; result: Settings };
  'settings.systemLocale': { params: void; result: string };
  'settings.setPanelSize': { params: { kind: PanelKind; dimension: PanelDimension; size: number }; result: Settings };
  'settings.setPanelPlace': { params: { kind: PanelKind; area: PanelArea; stack?: PanelStack }; result: Settings };
  'browser.open': { params: { id: number; address: string }; result: void };
  'browser.reload': { params: { id: number }; result: void };
  'browser.control': { params: { id: number; control: Control }; result: void };
  'browser.pointAt': { params: { id: number; at: Point }; result: PointedElement | null };
  'browser.pick': { params: { id: number; at: Point }; result: PickedElement | null };
  'browser.answer': { params: { id: number; alert: number; answer: AlertAnswer }; result: void };
  'browser.resize': { params: { id: number; size?: PageSize }; result: void };
  'browser.scroll': { params: { id: number; at: Point; by: Point }; result: void };
  'browser.place': { params: { id: number; rect?: Rect; visible: boolean; over?: Rect }; result: void };
  'browser.still': { params: { id: number }; result: Uint8Array | null };
  'browser.clearData': { params: void; result: void };
  'window.showing': { params: { sessionId: number | null }; result: void };
  'sessions.list': { params: void; result: Session[] };
  'sessions.searchConversations': { params: { words: string[]; machine?: MachineNumber }; result: ConversationMatch[] };
  'sessions.create': {
    params: {
      projectId: number;
      workingCopy: WorkingCopyKind;
      branch?: string;
      base?: ExistingBranch;
      existing?: ExistingWorkingCopy;
      copyOf?: string;
      fork?: ForkPoint;
      issue?: Issue;
      prompt: string;
      attachments?: NewAttachment[];
      approvalMode?: ApprovalMode;
      agent?: string;
    } & AgentPick;
    result: Session;
  };
  'sessions.start': { params: Commands['sessions.create']['params']; result: Session };
  'sessions.discardSetup': { params: { id: number }; result: void };
  'sessions.send': { params: { id: number; prompt: string; attachments?: NewAttachment[]; comments?: MessageComment[]; startFresh?: boolean }; result: SendResult };
  'sessions.page': { params: { id: number; itemId: number; key: string }; result: string };
  'sessions.pageSource': { params: { id: number; itemId: number }; result: string };
  'attachments.upload': { params: { path?: string; offset: number; data: Uint8Array }; result: { path: string } };
  'sessions.attachment': { params: { id: number } & Pick<Attachment, 'name' | 'hash'>; result: Uint8Array };
  'sessions.attachmentPath': { params: { id: number } & Pick<Attachment, 'name' | 'hash'>; result: string };
  'sessions.agentImage': { params: { id: number; itemId: number; index: number }; result: Uint8Array };
  'sessions.subagentTypes': { params: { id: number; fresh?: boolean }; result: SubagentType[] };
  'sessions.files': { params: { id: number }; result: string[] };
  'sessions.skill': { params: { id: number; toolCallId: string }; result: SkillText };
  'sessions.stop': { params: { id: number }; result: void };
  'sessions.runUserCommand': { params: { id: number; command: string }; result: void };
  'sessions.stopUserCommand': { params: { id: number; itemId: number }; result: void };
  'sessions.holdUserCommand': { params: { id: number; itemId: number; held: boolean }; result: void };
  'sessions.sendUserCommands': { params: { id: number }; result: void };
  'sessions.stopSubagent': { params: { id: number; subagentId: string }; result: void };
  'sessions.removeQueued': { params: { id: number; queuedId: number }; result: void };
  'sessions.editQueued': { params: { id: number; queuedId: number; text: string }; result: void };
  'sessions.sendNow': { params: { id: number; queuedId: number }; result: void };
  'sessions.setModel': { params: { id: number } & AgentPick; result: void };
  'sessions.steer': { params: { id: number; queuedId: number }; result: void };
  'sessions.archive': { params: CloseSessionParams; result: ArchiveResult };
  'sessions.unarchive': { params: { id: number; startFresh?: boolean }; result: ReopenResult };
  'sessions.delete': { params: CloseSessionParams; result: DeleteResult };
  'sessions.unsavedWork': { params: { id: number }; result: UnsavedWork | null };
  'sessions.stopServers': { params: { id: number; keys: string[] }; result: void };
  'sessions.worktreeServers': { params: { id: number }; result: Server[] };
  'sessions.requestMergeRequest': { params: { id: number }; result: void };
  'sessions.fixMergeRequest': { params: { id: number; problems: MergeRequestProblem[] }; result: void };
  'sessions.linkMergeRequest': { params: { id: number; mergeRequest: string }; result: void };
  'sessions.mergeRequest': { params: { id: number }; result: MergeRequestDetails };
  'sessions.mergeRequestTimeline': { params: { id: number }; result: Timeline };
  'sessions.mergeRequestDiff': { params: { id: number }; result: MergeRequestDiff };
  'sessions.squashAndMerge': { params: { id: number; title: string; head: string }; result: { state?: MergeRequestState } };
  'sessions.sendFeedback': { params: { id: number; itemId: number }; result: void };
  'sessions.endedBranch': { params: { id: number; itemId: number }; result: EndedBranch };
  'sessions.deleteEndedBranch': { params: { id: number; itemId: number }; result: void };
  'sessions.replyToReviewThread': { params: { id: number; thread: string; body: string }; result: void };
  'sessions.resolveReviewThread': { params: { id: number; thread: string }; result: void };
  'sessions.setBabysitting': { params: { id: number; on: boolean }; result: void };
  'sessions.setAutoPrompt': { params: { id: number; on: boolean }; result: void };
  'sessions.setAutoMerge': { params: { id: number; on: boolean }; result: void };
  'sessions.openInEditor': { params: { id: number; file?: string }; result: void };
  'sessions.diff': { params: { id: number; scope?: DiffScope }; result: DiffSummary };
  'sessions.diffFingerprint': { params: { id: number }; result: string };
  'sessions.diffBases': { params: { id: number }; result: string[] };
  'sessions.setDiffBase': { params: { id: number; base: string }; result: void };
  'sessions.diffFile': { params: { id: number; path: string; scope?: DiffScope }; result: FileDiff | null };
  'sessions.openInTerminal': { params: { id: number }; result: void };
  'sessions.retry': { params: { id: number }; result: void };
  'sessions.continue': { params: { id: number }; result: void };
  'sessions.continueAtReset': { params: { id: number; scheduled: boolean }; result: void };
  'sessions.answer': { params: { id: number; itemId: number; answer: Answer | null }; result: void };
  'sessions.trust': { params: { id: number; itemId: number; trusted: boolean }; result: void };
  'sessions.approve': { params: { id: number; itemId: number; decision: ApprovalDecision; message?: string }; result: void };
  'terminals.open': { params: { sessionId: number } & TerminalSize; result: TerminalInfo };
  'terminals.write': { params: { id: number; data: string }; result: void };
  'terminals.resize': { params: { id: number } & TerminalSize; result: void };
  'terminals.ack': { params: { id: number; bytes: number }; result: void };
  'terminals.close': { params: { id: number }; result: void };
  'sessions.rename': { params: { id: number; title: string }; result: void };
  'sessions.linkIssue': { params: { id: number; issue: ForgeLink }; result: void };
  'sessions.unlinkIssue': { params: { id: number }; result: void };
  'sessions.issue': { params: { id: number }; result: IssueDetails };
  'sessions.issueTimeline': { params: { id: number }; result: Timeline };
  'sessions.setPanels': { params: { id: number; panels: SessionPanels }; result: void };
  'sessions.setUnread': { params: { id: number; unread: boolean }; result: boolean };
  'sessions.snooze': { params: { id: number; until: number | null }; result: void };
  'sessions.pin': { params: { id: number; pinned: boolean }; result: void };
  'usage.dashboard': { params: { days: UsageRange }; result: UsageDashboard };
  'usage.read': { params: void; result: void };
  'usage.models': { params: void; result: PricedModel[] };
  'database.restoreLatestSnapshot': { params: void; result: void };
  'update.status': { params: void; result: UpdateStatus };
  'update.restart': { params: void; result: void };
  'about.dismissUpdated': { params: void; result: void };
  'feedback.send': { params: Feedback; result: void };
  'worktrees.findLeftovers': { params: void; result: LeftoverWorktree[] };
  'schedules.create': { params: ScheduleDraft; result: Schedule };
  'schedules.edit': { params: { id: number } & ScheduleDraft; result: Schedule };
  'schedules.setPaused': { params: { id: number; paused: boolean }; result: void };
  'schedules.runNow': { params: { id: number }; result: Session };
  'schedules.delete': { params: { id: number }; result: void };
  'machines.setAccess': { params: { on: boolean }; result: void };
  'machines.setPort': { params: { port: number }; result: void };
  'machines.renameThis': { params: { name: string }; result: string };
  'machines.newCode': { params: void; result: void };
  'machines.link': { params: LinkMachineParams; result: void };
  'machines.rename': { params: { number: MachineNumber; name: string }; result: string };
  'machines.setAddress': { params: { number: MachineNumber; address: string }; result: string };
  'machines.update': { params: { number: MachineNumber; working: number }; result: void };
  'clones.start': { params: CloneElsewhereParams; result: { id: string } };
  'clones.retry': { params: { id: string } & Partial<Pick<CloneElsewhereParams, 'path' | 'files'>>; result: void };
  'clones.dismiss': { params: { id: string }; result: void };
  'machines.remove': { params: { number: MachineNumber }; result: void };
  'worktrees.removeLeftover': { params: { projectId: number; path: string; discard?: boolean }; result: RemoveLeftoverResult };
}

export interface Topics {
  environments: EnvironmentStatus[];
  projects: Project[];
  removedProjects: RemovedProject[];
  settings: Settings;
  sessions: Session[];
  transcript: TranscriptItem[];
  agentRun: AgentRun | null;
  subagents: Subagent[];
  agentCommands: AgentCommand[] | null;
  subagentTranscript: TranscriptItem[];
  panels: SessionPanels;
  reviewThreads: ReviewThread[];
  terminals: TerminalInfo[];
  terminalOutput: TerminalOutput;
  browserPage: BrowserPage | null;
  servers: Server[];
  database: DatabaseStatus;
  openSession: OpenSessionRequest | null;
  update: UpdateStatus;
  about: About;
  usage: UsageStatus;
  subscriptionLimits: SubscriptionLimits[];
  leftoverWorktrees: LeftoverWorktree[];
  schedules: Schedule[];
  cleanupNotice: CleanupNotice | null;
  nestedSessionAction: NestedSessionAction | null;
  agentRecovered: AgentRecovery | null;
  machines: Machines;
  machinesInView: MachineInView[];
  projectClone: ProjectClone;
  clones: CloneElsewhere[];
}

export interface AgentRun {
  workingSince: number;
  lastOutputAt: number;
}

export type CleanupNotice = { kind: 'auto-archived'; sessionIds: number[]; days: number } | { kind: 'branch-deleted'; sessionId: number; branch: string };

export interface NestedSessionAction {
  kind: 'messaged' | 'stopped' | 'archived';
  parentId: number;
  sessionId: number;
}

export interface AgentRecovery {
  sessionId: number;
  agent: string;
}

export interface OpenSessionRequest {
  sessionId: number;
  click: number;
}

export interface TopicParams {
  transcript: { sessionId: number };
  agentRun: { sessionId: number };
  panels: { sessionId: number };
  reviewThreads: { sessionId: number };
  terminals: { sessionId: number };
  terminalOutput: { id: number };
  browserPage: { sessionId: number };
  servers: { sessionId: number };
  projectClone: { id: string };
  subagents: { sessionId: number };
  agentCommands: { sessionId: number };
  subagentTranscript: { sessionId: number; subagentId: string };
}

export const TERMINAL_REPLAY_BYTES = 1 << 20;

export type CommandName = keyof Commands;
export type TopicName = keyof Topics;
export type TopicArgs<T extends TopicName> = T extends keyof TopicParams ? [params: TopicParams[T]] : [];

export type Unsubscribe = () => void;

export interface LoomApi {
  invoke<C extends CommandName>(
    command: C,
    ...params: Commands[C]['params'] extends void ? [] : [Commands[C]['params']]
  ): Promise<Commands[C]['result']>;
  subscribe<T extends TopicName>(topic: T, listener: (value: Topics[T]) => void, ...params: TopicArgs<T>): Unsubscribe;
  pathOf?(file: File): string;
}
