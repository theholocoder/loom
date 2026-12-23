import type { BabysitCheck, BabysitCheckState, FeedbackCheck, FeedbackItem, ForgeStatus, MergeRequestCi, MergeRequestState, ReadCi, ReviewCount, ReviewThread, UnreadableCi, MergeRequestReview, ReviewVerdict } from '../../shared/api';
import type { BridgeCall } from '../environments/exec';
import { isExpected, UserError } from '../../shared/errors';
import { gitHubItemQuery, runJson } from './forge-cli';

const EXCERPT_LENGTH = 400;

export interface KeyedFeedback {
  key: string;
  item: FeedbackItem;
}

export interface UnresolvedFeedback extends KeyedFeedback {
  commentOnly?: boolean;
}

export interface MergeRequestApproval {
  key: string;
  author: string;
  url: string;
}

export interface CiRun extends ReadCi {
  key?: string;
  failing: FailedRun[];
}

export interface FailedRun {
  run: string;
  check: FeedbackCheck;
}

export interface MergeRequestActivity {
  state: MergeRequestState;
  feedback: KeyedFeedback[];
  unresolved: UnresolvedFeedback[];
  approvals: MergeRequestApproval[];
  ci: CiRun | UnreadableCi;
  /** Absent while the Forge hasn't worked it out. */
  conflicts?: boolean;
  /**
   * Whether the Forge won't merge it until it is brought up to date with its
   * target, which it requires only when set to. Absent while the Forge hasn't
   * worked it out, or when it says only that something else blocks the merge.
   */
  behind?: boolean;
  target: string;
  head: string;
  reviews: ReviewCount;
  threads: ReviewThread[];
  merging: Merging;
}

export interface Merging {
  title: string;
  description: string;
  draft: boolean;
  changesRequested: boolean | undefined;
  openThreads: number;
  ciOfHead: boolean;
  allowed: boolean;
  forgeCanMergeLater: boolean;
  forgeMerges: boolean;
}

export async function readMergeRequestActivity(call: BridgeCall, forge: ForgeStatus | undefined, workingCopy: string, number: number, { forMerging = false }: { forMerging?: boolean } = {}): Promise<MergeRequestActivity> {
  if (forge?.state !== 'available' || !forge.kind || !forge.host || !forge.repository) throw new UserError("Babysit needs the Project's Forge, which is off.");
  return forge.kind === 'github' ? readGitHub(call, forge.host, forge.repository, number) : readGitLab(call, forge.repository, workingCopy, number, forMerging);
}

// A CLI installed as a .cmd shim runs through cmd.exe, which stops at a newline
// and splits at an &: no argument here may have either.

