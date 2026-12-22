import { UserError } from '../../shared/errors';
import { forgeName, MERGE_REQUEST_PROBLEMS, mergeRequestRef, readCiOf, squashTitle, type AutoMergeHold, type BabysitCheck, type BabysitCi, type BabysitStatus, type EndedMergeRequestState, type FeedbackInfo, type FeedbackItem, type Commands, type MergeRequestCi, type MergeRequestProblem, type MergeRequestState, type Project, type ReviewCount, type ReviewThread, type Session } from '../../shared/api';
import type { Clock, TimerHandle } from '../clock';
import { isTimeout } from '../environments/exec';
import { ciOf, readMergeRequestActivity, type MergeRequestActivity } from '../projects/merge-request-activity';
import { autoMerge, cancelForgeMerge, type ForgeEnvironment } from '../projects/merge-requests';
import type { LoomDatabase } from '../storage/database';
import { Topic } from '../topic';
import { autoMergeStep, forgeWillMerge, FIRST_CHECK_GRACE_MS, type AutoMergeStep, type MergeProgress } from './auto-merge';
import { inRunOrAsking } from '../../shared/going-on';

export const POLL_WHILE_CI_PENDING_MS = 30_000;
export const POLL_MS = 3 * 60_000;
export const QUIET_WINDOW_MS = 2 * 60_000;

export interface FeedbackDelivery {
  info: FeedbackInfo[];
  feedback?: { number: number; url: string; items: FeedbackItem[]; ci?: BabysitCi };
}

export interface BabysitSessions {
  list(): Session[];
  setBabysit(id: number, status: BabysitStatus | undefined): void;
  setMergeRequestState(id: number, state: MergeRequestState): void;
  sendProblems(id: number, problems: { url: string; items: FeedbackItem[] }): Promise<void>;
  deliverFeedback(id: number, delivery: FeedbackDelivery): Promise<boolean>;
  endMergeRequest(id: number, state: EndedMergeRequestState, head?: string): Promise<boolean>;
  autoMergeFailed(id: number, message: string, options: { turnOff: boolean }): Promise<void>;
}

export interface BabysitOptions {
  db: LoomDatabase;
  clock: Clock;
  sessions: BabysitSessions;
  project: (id: number) => Project | undefined;
  environment: (environmentId: string) => ForgeEnvironment | undefined;
}

interface BabysitRecord {
  number: number;
  url: string;
  baselined: boolean;
  seen: string[];
  olderReviews?: { key: string; url: string }[];
  ciReported?: string;
  sentBeforeCiEnded?: { head: string; runs: string[] };
  conflictsReported: boolean;
  behindReportedAt?: string;
  pending: FeedbackItem[];
  quietUntil?: number;
  info: FeedbackInfo[];
  lastCi?: MergeRequestCi;
  reviews?: ReviewCount;
  threads?: ReviewThread[];
  lastPollAt?: number;
  stale: boolean;
  ended?: EndedMergeRequestState;
  endedHead?: string;
  merge: MergeProgress;
  forgeMerges?: boolean;
  autoMergeHold?: AutoMergeHold;
}

type SavedRecord = Omit<BabysitRecord, 'merge'> & { merge?: MergeProgress; ci?: BabysitCi; checks?: BabysitCheck[] };

interface Leftover {
  sessionId: number;
  projectId: number;
  number: number;
  told: boolean;
}

export class Babysit {
  private readonly records = new Map<number, BabysitRecord>();
  private readonly nextPolls = new Map<number, TimerHandle>();
  private readonly quietEnds = new Map<number, TimerHandle>();
  private readonly threadTopics = new Map<number, Topic<ReviewThread[]>>();
  private readonly polling = new Set<string>();
  private readonly takenIn = new WeakMap<BabysitRecord, MergeRequestActivity>();
  private readonly fixing = new Map<number, Promise<void>>();
  private readonly flushing = new Map<number, Promise<boolean>>();
  private readonly off = new Set<number>();
  private readonly noLongerOpen = new Set<number>();
  private readonly pollAgain = new Set<number>();
  private readonly autoMerging = new Map<number, 'agent-idle' | 'agent-busy'>();
  private readonly forgeWrites = new Map<number, Promise<void>>();
  private readonly decisions = new Map<number, number>();
  private readonly leftovers = new Map<string, Leftover>();
  private leftoverRetry: TimerHandle | undefined;
  private writes: Promise<unknown> = Promise.resolve();
  private stopped = false;

