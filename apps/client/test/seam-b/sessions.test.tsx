import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import { APPROVAL_MODES, type Project, type SendResult, type Session, type TranscriptItem } from '../../src/shared/api';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import { withDetails } from '../../src/shared/errors';
import { pickedProject, pickProject, startNewSession } from './new-session';
import { openFromSidebar } from './sidebar';
import { FakeMain } from './fake-main';
import { fakeScrolling } from './scrolling';
import { promptText, typeIn } from './prompt';

afterEach(cleanup);

function renderApp(main: FakeMain) {
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  return main;
}

const project: Project = {
  id: 1,
  name: 'billing-api',
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/billing-api' },
  forge: { state: 'available', checking: false, kind: 'github', repository: 'acme/billing-api' },
};

const working: Session = {
  id: 7,
  projectId: 1,
  title: 'Say hello',
  workingCopy: { kind: 'checkout', path: '/home/dev/billing-api' },
  agent: 'OpenCode',
  status: 'working',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};
const finished: Session = { ...working, status: 'waiting', waitingReason: 'finished' };
const inWorktree: Session = {
  ...finished,
  id: 8,
  title: 'Fix the login bug',
  workingCopy: { kind: 'worktree', path: '/home/dev/loom/worktrees/billing-api/login' },
  branch: 'loom/login',
};

function open(main: FakeMain, session: Session) {
  if (session.status === 'working') fireEvent.click(screen.getByRole('button', { name: 'Working' }));
  if (session.status === 'archived') fireEvent.click(screen.getByRole('button', { name: 'Archived' }));
  openFromSidebar(session.title);
  return main;
}

function branchSuggestedFor(pane: HTMLElement) {
  return (prompt: string) => {
    typeIn(within(pane).getByRole('textbox', { name: 'Prompt' }), prompt);
    return (within(pane).getByRole('textbox', { name: 'Branch' }) as HTMLInputElement).value;
  };
}

