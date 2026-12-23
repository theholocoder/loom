import { UserError, withDetails } from '../../shared/errors';
import { exec, isNotFound, type BridgeCall, type ExecResult } from '../environments/exec';
import { BridgeRequestError } from '../environments/bridge-connection';
import { commandFailure, describeFailure } from '../environments/failures';
import { expandHome } from '../environments/folders';
import { GIT_TIMEOUT_MS } from '../projects/forge';
import type { Branches, EndedBranch, ExistingBranch, ExistingWorktree, UnsavedWork } from '../../shared/api';
import { checkWorktreeRoot } from '../../shared/settings';
import { branchName } from '../../shared/branches';
import { samePath, within } from '../../shared/paths';

export interface GitEnvironment extends GitRunner {
  home(): string | undefined;
}

export interface GitRunner {
  label: string;
  request: BridgeCall;
}

export interface WorktreePlace {
  projectName: string;
  branchPrefix: string;
  root: string;
}

export interface NewWorktree extends WorktreePlace {
  checkout: string;
  branch: ({ new: string } & ({ base?: ExistingBranch; copyOf?: undefined } | { copyOf: string; base?: undefined })) | { existing: ExistingBranch };
  defaultBranch?: string;
  at?: string;
  fetched?: Fetched;
}

export const FETCH_TIMEOUT_MS = 120_000;
const COPY_TIMEOUT_MS = 5 * 60_000;
const COPY_LAST_FILE_GRACE_MS = 60_000;
/** Removing a worktree deletes every file in it, ignored ones such as a `node_modules` included: slow on a loaded machine, on Windows and in WSL. */
const WORKTREE_REMOVE_TIMEOUT_MS = 10 * 60_000;
const MAX_SUFFIX = 100;

export function diffBaseConfigKey(branch: string): string {
  return `branch.${branch}.loomBase`;
}

export type WorktreeProgress = { fetched: Fetched } | { creating: string };

export async function createWorktree(environment: GitEnvironment, worktree: NewWorktree, progress: (event: WorktreeProgress) => void = () => {}): Promise<{ path: string; branch: string }> {
  const { checkout } = worktree;
  const place = { ...worktree, root: expandRoot(environment, worktree.root) };
  let branch: string;
  let path: string;
  let created: boolean;
  if ('new' in worktree.branch) {
    await checkBranchName(environment, worktree.branch.new);
    const { copyOf } = worktree.branch;
    const fetched: Fetched = copyOf !== undefined ? { state: 'none' } : (worktree.fetched ?? (await tryFetchOrigin(environment, checkout)));
    progress({ fetched });
    const { from, base } = copyOf !== undefined ? await startOfCopy(environment, copyOf) : await startOfBranch(environment, worktree, worktree.branch.base, fetched);
    ({ branch, path } = worktree.at ? { branch: worktree.branch.new, path: worktree.at } : await freeName(environment, checkout, place, worktree.branch.new));
    progress({ creating: branch });
    await gitOrThrow(environment, ['-C', checkout, 'worktree', 'add', '--quiet', '--no-track', '-b', branch, path, from], "Couldn't create the worktree");
    created = true;
    if (base) await git(environment, ['-C', checkout, 'config', '--local', diffBaseConfigKey(branch), base]).catch(() => {});
  } else {
    const { name, remote } = worktree.branch.existing;
    branch = name;
    const fetched: Fetched = remote ? await tryFetchOrigin(environment, checkout) : { state: 'none' };
    progress({ fetched });
    progress({ creating: name });
    const local = await hasRef(environment, checkout, refOf({ name, remote: false }));
    if (!local && !(remote && (await hasRef(environment, checkout, refOf({ name, remote: true }))))) throw missingBranch(worktree.branch.existing, fetched);
    let holder = (await worktreesOf(environment, checkout)).find((listed) => listed.branch === name);
    // A worktree deleted outside git still holds its branch until git forgets it.
    if (holder && canPrune(holder)) {
      await gitOrThrow(environment, ['-C', checkout, 'worktree', 'prune'], "Couldn't prune the deleted worktrees");
      holder = (await worktreesOf(environment, checkout)).find((listed) => listed.branch === name);
    }
    if (holder) throw new UserError(`"${name}" is checked out in ${holder.path}; work there instead`);
    path = worktree.at ?? (await freeFolder(environment, place, name));
    if (local && remote) await catchUpWithOrigin(environment, checkout, name);
    const add = local ? [path, name] : ['--track', '-b', name, path, `origin/${name}`];
    await gitOrThrow(environment, ['-C', checkout, 'worktree', 'add', '--quiet', ...add], "Couldn't create the worktree");
    created = !local;
  }
  try {
    if ('new' in worktree.branch && worktree.branch.copyOf !== undefined) await copyUncommitted(environment, worktree.branch.copyOf, path);
    await copyIncluded(environment, checkout, path);
  } catch (error) {
    await removeWorktree(environment, { checkout, path, force: true }).catch(() => {});
    if (created) await git(environment, ['-C', checkout, 'branch', '-D', branch]).catch(() => {});
    throw error;
  }
  return { path, branch };
}