  private constructor(private readonly options: BabysitOptions) {}

  static async load(options: BabysitOptions): Promise<Babysit> {
    const babysit = new Babysit(options);
    const rows = await options.db.selectFrom('babysit').selectAll().execute();
    const saved = new Map(rows.map((row) => [row.session_id, recordOf(JSON.parse(row.state) as SavedRecord)]));
    for (const row of await options.db.selectFrom('leftover_auto_merges').selectAll().execute()) {
      babysit.leftovers.set(leftoverKey(row.project_id, row.number), { sessionId: row.session_id, projectId: row.project_id, number: row.number, told: true });
    }
    for (const session of options.sessions.list()) {
      const link = session.status === 'archived' ? undefined : session.mergeRequest;
      if (!link) continue;
      const known = saved.get(session.id);
      if (!known && session.mergeRequestState !== undefined && session.mergeRequestState !== 'open') continue;
      const record = known?.url === link.url ? known : newRecord(link);
      babysit.records.set(session.id, record);
      if (session.mergeRequestState && session.mergeRequestState !== 'open') babysit.noLongerOpen.add(session.id);
      const switched = autoMergeSwitch(session);
      if (switched) babysit.autoMerging.set(session.id, switched);
      if (session.babysitOff) {
        babysit.off.add(session.id);
        continue;
      }
      options.sessions.setBabysit(session.id, statusOf(record));
      if (record.pending.length) babysit.armQuietEnd(session.id, record);
    }
    for (const id of saved.keys()) if (!babysit.records.has(id)) babysit.write(() => options.db.deleteFrom('babysit').where('session_id', '=', id).execute());
    return babysit;
  }

  subscribeThreads(id: number, listener: (threads: ReviewThread[]) => void): () => void {
    if (!this.options.sessions.list().some((s) => s.id === id)) throw new Error(`unknown Session ${id}`);
    let topic = this.threadTopics.get(id);
    if (!topic) this.threadTopics.set(id, (topic = new Topic(this.threadsOf(id))));
    return topic.subscribe(listener);
  }

  sessionsChanged(list: Session[]): void {
    if (this.stopped) return;
    const ids = new Set(list.map((s) => s.id));
    for (const id of new Set([...this.records.keys(), ...this.threadTopics.keys()])) {
      if (ids.has(id)) continue;
      if (this.records.has(id)) this.forget(id);
      this.threadTopics.get(id)?.set([]);
      this.threadTopics.delete(id);
    }
    for (const session of list) {
      const link = session.status === 'archived' ? undefined : session.mergeRequest;
      const record = this.records.get(session.id);
      if (record && record.url !== link?.url) this.drop(session.id);
      if (!link) continue;
      if (this.records.has(session.id)) {
        this.followSwitch(session);
        this.followReopening(session);
        this.followAutoMerge(session);
        void this.flush(session.id);
      } else if (session.mergeRequestState === 'open') {
        const fresh = newRecord(link);
        this.records.set(session.id, fresh);
        this.options.sessions.setBabysit(session.id, statusOf(fresh));
        this.save(session.id, fresh);
        void this.poll(session.id);
      }
    }
  }

  private followSwitch({ id, babysitOff }: Session): void {
    const record = this.records.get(id)!;
    if (!!babysitOff === this.off.has(id)) return;
    if (babysitOff) {
      this.off.add(id);
      this.clearTimers(id);
      record.autoMergeHold = undefined;
      this.letGo(id, record);
      this.save(id, record);
      this.options.sessions.setBabysit(id, undefined);
      this.publishThreads(id);
      return;
    }
    this.off.delete(id);
    this.options.sessions.setBabysit(id, statusOf(record));
    this.publishThreads(id);
    if (record.pending.length) this.armQuietEnd(id, record);
    void this.poll(id);
  }

  private followReopening({ id, mergeRequestState }: Session): void {
    if (mergeRequestState !== 'open') {
      if (mergeRequestState) this.noLongerOpen.add(id);
      return;
    }
    if (!this.noLongerOpen.delete(id)) return;
    const record = this.records.get(id)!;
    record.ended = undefined;
    record.endedHead = undefined;
    this.save(id, record);
    this.pollNow(id);
  }

