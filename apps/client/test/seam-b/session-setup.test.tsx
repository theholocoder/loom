import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { Project, Session, SessionSetup } from '../../src/shared/api';
import { startNewSession } from './new-session';
import { FakeMain } from './fake-main';
import { promptText, typeIn } from './prompt';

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

const branches = { defaultBase: { name: 'main', remote: true }, bases: [{ name: 'main', remote: true }], existing: [], worktrees: [] };

const settingUp: Session = {
  id: 9,
  projectId: 1,
  title: 'Add a loading state',
  workingCopy: { kind: 'worktree', path: '' },
  branch: 'feature/loading',
  agent: 'OpenCode',
  status: 'working',
  setup: {
    steps: [
      { kind: 'fetch', state: 'running' },
      { kind: 'worktree', state: 'waiting', branch: 'feature/loading' },
      { kind: 'agent', state: 'waiting' },
    ],
  },
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};

const failedSetup: SessionSetup = {
  steps: [
    { kind: 'fetch', state: 'done' },
    { kind: 'worktree', state: 'failed', branch: 'feature/loading', error: 'Branch feature/loading already exists' },
    { kind: 'agent', state: 'waiting' },
  ],
};

function renderStarting({ discardFails = false } = {}) {
  const main: FakeMain = new FakeMain(
    { projects: [project] },
    {
      'projects.branches': () => branches,
      'sessions.start': ({ prompt }) => {
        main.publish('sessions', [settingUp]);
        main.publish('transcript', [{ kind: 'user', id: 1, text: prompt }], { sessionId: settingUp.id });
        return settingUp;
      },
      'sessions.discardSetup': ({ id }) => {
        if (discardFails) throw new Error('Loom could not discard it');
        main.publish('sessions', main.value('sessions').filter((s) => s.id !== id));
      },
    },
  );
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  return main;
}

const setupCard = () => screen.getByRole('region', { name: 'Setup' });
const inbox = () => within(screen.getByRole('complementary', { name: 'Inbox' }));

function workingCard(title: string): HTMLElement {
  const section = inbox().getByRole('button', { name: 'Working' });
  if (section.getAttribute('aria-expanded') === 'false') fireEvent.click(section);
  return inbox().getByRole('listitem', { name: title });
}

async function send(pane: HTMLElement, prompt: string) {
  typeIn(within(pane).getByRole('textbox', { name: 'Prompt' }), prompt);
  await act(async () => fireEvent.click(within(pane).getByRole('button', { name: 'Send' })));
}

function stepLines(): Array<[string | null, string]> {
  return within(setupCard())
    .getAllByRole('listitem')
    .map((li) => [li.getAttribute('data-state'), li.textContent ?? '']);
}

function fail(main: FakeMain) {
  act(() => main.publish('sessions', [{ ...settingUp, status: 'waiting', waitingReason: 'error', error: 'Branch feature/loading already exists', setup: failedSetup }]));
}

