import { randomUUID } from 'node:crypto';
import { FORGE_CLI, type ForgeKind, type ForgeLink, type ForgeStatus, type MergeRequestState } from '../../shared/api';
import type { BridgeCall } from '../environments/exec';
import { UserError, withDetails } from '../../shared/errors';
import { runForgeCli } from './forge-cli';

const MERGE_REQUEST_TIMEOUT_MS = 20_000;
const MERGE_TIMEOUT_MS = 60_000;
const WRITE_TIMEOUT_MS = 30_000;

export interface FoundMergeRequest extends ForgeLink {
  state: MergeRequestState;
  branch: string;
}

export async function findMergeRequest(call: BridgeCall, forge: ForgeStatus | undefined, workingCopy: string, branch: string): Promise<FoundMergeRequest | undefined> {
  const { kind, repo } = mergeRequestForge(forge);
  const args =
    kind === 'github'
      ? ['pr', 'list', ...repo, '--head', branch, '--state', 'open', '--json', 'number,url,state,headRefName', '--limit', '20']
      : ['mr', 'list', '--source-branch', branch, '--output', 'json', '--per-page', '20'];
  const listed = await run(call, kind, args, workingCopy);
  if (!Array.isArray(listed)) throw new Error(`${FORGE_CLI[kind]} ${args[0]} list printed something other than a list.`);
  return listed
    .map((item) => mergeRequestOf(kind, item))
    .filter((found): found is FoundMergeRequest => !!found && found.state === 'open' && found.branch === branch)
    .sort((a, b) => a.number - b.number)[0];
}

export async function viewMergeRequest(call: BridgeCall, forge: ForgeStatus | undefined, workingCopy: string, number: number): Promise<FoundMergeRequest> {
  const { kind, repo } = mergeRequestForge(forge);
  const args = kind === 'github' ? ['pr', 'view', String(number), ...repo, '--json', 'number,url,state,headRefName'] : ['mr', 'view', String(number), '--output', 'json'];
  const found = mergeRequestOf(kind, await run(call, kind, args, workingCopy));
  if (!found || found.number !== number) throw new Error(`${FORGE_CLI[kind]} ${args[0]} view printed something unexpected.`);
  return found;
}

export async function squashAndMerge(call: BridgeCall, forge: ForgeStatus | undefined, workingCopy: string, number: number, { title, head }: { title: string; head: string }): Promise<void> {
  const { kind, repo } = mergeRequestForge(forge);
  // The title is the user's own text, & and all: gh and glab install as executables, not the .cmd shims cmd.exe would split it in.
  const args =
    kind === 'github'
      ? ['pr', 'merge', String(number), ...repo, '--squash', '--subject', title, '--match-head-commit', head]
      : ['mr', 'merge', String(number), '--squash', '--squash-message', title, '--sha', head, '--yes'];
  await runForgeCli(call, kind, args, MERGE_TIMEOUT_MS, workingCopy);
}

export interface SquashCommit {
  title: string;
  description: string;
  head: string;
}

export interface ForgeEnvironment {
  request: BridgeCall;
  tempDir(): string;
}

export async function autoMerge(
  { request, tempDir }: ForgeEnvironment,
  forge: ForgeStatus | undefined,
  workingCopy: string,
  number: number,
  { title, description, head }: SquashCommit,
  by: 'loom' | 'forge',
  stillWanted: () => boolean,
): Promise<boolean> {
  const { kind, repo } = mergeRequestForge(forge);
  const file = `${tempDir()}/loom-merges/${randomUUID()}.md`;
  const text = kind === 'github' ? description : [title, description].filter(Boolean).join('\n\n');
  await request('files.write', WRITE_TIMEOUT_MS, { path: file, data: Buffer.from(text, 'utf8').toString('base64') });
  // GitLab before 17.11 knows only merge_when_pipeline_succeeds.
  const later = kind === 'github' ? ['--auto'] : ['-F', 'auto_merge=true', '-F', 'merge_when_pipeline_succeeds=true'];
  const args = [
    ...(kind === 'github'
      ? ['pr', 'merge', String(number), ...repo, '--squash', '--subject', title, '--body-file', file, '--match-head-commit', head]
      : ['api', `${gitLabMergeRequest(forge!.repository!, number)}/merge`, '--method', 'PUT', '-F', 'squash=true', '-F', `squash_commit_message=@${file}`, '-f', `sha=${head}`]),
    ...(by === 'forge' ? later : []),
  ];
  if (!stillWanted()) return false;
  await runForgeCli(request, kind, args, MERGE_TIMEOUT_MS, workingCopy);
  return true;
}