  private followAutoMerge(session: Session): void {
    const { id } = session;
    const was = this.autoMerging.get(id);
    const is = autoMergeSwitch(session);
    if (was === is) return;
    if (is) this.autoMerging.set(id, is);
    else this.autoMerging.delete(id);
    this.decideAgain(id);
    if (this.off.has(id)) return;
    const record = this.records.get(id)!;
    if (is === 'agent-idle') return void this.pollNow(id);
    record.autoMergeHold = is && { on: 'agent' };
    this.options.sessions.setBabysit(id, statusOf(record));
    this.save(id, record);
    void this.disarm(id, record);
  }

  fixProblems({ id, problems }: Commands['sessions.fixMergeRequest']['params']): Promise<void> {
    if (!Array.isArray(problems) || !problems.length || !problems.every((problem) => MERGE_REQUEST_PROBLEMS.includes(problem))) throw new Error('Fixing a Merge request needs the problems to fix.');
    const earlier = this.fixing.get(id) ?? Promise.resolve();
    const fixed = earlier.catch(() => {}).then(() => this.askToFix(id, problems));
    const settled = fixed.catch(() => {}).finally(() => {
      if (this.fixing.get(id) === settled) this.fixing.delete(id);
    });
    this.fixing.set(id, settled);
    return fixed;
  }

  private async askToFix(id: number, problems: MergeRequestProblem[]): Promise<void> {
    const session = this.options.sessions.list().find((s) => s.id === id);
    const record = this.records.get(id);
    if (!session || !record || session.mergeRequestState !== 'open') throw new UserError('This Session has no open Merge request.');
    const ref = this.refOf(session.projectId, record.number);
    const activity = await this.readLatest(session, record);
    if (this.stopped || this.records.get(id) !== record) throw new UserError("This Session's Merge request changed meanwhile. Try again.");
    if (activity.state !== 'open') {
      this.pollNow(id);
      throw new UserError(`${ref} is ${activity.state}.`);
    }
    if (problems.includes('checks') && 'error' in activity.ci) throw new UserError(`Loom couldn't read the checks of ${ref}: ${activity.ci.error}`);
    if (problems.includes('reviews') && activity.merging.changesRequested === undefined) throw new UserError(`Loom couldn't read the reviews of ${ref}. Try again.`);
    if (this.polling.has(`${id}:${record.url}`)) this.pollAgain.add(id);
    this.takeIn(id, record, activity);
    this.decideAgain(id);
    const older = record.olderReviews ?? [];
    const items = problemItems(problems, activity, new Set(older.map(({ key }) => key)));
    if (!items.length) {
      this.publish(id, record);
      throw new UserError(`${ref} has none of these problems any more.`);
    }
    const urls = new Set(items.flatMap((item) => ('url' in item ? [item.url] : [])));
    const held = record.pending.filter((item) => items.some((sent) => sameFeedback(sent, item)));
    const { sentBeforeCiEnded, conflictsReported, behindReportedAt } = record;
    record.pending = record.pending.filter((item) => !held.includes(item));
    record.olderReviews = older.filter(({ url }) => !urls.has(url));
    const sends = (kind: FeedbackItem['kind']) => items.some((item) => item.kind === kind);
    if (sends('ci-failed') && !('error' in activity.ci) && activity.ci.status === 'pending') record.sentBeforeCiEnded = { head: activity.head, runs: activity.ci.failing.map(({ run }) => run) };
    if (sends('conflicts')) record.conflictsReported = true;
    if (sends('behind')) record.behindReportedAt = activity.head;
    this.publish(id, record);
    try {
      await this.options.sessions.sendProblems(id, { url: record.url, items });
    } catch (error) {
      if (this.records.get(id) === record) {
        record.pending.unshift(...held);
        record.olderReviews = older;
        Object.assign(record, { sentBeforeCiEnded, conflictsReported, behindReportedAt });
        if (record.pending.length) {
          record.quietUntil ??= this.options.clock.now();
          if (!this.off.has(id)) this.armQuietEnd(id, record);
        }
        this.publish(id, record);
      }
      throw error;
    }
  }

  private async readLatest(session: Session, record: BabysitRecord): Promise<MergeRequestActivity> {
    for (;;) {
      const before = this.takenIn.get(record);
      const activity = await this.read(session, record, { forMerging: true });
      await this.flushing.get(session.id)?.catch(() => {});
      if (this.takenIn.get(record) === before) return activity;
    }
  }

  private publish(id: number, record: BabysitRecord): void {
    this.publishThreads(id);
    if (!this.off.has(id)) this.options.sessions.setBabysit(id, statusOf(record));
    this.save(id, record);
  }

