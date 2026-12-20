import { awaitsWorktree, type Session } from '../../shared/api';
import { exec, type ExecResult } from '../environments/exec';
import { GIT_TIMEOUT_MS } from '../projects/forge';
import { pathExists } from './working-copies';
import type { SessionEnvironment } from './sessions';
import type { SessionStore } from './session-store';

export class SessionGit {
  constructor(
    private readonly deps: {
      store: Pick<SessionStore, 'get' | 'update'>;
      hasNoGit: (projectId: number) => boolean;
      environmentOf: (session: Pick<Session, 'projectId'>) => SessionEnvironment;
      shuttingDown: () => boolean;
    },
  ) {}

  async lookUpBranch(id: number): Promise<void> {
    let branch: string | undefined;
    try {
      if (!(await this.lookUpWorktree(id))) return;
      branch = await this.currentBranch(id);
      if (!branch) {
        const detached = await this.run(id, 'rev-parse', '--short', 'HEAD');
        if (detached.exitCode === 0) branch = detached.stdout.trim();
      }
    } catch {
      return;
    }
    if (!branch || this.deps.shuttingDown() || branch === this.deps.store.get(id).branch) return;
    this.deps.store.update(id, { branch });
  }

  async currentBranch(id: number): Promise<string | undefined> {
    const result = await this.run(id, 'symbolic-ref', '--quiet', '--short', 'HEAD');
    return result.exitCode === 0 ? result.stdout.trim() : undefined;
  }

  async defaultBranch(id: number): Promise<string | undefined> {
    const result = await this.run(id, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD');
    return result.exitCode === 0 ? result.stdout.trim().replace(/^origin\//, '') : undefined;
  }

  run(id: number, ...args: string[]): Promise<ExecResult> {
    const session = this.deps.store.get(id);
    return exec(this.deps.environmentOf(session).request, 'git', ['-C', session.workingCopy.path, ...args], GIT_TIMEOUT_MS);
  }

  private async lookUpWorktree(id: number): Promise<boolean> {
    const session = this.deps.store.get(id);
    if (awaitsWorktree(session) || this.deps.hasNoGit(session.projectId)) return false;
    if (session.workingCopy.kind !== 'worktree') return true;
    const exists = await pathExists(this.deps.environmentOf(session), session.workingCopy.path);
    const current = this.deps.store.get(id);
    if (this.deps.shuttingDown() || current.status === 'archived') return false;
    if (exists === !current.worktreeMissing) return exists;
    this.deps.store.update(id, { worktreeMissing: exists ? undefined : true });
    return exists;
  }
}
