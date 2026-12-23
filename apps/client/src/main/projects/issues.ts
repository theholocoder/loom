import { UserError } from '../../shared/errors';
import type { ForgeKind, ForgeStatus, Issue, IssueDetails, Timeline } from '../../shared/api';
import { FORGE_CLI } from '../../shared/api';
import type { BridgeCall } from '../environments/exec';
import { forgeItemNamed, isPageOf, isWebLink, type ForgeItemName } from './merge-requests';
import { onGitLab, runJson, runJsonList, workingCopyOf, type GitLabPlace } from './forge-cli';
import { readGitHubTimeline } from './github-timeline';
import { readGitLabTimeline } from './gitlab-timeline';
import { timeOf } from './merge-request-activity';

const ISSUES_LISTED = 100;

function issueForge(forge: ForgeStatus | undefined): { kind: ForgeKind; host: string; repository: string } {
  if (forge?.state === 'unknown') throw new UserError("Loom hasn't checked this Project's Forge yet.");
  if (forge?.state !== 'available' || !forge.kind || !forge.host || !forge.repository) throw new UserError("Issues need the Project's Forge, which is off.");
  return { kind: forge.kind, host: forge.host, repository: forge.repository };
}

export async function searchIssues(call: BridgeCall, status: ForgeStatus, checkoutPath: string, search?: string): Promise<Issue[]> {
  issueForge(status);
  const named = search === undefined ? undefined : issueNamed(search);
  if (named?.url) return [pickable(await readNamedIssue(call, status, checkoutPath, named))];
  if (!named) {
    if (search !== undefined && isWebLink(search.trim())) throw new UserError(`${search.trim()} isn't an issue's page.`);
    return listIssues(call, status, checkoutPath, search);
  }
  const [read, listed] = await Promise.all([
    readIssue(call, status, checkoutPath, named.number).then(pickable, () => undefined),
    listIssues(call, status, checkoutPath, search),
  ]);
  return read ? [read, ...listed.filter((issue) => issue.number !== read.number)] : listed;
}

export function issueNamed(text: unknown): ForgeItemName | undefined {
  return forgeItemNamed(text, '#', ['issues', 'work_items']);
}

export function issueNamedOrRefused(text: unknown): ForgeItemName {
  const named = issueNamed(text);
  if (!named) throw new UserError('Name an issue by its number, such as 12, or by its URL.');
  return named;
}