async function catchUpWithOrigin(environment: GitRunner, checkout: string, name: string): Promise<void> {
  const [here, there] = [refOf({ name, remote: false }), refOf({ name, remote: true })];
  if ((await git(environment, ['-C', checkout, 'merge-base', '--is-ancestor', here, there])).exitCode !== 0) return;
  await gitOrThrow(environment, ['-C', checkout, 'update-ref', here, there], `Couldn't bring "${name}" up to date with origin`);
}

async function startOfBranch(environment: GitRunner, { checkout, defaultBranch }: NewWorktree, wanted: ExistingBranch | undefined, fetched: Fetched): Promise<{ from: string; base: string }> {
  const picked = wanted ?? (await defaultBase(environment, checkout, fetched, defaultBranch));
  if (!picked) throw new UserError("There's no branch to start the worktree from: commit on a branch first");
  if (!(await hasRef(environment, checkout, refOf(picked)))) throw missingBranch(picked, fetched);
  return { from: refOf(picked), base: branchName(picked) };
}

async function startOfCopy(environment: GitRunner, worktree: string): Promise<{ from: string; base?: string }> {
  const head = await gitOrThrow(environment, ['-C', worktree, 'rev-parse', '--verify', 'HEAD^{commit}'], "Couldn't read the worktree to copy");
  const branch = await git(environment, ['-C', worktree, 'symbolic-ref', '--quiet', '--short', 'HEAD']);
  const base = branch.exitCode === 0 ? await git(environment, ['-C', worktree, 'config', '--get', diffBaseConfigKey(branch.stdout.trim())]) : undefined;
  return { from: head.stdout.trim(), ...(base?.exitCode === 0 && { base: base.stdout.trim() }) };
}

export async function listBranches(environment: GitRunner, checkout: string, defaultBranch?: string): Promise<Branches> {
  const fetched = await tryFetchOrigin(environment, checkout);
  const base = await defaultBase(environment, checkout, fetched, defaultBranch);
  const { local, remote } = await branchesOf(environment, checkout);
  const all = await worktreesOf(environment, checkout);
  const head = await git(environment, ['-C', checkout, 'symbolic-ref', '--quiet', '--short', 'HEAD']);
  const checkoutBranch = head.exitCode === 0 ? head.stdout.trim() : '';
  const busy = new Set(all.flatMap((worktree) => (worktree.branch ? [worktree.branch] : [])));
  const locals = new Set(local);
  return {
    ...(base && { defaultBase: base }),
    bases: [...remote.map((name) => ({ name, remote: true })), ...local.map((name) => ({ name, remote: false }))],
    existing: [
      ...local.filter((name) => !busy.has(name)).map((name) => ({ name, remote: false })),
      ...remote.filter((name) => !locals.has(name)).map((name) => ({ name, remote: true })),
    ],
    worktrees: workable(all, checkout)
      .filter((worktree) => !worktree.locked)
      .map(({ path, branch }) => (branch ? { path, branch } : { path })),
    ...(checkoutBranch && { checkoutBranch }),
    ...(fetched.state === 'failed' && { fetchError: `Couldn't fetch origin: ${fetched.error}` }),
  };
}