  pollAll(): void {
    if (this.stopped) return;
    for (const leftover of this.leftovers.values()) void this.cancelLeftover(leftover);
    for (const [id, record] of this.records) void (record.ended ? this.flush(id) : this.poll(id));
  }

  pollNow(id: number): boolean {
    const record = this.records.get(id);
    if (this.stopped || !record || this.off.has(id)) return false;
    if (this.polling.has(`${id}:${record.url}`)) this.pollAgain.add(id);
    else void this.poll(id);
    return true;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const handle of [...this.nextPolls.values(), ...this.quietEnds.values()]) this.options.clock.clearTimeout(handle);
    if (this.leftoverRetry !== undefined) this.options.clock.clearTimeout(this.leftoverRetry);
    this.nextPolls.clear();
    this.quietEnds.clear();
    await Promise.allSettled([...this.flushing.values(), ...this.forgeWrites.values()]);
    await this.writes;
  }

  private async poll(id: number): Promise<void> {
    const record = this.records.get(id);
    const session = this.options.sessions.list().find((s) => s.id === id);
    if (!record || !session || session.mergeRequestState !== 'open' || this.off.has(id)) return;
    const pollKey = `${id}:${record.url}`;
    if (this.polling.has(pollKey)) return;
    this.polling.add(pollKey);
    const wanted = !!session.autoMerge;
    let activity: MergeRequestActivity | undefined;
    try {
      activity = await this.read(session, record, { forMerging: wanted });
    } catch {
      // Only the badge says so: a flaky network shouldn't disturb the Session.
    } finally {
      this.polling.delete(pollKey);
    }
    // What it read may be out of date already: the next read takes it in instead.
    if (this.pollAgain.delete(id)) return this.poll(id);
    if (this.stopped || this.records.get(id) !== record || this.off.has(id)) return;
    if (activity) {
      this.takeIn(id, record, activity);
      this.decideAgain(id);
    }
    else record.stale = true;
    const step = activity?.state === 'open' && wanted && this.autoMerging.has(id) ? this.stepFor(id, record, activity) : undefined;
    if (activity) record.autoMergeHold = step?.do === 'hold' ? step.hold : undefined;
    // Threads before the Session's new lastPollAt: a thread resolved here stays hidden until the new list lands.
    if (activity) this.publishThreads(id);
    this.options.sessions.setBabysit(id, statusOf(record));
    this.save(id, record);
    if (activity && activity.state !== 'open') {
      this.clearTimers(id);
      record.ended = activity.state;
      record.endedHead = activity.head || undefined;
      this.save(id, record);
      this.options.sessions.setMergeRequestState(id, activity.state);
      return this.flush(id);
    }
    this.armNextPoll(id, record);
    if (activity && step) this.takeStep(id, record, activity, step);
    else if (activity && !this.autoMerging.has(id)) void this.disarm(id, record);
    if (activity) void this.flush(id);
  }

  private async read(session: Session, record: BabysitRecord, options?: { forMerging: boolean }): Promise<MergeRequestActivity> {
    const { environment, forge, checkout } = this.placeOf(session.projectId);
    return readMergeRequestActivity(environment.request, forge, checkout, record.number, options);
  }

  private placeOf(projectId: number) {
    const project = this.options.project(projectId);
    const environment = project && this.options.environment(project.checkout.environmentId);
    if (!project || !environment) throw new UserError('its Environment is gone');
    // In the Project's checkout: the Session's worktree may be gone.
    return { environment, forge: project.forge, checkout: project.checkout.path };
  }

  private takeStep(id: number, record: BabysitRecord, activity: MergeRequestActivity, step: AutoMergeStep): void {
    if (step.do !== 'hold') void this.merge(id, record, activity, step.do === 'arm' ? 'forge' : 'loom');
    else if (step.disarm) void this.disarm(id, record);
  }

  private stepFor(id: number, record: BabysitRecord, activity: MergeRequestActivity): AutoMergeStep {
    return autoMergeStep(activity, record.merge, { busy: this.autoMerging.get(id) === 'agent-busy', now: this.options.clock.now() });
  }

  private decideAgain(id: number): void {
    this.decisions.set(id, (this.decisions.get(id) ?? 0) + 1);
  }

  private merge(id: number, record: BabysitRecord, { head, merging }: MergeRequestActivity, by: 'loom' | 'forge'): Promise<void> {
    const decision = this.decisions.get(id);
    const stillWanted = () => !this.stopped && this.records.get(id) === record && this.autoMerging.get(id) === 'agent-idle' && this.decisions.get(id) === decision;
    return this.writeToForge(id, async () => {
      const session = this.options.sessions.list().find((s) => s.id === id);
      if (!session || !stillWanted()) return;
      const { projectId } = session;
      const { title, description } = merging;
      try {
        const { environment, forge, checkout } = this.placeOf(projectId);
        if (record.merge.handover && merging.forgeMerges) {
          await cancelForgeMerge(environment.request, forge, checkout, record.number);
          this.tookBack(id, record);
        }
        if (!stillWanted()) return;
        this.dropLeftover(projectId, record.number);
        record.merge.handover = { by, projectId, head, title, description };
        if (by === 'forge') this.save(id, record);
        await this.writes;
        const commit = { title: squashTitle(forge.kind, { title, number: record.number }), description, head };
        if (!(await autoMerge(environment, forge, checkout, record.number, commit, by, stillWanted))) {
          record.merge.handover = undefined;
          if (this.records.get(id) === record) this.save(id, record);
          return;
        }
      } catch (error) {
        await this.refused(id, record, session, head, error as Error);
        return;
      }
      if (this.records.get(id) === record) this.save(id, record);
      this.decideAgain(id);
      this.pollNow(id);
    });
  }

  private async refused(id: number, record: BabysitRecord, session: Session, head: string, error: Error): Promise<void> {
    const now = await this.read(session, record, { forMerging: true }).catch(() => undefined);
    if (this.records.get(id) !== record) return;
    if (now ? !now.merging.forgeMerges : record.merge.handover?.by === 'loom') this.tookBack(id, record);
    this.save(id, record);
    if (isTimeout(error.cause)) return;
    if (!now || now.state !== 'open' || now.head !== head || this.stepFor(id, record, now).do === 'hold') return;
    await this.options.sessions.autoMergeFailed(id, `Loom couldn't merge ${this.refOf(session.projectId, record.number)}, so Auto-merge is now off. ${error.message}`, { turnOff: true });
  }

  private disarm(id: number, record: BabysitRecord): Promise<void> {
    return this.writeToForge(id, async () => {
      const { handover } = record.merge;
      if (!handover || this.stopped) return;
      const { environment, forge, checkout } = this.placeOf(handover.projectId);
      try {
        await cancelForgeMerge(environment.request, forge, checkout, record.number);
      } catch {
        return;
      }
      if (record.merge.handover === handover) this.tookBack(id, record);
      this.decideAgain(id);
      if (this.autoMerging.get(id) === 'agent-idle') this.pollNow(id);
    });
  }

  private tookBack(id: number, record: BabysitRecord): void {
    record.merge.handover = undefined;
    record.forgeMerges = false;
    if (this.records.get(id) !== record) return;
    this.save(id, record);
    if (!this.off.has(id)) this.options.sessions.setBabysit(id, statusOf(record));
  }

  private letGo(id: number, record: BabysitRecord): void {
    const { handover } = record.merge;
    if (!handover) return;
    record.merge.handover = undefined;
    const { projectId } = handover;
    const leftover: Leftover = { sessionId: id, projectId, number: record.number, told: false };
    this.leftovers.set(leftoverKey(projectId, record.number), leftover);
    this.write(() =>
      this.options.db
        .insertInto('leftover_auto_merges')
        .values({ project_id: projectId, number: leftover.number, session_id: id })
        .onConflict((oc) => oc.columns(['project_id', 'number']).doUpdateSet({ session_id: id }))
        .execute(),
    );
    void this.cancelLeftover(leftover);
  }

  private cancelLeftover(leftover: Leftover): Promise<void> {
    const { sessionId, projectId, number } = leftover;
    return this.writeToForge(sessionId, async () => {
      if (this.stopped || this.leftovers.get(leftoverKey(projectId, number)) !== leftover) return;
      try {
        const { environment, forge, checkout } = this.placeOf(projectId);
        await cancelForgeMerge(environment.request, forge, checkout, number);
      } catch (error) {
        const now = await this.readLeftover(leftover).catch(() => undefined);
        const merging = !now || (now.state === 'open' && now.merging.forgeMerges);
        if (merging && !leftover.told) await this.options.sessions.autoMergeFailed(sessionId, this.stillMerging(projectId, number, error as Error), { turnOff: false });
        leftover.told = true;
        if (merging && this.options.project(projectId)) return this.retryLeftovers();
      }
      this.dropLeftover(projectId, number);
    });
  }

  private retryLeftovers(): void {
    if (this.stopped || this.leftoverRetry !== undefined) return;
    this.leftoverRetry = this.options.clock.setTimeout(() => {
      this.leftoverRetry = undefined;
      for (const leftover of this.leftovers.values()) void this.cancelLeftover(leftover);
    }, POLL_MS);
  }

  private async readLeftover({ projectId, number }: Leftover): Promise<MergeRequestActivity> {
    const { environment, forge, checkout } = this.placeOf(projectId);
    return readMergeRequestActivity(environment.request, forge, checkout, number);
  }

  private dropLeftover(projectId: number, number: number): void {
    if (!this.leftovers.delete(leftoverKey(projectId, number))) return;
    this.write(() => this.options.db.deleteFrom('leftover_auto_merges').where('project_id', '=', projectId).where('number', '=', number).execute());
  }

  private stillMerging(projectId: number, number: number, error: Error): string {
    const forge = forgeName(this.options.project(projectId)?.forge.kind);
    return `Loom couldn't turn off ${forge}'s auto-merge on ${this.refOf(projectId, number)}, so ${forge} may still merge it. ${error.message}`;
  }

  private writeToForge(id: number, write: () => Promise<void>): Promise<void> {
    const done = (this.forgeWrites.get(id) ?? Promise.resolve())
      .then(write)
      .catch((error: unknown) => console.error(`could not auto-merge Session ${id}'s Merge request:`, error))
      .finally(() => {
        if (this.forgeWrites.get(id) === done) this.forgeWrites.delete(id);
      });
    this.forgeWrites.set(id, done);
    return done;
  }

  private refOf(projectId: number, number: number): string {
    return mergeRequestRef(this.options.project(projectId)?.forge.kind, number);
  }

  private takeIn(id: number, record: BabysitRecord, activity: MergeRequestActivity): void {
    this.takenIn.set(record, activity);
    const now = this.options.clock.now();
    const baseline = !record.baselined;
    const seen = new Set(record.seen);
    const fresh = baseline ? [] : activity.feedback.filter(({ key }) => !seen.has(key)).map(({ item }) => item);
    const info: FeedbackInfo[] = baseline ? [] : activity.approvals.filter(({ key }) => !seen.has(key)).map(({ author, url }) => ({ event: 'approved', author, url }));

    const ci = 'error' in activity.ci ? undefined : activity.ci;
    if (ci && (ci.status === 'failed' || ci.status === 'passed') && ci.key !== record.ciReported) {
      record.ciReported = ci.key;
      const sent = record.sentBeforeCiEnded?.head === activity.head ? record.sentBeforeCiEnded.runs : [];
      const failing = ci.failing.filter(({ run }) => !sent.includes(run)).map(({ check }) => check);
      record.sentBeforeCiEnded = undefined;
      if (ci.status === 'failed') fresh.push(...(failing.length || !sent.length ? [{ kind: 'ci-failed' as const, checks: failing }] : []));
      else if (!baseline) info.push({ event: 'ci-passed', url: record.url });
    }
    if (activity.conflicts === true && !record.conflictsReported) {
      record.conflictsReported = true;
      fresh.push({ kind: 'conflicts', target: activity.target });
    } else if (activity.conflicts === false) {
      record.conflictsReported = false;
    }
    // A conflict says it already: the rebase that resolves it brings the branch up to date.
    const mayBeBehind = activity.behind !== false && activity.conflicts !== true;
    if (mayBeBehind && activity.behind === true && record.behindReportedAt !== activity.head) {
      record.behindReportedAt = activity.head;
      fresh.push({ kind: 'behind', target: activity.target });
    } else if (activity.behind === false) {
      record.behindReportedAt = undefined;
    }

    // What has stopped being true by the time it would be told isn't worth waking anyone for.
    const replacedCi = fresh.some((item) => item.kind === 'ci-failed');
    record.pending = record.pending.filter((item) => {
      if (item.kind === 'conflicts') return activity.conflicts !== false;
      if (item.kind === 'behind') return mayBeBehind;
      return item.kind !== 'ci-failed' || ((!ci || ci.status === 'failed') && !replacedCi);
    });
    record.pending.push(...fresh);
    if (!record.pending.length) record.quietUntil = undefined;
    else if (fresh.length) {
      record.quietUntil = now + QUIET_WINDOW_MS;
      this.armQuietEnd(id, record);
    }
    record.info.push(...info);
    const known = new Set(activity.feedback.map(({ key }) => key));
    const older = baseline ? known : new Set(record.olderReviews?.map(({ key }) => key));
    record.olderReviews = activity.unresolved.flatMap(({ key, item }) => (older.has(key) && known.has(key) && 'url' in item ? [{ key, url: item.url }] : []));
    record.seen = [...activity.feedback, ...activity.approvals].map(({ key }) => key);
    record.baselined = true;
    record.lastCi = ciOf(activity.ci);
    record.reviews = activity.reviews;
    record.threads = activity.threads;
    record.lastPollAt = now;
    if (!forgeWillMerge(activity, record.merge.handover) && !this.forgeWrites.has(id)) record.merge.handover = undefined;
    record.merge.checksSeen ||= !!ci && (ci.status !== undefined || ci.checks.length > 0);
    if (record.merge.head?.oid !== activity.head) record.merge.head = { oid: activity.head, since: now };
    record.forgeMerges = forgeWillMerge(activity, record.merge.handover);
    record.stale = false;
    if (activity.state !== 'open') {
      record.pending = [];
      record.info = [];
      record.merge.handover = undefined;
      record.quietUntil = undefined;
    }
  }

  private async flush(id: number): Promise<void> {
    const record = this.records.get(id);
    if (!record || this.stopped || this.flushing.has(id) || this.off.has(id)) return;
    if (record.ended) return this.end(id, record, record.ended);
    const quiet = record.pending.length > 0 && record.quietUntil !== undefined && record.quietUntil <= this.options.clock.now();
    if (!quiet && !record.info.length) return;
    const info = [...record.info];
    const items = quiet ? [...record.pending] : [];
    const ci = readCiOf(record.lastCi)?.status;
    const delivering = this.options.sessions.deliverFeedback(id, {
      info,
      ...(items.length ? { feedback: { number: record.number, url: record.url, items, ...(ci ? { ci } : {}) } } : {}),
    });
    this.flushing.set(id, delivering);
    let delivered = false;
    try {
      delivered = await delivering;
    } catch (error) {
      console.error(`could not give Session ${id} its Merge request's feedback:`, error);
    } finally {
      this.flushing.delete(id);
    }
    if (!delivered || this.records.get(id) !== record) return;
    record.info = record.info.filter((entry) => !info.includes(entry));
    record.pending = record.pending.filter((entry) => !items.includes(entry));
    if (!record.pending.length) record.quietUntil = undefined;
    this.save(id, record);
  }

  private async end(id: number, record: BabysitRecord, state: EndedMergeRequestState): Promise<void> {
    const ending = this.options.sessions.endMergeRequest(id, state, record.endedHead);
    this.flushing.set(id, ending);
    let done = false;
    try {
      done = await ending;
    } catch (error) {
      console.error(`could not archive Session ${id} for its Merge request ${state}:`, error);
    } finally {
      this.flushing.delete(id);
    }
    if (!done || this.records.get(id) !== record) return;
    record.ended = undefined;
    record.endedHead = undefined;
    this.save(id, record);
  }

  private armNextPoll(id: number, record: BabysitRecord): void {
    const handle = this.nextPolls.get(id);
    if (handle !== undefined) this.options.clock.clearTimeout(handle);
    this.nextPolls.set(
      id,
      this.options.clock.setTimeout(() => {
        this.nextPolls.delete(id);
        void this.poll(id);
      }, this.nextPollIn(record)),
    );
  }

  private nextPollIn({ lastCi, autoMergeHold, merge }: BabysitRecord): number {
    if (readCiOf(lastCi)?.status === 'pending') return POLL_WHILE_CI_PENDING_MS;
    if (autoMergeHold?.on !== 'first-check' || !merge.head) return POLL_MS;
    return Math.max(0, merge.head.since + FIRST_CHECK_GRACE_MS - this.options.clock.now());
  }

  private armQuietEnd(id: number, record: BabysitRecord): void {
    const handle = this.quietEnds.get(id);
    if (handle !== undefined) this.options.clock.clearTimeout(handle);
    this.quietEnds.set(
      id,
      this.options.clock.setTimeout(() => {
        this.quietEnds.delete(id);
        void this.flush(id);
      }, Math.max(0, (record.quietUntil ?? 0) - this.options.clock.now())),
    );
  }

  private clearTimers(id: number): void {
    for (const timers of [this.nextPolls, this.quietEnds]) {
      const handle = timers.get(id);
      if (handle !== undefined) this.options.clock.clearTimeout(handle);
      timers.delete(id);
    }
  }

  private drop(id: number): void {
    this.forget(id);
    this.options.sessions.setBabysit(id, undefined);
    this.publishThreads(id);
  }

  private forget(id: number): void {
    const record = this.records.get(id);
    this.records.delete(id);
    this.off.delete(id);
    this.noLongerOpen.delete(id);
    this.autoMerging.delete(id);
    this.decideAgain(id);
    if (record) this.letGo(id, record);
    this.clearTimers(id);
    this.write(() => this.options.db.deleteFrom('babysit').where('session_id', '=', id).execute());
  }

  private threadsOf(id: number): ReviewThread[] {
    return (!this.off.has(id) && this.records.get(id)?.threads) || [];
  }

  private publishThreads(id: number): void {
    this.threadTopics.get(id)?.set(this.threadsOf(id));
  }

  private save(id: number, record: BabysitRecord): void {
    const row = { session_id: id, state: JSON.stringify(record) };
    this.write(() =>
      this.options.db
        .insertInto('babysit')
        .values(row)
        .onConflict((oc) => oc.column('session_id').doUpdateSet({ state: row.state }))
        .execute(),
    );
  }

  private write(write: () => Promise<unknown>): void {
    this.writes = this.writes.then(write).catch((error: unknown) => console.error('could not save Babysit state:', error));
  }
}

