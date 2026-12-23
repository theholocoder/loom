import { FORGE_CLI, sameAccount, type ChecksState, type ForgeAccount, type ForgeAccountFailure, type ForgeItemRef, type ForgeKind, type IssueDetails, type MergeRequestDetails, type MergeRequestDiff, type MergeRequestRole, type MyIssue, type MyIssues, type MyMergeRequest, type MyMergeRequests, type Timeline } from '../../shared/api';
import { readIssueOn, readIssueTimelineOn } from './issues';
import { UserError } from '../../shared/errors';
import { exec, type BridgeCall } from '../environments/exec';
import { runJson } from './forge-cli';
import { readMergeRequestOn, readMergeRequestTimelineOn } from './merge-request-details';
import { readMergeRequestDiffOn } from './merge-request-diff';

const AUTH_STATUS_TIMEOUT_MS = 15_000;
const LISTED = 100;
const KINDS: ForgeKind[] = ['github', 'gitlab'];

export interface ForgeEnvironment {
  id: string;
  call: BridgeCall;
}

export class MyForge {
  private accounts: ForgeAccount[] = [];

  constructor(private readonly environments: () => ForgeEnvironment[]) {}

  async mergeRequests(): Promise<MyMergeRequests> {
    const { accounts, items, failures } = await this.mine(listMergeRequests, (known, found) => ({ ...known, roles: [...known.roles, ...found.roles.filter((role) => !known.roles.includes(role))] }));
    return { accounts, mergeRequests: items, failures };
  }

  async issues(): Promise<MyIssues> {
    const { accounts, items, failures } = await this.mine(listIssues, (known) => known);
    return { accounts, issues: items, failures };
  }

  async mergeRequest(ref: ForgeItemRef): Promise<MergeRequestDetails> {
    const { call, account } = this.readable(ref);
    return readMergeRequestOn(call, account, ref.repository, ref.number);
  }

  async mergeRequestTimeline(ref: ForgeItemRef): Promise<Timeline> {
    const { call, account } = this.readable(ref);
    return readMergeRequestTimelineOn(call, account, ref.repository, ref.number);
  }

  async mergeRequestDiff(ref: ForgeItemRef): Promise<MergeRequestDiff> {
    const { call, account } = this.readable(ref);
    return readMergeRequestDiffOn(call, account, ref.repository, ref.number);
  }

  async issue(ref: ForgeItemRef): Promise<IssueDetails> {
    const { call, account } = this.readable(ref);
    return readIssueOn(call, account, ref.repository, ref.number);
  }

  async issueTimeline(ref: ForgeItemRef): Promise<Timeline> {
    const { call, account } = this.readable(ref);
    return readIssueTimelineOn(call, account, ref.repository, ref.number);
  }

  private async mine<T extends { url: string; account: ForgeAccount }>(list: (call: BridgeCall, account: ForgeAccount) => Promise<Mine<T>>, merge: (known: T, found: T) => T): Promise<{ accounts: ForgeAccount[]; items: T[]; failures: ForgeAccountFailure[] }> {
    const { accounts: signedIn, failures } = await this.signedIn();
    const read = await Promise.allSettled(signedIn.map(async (account) => list(this.callOf(account), account)));
    const profileOf = (account: ForgeAccount, listed: Mine<T>) => `${account.kind} ${listed.profile ?? `https://${account.host}/${account.user}`}`;
    const keepers = new Map<string, ForgeAccount>();
    read.forEach((result, at) => {
      if (result.status === 'rejected') return;
      const account = signedIn[at]!;
      const profile = profileOf(account, result.value);
      const kept = keepers.get(profile);
      if (!kept || (kept.host !== profileHost(result.value.profile) && account.host === profileHost(result.value.profile))) keepers.set(profile, account);
    });
    const accounts = signedIn.filter((account, at) => read[at]!.status === 'rejected' || [...keepers.values()].includes(account));
    const seen = new Map<string, T>();
    read.forEach((result, at) => {
      const account = signedIn[at]!;
      if (result.status === 'rejected') return void failures.push({ ...account, error: (result.reason as Error).message });
      const profile = profileOf(account, result.value);
      for (const item of result.value.items) {
        const found = { ...item, account: keepers.get(profile)! };
        const key = `${profile} ${found.url}`;
        const known = seen.get(key);
        seen.set(key, known ? merge(known, found) : found);
      }
    });
    this.accounts = accounts;
    return { accounts, items: [...seen.values()], failures };
  }