const GITHUB_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    autoMergeAllowed
    pullRequest(number: $number) {
      state
      title
      body
      isDraft
      autoMergeRequest { enabledAt }
      isInMergeQueue
      mergeable
      mergeStateStatus
      baseRefName
      reviews(last: 100) { nodes { databaseId state body url author { login } comments(first: 100) { nodes { path line originalLine body url } } } }
      comments(last: 100) { nodes { databaseId body url author { login } } }
      reviewThreads(last: 100) { nodes { id isResolved isOutdated path line originalLine diffSide viewerCanResolve
        comments(first: 50) { nodes { body url createdAt diffHunk author { login } pullRequestReview { state } } } } }
      commits(last: 1) { nodes { commit { oid statusCheckRollup { state contexts(first: 100) { nodes {
        __typename
        ... on CheckRun { databaseId name status conclusion detailsUrl }
        ... on StatusContext { context state targetUrl createdAt }
      } } } } } }
    }
  }
}`.replace(/\s*\n\s*/g, ' ');

export const GITHUB_MERGEABLE = new Set(['CLEAN', 'UNSTABLE', 'HAS_HOOKS']);

/** What GitHub says only of a branch it doesn't need brought up to date: `BLOCKED` and `DRAFT` may be hiding a `BEHIND`. */
const GITHUB_UP_TO_DATE = new Set(['CLEAN', 'UNSTABLE', 'HAS_HOOKS', 'DIRTY']);

export interface GitHubMergeState {
  mergeable: string;
  mergeStateStatus: string;
}

export function gitHubBranch({ mergeable, mergeStateStatus }: GitHubMergeState): { conflicts?: boolean; behind?: boolean } {
  return {
    conflicts: mergeable === 'CONFLICTING' ? true : mergeable === 'MERGEABLE' ? false : undefined,
    behind: mergeStateStatus === 'BEHIND' ? true : GITHUB_UP_TO_DATE.has(mergeStateStatus) ? false : undefined,
  };
}

export interface GitHubAuthored {
  author: { login: string } | null;
}
interface GitHubReview extends GitHubAuthored {
  databaseId: number;
  state: string;
  body: string;
  url: string;
  comments: { nodes: { path: string; line: number | null; originalLine: number | null; body: string; url: string }[] };
}
interface GitHubComment extends GitHubAuthored {
  databaseId: number;
  body: string;
  url: string;
}
interface GitHubThread {
  id: string;
  isResolved: boolean;
  isOutdated: boolean;
  path: string;
  line: number | null;
  originalLine: number | null;
  diffSide: 'LEFT' | 'RIGHT';
  viewerCanResolve: boolean;
  comments: { nodes: (GitHubAuthored & { body: string; url: string; createdAt: string | null; diffHunk?: string; pullRequestReview: { state: string } | null })[] };
}
export type GitHubContext = { __typename: 'CheckRun'; databaseId: number; name: string; status: string; conclusion: string | null; detailsUrl: string | null } | { __typename: 'StatusContext'; context: string; state: string; targetUrl: string | null; createdAt: string };
interface GitHubResponse {
  data: {
    viewer: { login: string };
    repository: {
      autoMergeAllowed: boolean;
      pullRequest: {
        state: string;
        title: string;
        body: string;
        isDraft: boolean;
        autoMergeRequest: { enabledAt: string | null } | null;
        isInMergeQueue: boolean;
        mergeable: string;
        mergeStateStatus: string;
        baseRefName: string;
        reviews: { nodes: GitHubReview[] };
        comments: { nodes: GitHubComment[] };
        reviewThreads: { nodes: GitHubThread[] };
        commits: { nodes: { commit: { oid: string; statusCheckRollup: { state: string; contexts: { nodes: GitHubContext[] } } | null } }[] };
      };
    };
  };
}

async function readGitHub(call: BridgeCall, host: string, repository: string, number: number): Promise<MergeRequestActivity> {
  const { data } = (await runJson(call, 'github', gitHubItemQuery(host, repository, number, GITHUB_QUERY))) as GitHubResponse;
  const pull = data.repository.pullRequest;
  const own = data.viewer.login.toLowerCase();
  const others = <T extends GitHubAuthored>(list: T[]) => list.filter((entry) => entry.author?.login.toLowerCase() !== own);

  const reviews = others(pull.reviews.nodes);
  const feedback: KeyedFeedback[] = reviews.flatMap((review) => gitHubReview(review) ?? []);
  for (const comment of others(pull.comments.nodes)) feedback.push({ key: `comment:${comment.databaseId}`, item: { kind: 'comment', author: authorOf(comment), excerpt: excerptOf(comment.body), url: comment.url } });

  const approvals = reviews.filter((r) => r.state === 'APPROVED').map((r) => ({ key: `review:${r.databaseId}`, author: authorOf(r), url: r.url }));
  const commit = pull.commits.nodes[0]?.commit;
  const changesRequested = lastVerdicts(reviews).some((review) => review.state === 'CHANGES_REQUESTED');
  return {
    reviews: {
      reviews: approvals.length + feedback.filter(({ item }) => item.kind === 'review').length,
      comments: feedback.filter(({ item }) => item.kind === 'comment').length,
      changesRequested,
    },
    state: gitHubState(pull.state),
    feedback,
    unresolved: gitHubUnresolved(pull.reviews.nodes, reviews, pull.reviewThreads.nodes),
    approvals,
    ci: gitHubCi(commit?.oid ?? '', commit?.statusCheckRollup ?? undefined),
    ...gitHubBranch(pull),
    target: pull.baseRefName,
    head: commit?.oid ?? '',
    merging: {
      title: pull.title,
      description: pull.body,
      draft: pull.isDraft,
      changesRequested,
      openThreads: pull.reviewThreads.nodes.filter((thread) => !thread.isResolved && others(thread.comments.nodes).length > 0).length,
      ciOfHead: true,
      allowed: GITHUB_MERGEABLE.has(pull.mergeStateStatus),
      forgeCanMergeLater: data.repository.autoMergeAllowed && pull.mergeStateStatus === 'BLOCKED',
      forgeMerges: !!pull.autoMergeRequest || pull.isInMergeQueue,
    },
    threads: pull.reviewThreads.nodes.flatMap((thread) => {
      const comments = thread.comments.nodes;
      if (thread.isResolved || !others(comments).length) return [];
      return [
        {
          id: thread.id,
          path: thread.path,
          // An outdated thread's line is on a diff the Merge request has moved on from.
          ...lineOf(thread.isOutdated ? undefined : thread.line),
          side: thread.diffSide === 'LEFT' ? 'old' : 'new',
          ...codeOf(comments[0]?.diffHunk),
          ...(comments.some((c) => c.pullRequestReview?.state === 'CHANGES_REQUESTED') ? { changesRequested: true } : {}),
          comments: comments.map((c) => ({ author: authorOf(c), body: c.body, ...timeOf(c.createdAt), url: c.url })),
          canResolve: thread.viewerCanResolve,
        } satisfies ReviewThread,
      ];
    }),
  };
}

function gitHubReview(review: GitHubReview): KeyedFeedback | undefined {
  if (review.state !== 'CHANGES_REQUESTED' && review.state !== 'COMMENTED') return undefined;
  const comments = review.comments.nodes.map((c) => ({ path: c.path, ...lineOf(c.line ?? c.originalLine), excerpt: excerptOf(c.body), url: c.url }));
  if (review.state === 'COMMENTED' && !review.body.trim() && !comments.length) return undefined;
  return { key: `review:${review.databaseId}`, item: { kind: 'review', author: authorOf(review), verdict: review.state === 'CHANGES_REQUESTED' ? 'changes-requested' : 'commented', excerpt: excerptOf(review.body), url: review.url, comments } };
}

function lastVerdicts(reviews: GitHubReview[]): GitHubReview[] {
  const last = new Map<string, GitHubReview>();
  for (const review of reviews) if (review.state !== 'COMMENTED' && review.state !== 'PENDING') last.set(authorOf(review), review);
  return [...last.values()];
}

function gitHubUnresolved(all: GitHubReview[], byOthers: GitHubReview[], threads: GitHubThread[]): UnresolvedFeedback[] {
  const urlsOf = (resolved: boolean) => new Set(threads.filter((thread) => thread.isResolved === resolved).flatMap((thread) => thread.comments.nodes.map((c) => c.url)));
  const open = urlsOf(false);
  const resolved = urlsOf(true);
  const verdicts = lastVerdicts(all);
  const standing = new Set(verdicts.filter((review) => review.state === 'CHANGES_REQUESTED'));
  const settledSince = (review: GitHubReview) => verdicts.some((verdict) => verdict.state !== 'CHANGES_REQUESTED' && authorOf(verdict) === authorOf(review) && all.indexOf(verdict) > all.indexOf(review));
  return all.flatMap((review) => {
    if (review.state === 'COMMENTED' && byOthers.includes(review) && !review.comments.nodes.length && !settledSince(review)) {
      const said = gitHubReview(review);
      return said ? [{ ...said, commentOnly: true }] : [];
    }
    const hasOpenThread = byOthers.includes(review) && review.comments.nodes.some((c) => open.has(c.url));
    if (!standing.has(review) && !hasOpenThread) return [];
    return gitHubReview({ ...review, comments: { nodes: review.comments.nodes.filter((c) => !resolved.has(c.url)) } }) ?? [];
  });
}

const GITHUB_FAILED = new Set(['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE', 'ACTION_REQUIRED', 'ERROR']);
const GITHUB_PASSED = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);

/**
 * The whole of a commit's checks and statuses: pending until GitHub says all
 * of it has finished, which covers suites with no runs yet and contexts past
 * the first 100. A failure's key has each failed run in it, so a re-run that
 * fails again is reported again.
 */
export function gitHubCi(oid: string, rollup: { state: string; contexts: { nodes: GitHubContext[] } } | undefined): CiRun {
  if (!rollup) return { failing: [], checks: [] };
  const results = rollup.contexts.nodes.map((c) =>
    c.__typename === 'CheckRun'
      ? { run: `${c.name}#${c.databaseId}`, name: c.name, url: c.detailsUrl, result: c.status === 'COMPLETED' ? (c.conclusion ?? '') : undefined }
      : { run: `${c.context}@${c.createdAt}`, name: c.context, url: c.targetUrl, result: c.state === 'PENDING' || c.state === 'EXPECTED' ? undefined : c.state },
  );
  const checks = results.map((r) => listedCheck(r.name, gitHubCheckState(r.result), r.url));
  const failing = results.filter((r) => r.result !== undefined && GITHUB_FAILED.has(r.result)).map(failedRun);
  if (rollup.state === 'PENDING' || rollup.state === 'EXPECTED') return { status: 'pending', failing, checks };
  if (!results.length) return { failing: [], checks };
  if (results.some((r) => r.result === undefined)) return { status: 'pending', failing, checks };
  if (failing.length) return { status: 'failed', key: `failed:${oid}:${failing.map((r) => r.run).sort().join(',')}`, failing, checks };
  return rollup.state === 'SUCCESS' && results.every((r) => GITHUB_PASSED.has(r.result!)) ? { status: 'passed', key: `passed:${oid}`, failing: [], checks } : { failing: [], checks };
}

