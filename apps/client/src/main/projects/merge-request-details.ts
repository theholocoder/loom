import { UserError } from '../../shared/errors';
import type { ForgeKind, ForgeStatus, ApprovalNeed, MergeRequestDetails, MergeRequestReview, Timeline } from '../../shared/api';
import type { BridgeCall } from '../environments/exec';
import { authorOf, ciOf, GITHUB_MERGEABLE, gitHubBranch, gitHubCi, gitHubState, gitHubVerdict, gitLabCi, gitLabState, gitLabVerdicts, timeOf, updatedAtOf, type GitHubAuthored, type GitHubContext, type GitHubMergeState, type GitLabApprovedBy, type GitLabMergeRequest, type GitLabReviewer } from './merge-request-activity';
import { readGitHubTimeline } from './github-timeline';
import { readGitLabTimeline } from './gitlab-timeline';
import { gitHubItemQuery, onGitLab, runJson, runJsonList, workingCopyOf, type GitLabPlace } from './forge-cli';
import { orUnread } from './timeline';
import { mergeRequestForge } from './merge-requests';

const PER_PAGE = 100;

export async function readMergeRequestDetails(call: BridgeCall, forge: ForgeStatus | undefined, workingCopy: string, number: number): Promise<MergeRequestDetails> {
  const { kind } = mergeRequestForge(forge);
  return kind === 'github' ? readGitHub(call, forge!.host!, forge!.repository!, number) : readGitLab(call, forge!.repository!, { workingCopy }, number);
}

export function readMergeRequestOn(call: BridgeCall, { kind, host }: { kind: ForgeKind; host: string }, repository: string, number: number): Promise<MergeRequestDetails> {
  return kind === 'github' ? readGitHub(call, host, repository, number) : readGitLab(call, repository, { host }, number);
}

export async function readMergeRequestTimeline(call: BridgeCall, forge: ForgeStatus | undefined, workingCopy: string, number: number): Promise<Timeline> {
  const { kind } = mergeRequestForge(forge);
  return kind === 'github' ? readGitHubTimeline(call, forge!.host!, forge!.repository!, 'pullRequest', number) : readGitLabTimeline(call, { workingCopy }, forge!.repository!, 'merge_requests', number);
}

export function readMergeRequestTimelineOn(call: BridgeCall, { kind, host }: { kind: ForgeKind; host: string }, repository: string, number: number): Promise<Timeline> {
  return kind === 'github' ? readGitHubTimeline(call, host, repository, 'pullRequest', number) : readGitLabTimeline(call, { host }, repository, 'merge_requests', number);
}

