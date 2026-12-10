import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import { DEFAULT_SETTINGS, type LeftoverWorktree, type Project, type Session, type TranscriptItem } from '../../src/shared/api';
import { FakeMain } from './fake-main';
import { settingsPage } from './settings-page';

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

const archived: Session = {
  id: 7,
  projectId: 1,
  title: 'Fix login',
  workingCopy: { kind: 'worktree', path: '/home/dev/loom/worktrees/billing-api/fix-login' },
  branch: 'loom/fix-login',
  mergeRequest: { number: 12, url: 'https://github.com/acme/billing-api/pull/12' },
  agent: 'OpenCode',
  status: 'archived',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};

function renderApp(main: FakeMain): FakeMain {
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  return main;
}

function openArchived(handlers: ConstructorParameters<typeof FakeMain>[1] = {}): FakeMain {
  const main = renderApp(new FakeMain({ projects: [project], sessions: [archived], settings: DEFAULT_SETTINGS }, handlers));
  const inbox = within(screen.getByRole('complementary', { name: 'Inbox' }));
  fireEvent.click(inbox.getByRole('button', { name: 'Archived' }));
  fireEvent.click(inbox.getByRole('button', { name: archived.title }));
  return main;
}

const calls = (main: FakeMain, command: string) => main.invoked.filter((i) => i.command === command).map((i) => i.params);

function reopenFromMenu() {
  fireEvent.click(within(screen.getByRole('region', { name: 'Session header' })).getByRole('button', { name: 'More actions' }));
  fireEvent.click(within(screen.getByRole('menu', { name: 'Session actions' })).getByRole('menuitem', { name: 'Reopen' }));
}

const startFresh = () => screen.findByRole('alertdialog', { name: 'Start fresh?' });

describe('reopening a Session whose branch is gone', () => {
  const branchGone = { reopened: false as const, branchGone: 'loom/fix-login' };

  it('asks whether to start fresh, and reopens on a new branch once told to', async () => {
    const main = openArchived({ 'sessions.unarchive': ({ startFresh }) => (startFresh ? { reopened: true } : branchGone) });

    reopenFromMenu();
    const dialog = await startFresh();
    expect(dialog.textContent).toContain('loom/fix-login is gone, here and on origin');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start fresh' }));

    await waitFor(() => expect(calls(main, 'sessions.unarchive')).toEqual([{ id: 7 }, { id: 7, startFresh: true }]));
    expect(screen.queryByRole('alertdialog', { name: 'Start fresh?' })).toBeNull();
  });

  it('leaves it archived when cancelled', async () => {
    const main = openArchived({ 'sessions.unarchive': () => branchGone });

    reopenFromMenu();
    fireEvent.click(within(await startFresh()).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('alertdialog', { name: 'Start fresh?' })).toBeNull();
    expect(calls(main, 'sessions.unarchive')).toEqual([{ id: 7 }]);
  });

  it('asks the same of a reply, keeping it in the prompt when cancelled', async () => {
    const main = openArchived({ 'sessions.send': () => ({ sent: false, branchGone: 'loom/fix-login' }) });
    const prompt = screen.getByRole('textbox', { name: 'Prompt' }) as HTMLTextAreaElement;

    fireEvent.change(prompt, { target: { value: 'One more thing' } });
    fireEvent.keyDown(prompt, { key: 'Enter' });
    fireEvent.click(within(await startFresh()).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(prompt.value).toBe('One more thing'));
    expect(calls(main, 'sessions.send')).toEqual([{ id: 7, prompt: 'One more thing' }]);
  });

  it('sends the reply once told to start fresh', async () => {
    const main = openArchived({ 'sessions.send': ({ startFresh }) => (startFresh ? { sent: true } : { sent: false, branchGone: 'loom/fix-login' }) });
    const prompt = screen.getByRole('textbox', { name: 'Prompt' }) as HTMLTextAreaElement;

    fireEvent.change(prompt, { target: { value: 'One more thing' } });
    fireEvent.keyDown(prompt, { key: 'Enter' });
    fireEvent.click(within(await startFresh()).getByRole('button', { name: 'Start fresh' }));

    await waitFor(() => expect(calls(main, 'sessions.send')).toEqual([{ id: 7, prompt: 'One more thing' }, { id: 7, prompt: 'One more thing', startFresh: true }]));
    expect(prompt.value).toBe('');
  });
});

