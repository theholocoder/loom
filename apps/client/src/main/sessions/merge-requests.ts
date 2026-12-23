import { UserError } from '../../shared/errors';
import { countText } from '../../shared/counted';
import { branchToOffer, type CleanupNotice, type Commands, type EndedBranch, type ForgeLink, type ForgeStatus, type MergeRequestState, type Project, type Session } from '../../shared/api';
import { findMergeRequest, isPageOf, mergeRequestForge, mergeRequestNamed, viewMergeRequest, type FoundMergeRequest } from '../projects/merge-requests';
import type { PerSession } from './per-session';
import type { SessionDiffs } from './session-diffs';
import type { SessionGit } from './session-git';
import type { SessionEnvironment } from './sessions';
import type { SessionStore } from './session-store';
import type { Transcripts } from './transcripts';
import { deleteBranch, isCheckedOut, keptBranch } from './working-copies';

interface MergeRequestLinkage {
  branch: string;
  byHand: boolean;
}

export class SessionMergeRequests {
  private readonly links: Map<number, MergeRequestLinkage>;
  private readonly lookups: Map<number, number>;

  constructor(
    private readonly deps: {
      perSession: PerSession;
      store: Pick<SessionStore, 'get' | 'update' | 'saveRowOnly'>;
      transcripts: Pick<Transcripts, 'load' | 'add' | 'replace' | 'endStreaming'>;
      git: SessionGit;
      diffs: Pick<SessionDiffs, 'possibleBaseBranches'>;
      project: (id: number) => Project | undefined;
      environmentOf: (session: Pick<Session, 'projectId'>) => SessionEnvironment;
      inGitQueue: <T>(projectId: number, task: () => Promise<T>) => Promise<T>;
      deleteMergedBranches: () => boolean;
      onCleanup?: (notice: CleanupNotice) => void;
      shuttingDown: () => boolean;
    },
  ) {
    this.links = deps.perSession.map();
    this.lookups = deps.perSession.map();
  }

  load(rows: Array<{ id: number; merge_request_branch: string | null; merge_request_by_hand: number }>): void {
    for (const row of rows) if (row.merge_request_branch !== null) this.links.set(row.id, { branch: row.merge_request_branch, byHand: row.merge_request_by_hand === 1 });
  }

  async lookUp(id: number): Promise<void> {
    const lookup = (this.lookups.get(id) ?? 0) + 1;
    this.lookups.set(id, lookup);
    const session = this.deps.store.get(id);
    const forge = this.deps.project(session.projectId)?.forge;
    if (session.status === 'archived' || session.worktreeMissing || forge?.state !== 'available') return;
    let branch: string | undefined;
    let onDefault = false;
    let found: FoundMergeRequest | undefined;
    try {
      branch = await this.deps.git.currentBranch(id);
      if (!branch) return;
      onDefault = branch === (await this.deps.git.defaultBranch(id));
      if (!onDefault) found = await this.findBranchMergeRequest(session, forge, branch);
    } catch {
      return;
    }
    await this.deps.transcripts.load(id);
    if (this.deps.shuttingDown() || this.deps.store.get(id).status === 'archived' || this.lookups.get(id) !== lookup) return;
    const linked = this.deps.store.get(id).mergeRequest && this.links.get(id);
    if (onDefault) return this.set(id, undefined);
    if (linked?.branch === branch && (linked.byHand || !found)) return;
    this.set(id, found, found && { branch, byHand: false });
  }

