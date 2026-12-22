import { isApprovalMode, limitsOn, type AgentPick, type Commands, type ModelChoice, type Project, type Session, type SubscriptionLimitReport } from '../../shared/api';
import { slugOf } from '../../shared/branches';
import type { Dates } from '../../shared/dates';
import { UserError } from '../../shared/errors';
import { withoutUndefined } from '../../shared/objects';
import { HOUR } from '../../shared/dates';
import { clockTimeOf, nextOccurrence, sameDays, WEEKDAYS, type Schedule, type ScheduleDraft, type ScheduleResult, type Weekday } from '../../shared/schedules';
import { redetectTimeZone, type Clock } from '../clock';
import type { LoomDatabase } from '../storage/database';
import type { SchedulesTable } from '../storage/schema';
import { dayOf } from '../usage/usage';
import { WakeTimers } from '../wake-timers';
import { LIMIT_RESET_MARGIN_MS } from './limit-continues';
import { checkPick, promptText } from './session-inputs';
import type { ModelGone, Sessions } from './sessions';

/** A timer stands still while the machine sleeps, and nothing says when the time zone changes. */
export const SCHEDULE_CHECK_MS = 60_000;

const CLOCK_SET_BACK_MS = HOUR;

interface SchedulesOptions {
  db: LoomDatabase;
  clock: Clock;
  project: (id: number) => Project | undefined;
  environment: (projectId: number) => { label: string; connected: boolean } | undefined;
  environmentAnswers: (projectId: number) => Promise<boolean>;
  checkAgent: (agent: string) => void;
  sessions: Pick<Sessions, 'list' | 'start' | 'scheduleDeleted'>;
  limits: (agent: string, projectId: number) => SubscriptionLimitReport | undefined;
  models: (projectId: number, agent: string) => Promise<ModelChoice[]>;
  dates: () => Dates;
  onChange: (schedules: Schedule[]) => void;
}

interface OfferedPick {
  pick: Pick<AgentPick, 'model' | 'effort'>;
  modelGone?: ModelGone;
  modelName?: string;
}

interface SavedSchedule extends ScheduleDraft {
  id: number;
  paused: boolean;
  handledThrough: number;
  lastResult?: ScheduleResult;
}

export class Schedules {
  private readonly saved = new Map<number, SavedSchedule>();
  private readonly starting = new Map<number, Promise<unknown>>();
  private readonly unanswered = new Set<number>();
  private readonly startingSessions = new Set<Promise<Session>>();
  private readonly modelNames = new Map<number, string | undefined>();
  private readonly wakes: WakeTimers;
  private saving: Promise<unknown> = Promise.resolve();
  private stopped = false;

  private constructor(private readonly options: SchedulesOptions) {
    this.wakes = new WakeTimers(options.clock, new Map(), SCHEDULE_CHECK_MS);
  }

  static async load(options: SchedulesOptions): Promise<Schedules> {
    const schedules = new Schedules(options);
    for (const row of await options.db.selectFrom('schedules').selectAll().execute()) schedules.saved.set(row.id, fromRow(row));
    schedules.checkAll();
    return schedules;
  }

  checkAll(): void {
    for (const id of [...this.saved.keys()]) this.check(id);
    this.publish();
  }

  async create(draft: ScheduleDraft): Promise<Schedule> {
    const checked = this.checkDraft(draft);
    const added = { ...checked, paused: false, handledThrough: this.options.clock.now() };
    const { id } = await this.options.db.insertInto('schedules').values(toRow(added)).returning('id').executeTakeFirstOrThrow();
    this.saved.set(id, { ...added, id });
    return this.changed(id);
  }

  async edit({ id, ...draft }: Commands['schedules.edit']['params']): Promise<Schedule> {
    const was = this.get(id);
    const checked = this.checkDraft(draft);
    const sameTimes = was.time === checked.time && sameDays(was.days, checked.days);
    this.modelNames.delete(id);
    await this.save({ ...checked, id, paused: was.paused, lastResult: was.lastResult, handledThrough: sameTimes ? was.handledThrough : this.options.clock.now() });
    return this.changed(id);
  }

