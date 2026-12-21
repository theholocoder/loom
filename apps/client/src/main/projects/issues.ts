import { UserError } from '../../shared/errors';
import type { ForgeKind, ForgeStatus, Issue, IssueDetails } from '../../shared/api';
import { FORGE_CLI } from '../../shared/api';
import type { BridgeCall } from '../environments/exec';
import { forgeItemNamed, isPageOf, isWebLink, type ForgeItemName } from './merge-requests';
import { onGitLab, runJson, runJsonList, workingCopyOf, type GitLabPlace } from './forge-cli';
import { timeOf } from './merge-request-activity';

const ISSUES_LISTED = 100;
const COMMENTS_READ = 100;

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

interface GitHubIssueComment {
  html_url: string;
  body?: string | null;
  user?: { login: string } | null;
  created_at?: string;
}

interface GitLabIssueNote {
  id: number;
  body: string;
  system: boolean;
  author?: { username: string } | null;
  created_at?: string;
}

export async function readIssue(call: BridgeCall, status: ForgeStatus | undefined, workingCopy: string, number: number): Promise<IssueDetails> {
  const forge = issueForge(status);
  return forge.kind === 'github' ? readGitHubIssue(call, forge.host, forge.repository, number) : readGitLabIssue(call, forge.repository, { workingCopy }, number);
}

export function readIssueOn(call: BridgeCall, { kind, host }: { kind: ForgeKind; host: string }, repository: string, number: number): Promise<IssueDetails> {
  return kind === 'github' ? readGitHubIssue(call, host, repository, number) : readGitLabIssue(call, repository, { host }, number);
}

async function readGitHubIssue(call: BridgeCall, host: string, repository: string, number: number): Promise<IssueDetails> {
  const path = `repos/${repository}/issues/${number}`;
  const run = (target: string) => runJson(call, 'github', ['api', target, '--hostname', host]);
  const [issue, comments] = (await issueAndComments(run(path), run(`${path}/comments?per_page=${COMMENTS_READ}`))) as [GitHubIssue, GitHubIssueComment[]];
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
    comments: comments.map((comment) => ({ author: comment.user?.login ?? 'ghost', body: comment.body ?? '', ...timeOf(comment.created_at), url: comment.html_url })),
  };
}

async function readGitLabIssue(call: BridgeCall, repository: string, place: GitLabPlace, number: number): Promise<IssueDetails> {
  const path = `projects/${encodeURIComponent(repository)}/issues/${number}`;
  const run = (args: string[]) => runJson(call, 'gitlab', onGitLab(place, repository, args), workingCopyOf(place));
  const [issue, notes] = (await issueAndComments(run(['api', path]), run(['api', `${path}/notes`, '--method', 'GET', '-f', 'sort=asc', '-f', 'order_by=created_at', '-f', `per_page=${COMMENTS_READ}`]))) as [GitLabIssue, GitLabIssueNote[]];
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
    comments: notes.filter((note) => !note.system).map((note) => ({ author: note.author?.username ?? 'ghost', body: note.body, ...timeOf(note.created_at), url: `${issue.web_url}#note_${note.id}` })),
  };
}

async function issueAndComments(issue: Promise<unknown>, comments: Promise<unknown>): Promise<[unknown, unknown]> {
  comments.catch(() => undefined);
  return [await issue, await comments];
}