  private readable({ account, repository, number }: ForgeItemRef): { call: BridgeCall; account: ForgeAccount } {
    const known = this.accounts.find((a) => sameAccount(a, account) && a.environmentId === account.environmentId);
    if (!known) throw new UserError(`Loom found no ${FORGE_CLI[account.kind]} account signed in to ${account.host} as ${account.user}.`);
    if (!/^[\w.-]+(\/[\w.-]+)+$/.test(repository) || !Number.isInteger(number) || number <= 0) throw new UserError(`Loom can't read ${repository} ${number} on the Forge.`);
    return { call: this.callOf(known), account: known };
  }

  private callOf(account: ForgeAccount): BridgeCall {
    const environment = this.environments().find((e) => e.id === account.environmentId);
    if (!environment) throw new UserError(`The Environment ${account.environmentId} isn't running.`);
    return environment.call;
  }

  private async signedIn(): Promise<{ accounts: ForgeAccount[]; failures: ForgeAccountFailure[] }> {
    const found = await Promise.all(this.environments().flatMap((environment) => KINDS.map((kind) => authStatusIn(environment, kind))));
    const once = <T extends ForgeAccountFailure | ForgeAccount>(items: T[]) => items.filter((item, at) => items.findIndex((other) => other.kind === item.kind && other.host === item.host && other.user === item.user) === at);
    return { accounts: once(found.flatMap((f) => f.accounts)), failures: once(found.flatMap((f) => f.failures)) };
  }
}

async function authStatusIn({ id, call }: ForgeEnvironment, kind: ForgeKind): Promise<{ accounts: ForgeAccount[]; failures: ForgeAccountFailure[] }> {
  let output: string;
  try {
    const { stdout, stderr } = await exec(call, FORGE_CLI[kind], ['auth', 'status'], AUTH_STATUS_TIMEOUT_MS);
    output = `${stdout}\n${stderr}`;
  } catch {
    return { accounts: [], failures: [] };
  }
  const { accounts, failures } = authStatusOf(kind, output);
  return { accounts: accounts.map((account) => ({ kind, ...account, environmentId: id })), failures: failures.map((failure) => ({ kind, ...failure, environmentId: id })) };
}

function profileHost(profile: string | undefined): string | undefined {
  try {
    return profile === undefined ? undefined : new URL(profile).host.toLowerCase();
  } catch {
    return undefined;
  }
}

export function authStatusOf(kind: ForgeKind, output: string): { accounts: { host: string; user: string }[]; failures: { host: string; user?: string; error: string }[] } {
  const login = kind === 'github' ? /Logged in to (\S+) account (\S+)/ : /Logged in to (\S+) as (\S+)/;
  const lines = output.split('\n');
  const accounts: { host: string; user: string }[] = [];
  const failures: { host: string; user?: string; error: string }[] = [];
  lines.forEach((line, at) => {
    const failed = kind === 'github' ? /Failed to log in to (\S+) account (\S+)/.exec(line) : /^\s*[x✗×]\s+(\S+?):\s*(.+)$/.exec(line);
    if (failed) {
      const reason = kind === 'github' ? lines.slice(at + 1).find((next) => /^\s*-\s/.test(next) && !/Active account:/.test(next))?.replace(/^\s*-\s*/, '') : failed[2];
      failures.push({ host: failed[1]!.toLowerCase(), ...(kind === 'github' ? { user: failed[2]! } : {}), error: reason?.trim() || line.trim() });
      return;
    }
    const found = login.exec(line);
    if (!found) return;
    const active = lines.slice(at + 1).find((next) => login.test(next) || /Active account:/.test(next));
    if (active && /Active account:\s*false/.test(active)) return;
    accounts.push({ host: found[1]!.toLowerCase(), user: found[2]! });
  });
  return { accounts, failures };
}