function gitHubCheckState(result: string | undefined): BabysitCheckState {
  if (result === undefined) return 'pending';
  return GITHUB_FAILED.has(result) ? 'failed' : GITHUB_PASSED.has(result) ? 'passed' : 'not-run';
}

export interface GitLabMergeRequest {
  state: string;
  title: string;
  description?: string | null;
  draft?: boolean;
  work_in_progress?: boolean;
  merge_when_pipeline_succeeds?: boolean;
  has_conflicts?: boolean;
  /** The first of GitLab's merge checks that fails, so another, `not_approved` say, may be hiding a `need_rebase`. */
  detailed_merge_status?: string;
  target_branch: string;
  sha?: string | null;
  head_pipeline?: { id: number; project_id?: number; status: string; sha?: string; ref?: string } | null;
  web_url: string;
}
export interface GitLabNote {
  id: number;
  body: string;
  system: boolean;
  author: { username: string };
  created_at?: string;
  position?: { new_path?: string; old_path?: string; new_line?: number | null; old_line?: number | null };
  resolvable?: boolean;
  resolved?: boolean;
}
export interface GitLabApprovedBy {
  approved_by: { user: { username: string } }[];
}
interface GitLabDiscussion {
  id: string;
  notes: GitLabNote[];
}

async function readGitLab(call: BridgeCall, repository: string, workingCopy: string, number: number, forMerging: boolean): Promise<MergeRequestActivity> {
  const project = `projects/${encodeURIComponent(repository)}`;
  const run = (args: string[]) => runJson(call, 'gitlab', args, workingCopy);
  const [request, user, notes, firstDiscussions, approvals] = (await Promise.all([
    run(['mr', 'view', String(number), '--output', 'json']),
    run(['api', 'user']),
    // Newest first, as GitLab returns them by default: a busy Merge request's latest are what matter.
    run(['api', `${project}/merge_requests/${number}/notes?per_page=100`]),
    run(['api', `${project}/merge_requests/${number}/discussions?per_page=100`]),
    run(['api', `${project}/merge_requests/${number}/approvals`]),
  ])) as [GitLabMergeRequest, { username: string }, GitLabNote[], GitLabDiscussion[], GitLabApprovedBy];
  const discussions = [...firstDiscussions];
  for (let page = 2; forMerging && discussions.length === (page - 1) * 100; page++) {
    discussions.push(...((await run(['api', `${project}/merge_requests/${number}/discussions`, '--method', 'GET', '-f', 'per_page=100', '-f', `page=${page}`])) as GitLabDiscussion[]));
  }
  const reviewers = forMerging ? await gitLabReviewers(run, `${project}/merge_requests/${number}/reviewers`) : [];
  const own = user.username.toLowerCase();
  const url = request.web_url;
  const byOthers = (note: GitLabNote) => !note.system && note.author.username.toLowerCase() !== own;

  const feedbackOf = (note: GitLabNote): KeyedFeedback => ({
    key: `note:${note.id}`,
    item: { kind: 'comment', author: note.author.username, ...placeOf(note), excerpt: excerptOf(note.body), url: `${url}#note_${note.id}` },
  });
  const feedback = notes.filter(byOthers).reverse().map(feedbackOf);
  const openDiscussions = discussions.filter(({ notes }) => notes.some((note) => note.resolvable && !note.resolved) && notes.some(byOthers));
  const requestingChanges = (reviewers ?? []).filter(({ state }) => state === 'requested_changes');

  const ci = await gitLabCi(run, project, request.head_pipeline ?? undefined);
  const ciOfHead = !forMerging || (await isPipelineOf(run, project, request));
  const approved = approvals.approved_by.filter(({ user: u }) => u.username.toLowerCase() !== own);
  return {
    state: gitLabState(request.state),
    feedback,
    unresolved: [
      ...requestingChanges.map(({ user: { username } }): KeyedFeedback => ({ key: `requested-changes:${username}`, item: { kind: 'review', author: username, verdict: 'changes-requested', excerpt: '', url, comments: [] } })),
      ...openDiscussions.flatMap((discussion) => discussion.notes.filter(byOthers).map(feedbackOf)),
    ],
    reviews: { reviews: approved.length, comments: feedback.length, changesRequested: false },
    approvals: approved.map(({ user: u }) => ({ key: `approval:${u.username}`, author: u.username, url })),
    ci,
    conflicts: request.has_conflicts || !GITLAB_CHECKING.has(request.detailed_merge_status ?? '') ? request.has_conflicts : undefined,
    behind: request.detailed_merge_status === 'need_rebase' ? true : GITLAB_UP_TO_DATE.has(request.detailed_merge_status ?? '') ? false : undefined,
    target: request.target_branch,
    head: request.sha ?? '',
    merging: {
      title: request.title,
      description: request.description ?? '',
      draft: !!(request.draft ?? request.work_in_progress),
      changesRequested: reviewers && requestingChanges.length > 0,
      openThreads: openDiscussions.length,
      ciOfHead,
      allowed: request.detailed_merge_status === 'mergeable',
      forgeCanMergeLater: ciOfHead && GITLAB_ACTIVE.has(request.head_pipeline?.status ?? '') && GITLAB_WAITS_ONLY_FOR_CI.has(request.detailed_merge_status ?? ''),
      forgeMerges: !!request.merge_when_pipeline_succeeds,
    },
    threads: discussions.flatMap((discussion) => {
      const notes = discussion.notes.filter((note) => !note.system);
      const first = notes[0];
      const path = first?.position?.new_path ?? first?.position?.old_path;
      if (!first || !path || first.resolved || !notes.some(byOthers)) return [];
      const onOld = !first.position?.new_line && !!first.position?.old_line;
      return [
        {
          id: discussion.id,
          path: onOld ? (first.position?.old_path ?? path) : path,
          ...lineOf(onOld ? first.position?.old_line : first.position?.new_line),
          side: onOld ? 'old' : 'new',
          comments: notes.map((note) => ({ author: note.author.username, body: note.body, ...timeOf(note.created_at), url: `${url}#note_${note.id}` })),
          canResolve: first.resolvable !== false,
        } satisfies ReviewThread,
      ];
    }),
  };
}