// No newline or & in an argument: see merge-request-activity.ts.
const GITHUB_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number url title body state updatedAt isDraft mergeable mergeStateStatus reviewDecision headRefName baseRefName author { login }
      reviewRequests(first: 100) { nodes { requestedReviewer { __typename ... on User { login } ... on Bot { login } ... on Mannequin { login } ... on Team { combinedSlug } } } }
      additions deletions changedFiles
      totalCommits: commits { totalCount }
      reviews(last: 100) { nodes { state body url submittedAt author { login } comments(first: 1) { nodes { url } } } }
      commits(last: 1) { nodes { commit { oid statusCheckRollup { state contexts(first: 100) { nodes {
        __typename
        ... on CheckRun { databaseId name status conclusion detailsUrl }
        ... on StatusContext { context state targetUrl createdAt }
      } } } } } }
    }
  }
}`.replace(/\s*\n\s*/g, ' ');

interface GitHubPullRequest extends GitHubAuthored, GitHubMergeState {
  reviewDecision: string | null;
  number: number;
  url: string;
  title: string;
  body: string;
  state: string;
  updatedAt?: string | null;
  isDraft: boolean;
  headRefName: string;
  baseRefName: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  totalCommits: { totalCount: number };
  /** Those asked to review it who haven't yet: GitHub drops a request once its reviewer has reviewed. */
  reviewRequests: { nodes: { requestedReviewer: { __typename: string; login?: string; combinedSlug?: string } | null }[] };
  reviews: { nodes: (GitHubAuthored & { state: string; body: string; url: string; submittedAt?: string | null; comments: { nodes: { url: string }[] } })[] };
  commits: { nodes: { commit: { oid: string; statusCheckRollup: { state: string; contexts: { nodes: GitHubContext[] } } | null } }[] };
}

function branchOf({ conflicts, behind }: { conflicts?: boolean; behind?: boolean }): MergeRequestDetails['branch'] {
  if (conflicts) return 'conflicts';
  if (behind) return 'behind';
  return conflicts === false ? 'mergeable' : 'unknown';
}

function gitHubApproval({ mergeStateStatus, reviewDecision }: GitHubPullRequest): ApprovalNeed {
  if (reviewDecision === 'REVIEW_REQUIRED' && !GITHUB_MERGEABLE.has(mergeStateStatus)) return { needs: 'approval' };
  return { needs: reviewDecision === 'CHANGES_REQUESTED' && mergeStateStatus === 'BLOCKED' ? 'changes' : 'nothing' };
}

async function readGitHub(call: BridgeCall, host: string, repository: string, number: number): Promise<MergeRequestDetails> {
  const response = (await runJson(call, 'github', gitHubItemQuery(host, repository, number, GITHUB_QUERY))) as { data?: { repository?: { pullRequest?: GitHubPullRequest | null } } };
  const pull = response.data?.repository?.pullRequest;
  if (!pull) throw new UserError(`GitHub has no pull request #${number} in ${repository}.`);
  const commit = pull.commits.nodes[0]?.commit;
  const ci = gitHubCi(commit?.oid ?? '', commit?.statusCheckRollup ?? undefined);
  const reviews = pull.reviews.nodes.flatMap((review): MergeRequestReview[] => {
    const verdict = gitHubVerdict(review, review.comments.nodes.length);
    if (!verdict) return [];
    return [{ author: authorOf(review), verdict, ...timeOf(review.submittedAt), url: review.url }];
  });
  const author = authorOf(pull);
  const requested = pull.reviewRequests.nodes.flatMap(({ requestedReviewer: r }) => {
    const name = r?.login ?? r?.combinedSlug;
    return name ? [name] : [];
  });
  return {
    number: pull.number,
    url: pull.url,
    title: pull.title,
    state: gitHubState(pull.state),
    draft: pull.isDraft,
    sourceBranch: pull.headRefName,
    targetBranch: pull.baseRefName,
    ...(commit?.oid ? { head: commit.oid } : {}),
    author,
    description: pull.body,
    reviewers: reviewersOf(author, [...reviews.map((review) => review.author), ...requested]),
    commits: pull.totalCommits.totalCount,
    files: pull.changedFiles,
    added: pull.additions,
    removed: pull.deletions,
    ci: ciOf(ci),
    branch: branchOf(gitHubBranch(pull)),
    approval: gitHubApproval(pull),
    reviews,
    ...updatedAtOf(pull.updatedAt),
  };
}

interface GitLabView extends GitLabMergeRequest {
  iid: number;
  title: string;
  draft?: boolean;
  work_in_progress?: boolean;
  updated_at?: string;
  source_branch: string;
  target_branch: string;
  sha?: string | null;
  author?: { username: string } | null;
  description?: string | null;
  reviewers?: { username: string }[] | null;
}
interface GitLabApprovals extends GitLabApprovedBy {
  /** Only GitLab's paid editions can require approvals: the others leave it out. */
  approvals_left?: number | null;
}
interface GitLabMergeChecks {
  mergeStatusEnum: string;
  mergeabilityChecks: { identifier: string; status: string }[];
}

const GITLAB_CHECKS_QUERY = 'query($path: ID!, $iid: String!) { project(fullPath: $path) { mergeRequest(iid: $iid) { mergeStatusEnum mergeabilityChecks { identifier status } } } }';

async function gitLabMergeChecks(run: (args: string[]) => Promise<unknown>, repository: string, number: number): Promise<GitLabMergeChecks | undefined> {
  const read = run(['api', 'graphql', '-f', `query=${GITLAB_CHECKS_QUERY}`, '-f', `path=${repository}`, '-f', `iid=${number}`]) as Promise<{ data?: { project?: { mergeRequest?: GitLabMergeChecks | null } | null } | null }>;
  const response = await orUnread("a Merge request's merge checks", read);
  return response?.data?.project?.mergeRequest ?? undefined;
}

