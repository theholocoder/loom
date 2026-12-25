import { UserError } from '../../shared/errors';
import { createHash } from 'node:crypto';
import { exec, type ExecResult } from '../environments/exec';
import { commandFailure } from '../environments/failures';
import { GIT_TIMEOUT_MS } from '../projects/forge';
import type { DiffBaseSource, DiffCounts, DiffFile, DiffFileChange, DiffScope, DiffStat, DiffSummary, FileDiff } from '../../shared/api';
import { diffBaseConfigKey, type GitEnvironment } from './working-copies';

export const MAX_FILE_DIFF_CHARS = 512 * 1024;
const MAX_FILE_DIFF_LINES = 20_000;
/** Untracked files beyond this many count as files but not lines (each costs a git process, which is slow on Windows/WSL). */
const MAX_UNTRACKED_COUNTED = 50;

export interface DiffTarget {
  repo: string;
  branch?: string;
  defaultBranch?: string;
}

/** Whatever the user's git config says (diff.mnemonicPrefix, diff.noprefix), a diff's paths start `a/` and `b/`, as its parser expects. */
const BASE_FLAGS = ['--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/'];
const MAX_FINGERPRINT_STATS = 2_000;
/** Files past 1 MB are binary to git, so it doesn't read them whole. */
const BIG_FILE = ['-c', 'core.bigFileThreshold=1m'];
const UNTRACKED_CONCURRENCY = 8;

type BaseCandidate = { ref: string; source: DiffBaseSource; where?: 'origin-or-local' | 'local' };

export class WorkingCopyDiff {
  private readonly answers = new Map<string, Promise<unknown>>();

  constructor(
    private readonly environment: GitEnvironment,
    private readonly target: DiffTarget,
    private readonly maxUntrackedCounted = MAX_UNTRACKED_COUNTED,
  ) {}

  async summary(scope: DiffScope = 'all'): Promise<DiffSummary> {
    const archived = !!this.target.branch;
    const uncommitted = scope === 'uncommitted' && !archived;
    const { ref: start, unborn } = await this.head();
    const base = uncommitted || unborn ? undefined : await this.base();
    const from = base ? await this.mergeBase(base.ref) : start;
    const listed = unborn && scope === 'committed' ? [] : parseRawNumstat((await this.gitOrThrow(['diff', '--raw', '--numstat', '-z', '-M', ...BASE_FLAGS, ...this.range(from, scope)])).stdout);
    const files: DiffFile[] = [];
    if (archived || scope === 'committed') {
      for (const file of listed) files.push({ ...file, status: 'committed' });
    } else {
      const changed = uncommitted || unborn ? undefined : new Set(await this.uncommittedPaths(start));
      for (const file of listed) files.push({ ...file, status: !changed || changed.has(file.path) ? 'modified' : 'committed' });
      files.push(...(await this.untracked()));
    }
    files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return { available: true, readOnly: archived, ...(base ? { base: base.ref, baseSource: base.source } : { base: 'HEAD' }), files };
  }

  async counts(): Promise<DiffCounts> {
    const untracked = await this.untrackedPaths();
    const { ref: head, unborn } = await this.head();
    const uncommitted = (await this.uncommittedPaths(head)).length + untracked.length;
    if (unborn) return { all: uncommitted, committed: 0, uncommitted };
    const counts: DiffCounts = { uncommitted };
    const base = await this.base().catch(() => undefined);
    if (!base) return counts;
    const from = await this.mergeBase(base.ref);
    const names = async (range: string[]) => splitZ((await this.gitOrThrow(['diff', '--name-only', '-z', '-M', ...BASE_FLAGS, ...range])).stdout).length;
    return { ...counts, all: (await names([from])) + untracked.length, committed: await names([from, 'HEAD']) };
  }

  /**
   * What the working copy holds now, hashed: its HEAD and `git status`, and
   * the size and modification time of each file that lists (so a second
   * edit to a file already changed shows too). Takes no lock, so it never
   * gets in the agent's way.
   */
  async fingerprint(): Promise<string> {
    const hash = createHash('sha1');
    if (this.target.branch) {
      hash.update((await this.git(['rev-parse', '--verify', '--quiet', `refs/heads/${this.target.branch}`])).stdout);
      return hash.digest('hex');
    }
    const status = await this.git(['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all']);
    hash.update(`${status.exitCode}\0${status.stdout}`);
    // Its paths are from the repository's top level, which a working copy always is.
    const paths = statusPaths(status.stdout).slice(0, MAX_FINGERPRINT_STATS);
    if (paths.length > 0) {
      // A bridge older than files.stat has the status alone to go on.
      const stats = await this.environment.request<{ files: unknown[] }>('files.stat', GIT_TIMEOUT_MS, { root: this.target.repo, paths }).catch(() => undefined);
      if (stats) hash.update(JSON.stringify(stats.files));
    }
    return hash.digest('hex');
  }