describe('what the conversation says of the cleanup', () => {
  it('says the branch was deleted with the Session archived on merge', () => {
    const main = openArchived();
    const ended: TranscriptItem = { kind: 'merge-request-ended', id: 1, number: 12, url: 'https://github.com/acme/billing-api/pull/12', state: 'merged', archived: true, branchDeleted: 'loom/fix-login' };
    act(() => main.publish('transcript', [ended], { sessionId: 7 }));

    expect(screen.getByRole('note').textContent).toContain('Loom archived this Session and deleted its branch loom/fix-login.');
  });

  it('offers to delete the branch Loom kept, and says so once deleted', async () => {
    const main = openArchived();
    const ended: TranscriptItem = { kind: 'merge-request-ended', id: 1, number: 12, url: 'https://github.com/acme/billing-api/pull/12', state: 'merged', archived: true, branch: 'loom/fix-login' };
    act(() => main.publish('transcript', [ended], { sessionId: 7 }));
    const note = screen.getByRole('note');
    fireEvent.click(await within(note).findByRole('button', { name: 'Delete branch' }));
    expect(note.textContent).toContain('Loom archived this Session and kept its branch loom/fix-login.');
    await waitFor(() => expect(calls(main, 'sessions.deleteEndedBranch')).toEqual([{ id: 7, itemId: 1 }]));

    act(() => main.publish('transcript', [{ ...ended, branchDeleted: 'loom/fix-login' }], { sessionId: 7 }));
    expect(within(screen.getByRole('note')).queryByRole('button', { name: 'Delete branch' })).toBeNull();
  });

  it("doesn't offer to delete a branch with unpushed commits, saying how many", async () => {
    const main = openArchived({ 'sessions.endedBranch': () => ({ state: 'kept', unpushedCommits: 2 }) });
    act(() => main.publish('transcript', [{ kind: 'merge-request-ended', id: 1, number: 12, url: 'https://github.com/acme/billing-api/pull/12', state: 'merged', archived: true, archivedByUser: true, branch: 'loom/fix-login' }], { sessionId: 7 }));

    await waitFor(() => expect(screen.getByRole('note').textContent).toContain('You archived this Session and kept its branch loom/fix-login, which has 2 unpushed commits.'));
    expect(within(screen.getByRole('note')).queryByRole('button', { name: 'Delete branch' })).toBeNull();
  });

  it("doesn't offer to delete a branch already gone", async () => {
    const main = openArchived({ 'sessions.endedBranch': () => ({ state: 'gone' }) });
    act(() => main.publish('transcript', [{ kind: 'merge-request-ended', id: 1, number: 12, url: 'https://github.com/acme/billing-api/pull/12', state: 'merged', archived: true, branch: 'loom/fix-login' }], { sessionId: 7 }));

    await waitFor(() => expect(calls(main, 'sessions.endedBranch')).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole('note').textContent).toBe('Merge request #12 was merged. Loom archived this Session.'));
    expect(within(screen.getByRole('note')).queryByRole('button', { name: 'Delete branch' })).toBeNull();
  });

  it("doesn't offer to delete a branch a worktree has checked out, saying so", async () => {
    const main = openArchived({ 'sessions.endedBranch': () => ({ state: 'checked-out' }) });
    act(() => main.publish('transcript', [{ kind: 'merge-request-ended', id: 1, number: 12, url: 'https://github.com/acme/billing-api/pull/12', state: 'merged', archived: true, branch: 'loom/fix-login' }], { sessionId: 7 }));

    await waitFor(() => expect(screen.getByRole('note').textContent).toContain('kept its branch loom/fix-login, checked out in a worktree still.'));
    expect(within(screen.getByRole('note')).queryByRole('button', { name: 'Delete branch' })).toBeNull();
  });

  it("doesn't offer to delete the branch of an earlier Merge request", () => {
    const main = openArchived();
    act(() => main.publish('transcript', [{ kind: 'merge-request-ended', id: 1, number: 9, url: 'https://github.com/acme/billing-api/pull/9', state: 'merged', archived: true, branch: 'loom/fix-login' }], { sessionId: 7 }));

    expect(calls(main, 'sessions.endedBranch')).toEqual([]);
    expect(within(screen.getByRole('note')).queryByRole('button', { name: 'Delete branch' })).toBeNull();
  });

  it('says why the branch could not be checked', async () => {
    const main = openArchived({
      'sessions.endedBranch': () => {
        throw new Error("Couldn't check for unpushed commits");
      },
    });
    act(() => main.publish('transcript', [{ kind: 'merge-request-ended', id: 1, number: 12, url: 'https://github.com/acme/billing-api/pull/12', state: 'merged', archived: true, branch: 'loom/fix-login' }], { sessionId: 7 }));

    expect((await screen.findByRole('alert')).textContent).toContain("Couldn't check for unpushed commits");
  });

  it("doesn't offer to delete the branch of a Merge request closed without merging", () => {
    const main = openArchived();
    act(() => main.publish('transcript', [{ kind: 'merge-request-ended', id: 1, number: 12, url: 'https://github.com/acme/billing-api/pull/12', state: 'closed', archived: true, branch: 'loom/fix-login' }], { sessionId: 7 }));

    expect(within(screen.getByRole('note')).queryByRole('button', { name: 'Delete branch' })).toBeNull();
  });

  it('shows why deleting the branch failed', async () => {
    const main = openArchived({
      'sessions.deleteEndedBranch': () => {
        throw new Error("Couldn't delete the branch loom/fix-login");
      },
    });
    act(() => main.publish('transcript', [{ kind: 'merge-request-ended', id: 1, number: 12, url: 'https://github.com/acme/billing-api/pull/12', state: 'merged', archived: true, branch: 'loom/fix-login' }], { sessionId: 7 }));

    fireEvent.click(await within(screen.getByRole('note')).findByRole('button', { name: 'Delete branch' }));

    expect((await screen.findByRole('alert')).textContent).toContain("Couldn't delete the branch loom/fix-login");
  });

  it('says a Session was archived for being left Waiting', () => {
    const main = openArchived();
    act(() => main.publish('transcript', [{ kind: 'auto-archived', id: 1, days: 7 }], { sessionId: 7 }));

    expect(screen.getByRole('note').textContent).toBe('Loom archived this Session after 7 days without activity.');
  });
});

