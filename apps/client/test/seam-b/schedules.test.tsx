import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { EnvironmentStatus, Project, Session } from '../../src/shared/api';
import type { Schedule } from '../../src/shared/schedules';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import { FakeMain } from './fake-main';
import { promptText } from './prompt';

afterEach(cleanup);

const project: Project = {
  id: 1,
  name: 'billing-api',
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/billing-api' },
  forge: { state: 'available', checking: false, kind: 'github', repository: 'acme/billing-api' },
};

const environment: EnvironmentStatus = { id: 'native', label: 'Native', state: 'connected', agents: [{ name: 'OpenCode', state: 'ready' }] as EnvironmentStatus['agents'] };

const tomorrow = new Date();
tomorrow.setDate(tomorrow.getDate() + 1);
tomorrow.setHours(17, 0, 0, 0);

const summary: Schedule = {
  id: 3,
  name: 'Daily summary',
  prompt: 'Sum up the day',
  projectId: 1,
  workingCopy: 'checkout',
  agent: 'OpenCode',
  approvalMode: 'supervised',
  days: [1, 2, 3, 4, 5],
  time: '17:00',
  paused: false,
  nextRunAt: tomorrow.getTime(),
};

const run: Session = {
  id: 7,
  projectId: 1,
  title: 'Daily summary, Dec 22',
  workingCopy: { kind: 'checkout', path: '/home/dev/billing-api' },
  agent: 'OpenCode',
  status: 'waiting',
  waitingReason: 'finished',
  scheduleId: 3,
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};