  async linkOpen(id: number): Promise<ForgeLink | undefined> {
    const session = this.deps.store.get(id);
    const forge = this.deps.project(session.projectId)?.forge;
    mergeRequestForge(forge);
    const branch = await this.deps.git.currentBranch(id);
    if (!branch || branch === (await this.deps.git.defaultBranch(id))) return undefined;
    const link = this.links.get(id);
    const linked = link?.branch === branch ? session.mergeRequest : undefined;
    const viewLinked = async () => linked && viewMergeRequest(this.deps.environmentOf(session).request, forge, session.workingCopy.path, linked.number);
    const byHand = link?.byHand ? await viewLinked() : undefined;
    const onBranch = byHand?.state === 'open' ? undefined : await this.findBranchMergeRequest(session, forge, branch);
    const found = onBranch ?? byHand ?? (await viewLinked());
    await this.deps.transcripts.load(id);
    if (!found || this.deps.shuttingDown() || this.deps.store.get(id).status === 'archived') return undefined;
    if (onBranch) this.set(id, onBranch, { branch, byHand: false });
    const now = this.deps.store.get(id);
    if (now.mergeRequest?.url !== found.url) return undefined;
    if (now.mergeRequestState !== found.state) this.setState(id, found.state);
    return found.state === 'open' ? now.mergeRequest : undefined;
  }

  async link({ id, mergeRequest }: { id: number; mergeRequest: string }): Promise<void> {
    const session = this.deps.store.get(id);
    if (session.status === 'archived') throw new UserError('This Session is archived.');
    const forge = this.deps.project(session.projectId)?.forge;
    mergeRequestForge(forge);
    const named = mergeRequestNamed(mergeRequest);
    if (!named) throw new UserError('Name a Merge request by its number, such as 12, or by its URL.');
    const branch = await this.deps.git.currentBranch(id);
    if (branch && branch === (await this.deps.git.defaultBranch(id))) throw new UserError(`This Session is on ${branch}, the default branch, which has no Merge request.`);
    const found = await viewMergeRequest(this.deps.environmentOf(session).request, forge, session.workingCopy.path, named.number);
    if (named.url && !isPageOf(named.url, found.url)) throw new UserError(`${named.url} isn't a Merge request of this Project's repository.`);
    if (found.state !== 'open') throw new UserError(`That Merge request is ${found.state}: only an open one can be linked.`);
    await this.deps.transcripts.load(id);
    if (this.deps.store.get(id).status === 'archived') return;
    this.set(id, found, { branch: branch ?? found.branch, byHand: true });
  }

  setState(id: number, state: MergeRequestState): void {
    this.deps.store.update(id, { mergeRequestState: state });
  }

  async lookUpState(id: number): Promise<void> {
    const session = this.deps.store.get(id);
    const project = this.deps.project(session.projectId);
    if (!session.mergeRequest || project?.forge.state !== 'available') return;
    try {
      const found = await viewMergeRequest(this.deps.environmentOf(session).request, project.forge, project.checkout.path, session.mergeRequest.number);
      if (this.deps.shuttingDown() || found.url !== session.mergeRequest.url) return;
      this.deps.store.update(id, { mergeRequestState: found.state });
    } catch {
      return;
    }
  }

  deletesMerged(id: number): boolean {
    const session = this.deps.store.get(id);
    return this.deps.deleteMergedBranches() && !!worktreeBranch(session) && !!this.deps.project(session.projectId);
  }

  async deleteMerged(id: number): Promise<string | undefined> {
    const session = this.deps.store.get(id);
    const project = this.deps.project(session.projectId);
    const name = worktreeBranch(session);
    if (!this.deletesMerged(id) || !name || !project) return undefined;
    try {
      const environment = this.deps.environmentOf(session);
      const deleted = await this.deps.inGitQueue(project.id, async () => !(await isCheckedOut(environment, project.checkout.path, name)) && (await deleteBranch(environment, project.checkout.path, name)));
      if (!deleted) return undefined;
      this.deps.onCleanup?.({ kind: 'branch-deleted', sessionId: id, branch: name });
      return name;
    } catch (error) {
      console.error(`could not delete the merged branch ${name}:`, error);
      return undefined;
    }
  }

  async endedBranch({ id, itemId }: Commands['sessions.endedBranch']['params']): Promise<EndedBranch> {
    const { card, session, project, name } = await this.endedBranchOf(id, itemId);
    return keptBranch(this.deps.environmentOf(session), project.checkout.path, name, card.mergedHead);
  }