interface Mine<T> {
  profile?: string;
  items: T[];
}

const ROLES = { authored: 'authored', assigned: 'assigned', reviewRequested: 'review-requested' } as const satisfies Record<string, MergeRequestRole>;

type RoleAlias = keyof typeof ROLES;

const ROLE_ALIASES = Object.keys(ROLES) as RoleAlias[];

const MAX_PAGES = 10;

const PAGE = 'pageInfo { hasNextPage endCursor } nodes { ...mine }';

const variablesOf = (aliases: readonly string[]) => aliases.map((alias) => `$${alias}: Boolean!, $${alias}After: String`).join(', ');

// No newline or & in an argument: see merge-request-activity.ts.
const oneLine = (query: string) => query.replace(/\s*\n\s*/g, ' ');

const GITHUB_MERGE_REQUESTS = oneLine(`query(${variablesOf(ROLE_ALIASES)}) {
  viewer { url }
  authored: search(query: "is:pr is:open archived:false author:@me", type: ISSUE, first: ${LISTED}, after: $authoredAfter) @include(if: $authored) { ${PAGE} }
  assigned: search(query: "is:pr is:open archived:false assignee:@me", type: ISSUE, first: ${LISTED}, after: $assignedAfter) @include(if: $assigned) { ${PAGE} }
  reviewRequested: search(query: "is:pr is:open archived:false review-requested:@me", type: ISSUE, first: ${LISTED}, after: $reviewRequestedAfter) @include(if: $reviewRequested) { ${PAGE} }
}
fragment mine on PullRequest {
  number url title isDraft createdAt updatedAt author { login } repository { nameWithOwner } reviewDecision mergeable headRefName isCrossRepository
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
}`);

const GITLAB_MERGE_REQUESTS = oneLine(`query(${variablesOf(ROLE_ALIASES)}) {
  currentUser {
    webUrl
    authored: authoredMergeRequests(state: opened, first: ${LISTED}, after: $authoredAfter) @include(if: $authored) { ${PAGE} }
    assigned: assignedMergeRequests(state: opened, first: ${LISTED}, after: $assignedAfter) @include(if: $assigned) { ${PAGE} }
    reviewRequested: reviewRequestedMergeRequests(state: opened, first: ${LISTED}, after: $reviewRequestedAfter) @include(if: $reviewRequested) { ${PAGE} }
  }
}
fragment mine on MergeRequest {
  iid webUrl title draft createdAt updatedAt author { username } project { fullPath } approved conflicts sourceBranch sourceProjectId targetProjectId headPipeline { status }
  reviewers { nodes { mergeRequestInteraction { reviewState } } }
}`);

const ISSUE_ALIASES = ['assigned'] as const;

const LABELS_READ = 20;

const GITHUB_ISSUES = oneLine(`query(${variablesOf(ISSUE_ALIASES)}) {
  viewer { url }
  assigned: search(query: "is:issue is:open archived:false assignee:@me", type: ISSUE, first: ${LISTED}, after: $assignedAfter) @include(if: $assigned) { ${PAGE} }
}
fragment mine on Issue {
  number url title createdAt updatedAt author { login } repository { nameWithOwner } labels(first: ${LABELS_READ}) { nodes { name } } milestone { title }
}`);

const GITLAB_ISSUES = oneLine(`query($me: String!, ${variablesOf(ISSUE_ALIASES)}) {
  currentUser { webUrl }
  assigned: issues(assigneeUsernames: [$me], state: opened, first: ${LISTED}, after: $assignedAfter) @include(if: $assigned) { ${PAGE} }
}
fragment mine on Issue {
  iid webUrl title createdAt updatedAt author { username } reference(full: true) labels(first: ${LABELS_READ}) { nodes { title } } milestone { title }
}`);