describe('starting a Session from the New Session form', () => {
  it('opens it at once with the prompt, a Setting up card and a chip, and lists it in Working as Setting up', async () => {
    const main = renderStarting();
    const pane = startNewSession();

    await send(pane, 'Add a loading state');

    const session = await screen.findByRole('main', { name: 'Session' });
    expect(within(session).getByRole('log', { name: 'Conversation' }).textContent).toContain('Add a loading state');
    expect(within(session).getByRole('status', { name: 'Session status' }).textContent).toBe('Setting up');
    expect(within(setupCard()).getByRole('heading').textContent).toBe('Setting up');
    expect(stepLines()).toEqual([
      ['running', 'Fetching origin…'],
      ['waiting', 'Creating worktree on feature/loading'],
      ['waiting', 'Starting OpenCode'],
    ]);
    const card = workingCard('Add a loading state');
    expect(card.textContent).toContain('Setting up…');
    expect(within(card).getByRole('img', { name: 'Setting up' })).toBeTruthy();
    expect(main.invoked.filter((i) => i.command === 'sessions.files')).toEqual([]);
    expect(screen.queryByRole('group', { name: 'Session at a glance' })).toBeNull();
    expect(within(session).queryByRole('button', { name: 'feature/loading' })).toBeNull();
    expect(within(session).queryByRole('button', { name: /^Show changes/ })).toBeNull();

    act(() =>
      main.publish('sessions', [
        {
          ...settingUp,
          setup: {
            steps: [
              { kind: 'fetch', state: 'done', unfetched: "Couldn't reach origin" },
              { kind: 'worktree', state: 'running', branch: 'feature/loading-2' },
              { kind: 'agent', state: 'waiting' },
            ],
          },
        },
      ]),
    );
    expect(stepLines()).toEqual([
      ['done', 'Fetching origin (offline, using local refs)'],
      ['running', 'Creating worktree on feature/loading-2…'],
      ['waiting', 'Starting OpenCode'],
    ]);

    act(() => main.publish('sessions', [{ ...settingUp, workingCopy: { kind: 'worktree', path: '/wt/loading' }, setup: undefined }]));
    expect(screen.queryByRole('region', { name: 'Setup' })).toBeNull();
    const glance = within(screen.getByRole('group', { name: 'Session at a glance' }));
    expect(glance.getByRole('button', { name: 'feature/loading' })).toBeTruthy();
    expect(glance.getByRole('button', { name: 'Show changes' })).toBeTruthy();
    expect(within(session).getByRole('status', { name: 'Session status' }).textContent).toBe('Working');
  });

  it('holds what is typed while the worktree is made, to send once the Session is set up', async () => {
    renderStarting();
    await send(startNewSession(), 'Add a loading state');
    const session = await screen.findByRole('main', { name: 'Session' });

    const composer = within(session).getByRole('form', { name: 'Composer' });
    expect(composer.textContent).toContain('You can write the next message while it sets up…');
    expect(within(composer).queryByRole('button', { name: 'Stop' })).toBeNull();
    typeIn(within(composer).getByRole('textbox', { name: 'Prompt' }), 'And a test');
    expect((within(composer).getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Show the Side area' })).toBeNull();
  });
});

describe("a Session whose worktree script fails", () => {
  it('shows the step in red with what failed, and goes on setting up and starting its agent', async () => {
    const main = renderStarting();
    await send(startNewSession(), 'Add a loading state');
    await screen.findByRole('region', { name: 'Setup' });

    act(() =>
      main.publish('sessions', [
        {
          ...settingUp,
          workingCopy: { kind: 'worktree', path: '/wt/loading' },
          setup: {
            steps: [
              { kind: 'fetch', state: 'done' },
              { kind: 'worktree', state: 'done', branch: 'feature/loading' },
              { kind: 'script', state: 'failed', error: 'The worktree script failed with exit code 3.\n\nDetails:\nno lockfile' },
              { kind: 'agent', state: 'running' },
            ],
          },
        },
      ]),
    );

    expect(within(setupCard()).getByRole('heading').textContent).toBe('Setting up');
    expect(stepLines()).toEqual([
      ['done', 'Fetching origin'],
      ['done', 'Creating worktree on feature/loading'],
      ['failed', 'Running the worktree script: The worktree script failed with exit code 3.Detailsno lockfile'],
      ['running', 'Starting OpenCode…'],
    ]);
  });
});

describe('a Session whose setup failed', () => {
  it('keeps only the issue it was started from at a glance until its worktree exists', async () => {
    const main = renderStarting();
    await send(startNewSession(), 'Add a loading state');
    await screen.findByRole('region', { name: 'Setup' });

    act(() => main.publish('sessions', [{ ...settingUp, issue: { number: 49, url: 'https://github.com/acme/billing-api/issues/49' } }]));

    const glance = within(screen.getByRole('group', { name: 'Session at a glance' }));
    expect(glance.getAllByRole('button').map((button) => button.textContent)).toEqual([expect.stringContaining('#49')]);
  });

  it('shows the failing step in red with its error, and Couldn’t start on its Inbox card, out of Working', async () => {
    const main = renderStarting();
    await send(startNewSession(), 'Add a loading state');
    await screen.findByRole('region', { name: 'Setup' });

    fail(main);

    expect(within(setupCard()).getByRole('heading').textContent).toBe("Couldn't set up this Session");
    expect(screen.queryByText('Retry')).toBeNull();
    expect(stepLines()).toEqual([
      ['done', 'Fetching origin'],
      ['failed', 'Creating worktree on feature/loading: Branch feature/loading already exists'],
      ['waiting', 'Starting OpenCode'],
    ]);
    expect(screen.getByRole('status', { name: 'Session status' }).textContent).toBe("Couldn't start");
    expect(inbox().queryByRole('button', { name: 'Working' })).toBeNull();
    const card = within(inbox().getByRole('list', { name: 'Inbox' })).getByRole('listitem', { name: 'Add a loading state' });
    expect(card.textContent).toContain("Couldn't start");
    expect(within(card).getByRole('img', { name: "Couldn't start" }).getAttribute('class')).toBe('st-setup-failed');
    expect(within(card).queryByRole('button', { name: 'Archive' })).toBeNull();
    expect(within(card).queryByRole('button', { name: 'Snooze' })).toBeNull();
  });

  it('goes back to the form from its Inbox card', async () => {
    const main = renderStarting();
    await send(startNewSession(), 'Add a loading state');
    await screen.findByRole('region', { name: 'Setup' });
    fail(main);
    startNewSession();
    fireEvent.click(within(inbox().getByRole('list', { name: 'Inbox' })).getByRole('button', { name: 'Add a loading state' }));

    await act(async () => fireEvent.click(within(setupCard()).getByRole('button', { name: 'Back to the form' })));

    const form = await screen.findByRole('main', { name: 'New Session' });
    expect(promptText(within(form).getByRole('textbox', { name: 'Prompt' }))).toBe('Add a loading state');
    expect(inbox().queryByRole('listitem', { name: 'Add a loading state' })).toBeNull();
  });

  it('is discarded from its Inbox card', async () => {
    const main = renderStarting();
    await send(startNewSession(), 'Add a loading state');
    await screen.findByRole('region', { name: 'Setup' });
    fail(main);
    startNewSession();
    fireEvent.click(within(inbox().getByRole('list', { name: 'Inbox' })).getByRole('button', { name: 'Add a loading state' }));

    await act(async () => fireEvent.click(within(setupCard()).getByRole('button', { name: 'Discard' })));

    expect(main.invoked.filter((i) => i.command === 'sessions.discardSetup').map((i) => i.params)).toEqual([{ id: settingUp.id }]);
    expect(inbox().queryByRole('listitem', { name: 'Add a loading state' })).toBeNull();
  });

  it('goes back to the form with the draft, its attachment, the setup choices and the error, the Session discarded', async () => {
    const main = renderStarting();
    const pane = startNewSession();
    const branch = within(pane).getByRole('textbox', { name: 'Branch' });
    fireEvent.change(branch, { target: { value: 'feature/loading' } });
    fireEvent.click(within(pane).getByRole('button', { name: 'Approvals' }));
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: 'Full access' }));
    fireEvent.change(within(pane).getByLabelText('Attach files or images'), { target: { files: [new File(['a,b\n'], 'rows.csv', { type: 'text/csv' })] } });
    await send(pane, 'Add a loading state');
    expect(main.invoked.find((i) => i.command === 'sessions.start')?.params).toMatchObject({ branch: 'feature/loading', approvalMode: 'full' });
    await screen.findByRole('region', { name: 'Setup' });
    fail(main);

    await act(async () => fireEvent.click(within(setupCard()).getByRole('button', { name: 'Back to the form' })));

    expect(main.invoked.filter((i) => i.command === 'sessions.discardSetup').map((i) => i.params)).toEqual([{ id: settingUp.id }]);
    const form = await screen.findByRole('main', { name: 'New Session' });
    expect(promptText(within(form).getByRole('textbox', { name: 'Prompt' }))).toBe('Add a loading state');
    expect((within(form).getByRole('textbox', { name: 'Branch' }) as HTMLInputElement).value).toBe('feature/loading');
    expect(within(form).getByRole('button', { name: 'Approvals' }).textContent).toBe('Full access');
    expect(within(form).getByText('rows.csv')).toBeTruthy();
    expect(within(form).getByRole('alert').textContent).toContain('Branch feature/loading already exists');
    expect(inbox().queryByRole('listitem', { name: 'Add a loading state' })).toBeNull();

    await send(form, 'Add a loading state');
    expect(main.invoked.filter((i) => i.command === 'sessions.start').at(-1)?.params).toMatchObject({ branch: 'feature/loading', approvalMode: 'full', attachments: [{ name: 'rows.csv' }] });
  });

  it('keeps on the form what was typed in the Session while it set up, and what the form had since, each attachment under a name of its own', async () => {
    const main = renderStarting();
    const pane = startNewSession();
    fireEvent.change(within(pane).getByLabelText('Attach files or images'), { target: { files: [new File(['a'], 'rows.csv', { type: 'text/csv' })] } });
    await send(pane, 'Add a loading state');
    const session = await screen.findByRole('main', { name: 'Session' });
    typeIn(within(session).getByRole('textbox', { name: 'Prompt' }), 'And a test');
    const again = startNewSession();
    fireEvent.change(within(again).getByLabelText('Attach files or images'), { target: { files: [new File(['b'], 'rows.csv', { type: 'text/csv' })] } });
    typeIn(within(again).getByRole('textbox', { name: 'Prompt' }), 'Something else');
    fireEvent.click(inbox().getByRole('button', { name: 'Add a loading state' }));
    fail(main);

    await act(async () => fireEvent.click(within(setupCard()).getByRole('button', { name: 'Back to the form' })));

    const form = await screen.findByRole('main', { name: 'New Session' });
    expect(promptText(within(form).getByRole('textbox', { name: 'Prompt' }))).toBe('Add a loading state\nAnd a test\nSomething else');
    expect(within(form).getByRole('button', { name: 'Remove rows.csv' })).toBeTruthy();
    expect(within(form).getByRole('button', { name: 'Remove rows-2.csv' })).toBeTruthy();
  });

  it('is discarded, leaving no form and no draft behind', async () => {
    const main = renderStarting();
    await send(startNewSession(), 'Add a loading state');
    await screen.findByRole('region', { name: 'Setup' });
    fail(main);

    await act(async () => fireEvent.click(within(setupCard()).getByRole('button', { name: 'Discard' })));

    expect(main.invoked.filter((i) => i.command === 'sessions.discardSetup').map((i) => i.params)).toEqual([{ id: settingUp.id }]);
    expect(screen.queryByRole('main', { name: 'New Session' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Setup' })).toBeNull();
    const form = startNewSession();
    expect(promptText(within(form).getByRole('textbox', { name: 'Prompt' }))).toBe('');
  });

  it('stays when discarding fails, saying why', async () => {
    const main = renderStarting({ discardFails: true });
    await send(startNewSession(), 'Add a loading state');
    await screen.findByRole('region', { name: 'Setup' });
    fail(main);

    await act(async () => fireEvent.click(within(setupCard()).getByRole('button', { name: 'Back to the form' })));

    await waitFor(() => expect(within(setupCard()).getAllByRole('alert').map((alert) => alert.textContent)).toContainEqual(expect.stringContaining('Loom could not discard it')));
    expect(screen.queryByRole('main', { name: 'New Session' })).toBeNull();
  });
});