  async deleteEndedBranch({ id, itemId }: Commands['sessions.deleteEndedBranch']['params']): Promise<void> {
    const { card, session, project, name } = await this.endedBranchOf(id, itemId);
    if (session.status !== 'archived') throw new UserError('Archive this Session before deleting its branch.');
    const environment = this.deps.environmentOf(session);
    const deleted = await this.deps.inGitQueue(project.id, async () => {
      const kept = await keptBranch(environment, project.checkout.path, name, card.mergedHead);
      if (kept.state === 'checked-out') throw new UserError(`The branch ${name} is checked out in a worktree still.`);
      if (kept.state === 'kept' && kept.unpushedCommits) throw new UserError(`The branch ${name} has ${countText(kept.unpushedCommits, 'commit')} on no remote branch, which deleting it would lose. Push them first.`);
      return kept.state === 'kept' && (await deleteBranch(environment, project.checkout.path, name));
    });
    if (deleted) this.deps.transcripts.replace(id, { ...card, branchDeleted: name });
  }

  private set(id: number, mergeRequest: ForgeLink | undefined, linkage?: MergeRequestLinkage): void {
    const known = this.deps.store.get(id).mergeRequest;
    const link = mergeRequest && linkage && { number: mergeRequest.number, url: mergeRequest.url };
    const same = known?.number === link?.number && known?.url === link?.url;
    const was = this.links.get(id);
    if (same && was?.branch === linkage?.branch && was?.byHand === linkage?.byHand) return;
    if (link) this.links.set(id, linkage!);
    else this.links.delete(id);
    this.deps.store.saveRowOnly(id, { merge_request_branch: link ? linkage!.branch : null, merge_request_by_hand: link && linkage!.byHand ? 1 : 0 });
    if (same) return;
    this.deps.store.update(id, { mergeRequest: link, mergeRequestState: link ? 'open' : undefined, babysitOff: undefined, autoMerge: undefined });
    if (link) {
      this.deps.transcripts.endStreaming(id);
      this.deps.transcripts.add(id, { kind: 'merge-request', ...link });
    }
  }

  private async findBranchMergeRequest(session: Session, forge: ForgeStatus | undefined, branch: string): Promise<FoundMergeRequest | undefined> {
    const findFrom = (source: string) => findMergeRequest(this.deps.environmentOf(session).request, forge, session.workingCopy.path, source);
    const found = await findFrom(branch);
    if (found) return found;
    const otherName = await this.pushedUnderOtherName(session, branch);
    return otherName ? findFrom(otherName) : undefined;
  }

  private async pushedUnderOtherName(session: Session, branch: string): Promise<string | undefined> {
    const result = await this.deps.git.run(session.id, 'for-each-ref', '--format=%(upstream:remotename) %(upstream:remoteref)', `refs/heads/${branch}`);
    if (result.exitCode !== 0) throw new Error(`git for-each-ref failed: ${result.stderr}`);
    const upstream = /^origin refs\/heads\/(.+)$/.exec(result.stdout.trim())?.[1];
    if (!upstream || upstream === branch) return undefined;
    const bases = await this.deps.diffs.possibleBaseBranches(session);
    return bases.includes(upstream) ? undefined : upstream;
  }

  private async endedBranchOf(id: number, itemId: number) {
    const card = (await this.deps.transcripts.load(id)).value.find((item) => item.id === itemId);
    const session = this.deps.store.get(id);
    const name = card?.kind === 'merge-request-ended' ? branchToOffer(card, session) : undefined;
    if (card?.kind !== 'merge-request-ended' || !name) throw new UserError("This card's branch is no longer this Session's to delete.");
    const project = this.deps.project(session.projectId);
    if (!project) throw new UserError("This Session's Project was removed.");
    return { card, session, project, name };
  }
}

export function worktreeBranch(session: Session): string | undefined {
  return session.workingCopy.kind === 'worktree' ? session.branch : undefined;
}