/** What GitLab says only of a branch it doesn't need rebased: a conflict is checked for before it. */
const GITLAB_UP_TO_DATE = new Set(['mergeable', 'conflict']);

const GITLAB_CHECKING = new Set(['unchecked', 'checking', 'preparing']);

export interface GitLabReviewer {
  user: { username: string };
  state?: string;
}

async function gitLabReviewers(run: (args: string[]) => Promise<unknown>, path: string): Promise<GitLabReviewer[] | undefined> {
  try {
    return (await run(['api', path])) as GitLabReviewer[];
  } catch {
    return undefined;
  }
}

async function isPipelineOf(run: (args: string[]) => Promise<unknown>, project: string, { head_pipeline: pipeline, sha }: GitLabMergeRequest): Promise<boolean> {
  if (!pipeline || pipeline.sha === sha) return true;
  if (!sha || !pipeline.sha || !pipeline.ref?.startsWith('refs/merge-requests/')) return false;
  // A merged results pipeline runs on a commit GitLab made by merging the head into the target.
  const pipelineProject = pipeline.project_id === undefined ? project : `projects/${pipeline.project_id}`;
  try {
    const commit = (await run(['api', `${pipelineProject}/repository/commits/${pipeline.sha}`])) as { parent_ids?: string[] };
    return !!commit.parent_ids?.includes(sha);
  } catch {
    return false;
  }
}