export async function cancelForgeMerge(call: BridgeCall, forge: ForgeStatus | undefined, workingCopy: string, number: number): Promise<void> {
  const { kind, repo } = mergeRequestForge(forge);
  const run = (args: string[]) => runForgeCli(call, kind, args, MERGE_TIMEOUT_MS, workingCopy);
  if (kind === 'gitlab') {
    const { stdout } = await run(['api', `${gitLabMergeRequest(forge!.repository!, number)}/cancel_merge_when_pipeline_succeeds`, '--method', 'POST']);
    // GitLab answers a refusal with a success status, its own in the body: 406 when nothing was set to merge.
    const { status, message, http_status: code } = JSON.parse(stdout || '{}') as { status?: string; message?: string; http_status?: number };
    if (status === 'error' && code !== 406) throw new Error(message ?? "GitLab didn't cancel the merge.");
    return;
  }
  const { host, repository } = forge as { host: string; repository: string };
  const [owner, name] = repository.split('/');
  const { stdout } = await run(['api', 'graphql', '--hostname', host, '-f', `query=${GITHUB_MERGE_STATE}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${number}`]);
  const { id, isInMergeQueue, autoMergeRequest } = (JSON.parse(stdout) as GitHubMergeState).data.repository.pullRequest;
  // gh pr merge --disable-auto succeeds without doing anything on a queued pull request.
  if (isInMergeQueue) await run(['api', 'graphql', '--hostname', host, '-f', `query=${GITHUB_DEQUEUE}`, '-f', `id=${id}`]);
  if (autoMergeRequest) await run(['pr', 'merge', String(number), ...repo, '--disable-auto']);
}

interface GitHubMergeState {
  data: { repository: { pullRequest: { id: string; isInMergeQueue: boolean; autoMergeRequest: object | null } } };
}

const GITHUB_MERGE_STATE = 'query MergeState($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { id isInMergeQueue autoMergeRequest { enabledAt } } } }';
const GITHUB_DEQUEUE = 'mutation($id: ID!) { dequeuePullRequest(input: { id: $id }) { clientMutationId } }';

function gitLabMergeRequest(repository: string, number: number): string {
  return `projects/${encodeURIComponent(repository)}/merge_requests/${number}`;
}

const THREAD_ID = /^[\w=-]+$/;

export async function replyToReviewThread(call: BridgeCall, forge: ForgeStatus | undefined, workingCopy: string, tempDir: string, number: number, thread: string, body: string): Promise<void> {
  const { kind, host, repository } = threadForge(forge, thread);
  const file = `${tempDir}/loom-replies/${randomUUID()}.md`;
  await call('files.write', WRITE_TIMEOUT_MS, { path: file, data: Buffer.from(body, 'utf8').toString('base64') });
  // `-F name=@file`: both CLIs read the field's value from the file.
  const args =
    kind === 'github'
      ? ['api', 'graphql', '--hostname', host, '-f', `query=${GITHUB_REPLY}`, '-f', `thread=${thread}`, '-F', `body=@${file}`]
      : ['api', `${gitLabDiscussion(repository, number, thread)}/notes`, '--method', 'POST', '-F', `body=@${file}`];
  await runForgeCli(call, kind, args, MERGE_REQUEST_TIMEOUT_MS, workingCopy);
}

export async function resolveReviewThread(call: BridgeCall, forge: ForgeStatus | undefined, workingCopy: string, number: number, thread: string): Promise<void> {
  const { kind, host, repository } = threadForge(forge, thread);
  const args =
    kind === 'github'
      ? ['api', 'graphql', '--hostname', host, '-f', `query=${GITHUB_RESOLVE}`, '-f', `thread=${thread}`]
      : ['api', gitLabDiscussion(repository, number, thread), '--method', 'PUT', '-F', 'resolved=true'];
  await runForgeCli(call, kind, args, MERGE_REQUEST_TIMEOUT_MS, workingCopy);
}