  async setPaused({ id, paused }: Commands['schedules.setPaused']['params']): Promise<void> {
    const was = this.get(id);
    if (was.paused === paused) return;
    await this.save({ ...was, paused, handledThrough: this.options.clock.now() });
    this.changed(id);
  }

  async runNow({ id }: Commands['schedules.runNow']['params']): Promise<Session> {
    const schedule = this.get(id);
    if (this.starting.has(id) || this.runsOf(id).some((s) => s.status === 'working')) throw new UserError(`${schedule.name} is already running.`);
    const environment = this.options.environment(schedule.projectId);
    if (!environment?.connected) throw new UserError(`${environment?.label ?? 'Its Environment'} is not connected.`);
    return this.track(id, this.offeredPick(schedule).then((offered) => this.startSession(schedule, offered)));
  }

  async delete({ id }: Commands['schedules.delete']['params']): Promise<void> {
    this.get(id);
    this.wakes.clear(id);
    this.saved.delete(id);
    this.modelNames.delete(id);
    await this.starting.get(id)?.catch(() => {});
    this.options.sessions.scheduleDeleted(id);
    this.publish();
    await this.write(() => this.options.db.deleteFrom('schedules').where('id', '=', id).execute());
  }

  async projectRemoved(projectId: number): Promise<void> {
    for (const schedule of [...this.saved.values()]) if (schedule.projectId === projectId) await this.delete({ id: schedule.id });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.wakes.clearAll();
    await Promise.allSettled(this.startingSessions);
    await this.saving;
  }

  private check(id: number): void {
    this.wakes.clear(id);
    redetectTimeZone();
    const now = this.options.clock.now();
    const found = this.saved.get(id);
    if (found && found.handledThrough - now > CLOCK_SET_BACK_MS) this.keep({ ...found, handledThrough: now });
    const schedule = this.saved.get(id);
    if (!schedule || schedule.paused || this.stopped || this.starting.has(id)) return;
    const dueAt = nextOccurrence(schedule, schedule.handledThrough);
    const startsAt = dueAt > now ? dueAt : this.heldUntil(schedule);
    if (startsAt !== undefined) return this.checkBy(id, startsAt);
    if (!this.options.environment(schedule.projectId)?.connected) return;
    if (this.runsOf(id)[0]?.status === 'working') {
      this.keep({ ...schedule, handledThrough: now, lastResult: { kind: 'skipped', at: dueAt } });
      return this.check(id);
    }
    this.track(id, this.startDue(schedule)).catch((error: unknown) => console.error(`Schedule ${id} could not start a Session:`, error));
  }

  private checkBy(id: number, at: number): void {
    this.wakes.checkBy(id, at, () => {
      this.check(id);
      this.publish();
    });
  }

  private track<T>(id: number, starting: Promise<T>): Promise<T> {
    const tracked = starting.finally(() => {
      this.starting.delete(id);
      if (this.unanswered.delete(id) && !this.stopped) this.checkBy(id, this.options.clock.now() + SCHEDULE_CHECK_MS);
      else this.check(id);
      this.publish();
    });
    this.starting.set(id, tracked);
    return tracked;
  }

  private async startDue(schedule: SavedSchedule): Promise<void> {
    const { id, projectId } = schedule;
    if (!(await this.options.environmentAnswers(projectId))) {
      this.unanswered.add(id);
      return;
    }
    const offered = await this.offeredPick(schedule);
    this.modelNames.set(id, offered.modelName);
    const changedMeanwhile = this.saved.get(id) !== schedule;
    if (changedMeanwhile || this.stopped || this.heldUntil(schedule) !== undefined) return;
    const started = { ...schedule, handledThrough: this.options.clock.now() };
    this.saved.set(id, started);
    await this.startSession(started, offered);
  }

