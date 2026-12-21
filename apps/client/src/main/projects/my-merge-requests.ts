import { accountKey, FORGE_CLI, sameAccount, type ChecksState, type ForgeAccount, type ForgeAccountFailure, type ForgeKind, type ForgeMergeRequestRef, type MergeRequestDetails, type MergeRequestDiff, type MergeRequestRole, type MyMergeRequest, type MyMergeRequests } from '../../shared/api';
import { UserError } from '../../shared/errors';
import { exec, type BridgeCall } from '../environments/exec';
import { runJson } from './forge-cli';
import { readMergeRequestOn } from './merge-request-details';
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
    const { accounts, failures } = await this.signedIn();
    this.accounts = accounts;
    const read = await Promise.allSettled(accounts.map(async (account) => listMine(this.callOf(account), account)));
    const seen = new Map<string, MyMergeRequest>();
    read.forEach((result, at) => {
      const account = accounts[at]!;
      if (result.status === 'rejected') return void failures.push({ ...account, error: (result.reason as Error).message });
      for (const found of result.value) {
        const key = `${accountKey(account)} ${found.url}`;
        const known = seen.get(key);
        seen.set(key, known ? { ...known, roles: [...known.roles, ...found.roles.filter((role) => !known.roles.includes(role))] } : found);
      }
    });
    return { accounts, mergeRequests: [...seen.values()], failures };
  }

  async mergeRequest(ref: ForgeMergeRequestRef): Promise<MergeRequestDetails> {
    const { call, account } = this.readable(ref);
    return readMergeRequestOn(call, account, ref.repository, ref.number);
  }

  async mergeRequestDiff(ref: ForgeMergeRequestRef): Promise<MergeRequestDiff> {
    const { call, account } = this.readable(ref);
    return readMergeRequestDiffOn(call, account, ref.repository, ref.number);
  }

  private readable({ account, repository, number }: ForgeMergeRequestRef): { call: BridgeCall; account: ForgeAccount } {
    const known = this.accounts.find((a) => sameAccount(a, account) && a.environmentId === account.environmentId);
    if (!known) throw new UserError(`Loom found no ${FORGE_CLI[account.kind]} account signed in to ${account.host} as ${account.user}.`);
    if (!/^[\w.-]+(\/[\w.-]+)+$/.test(repository) || !Number.isInteger(number) || number <= 0) throw new UserError(`${repository} ${number} isn't a merge request Loom can read.`);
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

const ROLES = { authored: 'authored', assigned: 'assigned', reviewRequested: 'review-requested' } as const satisfies Record<string, MergeRequestRole>;

type Alias = keyof typeof ROLES;

const ALIASES = Object.keys(ROLES) as Alias[];

const MAX_PAGES = 10;

const PAGE = 'pageInfo { hasNextPage endCursor } nodes { ...mine }';

const VARIABLES = ALIASES.map((alias) => `$${alias}: Boolean!, $${alias}After: String`).join(', ');

// No newline or & in an argument: see merge-request-activity.ts.
const GITHUB_MINE = `query(${VARIABLES}) {
  authored: search(query: "is:pr is:open archived:false author:@me", type: ISSUE, first: ${LISTED}, after: $authoredAfter) @include(if: $authored) { ${PAGE} }
  assigned: search(query: "is:pr is:open archived:false assignee:@me", type: ISSUE, first: ${LISTED}, after: $assignedAfter) @include(if: $assigned) { ${PAGE} }
  reviewRequested: search(query: "is:pr is:open archived:false review-requested:@me", type: ISSUE, first: ${LISTED}, after: $reviewRequestedAfter) @include(if: $reviewRequested) { ${PAGE} }
}
fragment mine on PullRequest {
  number url title isDraft createdAt updatedAt author { login } repository { nameWithOwner } reviewDecision mergeable
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
}`.replace(/\s*\n\s*/g, ' ');

const GITLAB_MINE = `query(${VARIABLES}) {
  currentUser {
    authored: authoredMergeRequests(state: opened, first: ${LISTED}, after: $authoredAfter) @include(if: $authored) { ${PAGE} }
    assigned: assignedMergeRequests(state: opened, first: ${LISTED}, after: $assignedAfter) @include(if: $assigned) { ${PAGE} }
    reviewRequested: reviewRequestedMergeRequests(state: opened, first: ${LISTED}, after: $reviewRequestedAfter) @include(if: $reviewRequested) { ${PAGE} }
  }
}
fragment mine on MergeRequest {
  iid webUrl title draft createdAt updatedAt author { username } project { fullPath } approved conflicts headPipeline { status }
}`.replace(/\s*\n\s*/g, ' ');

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
  headPipeline: { status: string } | null;
}

type Page<T> = { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: (T | null)[] };

type Listed<T> = Partial<Record<Alias, Page<T>>>;

async function listMine(call: BridgeCall, account: ForgeAccount): Promise<MyMergeRequest[]> {
  const query = account.kind === 'github' ? GITHUB_MINE : GITLAB_MINE;
  const after = new Map<Alias, string | undefined>(ALIASES.map((alias) => [alias, undefined]));
  const found: MyMergeRequest[] = [];
  for (let page = 0; page < MAX_PAGES && after.size > 0; page++) {
    const variables = ALIASES.flatMap((alias) => [
      '-F',
      `${alias}=${after.has(alias)}`,
      ...(after.get(alias) === undefined ? [] : ['-f', `${alias}After=${after.get(alias)}`]),
    ]);
    const response = (await runJson(call, account.kind, ['api', 'graphql', '-f', `query=${query}`, ...variables, '--hostname', account.host])) as { data?: Listed<GitHubMine> & { currentUser?: Listed<GitLabMine> | null } };
    const listed: Listed<GitHubMine | GitLabMine> | undefined | null = account.kind === 'github' ? response.data : response.data?.currentUser;
    if (!listed) throw new Error(`${FORGE_CLI[account.kind]} api graphql printed something unexpected.`);
    for (const alias of [...after.keys()]) {
      const listedPage = listed[alias];
      for (const node of listedPage?.nodes ?? []) if (node) found.push(account.kind === 'github' ? fromGitHub(account, node as GitHubMine, ROLES[alias]) : fromGitLab(account, node as GitLabMine, ROLES[alias]));
      if (listedPage?.pageInfo.hasNextPage && listedPage.pageInfo.endCursor) after.set(alias, listedPage.pageInfo.endCursor);
      else after.delete(alias);
    }
  }
  return found;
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
    ...(checks ? { checks } : {}),
    approved: pull.reviewDecision === 'APPROVED',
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
    ...(checks ? { checks } : {}),
    approved: request.approved,
    conflicts: request.conflicts,
  };
}