const GITHUB_REPLY = 'mutation($thread: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $thread, body: $body }) { comment { url } } }';
const GITHUB_RESOLVE = 'mutation($thread: ID!) { resolveReviewThread(input: { threadId: $thread }) { thread { isResolved } } }';

function threadForge(forge: ForgeStatus | undefined, thread: string): { kind: ForgeKind; host: string; repository: string } {
  const { kind } = mergeRequestForge(forge);
  if (!THREAD_ID.test(thread)) throw new Error(`${JSON.stringify(thread)} isn't a review thread of this Merge request.`);
  return { kind, host: forge!.host!, repository: forge!.repository! };
}

function gitLabDiscussion(repository: string, number: number, thread: string): string {
  return `${gitLabMergeRequest(repository, number)}/discussions/${thread}`;
}

export function mergeRequestForge(forge: ForgeStatus | undefined): { kind: ForgeKind; repo: string[] } {
  if (forge?.state === 'unknown') throw new UserError("Loom hasn't checked this Project's Forge yet.");
  if (forge?.state !== 'available' || !forge.kind || !forge.host || !forge.repository) throw new UserError("Merge requests need the Project's Forge, which is off.");
  // glab resolves the repository from the working copy it runs in, knowing the SSH/web host mapping.
  return { kind: forge.kind, repo: forge.kind === 'github' ? ['--repo', `${forge.host}/${forge.repository}`] : [] };
}

async function run(call: BridgeCall, kind: ForgeKind, args: string[], workingCopy: string): Promise<unknown> {
  const { stdout } = await runForgeCli(call, kind, args, MERGE_REQUEST_TIMEOUT_MS, workingCopy);
  try {
    return JSON.parse(stdout || 'null');
  } catch {
    throw new Error(withDetails(`${FORGE_CLI[kind]} ${args[0]} ${args[1]} printed something other than JSON`, stdout.slice(0, 200)));
  }
}

function mergeRequestOf(kind: ForgeKind, value: unknown): FoundMergeRequest | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const item = value as Record<string, unknown>;
  const raw =
    kind === 'github'
      ? { number: item.number, url: item.url, state: String(item.state ?? '').toLowerCase(), branch: item.headRefName }
      : // glab's `locked` is an open merge request being merged.
        { number: item.iid, url: item.web_url, state: item.state === 'opened' || item.state === 'locked' ? 'open' : String(item.state ?? ''), branch: item.source_branch };
  const number = Number(raw.number);
  const url = String(raw.url ?? '');
  if (!Number.isInteger(number) || number <= 0 || !/^https?:\/\//i.test(url)) return undefined;
  const state: MergeRequestState = raw.state === 'open' ? 'open' : raw.state === 'merged' ? 'merged' : 'closed';
  return { number, url, state, branch: String(raw.branch ?? '') };
}

export interface ForgeItemName {
  number: number;
  url?: string;
}

export function forgeItemNamed(text: unknown, marks: string, pages: string[]): ForgeItemName | undefined {
  if (typeof text !== 'string' && typeof text !== 'number') return undefined;
  const trimmed = String(text).trim();
  const plain = new RegExp(`^[${marks}]?(\\d+)$`).exec(trimmed);
  if (plain) return Number(plain[1]) > 0 ? { number: Number(plain[1]) } : undefined;
  if (!isWebLink(trimmed)) return undefined;
  const inUrl = new RegExp(`/(?:${pages.join('|')})/(\\d+)(?:[/?#]|$)`).exec(trimmed);
  return inUrl && Number(inUrl[1]) > 0 ? { number: Number(inUrl[1]), url: trimmed } : undefined;
}

export function isWebLink(text: string): boolean {
  return /^https?:\/\//i.test(text);
}

export function mergeRequestNamed(text: unknown): ForgeItemName | undefined {
  return forgeItemNamed(text, '#!', ['pull', 'pulls', 'merge_requests']);
}

export function isPageOf(given: string, found: string): boolean {
  const normal = (url: string) => url.toLowerCase().replace(/[?#].*$/, '').replace(/\/+$/, '');
  const a = normal(given);
  const b = normal(found);
  return a === b || a.startsWith(`${b}/`);
}