interface GitHubMine {
  number: number;
  url: string;
  title: string;
  isDraft: boolean;
  createdAt: string;
  updatedAt: string;
  author: { login: string } | null;
  repository: { nameWithOwner: string };
  reviewDecision: string | null;
  mergeable: string;
  headRefName: string;
  isCrossRepository: boolean;
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] };
}

interface GitLabMine {
  iid: string;
  webUrl: string;
  title: string;
  draft: boolean;
  createdAt: string;
  updatedAt: string;
  author: { username: string } | null;
  project: { fullPath: string };
  approved: boolean;
  conflicts: boolean;
  sourceBranch: string;
  sourceProjectId: number | null;
  targetProjectId: number;
  headPipeline: { status: string } | null;
  reviewers: { nodes: { mergeRequestInteraction: { reviewState: string } | null }[] } | null;
}

interface GitHubMineIssue {
  number: number;
  url: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  author: { login: string } | null;
  repository: { nameWithOwner: string };
  labels: { nodes: { name: string }[] };
  milestone: { title: string } | null;
}

interface GitLabMineIssue {
  iid: string;
  webUrl: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  author: { username: string } | null;
  reference: string;
  labels: { nodes: { title: string }[] };
  milestone: { title: string } | null;
}

type Page<T> = { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: (T | null)[] };

interface Listed {
  viewer?: { url?: string };
  currentUser?: ({ webUrl?: string } & Record<string, unknown>) | null;
  [alias: string]: unknown;
}

async function listPages<A extends string, T>(call: BridgeCall, account: ForgeAccount, query: string, aliases: readonly A[], variables: string[] = []): Promise<{ profile?: string; nodes: [A, T][] }> {
  const after = new Map<A, string | undefined>(aliases.map((alias) => [alias, undefined]));
  const nodes: [A, T][] = [];
  let profile: string | undefined;
  for (let page = 0; page < MAX_PAGES && after.size > 0; page++) {
    const paging = aliases.flatMap((alias) => ['-F', `${alias}=${after.has(alias)}`, ...(after.get(alias) === undefined ? [] : ['-f', `${alias}After=${after.get(alias)}`])]);
    const response = (await runJson(call, account.kind, ['api', 'graphql', '-f', `query=${query}`, ...variables, ...paging, '--hostname', account.host])) as { data?: Listed | null };
    const data = response.data;
    if (!data || (account.kind === 'gitlab' && !data.currentUser)) throw new Error(`${FORGE_CLI[account.kind]} api graphql printed something unexpected.`);
    profile ??= account.kind === 'github' ? data.viewer?.url : data.currentUser?.webUrl;
    const listed: Record<string, unknown> = { ...data, ...data.currentUser };
    for (const alias of [...after.keys()]) {
      const listedPage = listed[alias] as Page<T> | undefined;
      for (const node of listedPage?.nodes ?? []) if (node) nodes.push([alias, node]);
      if (listedPage?.pageInfo.hasNextPage && listedPage.pageInfo.endCursor) after.set(alias, listedPage.pageInfo.endCursor);
      else after.delete(alias);
    }
  }
  return { profile, nodes };
}

async function listMergeRequests(call: BridgeCall, account: ForgeAccount): Promise<Mine<MyMergeRequest>> {
  if (account.kind === 'github') {
    const { profile, nodes } = await listPages<RoleAlias, GitHubMine>(call, account, GITHUB_MERGE_REQUESTS, ROLE_ALIASES);
    return { profile, items: nodes.map(([alias, node]) => fromGitHub(account, node, ROLES[alias])) };
  }
  const { profile, nodes } = await listPages<RoleAlias, GitLabMine>(call, account, GITLAB_MERGE_REQUESTS, ROLE_ALIASES);
  return { profile, items: nodes.map(([alias, node]) => fromGitLab(account, node, ROLES[alias])) };
}

