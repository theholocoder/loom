import { UserError } from '../../shared/errors';
import { samePath } from '../../shared/paths';
import type { Commands, ExistingWorktree, LeftoverWorktree, Project, RemoveLeftoverResult, Session } from '../../shared/api';
import type { SessionEnvironment } from './sessions';
import { expandRoot, isWorkingTree, removeWorktree, unsavedWork, worktreesUnder } from './working-copies';

export class WorktreeClaims {
  private readonly gitQueues = new Map<number, Promise<unknown>>();
  private readonly claimed = new Map<string, number>();
  private readonly lastFound = new Map<number, LeftoverWorktree[]>();

  constructor(
    private readonly deps: {
      projects: () => Project[];
      project: (id: number) => Project | undefined;
      environmentOf: (session: Pick<Session, 'projectId'>) => SessionEnvironment;
      worktreeRoot: () => string;
      sessions: () => Iterable<Session>;
      reopening: (id: number) => boolean;
    },
  ) {}

  claim(path: string): void {
    this.claimed.set(path, (this.claimed.get(path) ?? 0) + 1);
  }

  isClaimed(path: string): boolean {
    return [...this.claimed.keys()].some((claimed) => samePath(claimed, path));
  }

  unclaim(path: string): void {
    const left = (this.claimed.get(path) ?? 1) - 1;
    if (left > 0) this.claimed.set(path, left);
    else this.claimed.delete(path);
  }

  inGitQueue<T>(projectId: number, task: () => Promise<T>): Promise<T> {
    const run = (this.gitQueues.get(projectId) ?? Promise.resolve()).catch(() => {}).then(task);
    this.gitQueues.set(projectId, run);
    return run;
  }

  async leftovers(): Promise<LeftoverWorktree[]> {
    const found = await Promise.all(this.deps.projects().map((project) => this.leftoversInConnected(project)));
    return found.flat();
  }

  private async leftoversInConnected(project: Project): Promise<LeftoverWorktree[]> {
    const environment = this.deps.environmentOf({ projectId: project.id });
    if (!environment.connected()) return this.lastFound.get(project.id) ?? [];
    try {
      const found = await this.leftoversOf(project, environment);
      this.lastFound.set(project.id, found);
      return found;
    } catch (error) {
      console.error("could not look for a Project's leftover worktrees:", error);
      return [];
    }
  }

  async removeLeftover({ projectId, path, discard = false }: Commands['worktrees.removeLeftover']['params']): Promise<RemoveLeftoverResult> {
    const project = this.deps.project(projectId);
    if (!project) throw new UserError('There is no such Project.');
    const environment = this.deps.environmentOf({ projectId });
    return this.inGitQueue(projectId, async () => {
      const listed = await this.worktreesUnderRoot(project, environment);
      if (!listed.some((worktree) => samePath(worktree.path, path)) || this.inUse(path)) throw new UserError(`${path} isn't a leftover worktree of "${project.name}".`);
      if (!discard && (await isWorkingTree(environment, path))) {
        const work = await unsavedWork(environment, path);
        if (work && (work.uncommitted || work.detached)) return { removed: false, unsavedWork: work };
      }
      await removeWorktree(environment, { checkout: project.checkout.path, path, force: discard });
      return { removed: true };
    });
  }

  private leftoversOf(project: Project, environment: SessionEnvironment): Promise<LeftoverWorktree[]> {
    return this.inGitQueue(project.id, async () => {
      const unused = (await this.worktreesUnderRoot(project, environment)).filter((worktree) => !this.inUse(worktree.path));
      return Promise.all(
        unused.map(async (worktree) => {
          const work = (await isWorkingTree(environment, worktree.path)) ? await unsavedWork(environment, worktree.path) : undefined;
          return { projectId: project.id, ...worktree, ...(work && { unsavedWork: work }) };
        }),
      );
    });
  }

  private async worktreesUnderRoot(project: Project, environment: SessionEnvironment): Promise<ExistingWorktree[]> {
    if (project.checkout.noGit) return [];
    return worktreesUnder(environment, project.checkout.path, expandRoot(environment, this.deps.worktreeRoot()));
  }

  private inUse(path: string): boolean {
    if (this.isClaimed(path)) return true;
    return [...this.deps.sessions()].some((session) => (session.status !== 'archived' || this.deps.reopening(session.id)) && samePath(session.workingCopy.path, path));
  }
}