const GITLAB_ACTIVE = new Set(['waiting_for_resource', 'preparing', 'pending', 'running']);

const GITLAB_WAITS_ONLY_FOR_CI = new Set(['mergeable', 'ci_still_running']);

const GITLAB_PENDING = new Set(['created', 'waiting_for_resource', 'preparing', 'pending', 'running', 'scheduled']);

export async function gitLabCi(run: (args: string[]) => Promise<unknown>, project: string, pipeline: GitLabMergeRequest['head_pipeline']): Promise<MergeRequestActivity['ci']> {
  try {
    return await readGitLabCi(run, project, pipeline);
  } catch (error) {
    if (!isExpected(error)) console.error("could not read a Merge request's CI jobs:", error);
    return { error: (error as Error).message };
  }
}

async function readGitLabCi(run: (args: string[]) => Promise<unknown>, project: string, pipeline: GitLabMergeRequest['head_pipeline']): Promise<CiRun> {
  if (!pipeline) return { failing: [], checks: [] };
  const pipelineProject = pipeline.project_id === undefined ? project : `projects/${pipeline.project_id}`;
  const all = (await run(['api', `${pipelineProject}/pipelines/${pipeline.id}/jobs?per_page=100`])) as { id: number; name: string; status: string; web_url: string }[];
  const checks = all.map((job) => listedCheck(job.name, gitLabCheckState(job.status), job.web_url));
  const failing = all.filter((job) => job.status === 'failed').map((job) => failedRun({ run: `${job.id}`, name: job.name, url: job.web_url }));
  if (GITLAB_PENDING.has(pipeline.status)) return { status: 'pending', failing, checks };
  if (pipeline.status === 'success') return { status: 'passed', key: `passed:${pipeline.id}`, failing, checks };
  if (pipeline.status !== 'failed') return { failing, checks };
  // A retried job keeps its pipeline but not its id: failing again is news.
  return { status: 'failed', key: `failed:${pipeline.id}:${failing.map(({ run }) => Number(run)).sort((a, b) => a - b).join(',')}`, failing, checks };
}