function newRecord({ number, url }: { number: number; url: string }): BabysitRecord {
  return { number, url, baselined: false, seen: [], conflictsReported: false, pending: [], info: [], stale: false, merge: { checksSeen: false } };
}

function problemItems(problems: MergeRequestProblem[], { ci, conflicts, behind, target, unresolved }: MergeRequestActivity, older: Set<string>): FeedbackItem[] {
  const wants = (problem: MergeRequestProblem) => problems.includes(problem);
  const failed = 'error' in ci ? [] : ci.failing.map(({ check }) => check);
  const reviews = unresolved.filter(({ key, commentOnly }) => (wants('reviews') && !commentOnly) || (wants('older-reviews') && older.has(key)));
  return [
    ...(wants('checks') && failed.length ? [{ kind: 'ci-failed' as const, checks: failed }] : []),
    ...(wants('conflicts') && conflicts !== false ? [{ kind: 'conflicts' as const, target }] : []),
    ...(wants('behind') && behind !== false ? [{ kind: 'behind' as const, target }] : []),
    ...reviews.map(({ item }) => item),
  ];
}

function sameFeedback(a: FeedbackItem, b: FeedbackItem): boolean {
  return a.kind === b.kind && ('url' in a ? a.url : undefined) === ('url' in b ? b.url : undefined);
}