export async function findWorktree(environment: GitRunner, checkout: string, path: string, projectName: string): Promise<ExistingWorktree> {
  const found = workable(await worktreesOf(environment, checkout), checkout).find((worktree) => worktree.path === path);
  if (!found) throw new UserError(`${path} isn't a worktree of "${projectName}"`);
  if (found.locked) throw new UserError(`${path} is locked; unlock it with \`git worktree unlock\` to work in it`);
  return found.branch ? { path, branch: found.branch } : { path };
}

export async function worktreesUnder(environment: GitRunner, checkout: string, root: string): Promise<ExistingWorktree[]> {
  const under = (await worktreesOf(environment, checkout)).filter((worktree) => !worktree.main && !worktree.locked && worktree.path !== checkout && within(worktree.path, root));
  const left = await Promise.all(under.map(async (worktree) => (worktree.prunable ? pathExists(environment, worktree.path) : !worktree.unusable)));
  return under.filter((_, i) => left[i]).map(({ path, branch }) => (branch ? { path, branch } : { path }));
}

interface ListedWorktree extends ExistingWorktree {
  main: boolean;
  unusable: boolean;
  locked: boolean;
  prunable: boolean;
}

async function worktreesOf(environment: GitRunner, checkout: string): Promise<ListedWorktree[]> {
  const list = await gitOrThrow(environment, ['-C', checkout, 'worktree', 'list', '--porcelain', '-z'], "Couldn't list the worktrees");
  const worktrees: ListedWorktree[] = [];
  for (const line of list.stdout.split('\0')) {
    const current = worktrees.at(-1);
    if (line.startsWith('worktree ')) worktrees.push({ path: line.slice('worktree '.length), main: worktrees.length === 0, unusable: false, locked: false, prunable: false });
    else if (!current) continue;
    else if (line.startsWith('branch refs/heads/')) current.branch = line.slice('branch refs/heads/'.length);
    else if (line === 'bare') current.unusable = true;
    else if (line === 'prunable' || line.startsWith('prunable ')) current.unusable = current.prunable = true;
    else if (line === 'locked' || line.startsWith('locked ')) current.locked = true;
  }
  return worktrees;
}

function workable(worktrees: ListedWorktree[], checkout: string): ListedWorktree[] {
  return worktrees.filter((worktree) => !worktree.main && !worktree.unusable && worktree.path !== checkout);
}

async function branchesOf(environment: GitRunner, checkout: string): Promise<{ local: string[]; remote: string[] }> {
  const refs = await gitOrThrow(environment, ['-C', checkout, 'for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes/origin'], "Couldn't list the branches");
  const local: string[] = [];
  const remote: string[] = [];
  for (const ref of refs.stdout.split('\n').filter(Boolean)) {
    if (ref.startsWith('refs/heads/')) local.push(ref.slice('refs/heads/'.length));
    else if (ref !== 'refs/remotes/origin/HEAD') remote.push(ref.slice('refs/remotes/origin/'.length));
  }
  return { local: local.sort(), remote: remote.sort() };
}

export async function unsavedWork(environment: GitEnvironment, path: string): Promise<UnsavedWork | undefined> {
  const status = await gitOrThrow(environment, ['-C', path, 'status', '--porcelain'], "Couldn't check the worktree for changes");
  const unpushed = await unpushedCommits(environment, path, 'HEAD');
  const branch = await git(environment, ['-C', path, 'symbolic-ref', '--quiet', 'HEAD']);
  const work = { uncommitted: status.stdout.trim() !== '', unpushedCommits: unpushed, detached: branch.exitCode !== 0 };
  return work.uncommitted || work.unpushedCommits > 0 ? work : undefined;
}

export async function commitWork(environment: GitEnvironment, path: string, message: string): Promise<void> {
  const status = await gitOrThrow(environment, ['-C', path, 'status', '--porcelain'], "Couldn't check the worktree for changes");
  if (status.stdout.trim() === '') return;
  await gitOrThrow(environment, ['-C', path, 'add', '--all'], "Couldn't stage the worktree's changes");
  await gitOrThrow(environment, ['-C', path, 'commit', '--quiet', '--no-verify', '-m', message], "Couldn't commit the worktree's changes");
}