export async function readNamedIssue(call: BridgeCall, status: ForgeStatus | undefined, workingCopy: string, named: ForgeItemName): Promise<IssueDetails> {
  const elsewhere = () => new UserError(`${named.url} isn't an issue of this Project's repository.`);
  if (named.url && !inRepository(named.url, issueForge(status).repository)) throw elsewhere();
  const found = await readIssue(call, status, workingCopy, named.number);
  if (named.url && !isPageOf(named.url.replace(/\/work_items\//i, '/issues/'), found.url)) throw elsewhere();
  return found;
}

function inRepository(url: string, repository: string): boolean {
  try {
    return new URL(url).pathname.toLowerCase().includes(`/${repository.toLowerCase()}/`);
  } catch {
    return false;
  }
}

export function pickable({ number, title, body, url }: IssueDetails): Issue {
  return { number, title, body, url };
}

export async function listIssues(call: BridgeCall, status: ForgeStatus, checkoutPath?: string, search?: string): Promise<Issue[]> {
  const forge = issueForge(status);
  const query = search?.trim() ? ['--search', search.trim()] : [];
  const cli = FORGE_CLI[forge.kind];
  const argsOf = (limit: number) =>
    forge.kind === 'github'
      ? ['issue', 'list', '--repo', `${forge.host}/${forge.repository}`, '--state', 'open', '--json', 'number,title,body,url', '--limit', String(limit), ...query]
      : ['issue', 'list', ...(checkoutPath ? [] : ['--repo', `https://${forge.host}/${forge.repository}`]), '--output', 'json', '--per-page', String(limit), ...query];
  // glab resolves the repository from the checkout when given one; it knows the SSH/web host mapping.
  const { listed } = await runJsonList(call, forge.kind, ISSUES_LISTED, argsOf, checkoutPath);
  if (!Array.isArray(listed)) throw new Error(`${cli} issue list printed something other than a list.`);
  return listed
    .filter((item: unknown): item is Record<string, unknown> => typeof item === 'object' && item !== null)
    .map((item) =>
      forge.kind === 'github'
        ? { number: Number(item.number), title: String(item.title ?? ''), body: String(item.body ?? ''), url: String(item.url ?? '') }
        : { number: Number(item.iid), title: String(item.title ?? ''), body: String(item.description ?? ''), url: String(item.web_url ?? '') },
    )
    .filter((issue) => Number.isInteger(issue.number) && issue.number > 0 && /^https?:\/\//i.test(issue.url));
}

interface GitHubIssue {
  number: number;
  html_url: string;
  title: string;
  state: string;
  body?: string | null;
  labels: (string | { name?: string })[];
  user?: { login: string } | null;
  created_at?: string;
  comments: number;
  pull_request?: unknown;
}

interface GitLabIssue {
  iid: number;
  web_url: string;
  title: string;
  state: string;
  description?: string | null;
  labels: string[];
  author?: { username: string } | null;
  created_at?: string;
  user_notes_count: number;
}

interface IssuePlace {
  kind: ForgeKind;
  host: string;
  repository: string;
  gitLab: GitLabPlace;
}

export function readIssue(call: BridgeCall, status: ForgeStatus | undefined, workingCopy: string, number: number): Promise<IssueDetails> {
  return readAt(call, { ...issueForge(status), gitLab: { workingCopy } }, number);
}

export function readIssueOn(call: BridgeCall, { kind, host }: { kind: ForgeKind; host: string }, repository: string, number: number): Promise<IssueDetails> {
  return readAt(call, { kind, host, repository, gitLab: { host } }, number);
}

export async function readIssueTimeline(call: BridgeCall, status: ForgeStatus | undefined, workingCopy: string, number: number): Promise<Timeline> {
  return readTimelineAt(call, { ...issueForge(status), gitLab: { workingCopy } }, number);
}

export function readIssueTimelineOn(call: BridgeCall, { kind, host }: { kind: ForgeKind; host: string }, repository: string, number: number): Promise<Timeline> {
  return readTimelineAt(call, { kind, host, repository, gitLab: { host } }, number);
}

function readAt(call: BridgeCall, place: IssuePlace, number: number): Promise<IssueDetails> {
  return place.kind === 'github' ? readGitHubIssue(call, place, number) : readGitLabIssue(call, place, number);
}

async function readTimelineAt(call: BridgeCall, place: IssuePlace, number: number): Promise<Timeline> {
  if (place.kind === 'gitlab') return readGitLabTimeline(call, place.gitLab, place.repository, 'issues', number);
  try {
    return await readGitHubTimeline(call, place.host, place.repository, 'issue', number);
  } catch (error) {
    // GitHub's REST API follows an issue transferred to another repository, its GraphQL API doesn't.
    const issue = await readGitHubIssue(call, place, number);
    const repository = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/issues\//.exec(issue.url)?.[1];
    if (!repository || repository.toLowerCase() === place.repository.toLowerCase()) throw error;
    return readGitHubTimeline(call, place.host, repository, 'issue', issue.number);
  }
}

async function readGitHubIssue(call: BridgeCall, { host, repository }: IssuePlace, number: number): Promise<IssueDetails> {
  const issue = (await runJson(call, 'github', ['api', `repos/${repository}/issues/${number}`, '--hostname', host])) as GitHubIssue;
  // GitHub's issues API gives its pull requests too.
  if (issue.pull_request) throw new UserError(`#${number} is a pull request on GitHub, not an issue.`);
  return {
    number: issue.number,
    url: issue.html_url,
    title: issue.title,
    state: issue.state === 'closed' ? 'closed' : 'open',
    labels: issue.labels.flatMap((label) => (typeof label === 'string' ? [label] : label.name ? [label.name] : [])),
    author: issue.user?.login ?? 'ghost',
    ...timeOf(issue.created_at),
    body: issue.body ?? '',
    commentCount: issue.comments,
  };
}

async function readGitLabIssue(call: BridgeCall, place: IssuePlace, number: number): Promise<IssueDetails> {
  const issue = (await runJson(call, 'gitlab', onGitLab(place.gitLab, place.repository, ['api', `projects/${encodeURIComponent(place.repository)}/issues/${number}`]), workingCopyOf(place.gitLab))) as GitLabIssue;
  return {
    number: issue.iid,
    url: issue.web_url,
    title: issue.title,
    state: issue.state === 'closed' ? 'closed' : 'open',
    labels: issue.labels,
    author: issue.author?.username ?? 'ghost',
    ...timeOf(issue.created_at),
    body: issue.description ?? '',
    commentCount: issue.user_notes_count,
  };
}