  private startSession(schedule: SavedSchedule, offered: OfferedPick): Promise<Session> {
    const starting = this.insertSession(schedule, offered).finally(() => this.startingSessions.delete(starting));
    this.startingSessions.add(starting);
    return starting;
  }

  private async insertSession({ id, name, prompt, projectId, workingCopy, agent, primaryAgent, approvalMode }: SavedSchedule, { pick, modelGone }: OfferedPick): Promise<Session> {
    const at = this.options.clock.now();
    const failed = (error: unknown, sessionId?: number) => this.setResult(id, withoutUndefined({ kind: 'failed' as const, at, error: (error as Error).message, sessionId }));
    try {
      const project = this.options.project(projectId);
      const branch = workingCopy === 'worktree' && project ? `${project.branchPrefix}/${slugOf(name)}-${dayOf(at)}` : undefined;
      const { session, ready } = await this.options.sessions.start(
        withoutUndefined({ projectId, workingCopy, branch, prompt, agent, ...pick, primaryAgent, approvalMode }),
        { title: `${name}, ${this.options.dates().day(at, at)}`, scheduleId: id, modelGone },
      );
      this.setResult(id, { kind: 'started', at, sessionId: session.id });
      void ready.then(
        () => this.saveOnceSetUp(id),
        (error: unknown) => {
          if (this.stopped) return;
          failed(error, session.id);
          this.saveOnceSetUp(id);
        },
      );
      return session;
    } catch (error) {
      failed(error);
      this.saveOnceSetUp(id);
      throw error;
    }
  }

  private setResult(id: number, lastResult: ScheduleResult): void {
    const schedule = this.saved.get(id);
    if (!schedule) return;
    this.saved.set(id, { ...schedule, lastResult });
    this.publish();
  }

  private saveOnceSetUp(id: number): void {
    const schedule = this.saved.get(id);
    if (schedule) this.keep(schedule);
  }

  private async offeredPick({ projectId, agent, model, effort }: SavedSchedule): Promise<OfferedPick> {
    const offered = await this.options.models(projectId, agent).catch(() => undefined);
    const modelNamed = (id: string | undefined) => offered?.find((m) => (id === undefined ? m.default : m.id === id));
    const nameOf = (id: string | undefined) => {
      const found = modelNamed(id);
      return found ? `${found.id} ${found.name}` : id;
    };
    const takes = (id: string, wanted: string | undefined) => {
      const efforts = modelNamed(id)?.efforts;
      return wanted === undefined || !efforts || efforts.includes(wanted) ? wanted : undefined;
    };
    if (model === undefined) return { pick: { effort }, modelName: nameOf(undefined) };
    if (!offered || modelNamed(model)) return { pick: { model, effort: takes(model, effort) }, modelName: nameOf(model) };
    const project = this.options.project(projectId);
    const fallback = project?.defaultAgent === agent ? project.defaultModel : undefined;
    const used = fallback?.model === undefined ? undefined : modelNamed(fallback.model);
    if (!used) return { pick: {}, modelGone: { model }, modelName: nameOf(undefined) };
    return { pick: { model: used.id, effort: takes(used.id, fallback?.effort) }, modelGone: { model, used: used.name }, modelName: nameOf(used.id) };
  }

  private runsOf(id: number): Session[] {
    return this.options.sessions.list().filter((s) => s.scheduleId === id);
  }

  private heldUntil({ id, agent, projectId, model }: Pick<SavedSchedule, 'id' | 'agent' | 'projectId' | 'model'>): number | undefined {
    const limits = limitsOn(this.modelNames.get(id) ?? model, this.options.limits(agent, projectId) ?? {});
    const resets = limits.filter((limit) => limit.used >= 1).map((limit) => limit.resetsAt + LIMIT_RESET_MARGIN_MS);
    const latest = Math.max(...resets);
    return latest > this.options.clock.now() ? latest : undefined;
  }

  private get(id: number): SavedSchedule {
    const schedule = this.saved.get(id);
    if (!schedule) throw new Error(`unknown Schedule ${id}`);
    return schedule;
  }