function leftoverKey(projectId: number, number: number): string {
  return `${projectId}:${number}`;
}

function autoMergeSwitch(session: Session): 'agent-idle' | 'agent-busy' | undefined {
  if (!session.autoMerge) return undefined;
  return inRunOrAsking(session) || session.queue?.length ? 'agent-busy' : 'agent-idle';
}

function recordOf({ ci, checks, merge, ...saved }: SavedRecord): BabysitRecord {
  const seen = readCiOf(saved.lastCi);
  const record = { ...saved, merge: merge ?? { checksSeen: !!ci || !!checks?.length || !!seen?.status || !!seen?.checks.length } };
  if (record.lastCi || (!ci && !checks)) return record;
  return { ...record, lastCi: { ...(ci ? { status: ci } : {}), checks: checks ?? [] } };
}

function statusOf({ lastCi, reviews, olderReviews, lastPollAt, stale, forgeMerges, autoMergeHold }: BabysitRecord): BabysitStatus {
  return { stale, ...(lastCi ? { ci: lastCi } : {}), ...(reviews ? { reviews } : {}), ...(olderReviews?.length ? { olderReviewUrls: olderReviews.map(({ url }) => url) } : {}), ...(lastPollAt !== undefined ? { lastPollAt } : {}), ...(forgeMerges ? { forgeMerges } : {}), ...(autoMergeHold ? { autoMergeHold } : {}) };
}
