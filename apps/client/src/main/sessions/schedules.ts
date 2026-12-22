import { isApprovalMode, type AgentPick, type Commands, type ModelChoice, type Project, type Session, type SubscriptionLimitReport } from '../../shared/api';
import { slugOf } from '../../shared/branches';
import type { Dates } from '../../shared/dates';
import { UserError } from '../../shared/errors';
import { withoutUndefined } from '../../shared/objects';
import { clockTimeOf, nextOccurrence, WEEKDAYS, type Schedule, type ScheduleDraft, type ScheduleResult, type Weekday } from '../../shared/schedules';
import type { Clock } from '../clock';
import type { LoomDatabase } from '../storage/database';
import type { SchedulesTable } from '../storage/schema';
import { dayOf } from '../usage/usage';
import { WakeTimers } from '../wake-timers';
import { LIMIT_RESET_MARGIN_MS } from './limit-continues';
import { checkPick, promptText } from './session-inputs';
import type { ModelGone, Sessions } from './sessions';

/** A timer stands still while the machine sleeps, and the time zone may change: a Schedule looks at the clock at least this often. */
export const SCHEDULE_CHECK_MS = 60_000;

interface SchedulesOptions {
  db: LoomDatabase;
  clock: Clock;
  project: (id: number) => Project | undefined;
  environment: (projectId: number) => { label: string; connected: boolean } | undefined;
  checkAgent: (agent: string) => void;
  sessions: Pick<Sessions, 'list' | 'start' | 'scheduleDeleted'>;
  limits: (agent: string, projectId: number) => SubscriptionLimitReport | undefined;
  models: (projectId: number, agent: string) => Promise<ModelChoice[]>;
  dates: () => Dates;
  onChange: (schedules: Schedule[]) => void;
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
    const sameTimes = was.time === checked.time && was.days.join() === checked.days.join();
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
    if (this.isRunning(id)) throw new UserError(`${schedule.name} is already running.`);
    const environment = this.options.environment(schedule.projectId);
    if (!environment?.connected) throw new UserError(`${environment?.label ?? 'Its Environment'} is not connected.`);
    return this.start(schedule);
  }

  async delete({ id }: Commands['schedules.delete']['params']): Promise<void> {
    this.get(id);
    await this.starting.get(id)?.catch(() => {});
    this.wakes.clear(id);
    this.saved.delete(id);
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
    await Promise.allSettled(this.starting.values());
    await this.saving;
  }

  private check(id: number): void {
    this.wakes.clear(id);
    const schedule = this.saved.get(id);
    if (!schedule || schedule.paused || this.stopped) return;
    const now = this.options.clock.now();
    const dueAt = nextOccurrence(schedule, schedule.handledThrough);
    const startsAt = dueAt > now ? dueAt : this.heldUntil(schedule);
    if (startsAt !== undefined) {
      this.wakes.checkBy(id, startsAt, () => {
        this.check(id);
        this.publish();
      });
      return;
    }
    if (!this.options.environment(schedule.projectId)?.connected) return;
    if (this.isRunning(id)) {
      this.keep({ ...schedule, handledThrough: now, lastResult: { kind: 'skipped', at: dueAt } });
      this.check(id);
      return;
    }
    this.start({ ...schedule, handledThrough: now }).catch((error: unknown) => console.error(`Schedule ${id} could not start a Session:`, error));
    this.check(id);
  }

  private start(schedule: SavedSchedule): Promise<Session> {
    this.saved.set(schedule.id, schedule);
    const starting = this.startSession(schedule).finally(() => {
      this.starting.delete(schedule.id);
      this.publish();
    });
    this.starting.set(schedule.id, starting);
    return starting;
  }

  private async startSession({ id, name, prompt, projectId, workingCopy, agent, primaryAgent, approvalMode, ...saved }: SavedSchedule): Promise<Session> {
    const at = this.options.clock.now();
    const failed = (error: unknown, sessionId?: number) => this.finished(id, withoutUndefined({ kind: 'failed' as const, at, error: (error as Error).message, sessionId }));
    try {
      const { modelGone, ...pick } = await this.offeredPick({ projectId, agent, model: saved.model, effort: saved.effort });
      const project = this.options.project(projectId);
      const branch = workingCopy === 'worktree' && project ? `${project.branchPrefix}/${slugOf(name)}-${dayOf(at)}` : undefined;
      const { session, ready } = await this.options.sessions.start(
        withoutUndefined({ projectId, workingCopy, branch, prompt, agent, ...pick, primaryAgent, approvalMode }),
        { title: `${name}, ${this.options.dates().day(at, at)}`, scheduleId: id, modelGone },
      );
      this.finished(id, { kind: 'started', at, sessionId: session.id });
      ready.catch((error: unknown) => failed(error, session.id));
      return session;
    } catch (error) {
      failed(error);
      throw error;
    }
  }

  private async offeredPick({ projectId, agent, model, effort }: { projectId: number; agent: string; model?: string; effort?: string }): Promise<Pick<AgentPick, 'model' | 'effort'> & { modelGone?: ModelGone }> {
    if (model === undefined) return { effort };
    const offered = await this.options.models(projectId, agent).catch(() => undefined);
    const takes = (id: string, wanted: string | undefined) => {
      const efforts = offered?.find((m) => m.id === id)?.efforts;
      return wanted === undefined || !efforts || efforts.includes(wanted) ? wanted : undefined;
    };
    if (!offered || offered.some((m) => m.id === model)) return { model, effort: takes(model, effort) };
    const project = this.options.project(projectId);
    const fallback = project?.defaultAgent === agent ? project.defaultModel : undefined;
    const used = offered.find((m) => m.id === fallback?.model);
    if (!used) return { modelGone: { model } };
    return { model: used.id, effort: takes(used.id, fallback?.effort), modelGone: { model, used: used.name } };
  }

  private finished(id: number, lastResult: ScheduleResult): void {
    const schedule = this.saved.get(id);
    if (!schedule) return;
    this.keep({ ...schedule, lastResult });
    this.publish();
  }

  private isRunning(id: number): boolean {
    return this.starting.has(id) || this.options.sessions.list().some((s) => s.scheduleId === id && s.status === 'working');
  }

  private heldUntil({ agent, projectId, model }: SavedSchedule): number | undefined {
    const { fableWeekly, ...every } = this.options.limits(agent, projectId) ?? {};
    const limits = [every.fiveHour, every.weekly, ...(/fable/i.test(model ?? '') ? [fableWeekly] : [])];
    const resets = limits.flatMap((limit) => (limit && limit.used >= 1 ? [limit.resetsAt + LIMIT_RESET_MARGIN_MS] : [])).filter((resetsAt) => resetsAt > this.options.clock.now());
    return resets.length ? Math.max(...resets) : undefined;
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
    const heldUntil = nextRunAt <= this.options.clock.now() ? this.heldUntil({ ...schedule, handledThrough }) : undefined;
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