  private checkDraft({ name, prompt, projectId, workingCopy, agent, model, effort, primaryAgent, approvalMode, days, time }: ScheduleDraft): ScheduleDraft {
    if (typeof name !== 'string' || !name.trim()) throw new UserError('A Schedule needs a name.');
    if (!this.options.project(projectId)) throw new Error(`unknown Project ${projectId}`);
    if (workingCopy !== 'checkout' && workingCopy !== 'worktree') throw new Error(`unsupported working copy "${String(workingCopy)}"`);
    if (!isApprovalMode(approvalMode)) throw new Error(`"${String(approvalMode)}" is not an Approval mode`);
    if (!Array.isArray(days) || !days.every((day) => WEEKDAYS.includes(day))) throw new Error('A Schedule runs on days of the week, 0 to 6.');
    if (!days.length) throw new UserError('Pick at least one day.');
    if (typeof time !== 'string' || !clockTimeOf(time)) throw new UserError('A Schedule needs a time of day.');
    checkPick({ model, effort, primaryAgent });
    this.options.checkAgent(agent);
    const picked = WEEKDAYS.filter((day) => days.includes(day));
    return withoutUndefined({ name: name.trim(), prompt: promptText(prompt), projectId, workingCopy, agent, model, effort, primaryAgent, approvalMode, days: picked, time });
  }

  private changed(id: number): Schedule {
    this.check(id);
    this.publish();
    return this.shown(this.get(id));
  }

  private shown({ handledThrough, ...schedule }: SavedSchedule): Schedule {
    if (schedule.paused) return schedule;
    const nextRunAt = nextOccurrence(schedule, handledThrough);
    const heldUntil = nextRunAt <= this.options.clock.now() ? this.heldUntil(schedule) : undefined;
    return withoutUndefined({ ...schedule, nextRunAt, heldUntil });
  }

  private publish(): void {
    this.options.onChange([...this.saved.values()].map((schedule) => this.shown(schedule)));
  }

  private keep(schedule: SavedSchedule): void {
    this.save(schedule).catch((error: unknown) => console.error(`could not save Schedule ${schedule.id}:`, error));
  }

  private save(schedule: SavedSchedule): Promise<unknown> {
    this.saved.set(schedule.id, schedule);
    return this.write(() => this.options.db.updateTable('schedules').set(toRow(schedule)).where('id', '=', schedule.id).execute());
  }

  private write(write: () => Promise<unknown>): Promise<unknown> {
    const writing = this.saving.then(write);
    this.saving = writing.catch(() => {});
    return writing;
  }
}

function toRow(schedule: Omit<SavedSchedule, 'id'>): Omit<SchedulesTable, 'id'> {
  return {
    project_id: schedule.projectId,
    name: schedule.name,
    prompt: schedule.prompt,
    working_copy: schedule.workingCopy,
    agent: schedule.agent,
    model: schedule.model ?? null,
    effort: schedule.effort ?? null,
    primary_agent: schedule.primaryAgent ?? null,
    approval_mode: schedule.approvalMode,
    days: schedule.days.join(','),
    time: schedule.time,
    paused: schedule.paused ? 1 : 0,
    handled_through: schedule.handledThrough,
    last_result: schedule.lastResult ? JSON.stringify(schedule.lastResult) : null,
  };
}

function fromRow(row: Omit<SchedulesTable, 'id'> & { id: number }): SavedSchedule {
  return withoutUndefined({
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    prompt: row.prompt,
    workingCopy: row.working_copy,
    agent: row.agent,
    model: row.model ?? undefined,
    effort: row.effort ?? undefined,
    primaryAgent: row.primary_agent ?? undefined,
    approvalMode: row.approval_mode,
    days: row.days.split(',').map(Number) as Weekday[],
    time: row.time,
    paused: row.paused !== 0,
    handledThrough: row.handled_through,
    lastResult: row.last_result ? (JSON.parse(row.last_result) as ScheduleResult) : undefined,
  });
}