export async function removeWorktree(environment: GitRunner, { checkout, path, force }: { checkout: string; path: string; force: boolean }): Promise<void> {
  if (!(await pathExists(environment, path))) {
    await gitOrThrow(environment, ['-C', checkout, 'worktree', 'prune'], "Couldn't forget the missing worktree");
    return;
  }
  if (await halfDeleted(environment, checkout, path)) {
    await deleteFiles(environment, path);
    await gitOrThrow(environment, ['-C', checkout, 'worktree', 'prune'], "Couldn't forget the deleted worktree");
    return;
  }
  await gitOrThrow(environment, ['-C', checkout, 'worktree', 'remove', ...(force ? ['--force'] : []), path], "Couldn't remove the worktree", WORKTREE_REMOVE_TIMEOUT_MS);
}

export async function isWorkingTree(environment: GitRunner, path: string): Promise<boolean> {
  return pathExists(environment, `${path}/.git`);
}

function canPrune(worktree: ListedWorktree): boolean {
  return worktree.prunable && !worktree.locked;
}

async function halfDeleted(environment: GitRunner, checkout: string, path: string): Promise<boolean> {
  if (await isWorkingTree(environment, path)) return false;
  const listed = (await worktreesOf(environment, checkout)).find((worktree) => samePath(worktree.path, path));
  return !listed || canPrune(listed);
}

async function deleteFiles(environment: GitRunner, path: string): Promise<void> {
  try {
    await environment.request('files.remove', WORKTREE_REMOVE_TIMEOUT_MS, { path });
  } catch (error) {
    throw new Error(`Couldn't delete what is left of the worktree: ${(error as Error).message}`, { cause: error });
  }
}

export async function isCheckedOut(environment: GitRunner, checkout: string, name: string): Promise<boolean> {
  return (await worktreesOf(environment, checkout)).some((worktree) => !worktree.prunable && worktree.branch === name);
}

export async function keptBranch(environment: GitRunner, checkout: string, name: string, merged?: string): Promise<EndedBranch> {
  const ref = refOf({ name, remote: false });
  if (!(await hasRef(environment, checkout, ref))) return { state: 'gone' };
  if (await isCheckedOut(environment, checkout, name)) return { state: 'checked-out' };
  const mergedHere = merged && /^[0-9a-f]{7,64}$/.test(merged) && (await hasRef(environment, checkout, merged)) ? [merged] : [];
  return { state: 'kept', unpushedCommits: await unpushedCommits(environment, checkout, ref, mergedHere) };
}

async function unpushedCommits(environment: GitRunner, dir: string, rev: string, alsoIn: string[] = []): Promise<number> {
  const counted = await gitOrThrow(environment, ['-C', dir, 'rev-list', '--count', rev, '--not', '--remotes', ...alsoIn], "Couldn't check for unpushed commits");
  return Number(counted.stdout.trim()) || 0;
}

export async function deleteBranch(environment: GitRunner, checkout: string, name: string): Promise<boolean> {
  if (!(await hasRef(environment, checkout, refOf({ name, remote: false })))) return false;
  await gitOrThrow(environment, ['-C', checkout, 'branch', '-D', name], `Couldn't delete the branch ${name}`);
  return true;
}

// An origin/ ref from an earlier fetch survives the branch's deletion there, so origin itself is asked.
export async function branchWhere(environment: GitRunner, checkout: string, name: string): Promise<'local' | 'origin' | 'gone'> {
  if (await hasRef(environment, checkout, refOf({ name, remote: false }))) return 'local';
  if ((await git(environment, ['-C', checkout, 'remote', 'get-url', 'origin'])).exitCode !== 0) return 'gone';
  const asked = await git(environment, ['-C', checkout, 'ls-remote', '--exit-code', '--heads', 'origin', `refs/heads/${name}`], FETCH_TIMEOUT_MS);
  if (asked.exitCode === 0) return 'origin';
  if (asked.exitCode === 2) return 'gone';
  if (await hasRef(environment, checkout, refOf({ name, remote: true }))) return 'origin';
  throw new UserError(withDetails(`Couldn't reach origin to look for the branch "${name}", which is gone here: try again once it can be reached.`, describeFailure('git', asked)));
}

