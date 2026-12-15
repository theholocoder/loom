// Listing a Project's open issues for the issue picker, through its Forge's
// CLI and the user's login (ADR 0002): `gh issue list` or `glab issue list`
// on the repository `origin` is on. Any open issue, not only the user's.
// And reading one, for the Issue Panel: `gh api` or `glab api` on its issue
// and its first comments, oldest first.
// A search that names an issue (its number, or its URL pasted) reads that
// issue, whatever its state, rather than looking for the words.
import { UserError } from '../../shared/errors';
import type { ForgeKind, ForgeStatus, Issue, IssueDetails } from '../../shared/api';
import { FORGE_CLI } from '../../shared/api';
import type { BridgeCall } from '../environments/exec';
import { forgeItemNamed, isPageOf, isWebLink, type ForgeItemName } from './merge-requests';
import { runJson, runJsonList } from './forge-cli';
import { timeOf } from './merge-request-activity';

const ISSUES_LISTED = 100;
const COMMENTS_READ = 100;

/** The Project's Forge, for issues: its kind, host and repository. Rejects a Forge not checked yet, or off. */
function issueForge(forge: ForgeStatus | undefined): { kind: ForgeKind; host: string; repository: string } {
  if (forge?.state === 'unknown') throw new UserError("Loom hasn't checked this Project's Forge yet.");
  if (forge?.state !== 'available' || !forge.kind || !forge.host || !forge.repository) throw new UserError("Issues need the Project's Forge, which is off.");
  return { kind: forge.kind, host: forge.host, repository: forge.repository };
}

/**
 * The issues the picker shows for `search`: the open ones it finds; when it
 * is an issue's number, that issue first, whatever its state; when it is an
 * issue's URL, only that issue. Rejects a URL that isn't one of the
 * repository's issues.
 */
export async function searchIssues(call: BridgeCall, status: ForgeStatus, checkoutPath: string, search?: string): Promise<Issue[]> {
  // A Forge that's off says so first, before what the search names.
  issueForge(status);
  const named = search === undefined ? undefined : issueNamed(search);
  if (named?.url) return [pickable(await readNamedIssue(call, status, checkoutPath, named))];
  if (!named) {
    if (search !== undefined && isWebLink(search.trim())) throw new UserError(`${search.trim()} isn't an issue's page.`);
    return listIssues(call, status, checkoutPath, search);
  }
  const [read, listed] = await Promise.all([
    // Not an issue: only the words are searched for. A Forge that can't be reached fails the list too.
    readIssue(call, status, checkoutPath, named.number).then(pickable, () => undefined),
    listIssues(call, status, checkoutPath, search),
  ]);
  return read ? [read, ...listed.filter((issue) => issue.number !== read.number)] : listed;
}

/** An issue as the user or the agent names it: `12`, `#12`, or its URL (`…/issues/12`, GitLab's `…/-/issues/12` or `…/-/work_items/12`). */
export function issueNamed(text: unknown): ForgeItemName | undefined {
  return forgeItemNamed(text, '#', ['issues', 'work_items']);
}

export function issueNamedOrRefused(text: unknown): ForgeItemName {
  const named = issueNamed(text);
  if (!named) throw new UserError('Name an issue by its number, such as 12, or by its URL.');
  return named;
}

/** Reads the issue `named` names, in any state; rejects a URL that isn't one of the repository's issues. */
export async function readNamedIssue(call: BridgeCall, status: ForgeStatus | undefined, workingCopy: string, named: ForgeItemName): Promise<IssueDetails> {
  const elsewhere = () => new UserError(`${named.url} isn't an issue of this Project's repository.`);
  // Another repository's is refused before reading this one's issue of the same number.
  if (named.url && !inRepository(named.url, issueForge(status).repository)) throw elsewhere();
  const found = await readIssue(call, status, workingCopy, named.number);
  // GitLab gives an issue's page as `…/-/issues/<n>`, whichever page of it was given.
  if (named.url && !isPageOf(named.url.replace(/\/work_items\//i, '/issues/'), found.url)) throw elsewhere();
  return found;
}

/** Whether `url`'s path is in `repository` (`owner/name`, or a GitLab group path), whatever its host and the path it is served under. */
function inRepository(url: string, repository: string): boolean {
  try {
    return new URL(url).pathname.toLowerCase().includes(`/${repository.toLowerCase()}/`);
  } catch {
    return false;
  }
}

/** An issue read, as the picker lists it. */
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
  const { listed } = await runJsonList(call, forge.kind, ISSUES_LISTED, argsOf, forge.kind === 'gitlab' ? checkoutPath : undefined);
  if (!Array.isArray(listed)) throw new Error(`${cli} issue list printed something other than a list.`);
  return listed
    .filter((item: unknown): item is Record<string, unknown> => typeof item === 'object' && item !== null)
    .map((item) =>
      forge.kind === 'github'
        ? { number: Number(item.number), title: String(item.title ?? ''), body: String(item.body ?? ''), url: String(item.url ?? '') }
        : { number: Number(item.iid), title: String(item.title ?? ''), body: String(item.description ?? ''), url: String(item.web_url ?? '') },
    )
    // Skips what Loom couldn't link a Session to.
    .filter((issue) => Number.isInteger(issue.number) && issue.number > 0 && /^https?:\/\//i.test(issue.url));
}

/** An issue as GitHub's REST API gives it, of what Loom reads. */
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
  /** Set when it is a pull request. */
  pull_request?: unknown;
}

/** An issue as GitLab's REST API gives it, of what Loom reads. */
interface GitLabIssue {
  iid: number;
  web_url: string;
  title: string;
  /** `opened` or `closed`. */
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

/** Reads issue `number` from `forge`, in any state, running glab in `workingCopy`; rejects when the Forge can't say. */
export async function readIssue(call: BridgeCall, status: ForgeStatus | undefined, workingCopy: string, number: number): Promise<IssueDetails> {
  const forge = issueForge(status);
  if (forge.kind === 'github') {
    const path = `repos/${forge.repository}/issues/${number}`;
    const run = (target: string) => runJson(call, 'github', ['api', target, '--hostname', forge.host]);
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
  // glab resolves the host from the working copy, knowing the SSH/web host mapping.
  const path = `projects/${encodeURIComponent(forge.repository)}/issues/${number}`;
  const run = (args: string[]) => runJson(call, 'gitlab', args, workingCopy);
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