function gitLabCheckState(status: string): BabysitCheckState {
  if (GITLAB_PENDING.has(status)) return 'pending';
  return status === 'failed' ? 'failed' : status === 'success' || status === 'skipped' ? 'passed' : 'not-run';
}

export function ciOf(run: CiRun | UnreadableCi): MergeRequestCi {
  if ('error' in run) return run;
  return { ...(run.status ? { status: run.status } : {}), checks: run.checks };
}

export function authorOf({ author }: GitHubAuthored): string {
  return author?.login ?? 'ghost';
}

export function gitHubState(state: string): MergeRequestState {
  return state === 'OPEN' ? 'open' : state === 'MERGED' ? 'merged' : 'closed';
}

/** A merge request's state as GitLab gives it: `locked` is an open one being merged. */
export function gitLabState(state: string): MergeRequestState {
  return state === 'merged' ? 'merged' : state === 'closed' ? 'closed' : 'open';
}

export function listedCheck(name: string, state: BabysitCheckState, url: string | null): BabysitCheck {
  return { name, state, ...(url ? { url } : {}) };
}

function failedRun({ run, name, url }: { run: string; name: string; url: string | null }): FailedRun {
  return { run, check: { name, ...(url ? { url } : {}) } };
}

/** The line a GitHub review comment is on, as its hunk's last line holds it, without its diff marker. */
function codeOf(hunk: string | undefined): { code?: string } {
  const last = hunk?.trimEnd().split('\n').at(-1);
  return last && /^[ +-]/.test(last) ? { code: last.slice(1) } : {};
}

const GITHUB_VERDICTS: Record<string, ReviewVerdict> = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes-requested', COMMENTED: 'commented', DISMISSED: 'dismissed' };

export function gitHubVerdict({ state, body }: { state: string; body: string }, comments: number): ReviewVerdict | undefined {
  const verdict = GITHUB_VERDICTS[state];
  return verdict === 'commented' && !body.trim() && !comments ? undefined : verdict;
}

export function gitLabVerdicts({ approved_by }: GitLabApprovedBy, reviewers: GitLabReviewer[], url: string): MergeRequestReview[] {
  return [
    ...approved_by.map(({ user }): MergeRequestReview => ({ author: user.username, verdict: 'approved', url })),
    ...reviewers.filter(({ state }) => state === 'requested_changes').map(({ user }): MergeRequestReview => ({ author: user.username, verdict: 'changes-requested', url })),
  ];
}

export function placeOf({ position }: Pick<GitLabNote, 'position'>): { path?: string; line?: number } {
  const path = position?.new_path ?? position?.old_path;
  return path ? { path, ...lineOf(position?.new_line ?? position?.old_line) } : {};
}

export function timeOf(text: string | null | undefined): { at?: number } {
  const at = text ? Date.parse(text) : NaN;
  return Number.isNaN(at) ? {} : { at };
}

export function updatedAtOf(text: string | null | undefined): { updatedAt?: number } {
  const { at } = timeOf(text);
  return at === undefined ? {} : { updatedAt: at };
}

export function lineOf(line: number | null | undefined): { line?: number } {
  return line ? { line } : {};
}

function excerptOf(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > EXCERPT_LENGTH ? `${oneLine.slice(0, EXCERPT_LENGTH)}…` : oneLine;
}
