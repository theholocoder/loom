import { Bot, CalendarClock, CalendarPlus, CirclePlay, Pause, Pencil, Play, ShieldCheck, ShieldOff, SquarePen, Trash2, TriangleAlert } from 'lucide-react';
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { APPROVAL_MODES, type ApprovalMode, type Project, type Session, type WorkingCopyKind } from '../shared/api';
import type { Dates } from '../shared/dates';
import { clockTimeOf, sameDays, WEEKDAYS, WORKING_DAYS, type Recurrence, type Schedule, type ScheduleDraft, type Weekday } from '../shared/schedules';
import { ProjectSelect } from './ProjectPicker';
import { runsHere } from './machines';
import { AgentOptions } from './AgentOptions';
import { ErrorAlert, useAction } from './action';
import { agentAmong, readyAgentsOf } from './agents';
import { useApi, useTopic } from './api';
import { useCheckoutModels, useCheckoutPrimaryAgents } from './checkout';
import { ConfirmDialog } from './ConfirmDialog';
import { GlanceChip } from './GlanceStrip';
import { useDates } from './dates';
import { effortsOf, effortTaken } from './ModelPicker';
import { useNow } from './now';
import { Select } from './Popover';
import { StatusIcon } from './Sessions';
import { Setting, SettingsCard } from './SettingControls';

export const OpenScheduleContext = createContext<(id: number) => void>(() => {});

const DAY_NAMES: Record<Weekday, string> = { 0: 'Sunday', 1: 'Monday', 2: 'Tuesday', 3: 'Wednesday', 4: 'Thursday', 5: 'Friday', 6: 'Saturday' };

const DEFAULT_TIME = '09:00';

type Repeat = 'daily' | 'working-days' | 'chosen';

const REPEATS: Record<Repeat, string> = { daily: 'Every day', 'working-days': 'Working days', chosen: 'Chosen days' };

function repeatOf(days: readonly Weekday[]): Repeat {
  if (sameDays(days, WEEKDAYS)) return 'daily';
  return sameDays(days, WORKING_DAYS) ? 'working-days' : 'chosen';
}

function recurrenceText({ days, time }: Recurrence, dates: Dates): string {
  const repeat = repeatOf(days);
  const { hours, minutes } = clockTimeOf(time)!;
  const when = repeat === 'chosen' ? WEEKDAYS.filter((day) => days.includes(day)).map((day) => DAY_NAMES[day].slice(0, 3)).join(', ') : REPEATS[repeat];
  return `${when} at ${dates.time(new Date(2026, 0, 1, hours, minutes).getTime())}`;
}

export function couldNotStart({ lastResult }: Schedule): boolean {
  return lastResult?.kind === 'failed' && lastResult.sessionId === undefined;
}

export function Schedules({ shownId, onOpenSession }: { shownId?: number; onOpenSession: (session: Session) => void }) {
  const schedules = useTopic('schedules') ?? [];
  const projects = (useTopic('projects') ?? []).filter(runsHere);
  const [form, setForm] = useState<{ editing?: Schedule }>();
  if (form) return <ScheduleForm editing={form.editing} projects={projects} onDone={() => setForm(undefined)} />;
  return (
    <div className="dash schedules">
      <div className="row">
        <h1>Schedules</h1>
        <span className="grow" />
        <button type="button" className="primary schedules-new" disabled={!projects.length} onClick={() => setForm({})}>
          <CalendarPlus className="sm" />
          New Schedule
        </button>
      </div>
      <p className="muted">A Schedule starts a Session with the same prompt each time it comes due, while Loom is open.</p>
      {schedules.length === 0 ? (
        <div className="empty">{projects.length ? 'No Schedules yet.' : 'Add a Project before making a Schedule.'}</div>
      ) : (
        <ul className="schedule-list">
          {schedules.map((schedule) => (
            <ScheduleRow key={schedule.id} schedule={schedule} project={projects.find((p) => p.id === schedule.projectId)} shown={schedule.id === shownId} onOpenSession={onOpenSession} onEdit={() => setForm({ editing: schedule })} />
          ))}
        </ul>
      )}
    </div>
  );
}