function openSettings(main: FakeMain, name: string): FakeMain {
  renderApp(main);
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  settingsPage(name);
  return main;
}

const cardTitles = () => within(screen.getByRole('dialog', { name: 'Settings' })).getAllByRole('heading', { level: 2 }).map((h) => h.textContent);

describe('Settings: Sessions', () => {
  it('groups its settings in cards', () => {
    openSettings(new FakeMain(), 'Sessions');

    expect(cardTitles()).toEqual(['New Sessions', 'Stuck Sessions', 'Auto-archive', 'Highlights']);
  });

  it('auto-archives only once ticked, then asks after how many days, a week by default', async () => {
    const main = openSettings(new FakeMain(), 'Sessions');
    const box = screen.getByRole('checkbox', { name: 'Auto-archive Sessions left Waiting' }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(screen.queryByRole('textbox', { name: 'Days of inactivity before auto-archive' })).toBeNull();

    fireEvent.click(box);
    expect(calls(main, 'settings.setAutoArchive')).toEqual([{ on: true }]);
    const days = (await screen.findByRole('textbox', { name: 'Days of inactivity before auto-archive' })) as HTMLInputElement;
    expect(days.value).toBe('7');

    fireEvent.change(days, { target: { value: '14' } });
    fireEvent.submit(days);
    await waitFor(() => expect(calls(main, 'settings.setAutoArchive')).toEqual([{ on: true }, { days: 14 }]));
  });
});

const leftover: LeftoverWorktree = { projectId: 1, path: '/home/dev/loom/worktrees/billing-api/old-experiment', branch: 'loom/old-experiment' };

describe('Settings: Git', () => {
  it('holds the worktree, branch and leftover worktree cards', () => {
    openSettings(new FakeMain(), 'Git');

    expect(cardTitles()).toEqual(['Worktrees', 'Branches', 'Leftover worktrees']);
    expect(screen.getByRole('textbox', { name: 'Worktree root' })).toBeTruthy();
    expect(screen.getByText('No leftover worktrees.')).toBeTruthy();
  });

  it('keeps merged branches unless ticked', () => {
    const main = openSettings(new FakeMain(), 'Git');
    const box = screen.getByRole('checkbox', { name: 'Delete branch when merged' }) as HTMLInputElement;
    expect(box.checked).toBe(false);

    fireEvent.click(box);
    expect(calls(main, 'settings.setDeleteMergedBranches')).toEqual([{ on: true }]);
  });

  it('removes a leftover worktree when told to', async () => {
    const main = new FakeMain({ projects: [project] });
    main.publish('leftoverWorktrees', [leftover]);
    openSettings(main, 'Git');
    const row = within(screen.getByRole('listitem', { name: leftover.path }));
    expect(row.getByText('billing-api · loom/old-experiment')).toBeTruthy();

    fireEvent.click(row.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(calls(main, 'worktrees.removeLeftover')).toEqual([{ projectId: 1, path: leftover.path }]));
  });

  it('asks before discarding unsaved work', async () => {
    const unsavedWork = { uncommitted: true, unpushedCommits: 0, detached: false };
    const main = new FakeMain({ projects: [project] }, { 'worktrees.removeLeftover': ({ discard }) => (discard ? { removed: true } : { removed: false, unsavedWork }) });
    main.publish('leftoverWorktrees', [leftover]);
    openSettings(main, 'Git');
    const row = within(screen.getByRole('listitem', { name: leftover.path }));

    fireEvent.click(row.getByRole('button', { name: 'Remove' }));
    expect((await row.findByRole('alert')).textContent).toContain('It has uncommitted changes, lost if it is removed.');
    fireEvent.click(row.getByRole('button', { name: 'Discard and remove' }));

    await waitFor(() => expect(calls(main, 'worktrees.removeLeftover')).toEqual([{ projectId: 1, path: leftover.path }, { projectId: 1, path: leftover.path, discard: true }]));
  });

  it('says once that Loom found some, Review opening them in Settings', async () => {
    const main = renderApp(new FakeMain({ projects: [project] }));
    act(() => main.publish('leftoverWorktrees', [leftover, { ...leftover, path: `${leftover.path}-2` }]));

    const toast = within(screen.getByRole('group', { name: 'What was done' }));
    expect(toast.getByText('Loom found 2 leftover worktrees that no Session works in.')).toBeTruthy();
    fireEvent.click(toast.getByRole('button', { name: 'Review' }));

    expect(cardTitles()).toEqual(['Worktrees', 'Branches', 'Leftover worktrees']);
    expect(screen.queryByRole('group', { name: 'What was done' })).toBeNull();
  });
});

describe('what Loom cleaned up on its own', () => {
  const waiting: Session = { ...archived, id: 8, title: 'Bump deps', status: 'archived' };
  const toast = () => within(screen.getByRole('group', { name: 'What was done' }));

  it('says which Session it archived, Open showing it', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [archived], settings: DEFAULT_SETTINGS }));
    act(() => main.publish('cleanupNotice', { kind: 'auto-archived', sessionIds: [7], days: 7 }));

    expect(toast().getByText('Loom archived “Fix login”, left Waiting for 7 days.')).toBeTruthy();
    fireEvent.click(toast().getByRole('button', { name: 'Open' }));

    expect(within(screen.getByRole('region', { name: 'Session header' })).getByText('Fix login')).toBeTruthy();
  });

  it('counts the Sessions when it archived several', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [archived, waiting], settings: DEFAULT_SETTINGS }));
    act(() => main.publish('cleanupNotice', { kind: 'auto-archived', sessionIds: [7, 8], days: 1 }));

    expect(toast().getByText('Loom archived 2 Sessions, left Waiting for a day.')).toBeTruthy();
    expect(toast().queryByRole('button', { name: 'Open' })).toBeNull();
  });

  it('says it deleted a merged branch', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [archived], settings: DEFAULT_SETTINGS }));
    act(() => main.publish('cleanupNotice', { kind: 'branch-deleted', sessionId: 7, branch: 'loom/fix-login' }));

    expect(toast().getByText('Loom deleted the merged branch loom/fix-login.')).toBeTruthy();
  });
});