/** GitLab before 17.10 says the CONFLICT check failed while it hasn't run it yet: only `mergeStatusEnum` tells the two apart. */
function gitLabConflicts({ has_conflicts, detailed_merge_status }: GitLabView, checks: GitLabMergeChecks | undefined): boolean | undefined {
  if (has_conflicts || checks?.mergeStatusEnum === 'CANNOT_BE_MERGED') return true;
  if (!checks) return detailed_merge_status === 'mergeable' ? false : undefined;
  const checking = checks.mergeabilityChecks.some(({ identifier, status }) => identifier === 'CONFLICT' && status === 'CHECKING');
  return checks.mergeStatusEnum === 'CAN_BE_MERGED' && !checking ? false : undefined;
}

function gitLabMergeState(request: GitLabView, checks: GitLabMergeChecks | undefined, { approvals_left: missing }: GitLabApprovals): Pick<MergeRequestDetails, 'branch' | 'approval'> {
  const fails = (status: string) => request.detailed_merge_status === status || !!checks?.mergeabilityChecks.some((check) => check.identifier === status.toUpperCase() && check.status === 'FAILED');
  return {
    branch: branchOf({ conflicts: gitLabConflicts(request, checks), behind: fails('need_rebase') }),
    approval: missing ? { needs: 'approval', missing } : { needs: fails('requested_changes') ? 'changes' : 'nothing' },
  };
}

async function readGitLab(call: BridgeCall, repository: string, place: GitLabPlace, number: number): Promise<MergeRequestDetails> {
  const project = `projects/${encodeURIComponent(repository)}`;
  const workingCopy = workingCopyOf(place);
  const run = (args: string[]) => runJson(call, 'gitlab', onGitLab(place, repository, args), workingCopy);
  const path = `${project}/merge_requests/${number}`;
  const [request, checks, approvals, reviewerStates, commits, { listed: diffs, more: moreFiles }] = (await Promise.all([
    run(['mr', 'view', String(number), '--output', 'json']),
    gitLabMergeChecks(run, repository, number),
    run(['api', `${path}/approvals`]),
    run(['api', `${path}/reviewers`]),
    run(['api', `${path}/commits?per_page=${PER_PAGE}`]),
    runJsonList(call, 'gitlab', PER_PAGE, (limit) => onGitLab(place, repository, ['api', `${path}/diffs?per_page=${limit}`]), workingCopy),
  ])) as [GitLabView, GitLabMergeChecks | undefined, GitLabApprovals, GitLabReviewer[], unknown[], { listed: { diff: string }[]; more: boolean }];
  const ci = await gitLabCi(run, project, request.head_pipeline ?? undefined);
  let added = 0;
  let removed = 0;
  // GitLab's diffs have no file headers: every line that starts with + or - is a change.
  for (const { diff } of diffs) {
    for (const line of diff.split('\n')) {
      if (line.startsWith('+')) added++;
      else if (line.startsWith('-')) removed++;
    }
  }
  const url = request.web_url;
  const author = request.author?.username ?? 'ghost';
  const approvers = approvals.approved_by.map(({ user }) => user.username);
  return {
    number: request.iid,
    url,
    title: request.title,
    state: gitLabState(request.state),
    draft: !!(request.draft ?? request.work_in_progress),
    sourceBranch: request.source_branch,
    targetBranch: request.target_branch,
    ...(request.sha ? { head: request.sha } : {}),
    author,
    description: request.description ?? '',
    reviewers: reviewersOf(author, [...(request.reviewers ?? []).map((reviewer) => reviewer.username), ...approvers]),
    commits: commits.length,
    ...(commits.length >= PER_PAGE ? { moreCommits: true } : {}),
    files: diffs.length,
    ...(moreFiles ? { moreFiles: true } : {}),
    added,
    removed,
    ci: ciOf(ci),
    ...gitLabMergeState(request, checks, approvals),
    reviews: gitLabVerdicts(approvals, reviewerStates, url),
    ...updatedAtOf(request.updated_at),
  };
}

/** `names` once each, in order, without the Merge request's `author`: replying to a thread makes them a reviewer on GitHub. */
function reviewersOf(author: string, names: string[]): string[] {
  return [...new Set(names)].filter((name) => name !== author);
}