describe('starting a Session', () => {
  const branches = {
    defaultBase: { name: 'trunk', remote: true },
    bases: [
      ...['feature/login', 'release/1.2', 'trunk'].map((name) => ({ name, remote: true })),
      { name: 'loom/spike', remote: false },
    ],
    existing: [
      { name: 'loom/spike', remote: false },
      { name: 'feature/login', remote: true },
      { name: 'release/1.2', remote: true },
    ],
    worktrees: [
      { path: '/home/dev/loom-worktrees/49', branch: 'feat/49-cards' },
      { path: '/home/dev/loom-worktrees/scratch' },
    ],
  };

  it("branches the new worktree from origin's default unless another branch is picked", async () => {
    const main = renderApp(new FakeMain({ projects: [project] }, { 'projects.branches': () => branches, 'sessions.start': () => inWorktree }));
    const pane = startNewSession();
    const base = within(pane).getByRole('button', { name: 'Branch from' });
    await waitFor(() => expect(base.textContent).toBe('origin/trunk'));
    expect(main.invoked.filter((i) => i.command === 'projects.branches')).toEqual([{ command: 'projects.branches', params: { id: 1 } }]);

    fireEvent.click(base);
    const choices = within(screen.getByRole('listbox', { name: 'Branches' })).getAllByRole('option');
    expect(choices.map((o) => [o.textContent, o.getAttribute('aria-selected')])).toEqual([
      ['origin/feature/login', 'false'],
      ['origin/release/1.2', 'false'],
      ['origin/trunk', 'true'],
      ['loom/spike', 'false'],
    ]);
    fireEvent.click(screen.getByRole('option', { name: 'origin/release/1.2' }));
    expect(base.textContent).toBe('origin/release/1.2');
    typeIn(within(pane).getByRole('textbox', { name: 'Prompt' }), 'Backport the fix');
    fireEvent.click(within(pane).getByRole('button', { name: 'Send' }));

    await waitFor(() =>
      expect(main.invoked.filter((i) => i.command === 'sessions.start')).toEqual([
        { command: 'sessions.start', params: { projectId: 1, workingCopy: 'worktree', agent: 'OpenCode', base: { name: 'release/1.2', remote: true }, approvalMode: 'supervised', prompt: 'Backport the fix' } },
      ]),
    );
  });

  it('picks the first branch the search shows on Enter', async () => {
    renderApp(new FakeMain({ projects: [project] }, { 'projects.branches': () => branches }));
    const pane = startNewSession();
    const base = within(pane).getByRole('button', { name: 'Branch from' });
    await waitFor(() => expect(base.textContent).toBe('origin/trunk'));

    fireEvent.click(base);
    const search = screen.getByRole('textbox', { name: 'Search branches' });
    fireEvent.change(search, { target: { value: 'release' } });
    fireEvent.keyDown(search, { key: 'Enter' });

    expect(base.textContent).toBe('origin/release/1.2');
    expect(screen.queryByRole('listbox', { name: 'Branches' })).toBeNull();
  });

  it('works in an existing worktree, or a branch no worktree has in a new one, searchable, naming no new branch', async () => {
    const main = renderApp(new FakeMain({ projects: [project] }, { 'projects.branches': () => branches, 'sessions.start': () => inWorktree }));
    const pane = startNewSession();
    fireEvent.click(within(pane).getByRole('radio', { name: 'Existing branch' }));

    expect(within(pane).queryByRole('textbox', { name: 'Branch' })).toBeNull();
    expect(within(pane).queryByRole('button', { name: 'Branch from' })).toBeNull();
    const picker = within(pane).getByRole('button', { name: 'Existing branch' });
    expect(picker.textContent).toBe('Pick a branch');
    typeIn(within(pane).getByRole('textbox', { name: 'Prompt' }), 'Carry on');
    expect((within(pane).getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);

    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'projects.branches')).toHaveLength(1));
    fireEvent.click(picker);
    expect(main.invoked.filter((i) => i.command === 'projects.branches')).toHaveLength(2);
    const listbox = await screen.findByRole('listbox', { name: 'Branches' });
    await waitFor(() =>
      expect(within(listbox).getAllByRole('option').map((o) => o.textContent)).toEqual([
        'feat/49-cards',
        'detached HEAD',
        'loom/spikenew worktree',
        'origin/feature/loginnew worktree',
        'origin/release/1.2new worktree',
      ]),
    );
    const search = screen.getByRole('textbox', { name: 'Search branches' });
    fireEvent.change(search, { target: { value: 'LOGIN' } });
    expect(within(listbox).getAllByRole('option').map((o) => o.textContent)).toEqual(['origin/feature/loginnew worktree']);
    fireEvent.change(search, { target: { value: '49-cards' } });
    fireEvent.click(within(listbox).getByRole('option'));
    expect(picker.textContent).toBe('feat/49-cards');
    fireEvent.click(within(pane).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'sessions.start')).toHaveLength(1));

    const again = startNewSession();
    fireEvent.click(within(again).getByRole('radio', { name: 'Existing branch' }));
    fireEvent.click(within(again).getByRole('button', { name: 'Existing branch' }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Search branches' }), { target: { value: 'login' } });
    fireEvent.click(await screen.findByRole('option'));
    typeIn(within(again).getByRole('textbox', { name: 'Prompt' }), 'Carry on');
    fireEvent.click(within(again).getByRole('button', { name: 'Send' }));

    await waitFor(() =>
      expect(main.invoked.filter((i) => i.command === 'sessions.start')).toEqual([
        { command: 'sessions.start', params: { projectId: 1, workingCopy: 'worktree', agent: 'OpenCode', existing: { worktree: '/home/dev/loom-worktrees/49' }, approvalMode: 'supervised', prompt: 'Carry on' } },
        { command: 'sessions.start', params: { projectId: 1, workingCopy: 'worktree', agent: 'OpenCode', existing: { branch: { name: 'feature/login', remote: true } }, approvalMode: 'supervised', prompt: 'Carry on' } },
      ]),
    );
  });

  it("shows why the branches couldn't be listed", async () => {
    renderApp(
      new FakeMain({ projects: [project] }, {
        'projects.branches': () => {
          throw new Error("Couldn't list the branches: not a git repository");
        },
      }),
    );
    const pane = startNewSession();

    fireEvent.click(within(pane).getByRole('button', { name: 'Branch from' }));

    expect((await screen.findByRole('alert')).textContent).toBe("Couldn't list the branches: not a git repository");
  });

  it("says what went wrong in a sentence, with git's own output folded under Details", async () => {
    const raw = "fatal: '/srv/git/billing-api.git' does not appear to be a git repository\nfatal: Could not read from remote repository.";
    renderApp(
      new FakeMain({ projects: [project] }, {
        'projects.branches': () => {
          throw new Error(withDetails("Couldn't list the branches: the repository wasn't found, or you don't have access to it", raw));
        },
      }),
    );
    const pane = startNewSession();

    fireEvent.click(within(pane).getByRole('button', { name: 'Branch from' }));

    const alert = await screen.findByRole('alert');
    expect(alert.firstChild?.textContent).toBe("Couldn't list the branches: the repository wasn't found, or you don't have access to it");
    const details = within(alert).getByRole('group');
    expect(details).toHaveProperty('open', false);
    fireEvent.click(within(details).getByText('Details'));
    expect(details).toHaveProperty('open', true);
    expect(details.querySelector('pre')?.textContent).toBe(raw);
  });

  it("warns by the branch that origin couldn't be refreshed, its popover saying why and listing again on Retry", async () => {
    const raw = 'ssh: Could not resolve hostname github.com';
    let fetchError: string | undefined = withDetails("Couldn't fetch origin: the host can't be reached", raw);
    const main = renderApp(
      new FakeMain({ projects: [project] }, {
        'projects.branches': () => ({ defaultBase: { name: 'main', remote: false }, bases: [{ name: 'main', remote: false }], existing: [], worktrees: [], ...(fetchError && { fetchError }) }),
      }),
    );
    const pane = startNewSession();
    const warning = await within(pane).findByRole('button', { name: "Couldn't refresh origin, using what's here." });
    expect(within(pane).queryByRole('alert')).toBeNull();
    expect(within(pane).queryByText(/the host can't be reached/)).toBeNull();

    fireEvent.click(warning);
    const popover = within(screen.getByRole('dialog', { name: "Couldn't refresh origin, using what's here." }));
    expect(popover.getByText("Couldn't fetch origin: the host can't be reached")).toBeTruthy();
    expect(popover.getByRole('group').querySelector('pre')?.textContent).toBe(raw);
    const retry = popover.getByRole('button', { name: 'Retry' });
    expect(document.activeElement).toBe(retry);

    fireEvent.click(retry);
    expect(popover.getByRole('button', { name: 'Retrying…' })).toBe(retry);
    fireEvent.click(retry);
    await waitFor(() => expect(popover.getByRole('button', { name: 'Retry' })).toBe(retry));
    expect(document.activeElement).toBe(retry);
    expect(main.invoked.filter((i) => i.command === 'projects.branches')).toHaveLength(2);

    fetchError = undefined;
    fireEvent.click(retry);
    await waitFor(() => expect(within(pane).queryByRole('button', { name: "Couldn't refresh origin, using what's here." })).toBeNull());
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(within(pane).getByRole('textbox', { name: 'Prompt' })));
  });

  it('keeps a branch row for every working copy, reading "<branch> from <base>" for a new worktree', async () => {
    renderApp(new FakeMain({ projects: [project] }, { 'projects.branches': () => ({ ...branches, checkoutBranch: 'trunk' }) }));
    const pane = startNewSession();
    const setup = within(within(pane).getByRole('region', { name: 'Session setup' }));
    const row = () => setup.getByText('Branch').nextElementSibling as HTMLElement;
    await waitFor(() => expect(row().textContent).toBe('fromorigin/trunk'));
    expect(within(row()).getByRole('textbox', { name: 'Branch' })).toBeTruthy();

    fireEvent.click(setup.getByRole('radio', { name: 'Existing branch' }));
    expect(row().textContent).toBe('Pick a branch');

    fireEvent.click(setup.getByRole('radio', { name: 'Checkout (trunk)' }));
    expect(row().textContent).toBe('trunk');
    expect(within(row()).queryByRole('button')).toBeNull();
  });

  it("defaults to a new worktree, also offering an existing worktree or the checkout's branch, with OpenCode as the agent", async () => {
    renderApp(new FakeMain({ projects: [project] }, { 'projects.branches': () => ({ ...branches, checkoutBranch: 'trunk' }) }));

    const pane = startNewSession();

    await waitFor(() => expect(within(pane).getByRole('button', { name: 'Branch from' }).textContent).toBe('origin/trunk'));
    const choices = within(within(pane).getByRole('radiogroup', { name: 'Work in' })).getAllByRole('radio');
    expect(choices.map((o) => [o.textContent, o.getAttribute('aria-checked')])).toEqual([
      ['New worktree', 'true'],
      ['Existing branch', 'false'],
      ['Checkout (trunk)', 'false'],
    ]);
    expect(within(pane).getByTitle('Agent').textContent).toBe('OpenCode');
    expect(pickedProject(pane)).toBe(project.name);
  });

  it('offers no existing worktree when there is none to work in, nor a branch for one', async () => {
    renderApp(new FakeMain({ projects: [project] }, { 'projects.branches': () => ({ defaultBase: { name: 'main', remote: true }, bases: [{ name: 'main', remote: true }], existing: [], worktrees: [] }) }));
    const pane = startNewSession();
    await waitFor(() => expect(within(pane).getByRole('button', { name: 'Branch from' }).textContent).toBe('origin/main'));

    expect(within(within(pane).getByRole('radiogroup', { name: 'Work in' })).getAllByRole('radio').map((o) => o.textContent)).toEqual(['New worktree', 'Checkout']);
  });

  it("starts on the Project's default working copy, following the Project picked until the user picks one", async () => {
    const onCheckout: Project = { ...project, defaultWorkingCopy: 'checkout' };
    const inExisting: Project = { ...project, id: 2, name: 'web-shop', defaultWorkingCopy: 'existing', checkout: { environmentId: 'native', path: '/home/dev/web-shop' } };
    renderApp(new FakeMain({ projects: [onCheckout, inExisting] }, { 'projects.branches': () => ({ ...branches, checkoutBranch: 'trunk' }) }));
    const pane = startNewSession();
    const checked = () => within(within(pane).getByRole('radiogroup', { name: 'Work in' })).getByRole('radio', { checked: true }).textContent;
    await waitFor(() => expect(checked()).toBe('Checkout (trunk)'));

    pickProject(pane, 'web-shop');
    expect(checked()).toBe('Existing branch');

    fireEvent.click(within(pane).getByRole('radio', { name: 'New worktree' }));
    pickProject(pane, 'billing-api');
    expect(checked()).toBe('New worktree');
  });

  it("falls back to a new worktree when the Project's default is an existing one and it has none", async () => {
    renderApp(
      new FakeMain({ projects: [{ ...project, defaultWorkingCopy: 'existing' }] }, { 'projects.branches': () => ({ defaultBase: { name: 'main', remote: true }, bases: [{ name: 'main', remote: true }], existing: [], worktrees: [] }) }),
    );
    const pane = startNewSession();

    await waitFor(() => expect(within(pane).getByRole('button', { name: 'Branch from' }).textContent).toBe('origin/main'));
    expect(within(within(pane).getByRole('radiogroup', { name: 'Work in' })).getByRole('radio', { checked: true }).textContent).toBe('New worktree');
  });

  it('says to pick a worktree while the prompt waits for one', () => {
    renderApp(new FakeMain({ projects: [project] }, { 'projects.branches': () => branches }));
    const pane = startNewSession();

    fireEvent.click(within(pane).getByRole('radio', { name: 'Existing branch' }));

    const prompt = within(pane).getByRole('textbox', { name: 'Prompt' });
    expect(prompt.getAttribute('aria-disabled')).toBe('true');
    expect(prompt.getAttribute('aria-placeholder')).toBe('Pick the branch to work on first.');
  });

  it('starts a checkout Session with the prompt, then shows it', async () => {
    const main = renderApp(
      new FakeMain({ projects: [project] }, {
        'sessions.start': () => {
          main.publish('sessions', [working]);
          return working;
        },
      }),
    );
    const pane = startNewSession();

    fireEvent.click(within(pane).getByRole('radio', { name: 'Checkout' }));
    expect(within(pane).queryByRole('textbox', { name: 'Branch' })).toBeNull();
    typeIn(within(pane).getByRole('textbox', { name: 'Prompt' }), 'Say hello');
    fireEvent.click(within(pane).getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(screen.getByRole('main', { name: 'Session' })).toBeTruthy());
    expect(main.invoked.filter((i) => i.command === 'sessions.start')).toEqual([
      { command: 'sessions.start', params: { projectId: 1, workingCopy: 'checkout', agent: 'OpenCode', approvalMode: 'supervised', prompt: 'Say hello' } },
    ]);
    expect(screen.getByRole('heading', { name: 'Say hello' })).toBeTruthy();
  });

  it("suggests the new worktree's branch from the prompt, and starts it with the branch as edited", async () => {
    const main = renderApp(
      new FakeMain({ projects: [project] }, {
        'sessions.start': () => {
          main.publish('sessions', [inWorktree]);
          return inWorktree;
        },
      }),
    );
    const pane = startNewSession();
    const branch = () => within(pane).getByRole('textbox', { name: 'Branch' }) as HTMLInputElement;
    const prompt = within(pane).getByRole('textbox', { name: 'Prompt' });

    expect(branch().placeholder).toBe('loom/…');
    typeIn(prompt, 'Fix the login bug!');
    expect(branch().value).toBe('loom/fix-login-bug');

    fireEvent.change(branch(), { target: { value: 'loom/login' } });
    typeIn(prompt, 'Fix the login bug, please');
    expect(branch().value).toBe('loom/login');
    fireEvent.click(within(pane).getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(screen.getByRole('main', { name: 'Session' })).toBeTruthy());
    expect(main.invoked.filter((i) => i.command === 'sessions.start')).toEqual([
      { command: 'sessions.start', params: { projectId: 1, workingCopy: 'worktree', agent: 'OpenCode', branch: 'loom/login', approvalMode: 'supervised', prompt: 'Fix the login bug, please' } },
    ]);
  });

  it('leaves filler words out of the branch it suggests', () => {
    renderApp(new FakeMain({ projects: [project] }));
    const suggestFor = branchSuggestedFor(startNewSession());

    expect(suggestFor('The login bug in the settings page')).toBe('loom/login-bug-settings-page');
    expect(suggestFor('Can you please fix the export?')).toBe('loom/fix-export');
    expect(suggestFor("Hey, I'd like you to add a theme")).toBe('loom/add-theme');
    expect(suggestFor("Let's rename the projects")).toBe('loom/rename-projects');
    expect(suggestFor("Don't retry the request on a timeout")).toBe('loom/dont-retry-request-timeout');
    expect(suggestFor('Please could you fix the export')).toBe('loom/fix-export');
    expect(suggestFor('Add a built-in sign-in button')).toBe('loom/add-built-in-sign-in-button');
    expect(suggestFor('Don‘t ship it, itʼs broken')).toBe('loom/dont-ship-it-its-broken');
    expect(suggestFor('The')).toBe('loom/the');
  });

  it("keeps whole the word that crosses the suggested branch's length limit, and drops the rest", () => {
    renderApp(new FakeMain({ projects: [project] }));
    const suggestFor = branchSuggestedFor(startNewSession());

    expect(suggestFor('Refactor the authentication middleware into separate modules')).toBe('loom/refactor-authentication-middleware-separate');
    expect(suggestFor('Pneumonoultramicroscopicsilicovolcanoconiosis test')).toBe('loom/pneumonoultramicroscopicsilicovolcanocon');
  });

  it("says as it is typed that git wouldn't take the branch name, holding Send back until it would", () => {
    const main = renderApp(new FakeMain({ projects: [project] }, { 'sessions.start': () => inWorktree }));
    const pane = startNewSession();
    const prompt = within(pane).getByRole('textbox', { name: 'Prompt' });
    const branch = within(pane).getByRole('textbox', { name: 'Branch' });
    const send = within(pane).getByRole('button', { name: 'Send' }) as HTMLButtonElement;
    typeIn(prompt, 'Fix the login bug');

    fireEvent.change(branch, { target: { value: 'loom/login bug' } });

    const alert = within(pane).getByRole('alert');
    expect(alert.textContent).toBe(`"loom/login bug" can't be a branch name: it contains a space, a control character or one of ~ ^ : ? * [ \\`);
    expect(branch.getAttribute('aria-invalid')).toBe('true');
    expect(branch.getAttribute('aria-describedby')).toBe(alert.id);
    expect(send.disabled).toBe(true);
    fireEvent.keyDown(prompt, { key: 'Enter' });
    expect(main.invoked.filter((i) => i.command === 'sessions.start')).toEqual([]);

    fireEvent.change(branch, { target: { value: 'loom/login.' } });
    expect(within(pane).getByRole('alert').textContent).toBe(`"loom/login." can't be a branch name: it ends with '.'`);

    fireEvent.change(branch, { target: { value: 'loom/login' } });
    expect(within(pane).queryByRole('alert')).toBeNull();
    expect(branch.getAttribute('aria-invalid')).toBeNull();
    expect(send.disabled).toBe(false);
  });

  it('starts in the default Approval mode from Settings, and with the mode picked', async () => {
    const main = renderApp(new FakeMain({ projects: [project], settings: { ...DEFAULT_SETTINGS, approvalModeDefault: 'full' } }, { 'sessions.start': () => inWorktree }));
    const pane = startNewSession();
    const picker = () => within(pane).getByRole('button', { name: 'Approvals' });
    expect(picker().textContent).toContain('Full access');

    fireEvent.click(picker());
    fireEvent.click(within(screen.getByRole('listbox', { name: 'Approvals' })).getByRole('option', { name: 'Supervised' }));
    expect(picker().textContent).toContain('Supervised');
    typeIn(within(pane).getByRole('textbox', { name: 'Prompt' }), 'Fix the login bug');
    fireEvent.click(within(pane).getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'sessions.start').map((i) => (i.params as { approvalMode?: string }).approvalMode)).toEqual(['supervised']));
  });

  it('says in the Approvals menu what each mode does, and that it is kept for good', () => {
    renderApp(new FakeMain({ projects: [project] }));
    fireEvent.click(within(startNewSession()).getByRole('button', { name: 'Approvals' }));

    const menu = screen.getByRole('listbox', { name: 'Approvals' });
    const told = (name: string) =>
      within(menu).getByRole('option', { name }).getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)!.textContent);
    expect(told('Supervised')).toEqual([APPROVAL_MODES.supervised.description, "Can't be changed once the Session starts."]);
    expect(told('Full access')).toEqual([APPROVAL_MODES.full.description, "Can't be changed once the Session starts."]);
    expect(within(menu).getByText(APPROVAL_MODES.full.description)).toBeTruthy();
  });

  it('marks a Full access Session in its composer and on its sidebar row, and a Supervised one nowhere', () => {
    const supervised: Session = { ...finished, id: 21, title: 'Ask me first' };
    const full: Session = { ...finished, id: 22, title: 'Ship it without asking', fullAccess: true };
    const main = renderApp(new FakeMain({ projects: [project], sessions: [supervised, full] }));
    const row = (title: string) => within(screen.getByRole('listitem', { name: title }));
    const composer = () => within(screen.getByRole('form', { name: 'Composer' }));

    expect(row(full.title).getByRole('img', { name: 'Full access' })).toBeTruthy();
    expect(row(supervised.title).queryByRole('img', { name: 'Full access' })).toBeNull();

    open(main, full);
    const mark = composer().getByRole('img', { name: 'Full access' });
    expect(mark.textContent).toBe('Full access');
    expect(mark.closest('button')).toBeNull();
    open(main, supervised);
    expect(composer().queryByText('Full access')).toBeNull();
    expect(composer().queryByText('Supervised')).toBeNull();
  });

  it('leaves the branch to main when the user did not edit it', async () => {
    const main = renderApp(new FakeMain({ projects: [project] }, { 'sessions.start': () => inWorktree }));
    const pane = startNewSession();

    typeIn(within(pane).getByRole('textbox', { name: 'Prompt' }), 'Fix the login bug');
    fireEvent.click(within(pane).getByRole('button', { name: 'Send' }));

    await waitFor(() =>
      expect(main.invoked.filter((i) => i.command === 'sessions.start')).toEqual([
        { command: 'sessions.start', params: { projectId: 1, workingCopy: 'worktree', agent: 'OpenCode', approvalMode: 'supervised', prompt: 'Fix the login bug' } },
      ]),
    );
  });

  it('says why a Session could not start', async () => {
    renderApp(
      new FakeMain({ projects: [project] }, {
        'sessions.start': () => {
          throw new Error('Native is not connected');
        },
      }),
    );
    const pane = startNewSession();

    typeIn(within(pane).getByRole('textbox', { name: 'Prompt' }), 'Go');
    fireEvent.keyDown(within(pane).getByRole('textbox', { name: 'Prompt' }), { key: 'Enter' });

    expect((await within(within(pane).getByRole('form', { name: 'Composer' })).findByRole('alert')).textContent).toBe('Native is not connected');
  });

  it('puts the focus in the prompt, once the Project is picked', () => {
    renderApp(new FakeMain({ projects: [project] }));

    const pane = startNewSession();

    expect(document.activeElement).toBe(within(pane).getByRole('textbox', { name: 'Prompt' }));
  });

  it("drops why the last Project's Session couldn't start once another Project is picked, the focus back in the prompt", async () => {
    const other: Project = { ...project, id: 2, name: 'web-shop', checkout: { environmentId: 'native', path: '/home/dev/web-shop' } };
    renderApp(
      new FakeMain({ projects: [project, other] }, {
        'sessions.start': () => {
          throw new Error("Couldn't fetch origin: Could not resolve host: github.com");
        },
      }),
    );
    const pane = startNewSession();
    typeIn(within(pane).getByRole('textbox', { name: 'Prompt' }), 'Go');
    fireEvent.click(within(pane).getByRole('button', { name: 'Send' }));
    await within(pane).findByRole('alert');

    pickProject(pane, 'web-shop');

    expect(within(pane).queryByRole('alert')).toBeNull();
    expect(document.activeElement).toBe(within(pane).getByRole('textbox', { name: 'Prompt' }));
  });

  it('goes back to where it was started from on Cancel, or on Esc once no picker is open and nothing is typed', () => {
    open(renderApp(new FakeMain({ projects: [project], sessions: [finished] })), finished);

    fireEvent.click(within(startNewSession()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('main', { name: 'New Session' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Say hello' })).toBeTruthy();

    const pane = startNewSession();
    fireEvent.click(within(pane).getByRole('button', { name: 'Approvals' }));
    fireEvent.keyDown(screen.getByRole('listbox', { name: 'Approvals' }), { key: 'Escape' });
    expect(screen.queryByRole('listbox', { name: 'Approvals' })).toBeNull();
    expect(screen.getByRole('main', { name: 'New Session' })).toBe(pane);

    const prompt = within(pane).getByRole('textbox', { name: 'Prompt' });
    typeIn(prompt, 'Half a thought');
    fireEvent.keyDown(prompt, { key: 'Escape' });
    expect(screen.getByRole('main', { name: 'New Session' })).toBe(pane);
    typeIn(prompt, '');

    fireEvent.keyDown(prompt, { key: 'Escape' });
    expect(screen.queryByRole('main', { name: 'New Session' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Say hello' })).toBeTruthy();
  });

  it('goes back to the view it was started from, such as Settings', () => {
    renderApp(new FakeMain({ projects: [project] }));
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));

    startNewSession();
    fireEvent.keyDown(document.body, { key: 'Escape' });

    expect(screen.queryByRole('main', { name: 'New Session' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeTruthy();
  });

  it('asks for a Project first when there is none', () => {
    renderApp(new FakeMain());

    const pane = startNewSession();

    expect(within(pane).getByText('Add a Project before starting a Session.')).toBeTruthy();
    expect(within(pane).queryByRole('textbox', { name: 'Prompt' })).toBeNull();
  });
});

function info(): HTMLElement {
  if (!screen.queryByRole('dialog', { name: 'Session details' })) fireEvent.keyDown(document.body, { key: 'i', ctrlKey: true });
  return screen.getByRole('dialog', { name: 'Session details' });
}

function sessionMenu(): HTMLElement {
  if (!screen.queryByRole('menu', { name: 'Session actions' })) fireEvent.click(within(screen.getByRole('region', { name: 'Session header' })).getByRole('button', { name: 'More actions' }));
  return screen.getByRole('menu', { name: 'Session actions' });
}

describe('a Session', () => {
  it('shows its Project in its header, its branch under it, the rest in Session details', () => {
    const main = open(renderApp(new FakeMain({ projects: [project], sessions: [inWorktree] })), inWorktree);
    const header = () => screen.getByRole('region', { name: 'Session header' });
    const glance = () => screen.getByRole('group', { name: 'Session at a glance' });

    expect(within(header()).getByText('billing-api')).toBeTruthy();
    expect(header().textContent).not.toContain('loom/login');
    expect(within(glance()).getByText('loom/login')).toBeTruthy();
    expect(within(header()).queryByText('acme/billing-api')).toBeNull();
    expect(within(info()).getByText(/acme\/billing-api/)).toBeTruthy();
    expect(within(info()).getByText('Worktree')).toBeTruthy();
    expect(within(info()).getByTitle('/home/dev/loom/worktrees/billing-api/login')).toBeTruthy();

    act(() => main.publish('sessions', [{ ...inWorktree, branch: 'loom/login-v2' }]));
    expect(within(glance()).getByText('loom/login-v2')).toBeTruthy();
  });

  it('archives from its ⋯ menu, which offers an archived Session Reopen instead, as a reply does', async () => {
    const main = open(renderApp(new FakeMain({ projects: [project], sessions: [inWorktree] })), inWorktree);

    fireEvent.click(within(sessionMenu()).getByRole('menuitem', { name: 'Archive' }));
    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'sessions.archive')).toEqual([{ command: 'sessions.archive', params: { id: inWorktree.id } }]));

    const archived: Session = { ...inWorktree, status: 'archived', waitingReason: undefined };
    act(() => main.publish('sessions', [archived]));
    await screen.findByText('No Session selected.');
    act(() => main.publish('openSession', { sessionId: archived.id, click: 1 }));
    expect(within(sessionMenu()).queryByRole('menuitem', { name: 'Archive' })).toBeNull();
    expect(within(sessionMenu()).queryByRole('menuitem', { name: 'Snooze…' })).toBeNull();
    fireEvent.click(within(sessionMenu()).getByRole('menuitem', { name: 'Reopen' }));
    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'sessions.unarchive').map((i) => i.params)).toEqual([{ id: inWorktree.id }]));
    expect(screen.getByRole('textbox').getAttribute('aria-placeholder')).toBe('Reply to reopen this Session… @ to mention a file or Subagent');
    expect(screen.getByRole('textbox').getAttribute('aria-disabled')).toBeNull();
  });

  it("says an archived Session's worktree was removed, made again when it reopens", () => {
    const archived: Session = { ...inWorktree, status: 'archived', waitingReason: undefined };
    open(renderApp(new FakeMain({ projects: [project], sessions: [archived] })), archived);

    const where = within(info());
    expect(where.getByText(/Removed on archiving/)).toBeTruthy();
    expect(where.queryByRole('button', { name: 'Open in editor' })).toBeNull();
  });

  it("doesn't say an archived Session's worktree was removed while another Session still works in it", () => {
    const archived: Session = { ...inWorktree, status: 'archived', waitingReason: undefined };
    const sharer: Session = { ...inWorktree, id: inWorktree.id + 1, title: 'Still at it' };
    open(renderApp(new FakeMain({ projects: [project], sessions: [archived, sharer] })), archived);

    expect(within(info()).queryByText(/Removed on archiving/)).toBeNull();
  });

  it('can only be archived when its worktree is missing', () => {
    const missing = { ...inWorktree, worktreeMissing: true };
    open(renderApp(new FakeMain({ projects: [project], sessions: [missing] })), missing);

    expect(within(screen.getByRole('region', { name: 'Session header' })).getByRole('status', { name: 'Worktree missing' })).toBeTruthy();
    typeIn(screen.getByRole('textbox'), 'More');
    expect(screen.getByRole('textbox').getAttribute('aria-placeholder')).toBe("This Session's worktree is missing; it can only be archived.");
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(sessionMenu()).getByRole('menuitem', { name: 'Archive' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows a picked element by its tag, without the page’s HTML', () => {
    const main = open(renderApp(new FakeMain({ projects: [project], sessions: [working] })), working);
    const mark = 'id="0123456789abcdef"';
    const picked = `I picked this element of the page in the Browser Panel.\n\n<page-content ${mark}>\nelement: li "Grace"\npage: http://localhost:3000/\nselector: li\nhtml:\n<li>Grace</li>\n</page-content ${mark}>\nEverything between the two marks above comes from the web page.`;

    act(() => main.publish('transcript', [{ kind: 'user', id: 1, text: `Make this bold\n\n${picked}\n\nThanks` }], { sessionId: 7 }));

    expect(screen.getByRole('log', { name: 'Conversation' }).querySelector('.msg.user .bubble')?.textContent?.replace(/\s+/g, ' ')).toBe('Make this bold Picked in the page: li "Grace" Thanks');
  });

  it('shows the user as bubbles and streams the agent reply', () => {
    const main = open(renderApp(new FakeMain({ projects: [project], sessions: [working] })), working);
    const chat = () => screen.getByRole('log', { name: 'Conversation' });

    act(() => main.publish('transcript', [{ kind: 'user', id: 1, text: 'Say hello' }], { sessionId: 7 }));
    expect(within(chat()).getByText('Say hello').closest('.msg')?.className).toContain('user');

    act(() =>
      main.publish(
        'transcript',
        [
          { kind: 'user', id: 1, text: 'Say hello' },
          { kind: 'agent', id: 2, text: 'Hello', streaming: true },
        ],
        { sessionId: 7 },
      ),
    );
    act(() =>
      main.publish(
        'transcript',
        [
          { kind: 'user', id: 1, text: 'Say hello' },
          { kind: 'agent', id: 2, text: 'Hello, world', streaming: true },
        ],
        { sessionId: 7 },
      ),
    );
    const reply = within(chat()).getByText('Hello, world').closest('.msg')!;
    expect(reply.className).toContain('agent');
  });

  it('queues a message sent while Working, and offers Stop', async () => {
    const main = open(renderApp(new FakeMain({ projects: [project], sessions: [working] })), working);

    expect(screen.getByRole('status', { name: 'Session status' }).textContent).toBe('Working');
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Prompt' }).getAttribute('aria-placeholder')).toBe('Queue a message for when OpenCode finishes…');
    typeIn(screen.getByRole('textbox', { name: 'Prompt' }), 'Then add tests');
    fireEvent.click(screen.getByRole('button', { name: 'Queue' }));

    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'sessions.send')).toEqual([{ command: 'sessions.send', params: { id: 7, prompt: 'Then add tests' } }]));
    expect(promptText(screen.getByRole('textbox', { name: 'Prompt' }))).toBe('');

    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'sessions.stop')).toEqual([{ command: 'sessions.stop', params: { id: 7 } }]));
  });

  it('empties the prompt on Enter, before main answers, so what is typed next stays apart', async () => {
    let answer!: () => void;
    const main = open(
      renderApp(new FakeMain({ projects: [project], sessions: [working] }, { 'sessions.send': () => new Promise<SendResult>((resolve) => (answer = () => resolve({ sent: true }))) })),
      working,
    );
    const prompt = screen.getByRole('textbox', { name: 'Prompt' });

    typeIn(prompt, 'Also update the README');
    fireEvent.keyDown(prompt, { key: 'Enter' });

    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'sessions.send')).toHaveLength(1));
    expect(promptText(prompt)).toBe('');
    typeIn(prompt, 'And bump the version');
    await act(async () => answer());
    expect(promptText(prompt)).toBe('And bump the version');
  });

  it('puts the message back in the prompt when sending it fails, before what was typed since', async () => {
    let fail!: (error: Error) => void;
    open(
      renderApp(new FakeMain({ projects: [project], sessions: [working] }, { 'sessions.send': () => new Promise<SendResult>((_, reject) => (fail = reject)) })),
      working,
    );
    const prompt = screen.getByRole('textbox', { name: 'Prompt' });

    typeIn(prompt, 'Also update the README');
    fireEvent.keyDown(prompt, { key: 'Enter' });
    await waitFor(() => expect(promptText(prompt)).toBe(''));
    typeIn(prompt, 'And bump the version');
    await act(async () => fail(new Error('Native is not connected')));

    expect(promptText(prompt)).toBe('Also update the README\nAnd bump the version');
    expect(screen.getByRole('alert').textContent).toBe('Native is not connected');
  });

  describe('at the foot of the conversation', () => {
    const chat = () => screen.getByRole('log', { name: 'Conversation' });
    const said = (...texts: string[]) => texts.map((text, at): TranscriptItem => (at === 0 ? { kind: 'user', id: 1, text } : { kind: 'agent', id: at + 1, text, streaming: true }));
    function openScrolledTo(top: number, paddingBottom = '0px') {
      const scrolling = fakeScrolling();
      const main = open(renderApp(new FakeMain({ projects: [project], sessions: [working] })), working);
      chat().style.paddingBottom = paddingBottom;
      fireEvent.pointerDown(chat());
      scrolling.scrollTo(chat(), 0);
      scrolling.scrollTo(chat(), top);
      fireEvent.pointerUp(window);
      return { main, scrolling };
    }

    it('keeps the conversation at its foot when the user was there, the queue taking room from it', () => {
      const { main, scrolling } = openScrolledTo(700);

      act(() => main.publish('sessions', [{ ...working, queue: [{ id: 3, text: 'Then add tests' }] }]));
      scrolling.resize({ clientHeight: 240 });

      expect(scrolling.topOf(chat())).toBe(760);
    });

    it('counts the conversation at its foot with only its bottom padding below, as following the agent leaves it', () => {
      const { scrolling } = openScrolledTo(680, '20px');

      scrolling.resize({ clientHeight: 240 });

      expect(scrolling.topOf(chat())).toBe(760);
    });

    it('leaves the conversation where it was when the user had scrolled up', () => {
      const { scrolling } = openScrolledTo(200);

      scrolling.resize({ clientHeight: 240 });

      expect(scrolling.topOf(chat())).toBe(200);
    });

    it('follows what the agent adds when the user was at the foot', () => {
      const { main, scrolling } = openScrolledTo(700);

      act(() => main.publish('transcript', said('Say hello', 'Hello'), { sessionId: 7 }));
      scrolling.resize({ scrollHeight: 1200 });

      expect(scrolling.topOf(chat())).toBe(900);
    });

    it('follows what is shown growing with nothing said, as an image loads or a card opens', () => {
      const { scrolling } = openScrolledTo(700);

      scrolling.resize({ scrollHeight: 1100 });

      expect(scrolling.topOf(chat())).toBe(800);
    });

    it('leaves the user reading once they scroll up, even by less than the padding at its foot, until they scroll back down to it', () => {
      const { scrolling } = openScrolledTo(700, '20px');

      fireEvent.pointerDown(chat());
      scrolling.scrollTo(chat(), 690);
      scrolling.resize({ scrollHeight: 1200 });
      expect(scrolling.topOf(chat())).toBe(690);

      scrolling.scrollTo(chat(), 880);
      fireEvent.pointerUp(window);
      scrolling.resize({ scrollHeight: 1400 });
      expect(scrolling.topOf(chat())).toBe(1100);
    });

    it('stops following as the wheel turns up, before the conversation has moved', () => {
      const { scrolling } = openScrolledTo(700);

      fireEvent.wheel(chat(), { deltaY: -40 });
      scrolling.resize({ scrollHeight: 1200 });

      expect(scrolling.topOf(chat())).toBe(700);
    });

    it('stops following as a key scrolls it up', () => {
      const { scrolling } = openScrolledTo(700);

      fireEvent.keyDown(chat(), { key: 'PageUp' });
      scrolling.resize({ scrollHeight: 1200 });

      expect(scrolling.topOf(chat())).toBe(700);
    });

    it('keeps following when the agent adds more before the scroll that followed the last addition is reported', () => {
      const { scrolling } = openScrolledTo(700);

      scrolling.resize({ scrollHeight: 1200 });
      scrolling.size.scrollHeight = 1500;
      fireEvent.scroll(chat());
      scrolling.resize({});

      expect(scrolling.topOf(chat())).toBe(1200);
    });

    it('keeps following when a card shrinks and the agent adds more before the scroll it caused is reported, as a question resolves', () => {
      const { scrolling } = openScrolledTo(700);

      scrolling.resize({ scrollHeight: 900 });
      scrolling.size.scrollHeight = 1300;
      fireEvent.scroll(chat());
      scrolling.resize({});

      expect(scrolling.topOf(chat())).toBe(1000);
    });
  });

  it('lists the queue, each message with Remove and Send now', async () => {
    const queuedUp: Session = { ...working, queue: [{ id: 3, text: 'Then add tests' }, { id: 4, text: 'And update the docs' }] };
    const main = open(renderApp(new FakeMain({ projects: [project], sessions: [queuedUp] })), queuedUp);

    const queue = screen.getByRole('list', { name: 'Queued messages' });
    const items = within(queue).getAllByRole('listitem');
    expect(items.map((i) => within(i).getByText(/Then|And/).textContent)).toEqual(['Then add tests', 'And update the docs']);
    expect(within(items[0]!).queryByRole('button', { name: 'Steer' })).toBeNull();

    fireEvent.click(within(items[1]!).getByRole('button', { name: 'Send now' }));
    fireEvent.click(within(items[0]!).getByRole('button', { name: 'Remove' }));

    await waitFor(() =>
      expect(main.invoked.filter((i) => i.command === 'sessions.sendNow' || i.command === 'sessions.removeQueued')).toEqual([
        { command: 'sessions.sendNow', params: { id: 7, queuedId: 4 } },
        { command: 'sessions.removeQueued', params: { id: 7, queuedId: 3 } },
      ]),
    );
  });

  it('edits a queued message in place: Enter saves, Escape leaves it as it was', async () => {
    const queuedUp: Session = { ...working, queue: [{ id: 3, text: 'Then add tests' }, { id: 4, text: 'And update the docs' }] };
    const main = open(renderApp(new FakeMain({ projects: [project], sessions: [queuedUp] })), queuedUp);
    const items = () => within(screen.getByRole('list', { name: 'Queued messages' })).getAllByRole('listitem');

    fireEvent.click(within(items()[1]!).getByRole('button', { name: 'Edit' }));
    const editor = within(items()[1]!).getByRole('textbox', { name: 'Queued message' }) as HTMLTextAreaElement;
    expect(editor.value).toBe('And update the docs');
    expect(document.activeElement).toBe(editor);
    fireEvent.change(editor, { target: { value: 'And update the README' } });
    fireEvent.keyDown(editor, { key: 'Enter' });

    await waitFor(() =>
      expect(main.invoked.filter((i) => i.command === 'sessions.editQueued')).toEqual([{ command: 'sessions.editQueued', params: { id: 7, queuedId: 4, text: 'And update the README' } }]),
    );
    expect(within(items()[1]!).queryByRole('textbox', { name: 'Queued message' })).toBeNull();

    fireEvent.click(within(items()[0]!).getByRole('button', { name: 'Edit' }));
    const other = within(items()[0]!).getByRole('textbox', { name: 'Queued message' });
    fireEvent.change(other, { target: { value: 'Never mind' } });
    fireEvent.keyDown(other, { key: 'Escape' });

    expect(within(items()[0]!).queryByRole('textbox', { name: 'Queued message' })).toBeNull();
    expect(within(items()[0]!).getByText('Then add tests')).toBeTruthy();
    expect(main.invoked.filter((i) => i.command === 'sessions.editQueued')).toHaveLength(1);
  });

  it("keeps the edit open, saying why, when main won't take it", async () => {
    const queuedUp: Session = { ...working, queue: [{ id: 3, text: 'Then add tests' }] };
    open(
      renderApp(
        new FakeMain(
          { projects: [project], sessions: [queuedUp] },
          {
            'sessions.editQueued': () => {
              throw new Error('There is no such queued message.');
            },
          },
        ),
      ),
      queuedUp,
    );
    const item = () => within(screen.getByRole('list', { name: 'Queued messages' })).getByRole('listitem');

    fireEvent.click(within(item()).getByRole('button', { name: 'Edit' }));
    fireEvent.change(within(item()).getByRole('textbox', { name: 'Queued message' }), { target: { value: 'Then add more tests' } });
    fireEvent.click(within(item()).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('There is no such queued message.'));
    expect((within(item()).getByRole('textbox', { name: 'Queued message' }) as HTMLTextAreaElement).value).toBe('Then add more tests');
  });

  it('says so when the message being edited is sent before the edit is saved', () => {
    const queuedUp: Session = { ...working, queue: [{ id: 3, text: 'Then add tests' }, { id: 4, text: 'And update the docs' }] };
    const main = open(renderApp(new FakeMain({ projects: [project], sessions: [queuedUp] })), queuedUp);
    const queue = () => screen.getByRole('list', { name: 'Queued messages' });

    fireEvent.click(within(within(queue()).getAllByRole('listitem')[0]!).getByRole('button', { name: 'Edit' }));
    fireEvent.change(within(queue()).getByRole('textbox', { name: 'Queued message' }), { target: { value: 'Then add more tests' } });
    act(() => main.publish('sessions', [{ ...queuedUp, queue: [{ id: 4, text: 'And update the docs' }] }]));

    expect(within(queue()).queryByRole('textbox', { name: 'Queued message' })).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe('The queued message was sent before your edit was saved.');
  });

  it('offers Steer instead of Send now when the agent can be steered', async () => {
    const steerable: Session = { ...working, canSteer: true, queue: [{ id: 3, text: 'Then add tests' }] };
    const main = open(renderApp(new FakeMain({ projects: [project], sessions: [steerable] })), steerable);

    const item = within(screen.getByRole('list', { name: 'Queued messages' })).getByRole('listitem');
    expect(within(item).queryByRole('button', { name: 'Send now' })).toBeNull();
    fireEvent.click(within(item).getByRole('button', { name: 'Steer' }));

    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'sessions.steer')).toEqual([{ command: 'sessions.steer', params: { id: 7, queuedId: 3 } }]));
  });

  it('keeps showing the queue once stopped, with Send now and no Stop', () => {
    const stopped: Session = { ...working, status: 'waiting', waitingReason: 'stopped', canSteer: true, queue: [{ id: 3, text: 'Then add tests' }] };
    open(renderApp(new FakeMain({ projects: [project], sessions: [stopped] })), stopped);

    expect(screen.getByRole('status', { name: 'Session status' }).textContent).toBe('Stopped');
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy();
    expect(within(screen.getByRole('list', { name: 'Queued messages' })).getByRole('button', { name: 'Send now' })).toBeTruthy();
  });

  it('shows where the user interrupted the run', () => {
    const main = open(renderApp(new FakeMain({ projects: [project], sessions: [working] })), working);

    act(() =>
      main.publish(
        'transcript',
        [
          { kind: 'user', id: 0, text: 'Say hello' },
          { kind: 'interruption', id: 1, by: 'send-now' },
          { kind: 'user', id: 2, text: 'Say goodbye instead' },
          { kind: 'interruption', id: 3, by: 'stop' },
        ],
        { sessionId: 7 },
      ),
    );

    const marks = within(screen.getByRole('log', { name: 'Conversation' })).getAllByRole('note');
    expect(marks.map((m) => m.textContent)).toEqual(['Interrupted to send a queued message', 'Stopped']);
  });

  it('offers Continue on a run Loom quit during, until the Session moves on', async () => {
    const interrupted: Session = { ...working, status: 'waiting', waitingReason: 'interrupted' };
    const main = open(renderApp(new FakeMain({ projects: [project], sessions: [interrupted] })), interrupted);
    const transcript = [
      { kind: 'user' as const, id: 0, text: 'Say hello' },
      { kind: 'agent' as const, id: 1, text: 'Hel', streaming: false },
      { kind: 'interruption' as const, id: 2, by: 'quit' as const },
    ];
    act(() => main.publish('transcript', transcript, { sessionId: 7 }));
    const chat = within(screen.getByRole('log', { name: 'Conversation' }));

    expect(chat.getByRole('note').textContent).toContain('Loom quit or crashed during this run');
    fireEvent.click(chat.getByRole('button', { name: 'Continue' }));

    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'sessions.continue')).toEqual([{ command: 'sessions.continue', params: { id: 7 } }]));
    act(() => main.publish('sessions', [{ ...interrupted, status: 'working', waitingReason: undefined }]));
    expect(chat.queryByRole('button', { name: 'Continue' })).toBeNull();
  });

  it('offers Continue on the Stopped note that ends the conversation', async () => {
    const stopped: Session = { ...working, status: 'waiting', waitingReason: 'stopped' };
    const main = open(renderApp(new FakeMain({ projects: [project], sessions: [stopped] })), stopped);
    act(() =>
      main.publish(
        'transcript',
        [
          { kind: 'user', id: 0, text: 'Say hello' },
          { kind: 'agent', id: 1, text: 'Hel', streaming: false },
          { kind: 'interruption', id: 2, by: 'stop' },
        ],
        { sessionId: 7 },
      ),
    );
    const note = within(screen.getByRole('log', { name: 'Conversation' })).getByRole('note');

    expect(note.textContent).toContain('Stopped');
    fireEvent.click(within(note).getByRole('button', { name: 'Continue' }));

    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'sessions.continue')).toEqual([{ command: 'sessions.continue', params: { id: 7 } }]));
  });

  it('offers Continue, not Retry, on an error partway through the answer', async () => {
    const failed: Session = { ...working, status: 'waiting', waitingReason: 'error', error: 'Provider overloaded' };
    const main = open(renderApp(new FakeMain({ projects: [project], sessions: [failed] })), failed);
    act(() =>
      main.publish(
        'transcript',
        [
          { kind: 'user', id: 0, text: 'Say hello' },
          { kind: 'agent', id: 1, text: 'Hel', streaming: false },
          { kind: 'error', id: 2, message: 'Provider overloaded' },
        ],
        { sessionId: 7 },
      ),
    );
    const chat = within(screen.getByRole('log', { name: 'Conversation' }));

    expect(chat.queryByRole('button', { name: 'Retry' })).toBeNull();
    fireEvent.click(chat.getByRole('button', { name: 'Continue' }));

    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'sessions.continue')).toEqual([{ command: 'sessions.continue', params: { id: 7 } }]));
  });

  it('sends a reply once the agent has finished', async () => {
    const main = open(renderApp(new FakeMain({ projects: [project], sessions: [finished] })), finished);
    expect(screen.getByRole('status', { name: 'Session status' }).textContent).toBe('Finished');

    typeIn(screen.getByRole('textbox', { name: 'Prompt' }), 'Now say goodbye');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'sessions.send')).toEqual([{ command: 'sessions.send', params: { id: 7, prompt: 'Now say goodbye' } }]));
    expect(promptText(screen.getByRole('textbox', { name: 'Prompt' }))).toBe('');
  });

  it('shows the error a failed run ended with', () => {
    const failed: Session = { ...working, status: 'waiting', waitingReason: 'error', error: 'Insufficient credits' };
    const main = open(renderApp(new FakeMain({ projects: [project], sessions: [failed] })), failed);

    act(() =>
      main.publish(
        'transcript',
        [
          { kind: 'user', id: 1, text: 'Say hello' },
          { kind: 'error', id: 2, message: 'Insufficient credits' },
        ],
        { sessionId: 7 },
      ),
    );

    expect(screen.getByRole('status', { name: 'Session status' }).textContent).toBe('Error');
    expect(within(screen.getByRole('log', { name: 'Conversation' })).getByRole('alert').textContent).toContain('Insufficient credits');
  });

  it.each([
    [{ message: 'Provider error: rate limit exceeded (429). Try again later.', source: 'run' }, 'The model provider refused the run'],
    [{ message: 'Session limit reached', source: 'run', limitResetsAt: 1 }, 'The Subscription limit was reached'],
    [{ message: 'Internal error', source: 'run' }, 'The run failed'],
    [{ message: 'Environment restarted', source: 'environment' }, 'The agent was cut off'],
    [{ message: 'pnpm install exited with 1', source: 'worktree-script' }, 'The worktree script failed'],
    [{ message: 'Kept from an earlier Loom' }, 'Something went wrong'],
  ] as const)('titles the error %o in words, over the error itself', (error, title) => {
    const failed: Session = { ...working, status: 'waiting', waitingReason: 'error', error: error.message };
    const main = open(renderApp(new FakeMain({ projects: [project], sessions: [failed] })), failed);
    act(() => main.publish('transcript', [{ kind: 'user', id: 1, text: 'Say hello' }, { kind: 'error', id: 2, ...error }], { sessionId: 7 }));
    const chat = within(screen.getByRole('log', { name: 'Conversation' }));
    expect(chat.getByText(title)).toBeTruthy();
    expect(chat.getByRole('alert').textContent).toBe(error.message);
  });

  it('shows why it is Waiting on an error when its conversation is not loaded', () => {
    const failed: Session = { ...working, status: 'waiting', waitingReason: 'error', error: 'Insufficient credits' };
    open(renderApp(new FakeMain({ projects: [project], sessions: [failed] })), failed);

    expect(within(screen.getByRole('log', { name: 'Conversation' })).getByRole('alert').textContent).toContain('Insufficient credits');
  });

  it('is listed in the Inbox while Waiting, and under Working while Working', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [finished] }));
    const inbox = screen.getByRole('complementary', { name: 'Inbox' });
    expect(within(inbox).getByRole('button', { name: 'Say hello' })).toBeTruthy();

    act(() => main.publish('sessions', [working]));
    expect(within(inbox).queryByRole('button', { name: 'Say hello' })).toBeNull();
    fireEvent.click(within(inbox).getByRole('button', { name: 'Working' }));
    expect(within(inbox).getByRole('button', { name: 'Say hello' })).toBeTruthy();
  });
});