function ScheduleRow({ schedule, project, shown, onOpenSession, onEdit }: { schedule: Schedule; project: Project | undefined; shown: boolean; onOpenSession: (session: Session) => void; onEdit: () => void }) {
  const api = useApi();
  const dates = useDates();
  const runs = (useTopic('sessions') ?? []).filter((s) => s.scheduleId === schedule.id);
  const { busy, error, run } = useAction();
  const [deleting, setDeleting] = useState(false);
  const element = useRef<HTMLLIElement>(null);
  const nameId = useId();
  useEffect(() => {
    if (shown) element.current?.focus();
  }, [shown]);
  const { id, name, paused } = schedule;
  const running = runs.some((s) => s.status === 'working');
  return (
    <li ref={element} className="card schedule" aria-labelledby={nameId} tabIndex={-1}>
      <div className="card-head">
        <CalendarClock className="sm" />
        <h3 id={nameId} className="ellipsis">
          {name}
        </h3>
        <span className="grow" />
        <button type="button" className="sm" disabled={busy || running} title={running ? 'Its last run is still Working' : 'Start a Session now, on top of the scheduled ones'} onClick={() => run(() => api.invoke('schedules.runNow', { id }))}>
          <CirclePlay className="sm" />
          Run now
        </button>
        <button type="button" className="sm" disabled={busy} onClick={() => run(() => api.invoke('schedules.setPaused', { id, paused: !paused }))}>
          {paused ? <Play className="sm" /> : <Pause className="sm" />}
          {paused ? 'Resume' : 'Pause'}
        </button>
        <button type="button" className="icon-btn sm" title="Edit" aria-label="Edit" onClick={onEdit}>
          <Pencil className="sm" />
        </button>
        <button type="button" className="icon-btn sm" title="Delete" aria-label="Delete" onClick={() => setDeleting(true)}>
          <Trash2 className="sm" />
        </button>
      </div>
      <div className="schedule-facts muted">
        <span>{recurrenceText(schedule, dates)}</span>
        {project && <span>{project.name}</span>}
        <NextRun schedule={schedule} project={project} />
      </div>
      <LastResult schedule={schedule} />
      <ErrorAlert error={error} />
      {runs.length > 0 && (
        <ul className="schedule-runs" aria-label={`Sessions started by ${name}`}>
          {runs.map((session) => (
            <li key={session.id}>
              <StatusIcon session={session} />
              <button type="button" className="link ellipsis" onClick={() => onOpenSession(session)}>
                {session.title}
              </button>
            </li>
          ))}
        </ul>
      )}
      {deleting && (
        <ConfirmDialog id={`delete-schedule-${id}`} icon={<TriangleAlert className="sm warn-icon" />} title={`Delete ${name}?`} text="It starts no more Sessions. The Sessions it started stay." onCancel={() => setDeleting(false)}>
          <button
            type="button"
            className="danger"
            onClick={() => {
              setDeleting(false);
              void run(() => api.invoke('schedules.delete', { id }));
            }}
          >
            Delete
          </button>
        </ConfirmDialog>
      )}
    </li>
  );
}

function NextRun({ schedule: { paused, nextRunAt, heldUntil }, project }: { schedule: Schedule; project: Project | undefined }) {
  const dates = useDates();
  const now = useNow();
  const environment = useTopic('environments')?.find((e) => e.id === project?.checkout.environmentId);
  if (paused || nextRunAt === undefined) return <span>Paused</span>;
  if (heldUntil !== undefined) return <span className="schedule-late">Subscription limit used up: runs {dates.upcoming(heldUntil, now)}</span>;
  if (nextRunAt <= now) return <span className="schedule-late">Due: waits for {environment?.label ?? 'its Environment'} to run</span>;
  return <span title={dates.full(nextRunAt)}>Next run: {dates.upcoming(nextRunAt, now)}</span>;
}

function LastResult({ schedule: { lastResult } }: { schedule: Schedule }) {
  const dates = useDates();
  if (!lastResult || lastResult.kind === 'started') return null;
  const when = dates.full(lastResult.at);
  if (lastResult.kind === 'skipped') return <div className="muted">Skipped {when}: the run before was still Working.</div>;
  return <ErrorAlert error={`The run of ${when} couldn't start: ${lastResult.error}`} />;
}

