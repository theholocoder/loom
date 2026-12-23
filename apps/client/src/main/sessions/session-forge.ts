import { UserError } from '../../shared/errors';
import type { ForgeLink, ForgeStatus, IssueDetails, MergeRequestDetails, MergeRequestDiff, MergeRequestState, Project, Session, Timeline } from '../../shared/api';
import type { BridgeCall } from '../environments/exec';
import { issueNamedOrRefused, readIssue, readIssueTimeline, readNamedIssue } from '../projects/issues';
import { readMergeRequestDetails, readMergeRequestTimeline } from '../projects/merge-request-details';
import { readMergeRequestDiff } from '../projects/merge-request-diff';
import { replyToReviewThread, resolveReviewThread, squashAndMerge, viewMergeRequest } from '../projects/merge-requests';

export interface SessionForgeEnvironment {
  request: BridgeCall;
  tempDir(): string;
}

export interface SessionForgeOptions {
  session: (id: number) => Session | undefined;
  project: (id: number) => Project | undefined;
  environment: (session: Session) => SessionForgeEnvironment | undefined;
  linkIssue: (id: number, link: ForgeLink) => void;
}

type ForgeRead = { call: BridgeCall; tempDir: () => string; forge: ForgeStatus | undefined; workingCopy: string; checkout: string };

export class SessionForge {
  private stopped = false;

  constructor(private readonly options: SessionForgeOptions) {}

  async mergeRequest({ id }: { id: number }): Promise<MergeRequestDetails> {
    const { call, forge, checkout, number } = this.mergeRequestRead(this.get(id));
    return readMergeRequestDetails(call, forge, checkout, number);
  }

  async mergeRequestTimeline({ id }: { id: number }): Promise<Timeline> {
    const { call, forge, checkout, number } = this.mergeRequestRead(this.get(id));
    return readMergeRequestTimeline(call, forge, checkout, number);
  }

  async mergeRequestDiff({ id }: { id: number }): Promise<MergeRequestDiff> {
    const { call, forge, checkout, number } = this.mergeRequestRead(this.get(id));
    return readMergeRequestDiff(call, forge, checkout, number);
  }

  async squashAndMerge({ id, title, head }: { id: number; title: string; head: string }): Promise<{ state?: MergeRequestState }> {
    const session = this.unarchived(id);
    const subject = title.replace(/\s+/g, ' ').trim();
    if (!subject) throw new UserError('The squash commit needs a title.');
    if (!head) throw new UserError("Loom doesn't know which commit the Merge request is at: read it again first.");
    const { call, forge, checkout, number } = this.mergeRequestRead(session);
    await squashAndMerge(call, forge, checkout, number, { title: subject, head });
    try {
      return { state: (await viewMergeRequest(call, forge, checkout, number)).state };
    } catch {
      // Merged all the same: the next read says how it stands.
      return {};
    }
  }

  async replyToReviewThread({ id, thread, body }: { id: number; thread: string; body: string }): Promise<void> {
    const session = this.unarchived(id);
    if (typeof body !== 'string' || !body.trim()) throw new UserError('The reply is empty.');
    const { call, tempDir, forge, workingCopy, number } = this.mergeRequestRead(session);
    await replyToReviewThread(call, forge, workingCopy, tempDir(), number, String(thread), body.trim());
  }

  async resolveReviewThread({ id, thread }: { id: number; thread: string }): Promise<void> {
    const session = this.unarchived(id);
    const { call, forge, workingCopy, number } = this.mergeRequestRead(session);
    await resolveReviewThread(call, forge, workingCopy, number, String(thread));
  }

  async issue({ id }: { id: number }): Promise<IssueDetails> {
    const { call, forge, workingCopy, number } = this.issueRead(this.get(id));
    return readIssue(call, forge, workingCopy, number);
  }

  async issueTimeline({ id }: { id: number }): Promise<Timeline> {
    const { call, forge, workingCopy, number } = this.issueRead(this.get(id));
    return readIssueTimeline(call, forge, workingCopy, number);
  }

  async linkNamedIssue(id: number, issue: string): Promise<void> {
    const named = issueNamedOrRefused(issue);
    const { call, forge, workingCopy } = this.forgeRead(this.get(id));
    const found = await readNamedIssue(call, forge, workingCopy, named);
    if (this.stopped || this.get(id).status === 'archived') return;
    this.options.linkIssue(id, { number: found.number, url: found.url });
  }

  stop(): void {
    this.stopped = true;
  }

  private mergeRequestRead(session: Session): ForgeRead & { number: number } {
    if (!session.mergeRequest) throw new UserError('This Session has no Merge request.');
    return { ...this.forgeRead(session), number: session.mergeRequest.number };
  }

  private issueRead(session: Session): ForgeRead & { number: number } {
    if (!session.issue) throw new UserError('This Session has no issue.');
    return { ...this.forgeRead(session), number: session.issue.number };
  }

  private forgeRead(session: Session): ForgeRead {
    const project = this.options.project(session.projectId);
    if (!project) throw new UserError("This Session's Project was removed.");
    const environment = this.options.environment(session);
    if (!environment) throw new Error(`unknown Environment "${project.checkout.environmentId}"`);
    const gone = session.status === 'archived' || session.worktreeMissing;
    return {
      call: environment.request,
      tempDir: () => environment.tempDir(),
      forge: project.forge,
      workingCopy: gone ? project.checkout.path : session.workingCopy.path,
      checkout: project.checkout.path,
    };
  }

  private unarchived(id: number): Session {
    const session = this.get(id);
    if (session.status === 'archived') throw new UserError('This Session is archived.');
    return session;
  }

  private get(id: number): Session {
    const session = this.options.session(id);
    if (!session) throw new Error(`unknown Session ${id}`);
    return session;
  }
}