  static stat(files: DiffFile[]): DiffStat {
    return { files: files.length, added: files.reduce((n, f) => n + f.added, 0), removed: files.reduce((n, f) => n + f.removed, 0) };
  }

  async file(file: DiffFile, scope: DiffScope = 'all'): Promise<FileDiff> {
    if (file.binary) return { text: '', truncated: false };
    if (file.uncounted) return { text: '', truncated: true };
    if (file.added + file.removed > MAX_FILE_DIFF_LINES) return { text: '', truncated: true };
    const archived = !!this.target.branch;
    let result: ExecResult;
    if (file.status === 'untracked' && !archived) {
      result = await this.git([...BIG_FILE, 'diff', '--no-index', ...BASE_FLAGS, '--', '/dev/null', file.path]);
    } else {
      const { ref: start, unborn } = await this.head();
      const from = (scope === 'uncommitted' && !archived) || unborn ? start : await this.mergeBase((await this.base()).ref);
      const paths = file.oldPath ? [file.oldPath, file.path] : [file.path];
      result = await this.git(['--literal-pathspecs', 'diff', '-M', ...BASE_FLAGS, ...this.range(from, scope), '--', ...paths]);
    }
    // `--no-index` exits 1 when the files differ.
    if (result.exitCode > 1) throw commandFailure(`Couldn't read the diff of "${file.path}"`, 'git', result);
    return { text: result.stdout.slice(0, MAX_FILE_DIFF_CHARS), truncated: !!result.stdoutTruncated || result.stdout.length > MAX_FILE_DIFF_CHARS };
  }

  async bases(): Promise<string[]> {
    const refs = await this.gitOrThrow(['for-each-ref', '--format=%(refname:strip=2)', 'refs/remotes/origin']);
    return refs.stdout.split('\n').filter((ref) => ref && ref !== 'origin/HEAD').sort();
  }

  async setBase(base: string): Promise<void> {
    if (!base.startsWith('origin/') || !(await this.hasRemoteRef(base)) || base === 'origin/HEAD') {
      throw new UserError(`${base} isn't one of origin's branches here; fetch origin if it is new.`);
    }
    const branch = await this.branch();
    if (!branch) throw new UserError("This Session's working copy isn't on a branch, so its diff has no base to keep.");
    await this.gitOrThrow(['config', '--local', diffBaseConfigKey(branch), base]);
  }