function ScheduleForm({ editing, projects, onDone }: { editing: Schedule | undefined; projects: Project[]; onDone: () => void }) {
  const api = useApi();
  const { busy, error, run } = useAction();
  const environments = useTopic('environments');
  const settings = useTopic('settings');
  const [name, setName] = useState(editing?.name ?? '');
  const [prompt, setPrompt] = useState(editing?.prompt ?? '');
  const [projectId, setProjectId] = useState(editing?.projectId ?? projects[0]!.id);
  const [days, setDays] = useState<readonly Weekday[]>(editing?.days ?? WORKING_DAYS);
  const [repeat, setRepeat] = useState<Repeat>(repeatOf(days));
  const [time, setTime] = useState(editing?.time ?? DEFAULT_TIME);
  const [pickedCopy, setPickedCopy] = useState<WorkingCopyKind | undefined>(editing?.workingCopy);
  const [pickedMode, setPickedMode] = useState<ApprovalMode | undefined>(editing?.approvalMode);
  const [pickedAgent, setPickedAgent] = useState<string | undefined>(editing?.agent);
  const [pick, setPick] = useState<Pick<ScheduleDraft, 'model' | 'effort' | 'primaryAgent'> | undefined>(editing && { model: editing.model, effort: editing.effort, primaryAgent: editing.primaryAgent });
  const nameField = useRef<HTMLInputElement>(null);
  const ids = { form: useId(), name: useId(), time: useId(), prompt: useId() };
  useEffect(() => nameField.current?.focus(), []);

  const project = projects.find((p) => p.id === projectId) ?? projects[0]!;
  const noGit = !!project.checkout.noGit;
  const workingCopy: WorkingCopyKind = noGit ? 'checkout' : (pickedCopy ?? (project.defaultWorkingCopy === 'checkout' ? 'checkout' : 'worktree'));
  const approvalMode = pickedMode ?? settings?.approvalModeDefault ?? 'supervised';
  const ready = readyAgentsOf(environments, project?.checkout.environmentId, settings?.agentsOff ?? []);
  const agents = pickedAgent === undefined || ready.includes(pickedAgent) ? ready : [pickedAgent, ...ready];
  const agent = agentAmong(agents, pickedAgent, project.defaultAgent);
  const { model, effort, primaryAgent } = pick ?? (agent !== undefined && agent === project.defaultAgent ? { ...project.defaultModel, primaryAgent: undefined } : {});
  const models = useCheckoutModels(project.id, agent);
  const primaryAgents = useCheckoutPrimaryAgents(project.id, agent);
  const change = (part: typeof pick) => setPick({ model, effort, primaryAgent, ...part });

  const pickProject = (id: number) => {
    setProjectId(id);
    setPickedCopy(undefined);
    setPickedAgent(undefined);
    setPick(undefined);
  };
  const pickRepeat = (next: Repeat) => {
    setRepeat(next);
    if (next !== 'chosen') setDays(next === 'daily' ? WEEKDAYS : WORKING_DAYS);
  };
  const toggleDay = (day: Weekday) => setDays(days.includes(day) ? days.filter((d) => d !== day) : [...days, day]);

  const save = () =>
    run(async () => {
      if (agent === undefined) throw new Error('No agent is ready for this Project.');
      const taken = model === undefined ? effort : effortTaken(models.listed, model, effort);
      const draft: ScheduleDraft = { name, prompt, projectId: project.id, workingCopy, agent, ...(model !== undefined && { model }), ...(taken !== undefined && { effort: taken }), ...(primaryAgent !== undefined && { primaryAgent }), approvalMode, days: [...days], time };
      if (editing) await api.invoke('schedules.edit', { id: editing.id, ...draft });
      else await api.invoke('schedules.create', draft);
      onDone();
    });

  return (
    <form
      className="dash schedules"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h1>{editing ? 'Edit Schedule' : 'New Schedule'}</h1>
      <div className="schedule-form">
        <SettingsCard id={`${ids.form}-task`} icon={SquarePen} title="Task">
          <Setting title={<label htmlFor={ids.name}>Name</label>} description="Each run's Session is named after it, with its date.">
            <input ref={nameField} id={ids.name} className="text-setting schedule-name" value={name} placeholder="Daily summary" onChange={(event) => setName(event.target.value)} />
          </Setting>
          <Setting title={<label htmlFor={ids.prompt}>Prompt</label>} description="What each run is asked to do." wide>
            <textarea id={ids.prompt} className="text-setting" value={prompt} placeholder="What each run does…" onChange={(event) => setPrompt(event.target.value)} />
          </Setting>
        </SettingsCard>
        <SettingsCard id={`${ids.form}-when`} icon={CalendarClock} title="When">
          <Setting title="Repeat">
            <div className="schedule-picks">
              <Segments label="Repeat" value={repeat} choices={REPEATS} onChange={pickRepeat} />
              {repeat === 'chosen' && (
                <span className="seg" role="group" aria-label="Days">
                  {WEEKDAYS.map((day) => (
                    <button key={day} type="button" className={days.includes(day) ? 'on' : undefined} aria-pressed={days.includes(day)} aria-label={DAY_NAMES[day]} onClick={() => toggleDay(day)}>
                      {DAY_NAMES[day].slice(0, 3)}
                    </button>
                  ))}
                </span>
              )}
            </div>
          </Setting>
          <Setting title={<label htmlFor={ids.time}>Time</label>}>
            <input id={ids.time} className="text-setting" type="time" value={time} onChange={(event) => setTime(event.target.value)} />
          </Setting>
        </SettingsCard>
        <SettingsCard id={`${ids.form}-runs`} icon={Bot} title="Runs">
          <Setting title="Project">
            <ProjectSelect projects={projects} selected={project} onChange={pickProject} />
          </Setting>
          {!noGit && (
            <Setting title="Working copy">
              <Segments label="Working copy" value={workingCopy} choices={{ worktree: 'New worktree each run', checkout: 'Checkout' }} onChange={setPickedCopy} />
            </Setting>
          )}
          <Setting title="Agent">
            <div className="schedule-picks">
              {agents.length > 1 && agent !== undefined && (
                <Select
                  variant="compact"
                  label="Agent"
                  icon={<Bot className="sm" />}
                  value={agent}
                  options={agents.map((value) => ({ value, label: value }))}
                  onChange={(picked) => {
                    setPickedAgent(picked);
                    setPick(undefined);
                  }}
                />
              )}
              <AgentOptions
                agent={agent ?? 'the agent'}
                models={models.listed}
                model={model}
                efforts={effortsOf(models.listed, model)}
                effort={effort}
                primaryAgent={{ offered: primaryAgents.offered, current: primaryAgent, onPick: (id) => change({ primaryAgent: id }), onDefault: () => change({ primaryAgent: undefined }) }}
                onOpen={() => {
                  models.refresh();
                  primaryAgents.refresh();
                }}
                onModel={(picked) => change({ model: picked, effort: undefined })}
                onEffort={(picked) => change({ effort: picked })}
              />
            </div>
          </Setting>
          <Setting title="Approvals" description={<span role="note">{approvalMode === 'full' ? APPROVAL_MODES.full.description : 'A run that asks for an approval waits for you in the Inbox.'}</span>}>
            <Select<ApprovalMode>
              variant="compact"
              label="Approvals"
              icon={approvalMode === 'full' ? <ShieldOff className="sm" /> : <ShieldCheck className="sm" />}
              className={approvalMode === 'full' ? 'full-access' : undefined}
              value={approvalMode}
              options={(Object.keys(APPROVAL_MODES) as ApprovalMode[]).map((mode) => ({ value: mode, label: APPROVAL_MODES[mode].label }))}
              onChange={setPickedMode}
            />
          </Setting>
        </SettingsCard>
      </div>
      <ErrorAlert error={error} />
      <div className="row modal-actions">
        <button type="button" disabled={busy} onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={busy}>
          {editing ? 'Save' : 'Create Schedule'}
        </button>
      </div>
    </form>
  );
}

function Segments<T extends string>({ label, value, choices, onChange }: { label: string; value: T; choices: Record<T, string>; onChange: (value: T) => void }) {
  return (
    <span className="seg" role="radiogroup" aria-label={label}>
      {(Object.keys(choices) as T[]).map((choice) => (
        <button key={choice} type="button" role="radio" className={choice === value ? 'on' : undefined} aria-checked={choice === value} onClick={() => onChange(choice)}>
          {choices[choice]}
        </button>
      ))}
    </span>
  );
}

export function ScheduleChip({ session }: { session: Session }): ReactNode {
  const open = useContext(OpenScheduleContext);
  const schedule = useTopic('schedules')?.find((s) => s.id === session.scheduleId);
  if (!schedule) return null;
  const label = `Started by the Schedule ${schedule.name}`;
  return (
    <GlanceChip id="schedule">
      <button type="button" title={label} aria-label={label} onClick={() => open(schedule.id)}>
        <CalendarClock className="sm" />
        <span className="ellipsis">{schedule.name}</span>
      </button>
    </GlanceChip>
  );
}