export type Fetched = { state: 'fetched' } | { state: 'failed'; error: string } | { state: 'none' };

export async function tryFetchOrigin(environment: GitRunner, checkout: string): Promise<Fetched> {
  if ((await git(environment, ['-C', checkout, 'remote', 'get-url', 'origin'])).exitCode !== 0) return { state: 'none' };
  const result = await git(environment, ['-C', checkout, 'fetch', '--quiet', 'origin'], FETCH_TIMEOUT_MS);
  return result.exitCode === 0 ? { state: 'fetched' } : { state: 'failed', error: describeFailure('git', result) };
}

function refOf(branch: ExistingBranch): string {
  return branch.remote ? `refs/remotes/origin/${branch.name}` : `refs/heads/${branch.name}`;
}

function missingBranch({ name, remote }: ExistingBranch, fetched: Fetched): Error {
  if (!remote) return new UserError(`There's no local branch "${name}"`);
  return new UserError(fetched.state === 'failed' ? `origin has no branch "${name}" here, and couldn't be fetched: ${fetched.error}` : `origin has no branch "${name}"`);
}

export async function checkWorktreeRootFolder(environment: GitEnvironment, root: string): Promise<void> {
  const path = expandRoot(environment, root);
  try {
    await environment.request('files.checkFolder', GIT_TIMEOUT_MS, { path });
  } catch (error) {
    throw new Error(`"${root.trim()}" can't be the worktree root: there can't be a folder there in ${environment.label} (${(error as Error).message})`, { cause: error });
  }
}

export function expandRoot(environment: GitEnvironment, root: string): string {
  const checked = checkWorktreeRoot(root).replace(/[/\\]+$/, '');
  if (!checked.startsWith('~')) return checked;
  const home = environment.home();
  if (!home) throw new Error(`Loom doesn't know your home folder in ${environment.label}, so can't place worktrees under ~`);
  return expandHome(checked, home);
}

export async function checkBranchName(environment: GitEnvironment, branch: string): Promise<void> {
  const result = await git(environment, ['check-ref-format', '--branch', branch]);
  if (result.exitCode !== 0 || branch.startsWith('-')) throw new UserError(`"${branch}" can't be a branch name`);
}

