import { UserError } from '../../shared/errors';
import { readCiOf, type BabysitCheck, type BabysitCi, type BabysitStatus, type EndedMergeRequestState, type FeedbackInfo, type FeedbackItem, type MergeRequestCi, type MergeRequestState, type Project, type ReviewCount, type ReviewThread, type Session } from '../../shared/api';
import type { Clock, TimerHandle } from '../clock';
import type { BridgeCall } from '../environments/exec';
import { ciOf, readMergeRequestActivity, type MergeRequestActivity } from '../projects/merge-request-activity';
import type { LoomDatabase } from '../storage/database';
import { Topic } from '../topic';

export const POLL_WHILE_CI_PENDING_MS = 60_000;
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
  deliverFeedback(id: number, delivery: FeedbackDelivery): Promise<boolean>;
  endMergeRequest(id: number, state: EndedMergeRequestState, head?: string): Promise<boolean>;
}

export interface BabysitOptions {
  db: LoomDatabase;
  clock: Clock;
  sessions: BabysitSessions;
  project: (id: number) => Project | undefined;
  call: (environmentId: string) => BridgeCall | undefined;
}

interface BabysitRecord {
  number: number;
  url: string;
  baselined: boolean;
  seen: string[];
  ciReported?: string;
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
}

type SavedRecord = BabysitRecord & { ci?: BabysitCi; checks?: BabysitCheck[] };

export class Babysit {
  private readonly records = new Map<number, BabysitRecord>();
  private readonly nextPolls = new Map<number, TimerHandle>();
  private readonly quietEnds = new Map<number, TimerHandle>();
  private readonly threadTopics = new Map<number, Topic<ReviewThread[]>>();
  private readonly polling = new Set<string>();
  private readonly flushing = new Map<number, Promise<boolean>>();
  private readonly off = new Set<number>();
  private readonly pollAgain = new Set<number>();
  private writes: Promise<unknown> = Promise.resolve();
  private stopped = false;

  private constructor(private readonly options: BabysitOptions) {}

  static async load(options: BabysitOptions): Promise<Babysit> {
    const babysit = new Babysit(options);
    const rows = await options.db.selectFrom('babysit').selectAll().execute();
    const saved = new Map(rows.map((row) => [row.session_id, recordOf(JSON.parse(row.state) as SavedRecord)]));
    for (const session of options.sessions.list()) {
      const link = session.status === 'archived' ? undefined : session.mergeRequest;
      if (!link) continue;
      const known = saved.get(session.id);
      if (!known && session.mergeRequestState !== undefined && session.mergeRequestState !== 'open') continue;
      const record = known?.url === link.url ? known : newRecord(link);
      babysit.records.set(session.id, record);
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

  pollAll(): void {
    if (this.stopped) return;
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
    this.nextPolls.clear();
    this.quietEnds.clear();
    await Promise.allSettled(this.flushing.values());
    await this.writes;
  }

  private async poll(id: number): Promise<void> {
    const record = this.records.get(id);
    const session = this.options.sessions.list().find((s) => s.id === id);
    if (!record || !session || session.mergeRequestState !== 'open' || this.off.has(id)) return;
    const pollKey = `${id}:${record.url}`;
    if (this.polling.has(pollKey)) return;
    this.polling.add(pollKey);
    let activity: MergeRequestActivity | undefined;
    try {
      activity = await this.read(session, record);
    } catch {
      // Only the badge says so: a flaky network shouldn't disturb the Session.
    } finally {
      this.polling.delete(pollKey);
    }
    // What it read may be out of date already: the next read takes it in instead.
    if (this.pollAgain.delete(id)) return this.poll(id);
    if (this.stopped || this.records.get(id) !== record || this.off.has(id)) return;
    if (activity) this.takeIn(id, record, activity);
    else record.stale = true;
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
    if (activity) void this.flush(id);
  }

  private read(session: Session, record: BabysitRecord): Promise<MergeRequestActivity> {
    const project = this.options.project(session.projectId);
    const call = project && this.options.call(project.checkout.environmentId);
    if (!project || !call) return Promise.reject(new UserError('its Environment is gone'));
    // In the Project's checkout: the Session's worktree may be gone.
    return readMergeRequestActivity(call, project.forge, project.checkout.path, record.number);
  }

  private takeIn(id: number, record: BabysitRecord, activity: MergeRequestActivity): void {
    const now = this.options.clock.now();
    const baseline = !record.baselined;
    const seen = new Set(record.seen);
    const fresh = baseline ? [] : activity.feedback.filter(({ key }) => !seen.has(key)).map(({ item }) => item);
    const info: FeedbackInfo[] = baseline ? [] : activity.approvals.filter(({ key }) => !seen.has(key)).map(({ author, url }) => ({ event: 'approved', author, url }));

    const ci = 'error' in activity.ci ? undefined : activity.ci;
    if (ci && (ci.status === 'failed' || ci.status === 'passed') && ci.key !== record.ciReported) {
      record.ciReported = ci.key;
      if (ci.status === 'failed') fresh.push({ kind: 'ci-failed', checks: ci.failing });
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
    record.seen = [...activity.feedback, ...activity.approvals].map(({ key }) => key);
    record.baselined = true;
    record.lastCi = ciOf(activity.ci);
    record.reviews = activity.reviews;
    record.threads = activity.threads;
    record.lastPollAt = now;
    record.stale = false;
    if (activity.state !== 'open') {
      record.pending = [];
      record.info = [];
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
      }, readCiOf(record.lastCi)?.status === 'pending' ? POLL_WHILE_CI_PENDING_MS : POLL_MS),
    );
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
    this.records.delete(id);
    this.off.delete(id);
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
  return { number, url, baselined: false, seen: [], conflictsReported: false, pending: [], info: [], stale: false };
}

function recordOf({ ci, checks, ...record }: SavedRecord): BabysitRecord {
  if (record.lastCi || (!ci && !checks)) return record;
  return { ...record, lastCi: { ...(ci ? { status: ci } : {}), checks: checks ?? [] } };
}

function statusOf({ lastCi, reviews, lastPollAt, stale }: BabysitRecord): BabysitStatus {
  return { stale, ...(lastCi ? { ci: lastCi } : {}), ...(reviews ? { reviews } : {}), ...(lastPollAt !== undefined ? { lastPollAt } : {}) };
}