async function listIssues(call: BridgeCall, account: ForgeAccount): Promise<Mine<MyIssue>> {
  if (account.kind === 'github') {
    const { profile, nodes } = await listPages<'assigned', GitHubMineIssue>(call, account, GITHUB_ISSUES, ISSUE_ALIASES);
    return { profile, items: nodes.map(([, node]) => issueOf(account, { ...node, repository: node.repository.nameWithOwner, author: node.author?.login, labels: node.labels.nodes.map((label) => label.name) })) };
  }
  const { profile, nodes } = await listPages<'assigned', GitLabMineIssue>(call, account, GITLAB_ISSUES, ISSUE_ALIASES, ['-f', `me=${account.user}`]);
  return {
    profile,
    items: nodes.map(([, node]) =>
      issueOf(account, { ...node, number: Number(node.iid), url: node.webUrl, repository: node.reference.replace(/#\d+$/, ''), author: node.author?.username, labels: node.labels.nodes.map((label) => label.title) }),
    ),
  };
}

function issueOf(
  account: ForgeAccount,
  issue: { number: number; url: string; repository: string; title: string; author: string | undefined; createdAt: string; updatedAt: string; labels: string[]; milestone: { title: string } | null },
): MyIssue {
  return {
    account,
    number: issue.number,
    url: issue.url,
    repository: issue.repository,
    title: issue.title,
    author: issue.author ?? 'ghost',
    labels: issue.labels,
    ...(issue.milestone ? { milestone: issue.milestone.title } : {}),
    createdAt: Date.parse(issue.createdAt),
    updatedAt: Date.parse(issue.updatedAt),
  };
}

const GITHUB_CHECKS: Record<string, ChecksState> = { SUCCESS: 'passed', FAILURE: 'failed', ERROR: 'failed', PENDING: 'pending', EXPECTED: 'pending' };

function fromGitHub(account: ForgeAccount, pull: GitHubMine, role: MergeRequestRole): MyMergeRequest {
  const checks = GITHUB_CHECKS[pull.commits.nodes[0]?.commit.statusCheckRollup?.state ?? ''];
  return {
    account,
    number: pull.number,
    url: pull.url,
    repository: pull.repository.nameWithOwner,
    title: pull.title,
    author: pull.author?.login ?? 'ghost',
    draft: pull.isDraft,
    createdAt: Date.parse(pull.createdAt),
    updatedAt: Date.parse(pull.updatedAt),
    roles: [role],
    sourceBranch: pull.headRefName,
    fromFork: pull.isCrossRepository,
    ...(checks ? { checks } : {}),
    approved: pull.reviewDecision === 'APPROVED',
    changesRequested: pull.reviewDecision === 'CHANGES_REQUESTED',
    conflicts: pull.mergeable === 'CONFLICTING',
  };
}

const GITLAB_CHECKS: Record<string, ChecksState> = {
  SUCCESS: 'passed',
  FAILED: 'failed',
  CANCELED: 'failed',
  CREATED: 'pending',
  WAITING_FOR_RESOURCE: 'pending',
  PREPARING: 'pending',
  PENDING: 'pending',
  RUNNING: 'pending',
  SCHEDULED: 'pending',
  WAITING_FOR_CALLBACK: 'pending',
};

function fromGitLab(account: ForgeAccount, request: GitLabMine, role: MergeRequestRole): MyMergeRequest {
  const checks = GITLAB_CHECKS[request.headPipeline?.status ?? ''];
  return {
    account,
    number: Number(request.iid),
    url: request.webUrl,
    repository: request.project.fullPath,
    title: request.title,
    author: request.author?.username ?? 'ghost',
    draft: request.draft,
    createdAt: Date.parse(request.createdAt),
    updatedAt: Date.parse(request.updatedAt),
    roles: [role],
    sourceBranch: request.sourceBranch,
    fromFork: request.sourceProjectId !== request.targetProjectId,
    ...(checks ? { checks } : {}),
    approved: request.approved,
    changesRequested: request.reviewers?.nodes.some(({ mergeRequestInteraction }) => mergeRequestInteraction?.reviewState === 'REQUESTED_CHANGES') ?? false,
    conflicts: request.conflicts,
  };
}