  async possibleBaseBranches(): Promise<string[]> {
    const candidates = await this.baseCandidates(await this.originHead());
    return candidates.map(({ ref }) => ref.replace(/^origin\//, ''));
  }

  private base(): Promise<{ ref: string; source: DiffBaseSource }> {
    return this.once('base', async () => {
      const head = await this.originHead();
      for (const { ref, source, where } of await this.baseCandidates(head)) {
        if ((where !== 'local' && (await this.hasRemoteRef(ref))) || (where && (await this.hasLocalBranch(ref)))) return { ref, source };
      }
      const local = await this.localDefault(head);
      if (local) return { ref: local, source: 'local' };
      throw new UserError("There's no origin/main or origin/master here, nor a local main or master, to compare with: fetch origin to see this diff. Uncommitted shows what changed since the last commit.");
    });
  }

  private async baseCandidates(head: string | undefined): Promise<BaseCandidate[]> {
    const branch = await this.branch();
    const recorded = branch ? await this.git(['config', '--get', diffBaseConfigKey(branch)]) : undefined;
    // Where each candidate's branch may be: on `origin` unless it says otherwise.
    const own = this.target.defaultBranch;
    return [
      // A recorded base may be a local branch: one Loom made the branch from.
      ...(recorded?.exitCode === 0 && recorded.stdout.trim() ? [{ ref: recorded.stdout.trim(), source: 'recorded' as const, where: 'origin-or-local' as const }] : []),
      ...(branch ? (await this.createdFrom(branch, head)).map((ref) => ({ ref, source: 'created-from' as const })) : []),
      ...(own ? [{ ref: `origin/${own}`, source: 'project' as const }, { ref: own, source: 'project' as const, where: 'local' as const }] : []),
      ...[head, 'origin/main', 'origin/master'].flatMap((ref) => (ref ? [{ ref, source: 'default' as const }] : [])),
    ];
  }

  private async localDefault(originHead: string | undefined): Promise<string | undefined> {
    const configured = (await this.git(['config', '--get', 'init.defaultBranch'])).stdout.trim();
    const names = [originHead?.replace(/^origin\//, ''), configured, 'main', 'master'].filter((name): name is string => !!name);
    for (const name of new Set(names)) {
      if ((await this.git(['rev-parse', '--verify', '--quiet', `refs/heads/${name}^{commit}`])).exitCode === 0) return name;
    }
    return undefined;
  }

  private async branch(): Promise<string | undefined> {
    return this.target.branch ?? ((await this.git(['symbolic-ref', '--quiet', '--short', 'HEAD'])).stdout.trim() || undefined);
  }

  private async originHead(): Promise<string | undefined> {
    const head = await this.git(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
    return head.exitCode === 0 ? head.stdout.trim() : undefined;
  }

  /**
   * The `origin` branch the branch's reflog says it was created from (`git
   * branch`, `switch -c`, `worktree add -b` all note it), while that entry
   * lasts: `origin/HEAD` as its branch, a local branch as its `origin`
   * namesake. None when it was created from HEAD or a commit, or from its
   * own `origin` branch, which it tracks rather than started from.
   */
  private async createdFrom(branch: string, originHead: string | undefined): Promise<string[]> {
    const reflog = await this.git(['reflog', 'show', '--format=%gs', `refs/heads/${branch}`, '--']);
    if (reflog.exitCode !== 0) return [];
    const first = reflog.stdout.trim().split('\n').at(-1) ?? '';
    const from = /^branch: Created from (.+)$/.exec(first)?.[1]?.replace(/^(refs\/)?(remotes\/|heads\/)?/, '');
    if (!from || from === 'HEAD') return [];
    const base = from === 'origin/HEAD' ? originHead : from.startsWith('origin/') ? from : `origin/${from}`;
    return base && base !== `origin/${branch}` ? [base] : [];
  }

  private async hasLocalBranch(name: string): Promise<boolean> {
    return (await this.git(['rev-parse', '--verify', '--quiet', `refs/heads/${name}^{commit}`])).exitCode === 0;
  }

  private async hasRemoteRef(ref: string): Promise<boolean> {
    return (await this.git(['rev-parse', '--verify', '--quiet', `refs/remotes/${ref}^{commit}`])).exitCode === 0;
  }

  private mergeBase(base: string): Promise<string> {
    return this.once(`merge-base ${base}`, async () => {
      const result = await this.git(['merge-base', this.target.branch ?? 'HEAD', base]);
      if (result.exitCode !== 0) throw new UserError(`This branch has no commit in common with ${base}.`);
      return result.stdout.trim();
    });
  }

  private range(from: string, scope: DiffScope): string[] {
    if (this.target.branch) return [from, `refs/heads/${this.target.branch}`];
    return scope === 'committed' ? [from, 'HEAD'] : [from];
  }

  private head(): Promise<{ ref: string; unborn: boolean }> {
    return this.once('head', async () => {
      if (this.target.branch || (await this.git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])).exitCode === 0) return { ref: 'HEAD', unborn: false };
      const emptyTree = await this.gitOrThrow(['hash-object', '-t', 'tree', '/dev/null']);
      return { ref: emptyTree.stdout.trim(), unborn: true };
    });
  }

  private uncommittedPaths(head: string): Promise<string[]> {
    return this.once(`uncommitted ${head}`, async () => {
      return splitZ((await this.gitOrThrow(['diff', '--name-only', '-z', '-M', ...BASE_FLAGS, head])).stdout);
    });
  }

  /**
   * The untracked files git doesn't ignore, by path. A repository inside the
   * working copy (an agent's worktree, a clone) is git's to list as one
   * folder, `path/`: its files are that repository's, so it is left out.
   */
  private untrackedPaths(): Promise<string[]> {
    return this.once('untracked', async () => {
      return splitZ((await this.gitOrThrow(['ls-files', '-z', '--others', '--exclude-standard'])).stdout).filter((path) => !path.endsWith('/'));
    });
  }

  private async untracked(): Promise<DiffFile[]> {
    const paths = await this.untrackedPaths();
    const files: DiffFile[] = paths.map((path, index) => ({ path, status: 'untracked', added: 0, removed: 0, binary: false, ...(index < this.maxUntrackedCounted ? {} : { uncounted: true }) }));
    const counted = files.filter((f) => !f.uncounted);
    let next = 0;
    const worker = async () => {
      while (next < counted.length) {
        const file = counted[next++]!;
        const result = await this.git([...BIG_FILE, 'diff', '--no-index', '--numstat', '-z', ...BASE_FLAGS, '--', '/dev/null', file.path]);
        const [found] = parseNumstat(result.stdout);
        if (found) Object.assign(file, { added: found.added, binary: found.binary });
      }
    };
    await Promise.all(Array.from({ length: Math.min(UNTRACKED_CONCURRENCY, counted.length) }, worker));
    return files;
  }

  private once<T>(question: string, ask: () => Promise<T>): Promise<T> {
    const known = this.answers.get(question) as Promise<T> | undefined;
    if (known) return known;
    const answer = ask();
    this.answers.set(question, answer);
    return answer;
  }

  private git(args: string[]): Promise<ExecResult> {
    return exec(this.environment.request, 'git', ['-C', this.target.repo, '--no-optional-locks', '-c', 'core.quotepath=off', ...args], GIT_TIMEOUT_MS);
  }

  private async gitOrThrow(args: string[]): Promise<ExecResult> {
    const result = await this.git(args);
    if (result.exitCode !== 0) throw commandFailure("Couldn't work out the diff", 'git', result);
    if (result.stdoutTruncated) throw new UserError("Couldn't work out the diff: it has too many files to list.");
    return result;
  }
}

function splitZ(text: string): string[] {
  return text.split('\0').filter(Boolean);
}

export function parseNumstat(text: string): Omit<DiffFile, 'status'>[] {
  const parts = text.split('\0');
  const files: Omit<DiffFile, 'status'>[] = [];
  for (let i = 0; i < parts.length; i++) {
    const match = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(parts[i]!.replace(/^\n/, ''));
    if (!match) continue;
    const binary = match[1] === '-';
    const counts = { added: binary ? 0 : Number(match[1]), removed: binary ? 0 : Number(match[2]), binary };
    if (match[3]) {
      // `--no-index` against /dev/null may name the file `/dev/null => path`; only the path matters.
      files.push({ path: match[3].replace(/^.* => /, ''), ...counts });
    } else {
      const oldPath = parts[++i]!;
      const path = parts[++i]!;
      files.push(oldPath === '/dev/null' ? { path, ...counts } : { path, oldPath, ...counts });
    }
  }
  return files;
}

export function parseRawNumstat(text: string): Omit<DiffFile, 'status'>[] {
  const parts = text.split('\0');
  const changes = new Map<string, DiffFileChange>();
  let i = 0;
  for (; i < parts.length && parts[i]!.replace(/^\n/, '').startsWith(':'); i++) {
    const letter = parts[i]!.trim().split(' ').at(-1)?.[0];
    if (letter === 'R' || letter === 'C') {
      i += 2;
      if (letter === 'R') changes.set(parts[i]!, 'renamed');
    } else {
      i += 1;
      if (letter === 'D') changes.set(parts[i]!, 'deleted');
    }
  }
  return parseNumstat(parts.slice(i).join('\0')).map((file) => {
    const change = changes.get(file.path);
    return change ? { ...file, change } : file;
  });
}

export function statusPaths(text: string): string[] {
  const parts = text.split('\0');
  const paths: string[] = [];
  // Fields before the path: ordinary `1` entries have 8, renames `2` 9, unmerged `u` 10.
  const fields: Record<string, number> = { '1': 8, '2': 9, u: 10 };
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!;
    if (entry.startsWith('? ')) {
      paths.push(entry.slice(2));
      continue;
    }
    const skip = fields[entry[0] ?? ''];
    if (skip === undefined || entry[1] !== ' ') continue;
    let at = 0;
    for (let n = 0; n < skip && at !== -1; n++) at = entry.indexOf(' ', at + 1);
    if (at !== -1) paths.push(entry.slice(at + 1));
    if (entry[0] === '2') i++;
  }
  return paths;
}

export function parseShortstat(text: string): DiffStat {
  const count = (pattern: RegExp) => Number(pattern.exec(text)?.[1] ?? 0);
  return { files: count(/(\d+) files? changed/), added: count(/(\d+) insertions?\(\+\)/), removed: count(/(\d+) deletions?\(-\)/) };
}