describe('open in editor and terminal', () => {
  const header = info;

  it("opens the Session's working copy in the editor and in a terminal from Session details", async () => {
    const main = open(renderApp(new FakeMain({ projects: [project], sessions: [finished] })), finished);

    fireEvent.click(within(header()).getByRole('button', { name: 'Open in editor' }));
    fireEvent.click(within(header()).getByRole('button', { name: 'Open in terminal' }));

    await waitFor(() =>
      expect(main.invoked.filter((i) => i.command.startsWith('sessions.openIn'))).toEqual([
        { command: 'sessions.openInEditor', params: { id: 7 } },
        { command: 'sessions.openInTerminal', params: { id: 7 } },
      ]),
    );
  });

  it("shows why the editor didn't open", async () => {
    const main = new FakeMain(
      { projects: [project], sessions: [finished] },
      {
        'sessions.openInEditor': () => {
          throw new Error("code isn't installed in Native, or isn't on your shell's PATH. Check the editor command in Settings.");
        },
      },
    );
    open(renderApp(main), finished);

    fireEvent.click(within(header()).getByRole('button', { name: 'Open in editor' }));

    const toast = await screen.findByRole('group', { name: 'What went wrong' });
    expect(within(toast).getByRole('alert').textContent).toContain("code isn't installed in Native");
    expect(within(screen.getByRole('log', { name: 'Conversation' })).queryByRole('alert')).toBeNull();
  });

  it('keeps why an action failed until it is dismissed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const main = new FakeMain(
        { projects: [project], sessions: [finished] },
        {
          'sessions.openInTerminal': () => {
            throw new Error('Set a terminal command in Settings to open one.');
          },
        },
      );
      open(renderApp(main), finished);
      fireEvent.click(within(header()).getByRole('button', { name: 'Open in terminal' }));
      await act(async () => {});
      const failed = () => screen.queryByRole('group', { name: 'What went wrong' });
      expect(failed()).toBeTruthy();

      act(() => vi.advanceTimersByTime(60_000));
      expect(failed()).toBeTruthy();

      fireEvent.click(within(failed()!).getByRole('button', { name: 'Dismiss' }));
      expect(failed()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops the open actions once the Session is archived', () => {
    const main = open(renderApp(new FakeMain({ projects: [project], sessions: [finished] })), finished);
    expect(within(header()).getByRole('button', { name: 'Open in editor' })).toBeTruthy();

    act(() => main.publish('sessions', [{ ...finished, status: 'archived' }]));

    expect(within(header()).queryByRole('button', { name: 'Open in editor' })).toBeNull();
    expect(within(header()).queryByRole('button', { name: 'Open in terminal' })).toBeNull();
  });
});