function openSchedules({ schedules = [summary], sessions = [] as Session[], projects = [project] } = {}, handlers: ConstructorParameters<typeof FakeMain>[1] = {}) {
  const main = new FakeMain({ environments: [environment], projects, sessions, schedules, settings: { ...DEFAULT_SETTINGS, hourCycle: '24h' } }, handlers);
  render(
    <ApiProvider api={main}>
      <App systemLocale="en-GB" />
    </ApiProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Schedules' }));
  return { main, page: within(screen.getByRole('dialog', { name: 'Schedules' })) };
}

const sent = (main: FakeMain, command: string) => main.invoked.filter((call) => call.command === command).map((call) => call.params);
const row = (page: ReturnType<typeof within>, name = 'Daily summary') => within(page.getByRole('listitem', { name }));

describe('the Schedules screen', () => {
  it('lists each Schedule with when it runs, its Project and its next run', () => {
    const { page } = openSchedules();

    const text = page.getByRole('listitem', { name: 'Daily summary' }).textContent;
    expect(text).toContain('Working days at 17:00');
    expect(text).toContain('billing-api');
    expect(text).toContain('Next run: Tomorrow 17:00');
  });

  it('says why a run is late or skipped, or could not start', () => {
    const { page } = openSchedules({
      schedules: [
        { ...summary, id: 1, name: 'Held', heldUntil: tomorrow.getTime(), nextRunAt: 1 },
        { ...summary, id: 2, name: 'Due', nextRunAt: 1 },
        { ...summary, id: 3, name: 'Off', paused: true, nextRunAt: undefined },
        { ...summary, id: 4, name: 'Skipped', lastResult: { kind: 'skipped', at: 1 } },
        { ...summary, id: 5, name: 'Broken', lastResult: { kind: 'failed', at: 1, error: 'OpenCode is turned off in Settings.' } },
      ],
    });

    const textOf = (name: string) => page.getByRole('listitem', { name }).textContent;
    expect(textOf('Held')).toContain('Subscription limit used up: runs Tomorrow 17:00');
    expect(textOf('Due')).toContain('Due: waits for Native to run');
    expect(textOf('Off')).toContain('Paused');
    expect(textOf('Skipped')).toContain('the run before was still Working');
    expect(textOf('Broken')).toContain('OpenCode is turned off in Settings.');
    expect(screen.getByRole('button', { name: 'Schedules' }).getAttribute('aria-description')).toBe('A Schedule could not start its Session');
  });

  it('opens the Sessions it started', () => {
    const { page } = openSchedules({ sessions: [run] });

    fireEvent.click(row(page).getByRole('button', { name: 'Daily summary, Dec 22' }));

    expect(screen.queryByRole('dialog', { name: 'Schedules' })).toBeNull();
    expect(within(screen.getByRole('region', { name: 'Session header' })).getByRole('heading').textContent).toBe('Daily summary, Dec 22');
  });

  it('pauses, resumes and runs a Schedule', async () => {
    const { main, page } = openSchedules({}, { 'schedules.runNow': () => run });

    await act(async () => fireEvent.click(row(page).getByRole('button', { name: 'Pause' })));
    act(() => main.publish('schedules', [{ ...summary, paused: true, nextRunAt: undefined }]));
    await act(async () => fireEvent.click(row(page).getByRole('button', { name: 'Resume' })));
    await act(async () => fireEvent.click(row(page).getByRole('button', { name: 'Run now' })));

    expect(sent(main, 'schedules.setPaused')).toEqual([{ id: 3, paused: true }, { id: 3, paused: false }]);
    expect(sent(main, 'schedules.runNow')).toEqual([{ id: 3 }]);
    expect(screen.getByRole('dialog', { name: 'Schedules' })).toBeTruthy();
  });

  it("can't run a Schedule whose run is still Working", () => {
    const { page } = openSchedules({ sessions: [{ ...run, status: 'working', waitingReason: undefined }] });

    expect(row(page).getByRole<HTMLButtonElement>('button', { name: 'Run now' }).disabled).toBe(true);
  });

  it('deletes a Schedule once confirmed, saying its Sessions stay', async () => {
    const { main, page } = openSchedules();

    fireEvent.click(row(page).getByRole('button', { name: 'Delete' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Delete Daily summary?' });
    expect(dialog.textContent).toContain('The Sessions it started stay');
    expect(sent(main, 'schedules.delete')).toEqual([]);
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' })));

    expect(sent(main, 'schedules.delete')).toEqual([{ id: 3 }]);
  });
});

describe('the Schedule form', () => {
  it("makes a Schedule on the Project's defaults", async () => {
    const { main, page } = openSchedules({ schedules: [], projects: [{ ...project, defaultWorkingCopy: 'checkout', defaultModel: { model: 'anthropic/sonnet', effort: 'high' } }] });

    fireEvent.click(page.getByRole('button', { name: 'New Schedule' }));
    fireEvent.change(page.getByLabelText('Name'), { target: { value: 'Daily summary' } });
    fireEvent.change(page.getByLabelText('Time'), { target: { value: '17:00' } });
    fireEvent.change(page.getByLabelText('Prompt'), { target: { value: 'Sum up the day' } });
    expect(page.getByRole('note').textContent).toContain('waits for you');
    await act(async () => fireEvent.click(page.getByRole('button', { name: 'Create Schedule' })));

    expect(sent(main, 'schedules.create')).toEqual([
      { name: 'Daily summary', prompt: 'Sum up the day', projectId: 1, workingCopy: 'checkout', agent: 'OpenCode', model: 'anthropic/sonnet', effort: 'high', approvalMode: 'supervised', days: [1, 2, 3, 4, 5], time: '17:00' },
    ]);
    expect(page.queryByLabelText('Prompt')).toBeNull();
  });

  it('edits a Schedule from what it saved, on days picked one by one', async () => {
    const { main, page } = openSchedules();

    fireEvent.click(row(page).getByRole('button', { name: 'Edit' }));
    fireEvent.click(page.getByRole('radio', { name: 'Chosen days' }));
    for (const day of ['Tuesday', 'Wednesday', 'Thursday', 'Friday']) fireEvent.click(page.getByRole('button', { name: day }));
    await act(async () => fireEvent.click(page.getByRole('button', { name: 'Save' })));

    const { id, name, prompt, projectId, workingCopy, agent, approvalMode, time } = summary;
    expect(sent(main, 'schedules.edit')).toEqual([{ id, name, prompt, projectId, workingCopy, agent, approvalMode, time, days: [1] }]);
  });

  it('stays open on the reason a Schedule is refused', async () => {
    const { page } = openSchedules({ schedules: [] }, { 'schedules.create': () => Promise.reject(new Error('A Schedule needs a name.')) });

    fireEvent.click(page.getByRole('button', { name: 'New Schedule' }));
    await act(async () => fireEvent.click(page.getByRole('button', { name: 'Create Schedule' })));

    expect(page.getByRole('alert').textContent).toContain('A Schedule needs a name.');
    expect(page.getByLabelText('Prompt')).toBeTruthy();
  });

  it("works in the folder of a Project without git", () => {
    const { page } = openSchedules({ schedules: [], projects: [{ ...project, checkout: { ...project.checkout, noGit: true } }] });

    fireEvent.click(page.getByRole('button', { name: 'New Schedule' }));

    expect(page.queryByRole('radiogroup', { name: 'Working copy' })).toBeNull();
  });
});

describe('a Session a Schedule started', () => {
  const openRun = (session: Session, handlers: ConstructorParameters<typeof FakeMain>[1] = {}) => {
    const main = new FakeMain({ environments: [environment], projects: [project], sessions: [session], schedules: [summary], settings: { ...DEFAULT_SETTINGS, lastSession: session.id } }, handlers);
    render(
      <ApiProvider api={main}>
        <App />
      </ApiProvider>,
    );
    return main;
  };

  it('has a mark that opens its Schedule', () => {
    openRun(run);

    fireEvent.click(within(screen.getByRole('group', { name: 'Session at a glance' })).getByRole('button', { name: 'Started by the Schedule Daily summary' }));

    expect(document.activeElement).toBe(within(screen.getByRole('dialog', { name: 'Schedules' })).getByRole('listitem', { name: 'Daily summary' }));
  });

  it('says when its model was no longer offered', () => {
    const main = openRun(run);

    act(() => main.publish('transcript', [{ kind: 'model-gone', id: 1, model: 'anthropic/retired', used: 'Claude Sonnet' }], { sessionId: 7 }));

    expect(screen.getByText("anthropic/retired is no longer offered, so this run uses the Project's default, Claude Sonnet.")).toBeTruthy();
  });

  it('goes back to the form with its prompt and choices when its setup failed', async () => {
    const failed: Session = {
      ...run,
      workingCopy: { kind: 'worktree', path: '' },
      waitingReason: 'error',
      fullAccess: true,
      setup: { steps: [{ kind: 'worktree', state: 'failed', error: 'no space left' }, { kind: 'agent', state: 'waiting' }] },
    };
    const main = openRun(failed);
    act(() => main.publish('transcript', [{ kind: 'user', id: 1, text: 'Sum up the day' }], { sessionId: 7 }));

    fireEvent.click(screen.getByRole('button', { name: /Back to the form/i }));

    const form = within(await screen.findByRole('main', { name: 'New Session' }));
    await waitFor(() => expect(promptText(form.getByRole('textbox', { name: /OpenCode|Message|Prompt/ }))).toBe('Sum up the day'));
    expect(screen.getByRole('button', { name: 'Approvals' }).textContent).toContain('Full access');
    expect(sent(main, 'sessions.discardSetup')).toEqual([{ id: 7 }]);
  });
});

describe('removing a Project that has Schedules', () => {
  it('says how many are deleted', () => {
    const main = new FakeMain({ environments: [environment], projects: [project], schedules: [summary, { ...summary, id: 4 }], settings: DEFAULT_SETTINGS });
    render(
      <ApiProvider api={main}>
        <App />
      </ApiProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove billing-api' }));

    expect(screen.getByRole('alertdialog').textContent).toContain('Its 2 Schedules are deleted.');
  });
});
