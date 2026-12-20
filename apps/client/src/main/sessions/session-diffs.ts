import { UserError } from '../../shared/errors';
import { awaitsWorktree, DIFF_SCOPES, type DiffFile, type DiffScope, type DiffStat, type DiffSummary, type FileDiff, type Project, type Session } from '../../shared/api';
import { exec } from '../environments/exec';
import { GIT_TIMEOUT_MS } from '../projects/forge';
import { WorkingCopyDiff } from './diff';
import type { SessionEnvironment } from './sessions';
import type { SessionStore } from './session-store';

export class SessionDiffs {
  private readonly summaries = new Map<string, DiffSummary>();

  constructor(
    private readonly deps: {
      store: Pick<SessionStore, 'get' | 'update'>;
      project: (id: number) => Project | undefined;
      hasNoGit: (projectId: number) => boolean;
      environmentOf: (session: Pick<Session, 'projectId'>) => SessionEnvironment;
      maxUntrackedCounted?: number;
      shuttingDown: () => boolean;
    },
  ) {}

  async diff(id: number, scope: DiffScope = 'all'): Promise<DiffSummary> {
    checkScope(scope);
    const diff = await this.diffOf(id);
    if (!diff) return { available: false, reason: 'No diff available' };
    const live = this.deps.store.get(id).status !== 'archived';
    const [summary, counts] = await Promise.all([diff.summary(scope), live ? diff.counts().catch(() => undefined) : undefined]);
    this.summaries.set(summaryKey(id, scope), summary);
    if (scope === 'all' && live) this.recordDiffStat(id, WorkingCopyDiff.stat(filesOf(summary)));
    return summary.available && counts ? { ...summary, counts } : summary;
  }

  async fingerprint(id: number): Promise<string> {
    const diff = await this.diffOf(id);
    return diff ? diff.fingerprint() : '';
  }

  async bases(id: number): Promise<string[]> {
    return (await this.liveDiffOf(id)).bases();
  }

  async setBase(id: number, base: string): Promise<void> {
    if (typeof base !== 'string') throw new Error('A diff base needs a name.');
    await (await this.liveDiffOf(id)).setBase(base);
    void this.lookUpStat(id);
  }

  async file(id: number, path: string, scope: DiffScope = 'all'): Promise<FileDiff | null> {
    checkScope(scope);
    const diff = await this.diffOf(id);
    if (!diff) throw new UserError('No diff available');
    const key = summaryKey(id, scope);
    const known = this.summaries.get(key);
    const listed = known && filesOf(known).find((f) => f.path === path);
    if (listed) {
      const found = await diff.file(listed, scope);
      if (found.text || found.truncated || listed.binary) return found;
    }
    const summary = await diff.summary(scope);
    this.summaries.set(key, summary);
    const file = filesOf(summary).find((f) => f.path === path);
    return file ? diff.file(file, scope) : null;
  }

  async lookUpStat(id: number): Promise<void> {
    try {
      const session = this.deps.store.get(id);
      if (session.status === 'archived' || session.worktreeMissing || awaitsWorktree(session) || this.deps.hasNoGit(session.projectId)) return;
      const diff = this.workingCopyDiff(session);
      const summary = await diff.summary();
      this.summaries.set(summaryKey(id, 'all'), summary);
      this.recordDiffStat(id, WorkingCopyDiff.stat(filesOf(summary)));
    } catch {
      return;
    }
  }

  possibleBaseBranches(session: Session): Promise<string[]> {
    return this.workingCopyDiff(session).possibleBaseBranches();
  }

  archived(id: number): void {
    for (const scope of DIFF_SCOPES) this.summaries.delete(summaryKey(id, scope));
  }

  private async liveDiffOf(id: number): Promise<WorkingCopyDiff> {
    if (this.deps.store.get(id).status === 'archived') throw new UserError("An archived Session's diff base can't change.");
    const diff = await this.diffOf(id);
    if (!diff) throw new UserError('No diff available');
    return diff;
  }

  private async diffOf(id: number): Promise<WorkingCopyDiff | undefined> {
    const session = this.deps.store.get(id);
    if (session.status === 'archived' && !this.deps.project(session.projectId)) return undefined;
    if (this.deps.hasNoGit(session.projectId)) return undefined;
    const environment = this.deps.environmentOf(session);
    if (session.status !== 'archived') return session.worktreeMissing || awaitsWorktree(session) ? undefined : this.workingCopyDiff(session);
    if (session.workingCopy.kind !== 'worktree' || !session.branch) return undefined;
    const checkout = this.deps.project(session.projectId)?.checkout.path;
    if (!checkout) return undefined;
    const found = await exec(environment.request, 'git', ['-C', checkout, 'rev-parse', '--verify', '--quiet', `refs/heads/${session.branch}`], GIT_TIMEOUT_MS);
    return found.exitCode === 0 ? new WorkingCopyDiff(environment, { repo: checkout, branch: session.branch, ...defaultBranchOf(this.deps.project(session.projectId)) }, this.deps.maxUntrackedCounted) : undefined;
  }

  private workingCopyDiff(session: Session): WorkingCopyDiff {
    return new WorkingCopyDiff(this.deps.environmentOf(session), { repo: session.workingCopy.path, ...defaultBranchOf(this.deps.project(session.projectId)) }, this.deps.maxUntrackedCounted);
  }

  private recordDiffStat(id: number, diffStat: DiffStat): void {
    const { store } = this.deps;
    if (this.deps.shuttingDown() || store.get(id).status === 'archived') return;
    const known = store.get(id).diffStat;
    if (known && known.files === diffStat.files && known.added === diffStat.added && known.removed === diffStat.removed) return;
    store.update(id, { diffStat });
  }
}

export function defaultBranchOf(project: Pick<Project, 'defaultBranch'> | undefined): { defaultBranch?: string } {
  const defaultBranch = project?.defaultBranch;
  return defaultBranch ? { defaultBranch } : {};
}

function summaryKey(id: number, scope: DiffScope): string {
  return `${id}:${scope}`;
}

function checkScope(scope: DiffScope): void {
  if (!DIFF_SCOPES.includes(scope)) throw new Error(`${String(scope)} isn't a diff scope.`);
}

function filesOf(summary: DiffSummary): DiffFile[] {
  return summary.available ? summary.files : [];
}