async function defaultBase(environment: GitRunner, checkout: string, fetched: Fetched, preferred?: string): Promise<ExistingBranch | undefined> {
  if (preferred) {
    for (const branch of [{ name: preferred, remote: true }, { name: preferred, remote: false }]) {
      if (await hasRef(environment, checkout, refOf(branch))) return branch;
    }
  }
  const remote: string[] = [];
  if (fetched.state === 'fetched') {
    const said = await git(environment, ['-C', checkout, 'ls-remote', '--symref', 'origin', 'HEAD'], FETCH_TIMEOUT_MS);
    const head = said.exitCode === 0 ? /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(said.stdout)?.[1] : undefined;
    if (head) remote.push(head);
  }
  const known = await git(environment, ['-C', checkout, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  if (known.exitCode === 0) remote.push(known.stdout.trim().replace(/^origin\//, ''));
  for (const name of remote) {
    if (await hasRef(environment, checkout, refOf({ name, remote: true }))) return { name, remote: true };
  }
  const configured = (await git(environment, ['-C', checkout, 'config', '--get', 'init.defaultBranch'])).stdout.trim();
  const current = (await git(environment, ['-C', checkout, 'symbolic-ref', '--quiet', '--short', 'HEAD'])).stdout.trim();
  for (const name of new Set([...remote, configured, 'main', 'master', current].filter(Boolean))) {
    if (await hasRef(environment, checkout, refOf({ name, remote: false }))) return { name, remote: false };
  }
  return undefined;
}

async function freeName(environment: GitRunner, checkout: string, place: WorktreePlace, wanted: string): Promise<{ branch: string; path: string }> {
  const { local, remote } = await branchesOf(environment, checkout);
  const branches = [...local, ...remote];
  const clashes = (name: string) => branches.some((b) => b === name || b.startsWith(`${name}/`) || name.startsWith(`${b}/`));
  for (let n = 1; n <= MAX_SUFFIX; n++) {
    const branch = withSuffix(wanted, n);
    if (clashes(branch)) continue;
    const path = folderOf(place, branch);
    if (!(await pathExists(environment, path))) return { branch, path };
  }
  throw new UserError(`"${wanted}" and its next ${MAX_SUFFIX - 1} variants are all taken`);
}

async function freeFolder(environment: GitRunner, place: WorktreePlace, branch: string): Promise<string> {
  const folder = folderOf(place, branch);
  for (let n = 1; n <= MAX_SUFFIX; n++) {
    const path = withSuffix(folder, n);
    if (!(await pathExists(environment, path))) return path;
  }
  throw new UserError(`The folder for "${branch}" and its next ${MAX_SUFFIX - 1} variants are all taken`);
}

function withSuffix(name: string, n: number): string {
  return n === 1 ? name : `${name}-${n}`;
}

function folderOf({ root, projectName, branchPrefix }: WorktreePlace, branch: string): string {
  const prefix = `${branchPrefix}/`;
  const folder = (branch.startsWith(prefix) ? branch.slice(prefix.length) : branch).replaceAll('/', '-');
  return `${root}/${projectName}/${folder}`;
}

export async function pathExists(environment: GitRunner, path: string): Promise<boolean> {
  const { exists } = await environment.request<{ exists: boolean }>('files.exists', GIT_TIMEOUT_MS, { path });
  return exists;
}

async function hasRef(environment: GitRunner, checkout: string, ref: string): Promise<boolean> {
  return (await git(environment, ['-C', checkout, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).exitCode === 0;
}

async function copyIncluded(environment: GitEnvironment, checkout: string, worktree: string): Promise<void> {
  try {
    await environment.request('files.copyIncluded', COPY_TIMEOUT_MS + COPY_LAST_FILE_GRACE_MS, { checkout, worktree, timeoutMs: COPY_TIMEOUT_MS });
  } catch (error) {
    if (isNotFound(error)) throw gitMissing(environment);
    if (error instanceof BridgeRequestError) throw new Error(`Couldn't copy the files .worktreeinclude asks for: ${error.message}`);
    throw error;
  }
}

async function copyUncommitted(environment: GitEnvironment, from: string, to: string): Promise<void> {
  try {
    await environment.request('files.copyUncommitted', COPY_TIMEOUT_MS + COPY_LAST_FILE_GRACE_MS, { from, to, timeoutMs: COPY_TIMEOUT_MS });
  } catch (error) {
    if (isNotFound(error)) throw gitMissing(environment);
    if (error instanceof BridgeRequestError) throw new Error(`Couldn't copy the worktree's uncommitted files: ${error.message}`);
    throw error;
  }
}

async function git(environment: GitRunner, args: string[], timeoutMs = GIT_TIMEOUT_MS): Promise<ExecResult> {
  try {
    return await exec(environment.request, 'git', args, timeoutMs);
  } catch (error) {
    if (isNotFound(error)) throw gitMissing(environment);
    throw error;
  }
}

function gitMissing(environment: GitRunner): UserError {
  return new UserError(`git isn't installed in ${environment.label}, or isn't on your shell's PATH`);
}

async function gitOrThrow(environment: GitRunner, args: string[], what: string, timeoutMs?: number): Promise<ExecResult> {
  const result = await git(environment, args, timeoutMs);
  if (result.exitCode !== 0) throw commandFailure(what, 'git', result);
  return result;
}

export async function listFiles(environment: GitRunner, path: string, limit: number, ref?: string): Promise<string[]> {
  const args = ref === undefined ? ['ls-files', '-z', '--cached', '--others', '--exclude-standard'] : ['ls-tree', '-r', '-z', '--name-only', '--end-of-options', ref];
  const result = await gitOrThrow(environment, ['-C', path, ...args], "Couldn't list the working copy's files");
  return [...new Set(wholePaths(result.stdout))].sort().slice(0, limit);
}

export async function walkFiles(environment: GitRunner, path: string, limit: number): Promise<string[]> {
  const { files } = await environment.request<{ files: string[] }>('files.walk', GIT_TIMEOUT_MS, { path, limit });
  return files.sort();
}

function wholePaths(nulTerminated: string): string[] {
  return nulTerminated.split('\0').slice(0, -1).filter(Boolean);
}
