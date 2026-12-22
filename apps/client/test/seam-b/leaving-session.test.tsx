import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import type { Project, Session } from '../../src/shared/api';
import { FakeMain } from './fake-main';
import { startNewSession } from './new-session';

afterEach(cleanup);

const project = (id: number, name: string): Project => ({
  id,
  name,
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: `/home/dev/${name}` },
  forge: { state: 'unknown', checking: false },
});

const session = (id: number, title: string, change: Partial<Session> = {}): Session => ({
  id,
  projectId: 1,
  title,
  workingCopy: { kind: 'checkout', path: '/home/dev/loom' },
  agent: 'OpenCode',
  status: 'waiting',
  waitingReason: 'finished',
  unread: false,
  createdAt: 1,
  updatedAt: 1_000 - id,
  ...change,
});

const three = [session(1, 'First'), session(2, 'Middle'), session(3, 'Last')];

function renderApp(sessions: Session[], { groupByProject = false, handlers = {} }: { groupByProject?: boolean; handlers?: ConstructorParameters<typeof FakeMain>[1] } = {}): FakeMain {
  const change = (id: number, to: Partial<Session>) => main.publish('sessions', main.value('sessions').map((s) => (s.id === id ? { ...s, ...to } : s)));
  const main: FakeMain = new FakeMain(
    { projects: [project(1, 'loom'), project(2, 'billing-api')], sessions, settings: { ...DEFAULT_SETTINGS, groupByProject } },
    {
      'sessions.archive': ({ id }) => {
        const below = main.value('sessions').filter((s) => s.parentId === id);
        for (const s of below) change(s.id, { status: 'archived', waitingReason: undefined });
        change(id, { status: 'archived', waitingReason: undefined });
        return { archived: true };
      },
      'sessions.unarchive': ({ id }) => {
        change(id, { status: 'waiting', waitingReason: 'finished' });
        return { reopened: true };
      },
      'sessions.snooze': ({ id, until }) => change(id, { snoozedUntil: until ?? undefined }),
      'sessions.delete': ({ id }) => {
        main.publish('sessions', main.value('sessions').filter((s) => s.id !== id));
        return { deleted: true };
      },
      ...handlers,
    },
  );
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  return main;
}

const inbox = () => within(screen.getByRole('complementary', { name: 'Inbox' }));
const row = (title: string) => within(inbox().getByRole('listitem', { name: title }));
const open = (title: string) => fireEvent.click(inbox().getByRole('button', { name: title }));
const current = () => inbox().queryAllByRole('button', { current: true }).map((b) => b.getAttribute('aria-label'))[0];
const pressE = (init = {}) => fireEvent.keyDown(document.body, { key: 'e', ...init });
const toast = () => screen.findByRole('group', { name: 'What was done' });

describe('archiving the Session shown', () => {
  it.each([
    ['First', 'Middle'],
    ['Middle', 'Last'],
    ['Last', 'Middle'],
  ])('goes from %s to %s, the one that took its place, else the one before', async (title, next) => {
    renderApp(three);
    open(title);
    pressE();
    await toast();
    expect(current()).toBe(next);
  });

  it('leaves the empty view when it was the only one', async () => {
    renderApp([session(1, 'Only')]);
    open('Only');
    pressE();
    expect(await screen.findByText('No Session selected.')).toBeTruthy();
    expect(current()).toBeUndefined();
  });

  it('goes on from there with j, and selects the Session again with Undo', async () => {
    renderApp(three);
    open('First');
    pressE();
    await toast();
    fireEvent.keyDown(document.body, { key: 'j' });
    expect(current()).toBe('Last');

    fireEvent.click(within(await toast()).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(current()).toBe('First'));
  });

  it('changes no selection when another Session is archived, nor when that is undone', async () => {
    renderApp(three);
    open('First');
    fireEvent.click(row('Middle').getByRole('button', { name: 'Archive' }));
    const undo = within(await toast()).getByRole('button', { name: 'Undo' });
    expect(current()).toBe('First');

    await act(async () => fireEvent.click(undo));
    expect(inbox().getByRole('listitem', { name: 'Middle' })).toBeTruthy();
    expect(current()).toBe('First');
  });

  it('stays where the user went while it was being archived', async () => {
    let done = () => {};
    const main = renderApp(three, { handlers: { 'sessions.archive': () => new Promise((resolve) => (done = () => resolve({ archived: true }))) } });
    open('First');
    pressE();
    await waitFor(() => expect(main.calls('sessions.archive')).toHaveLength(1));
    open('Last');
    await act(async () => done());
    await toast();
    expect(current()).toBe('Last');
  });

  it('follows the order shown: blocked Sessions first, Project by Project', async () => {
    renderApp([session(1, 'Loom done'), session(2, 'Loom asks', { waitingReason: 'error' }), session(3, 'Billing done', { projectId: 2 }), session(4, 'Billing asks', { projectId: 2, waitingReason: 'error' })], { groupByProject: true });
    open('Billing done');
    pressE();
    await toast();
    expect(current()).toBe('Loom asks');
  });

  it('skips the Nested sessions archived with it', async () => {
    renderApp([session(1, 'Plan', { updatedAt: 900 }), session(2, 'Nested', { parentId: 1, treeId: 1, updatedAt: 800 }), session(3, 'After', { updatedAt: 700 })]);
    open('Plan');
    pressE();
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Archive' }));
    await toast();
    expect(current()).toBe('After');
  });

  it('goes on from a Nested session shown when its Parent session is archived or deleted with it, and Undo leaves the selection', async () => {
    const tree = [session(1, 'Plan', { updatedAt: 900 }), session(2, 'Nested', { parentId: 1, treeId: 1, updatedAt: 800 }), session(3, 'After', { updatedAt: 700 })];
    renderApp(tree);
    open('Nested');
    fireEvent.contextMenu(inbox().getByRole('button', { name: 'Plan' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Archive' }));
    const undo = within(await toast()).getByRole('button', { name: 'Undo' });
    expect(current()).toBe('After');
    await act(async () => fireEvent.click(undo));
    expect(current()).toBe('After');
  });

  it.each([
    ['Archive', 'Archive', 'sessions.archive', 'archived'],
    ['Delete…', 'Delete', 'sessions.delete', undefined],
  ] as const)('goes on from a Nested session shown that %s took before failing on its Parent session, but not from the Parent session', async (item, confirm, command, status) => {
    const plan = session(1, 'Plan', { updatedAt: 900 });
    const nested = session(2, 'Nested', { parentId: 1, treeId: 1, updatedAt: 800 });
    const after = session(3, 'After', { updatedAt: 700 });
    const main: FakeMain = renderApp([plan, nested, after], {
      handlers: {
        [command]: () => {
          main.publish('sessions', [plan, ...(status ? [{ ...nested, status, waitingReason: undefined }] : []), after]);
          throw new Error('The worktree is still there.');
        },
      },
    });
    const fail = async () => {
      fireEvent.contextMenu(inbox().getByRole('button', { name: 'Plan' }));
      fireEvent.click(screen.getByRole('menuitem', { name: item }));
      const dialog = within(await screen.findByRole('alertdialog'));
      await act(async () => fireEvent.click(dialog.getByRole('button', { name: confirm })));
    };
    open('Nested');
    await fail();
    await waitFor(() => expect(current()).toBe('After'));

    act(() => main.publish('sessions', [plan, nested, after]));
    open('Plan');
    await fail();
    expect(current()).toBe('Plan');
  });

  it.each([
    ['Archive', 'Archive', 'sessions.archive'],
    ['Delete…', 'Delete', 'sessions.delete'],
  ] as const)('stays on a Working Session that %s stopped but could not close, with the error shown', async (item, confirm, command) => {
    const working = { status: 'working', waitingReason: undefined } as const;
    const busy = session(1, 'Busy', working);
    const other = session(2, 'Also busy', working);
    const main: FakeMain = renderApp([busy, other], {
      handlers: {
        'sessions.worktreeServers': () => [{ pid: 7, name: 'vite', ports: [5173] }] as never,
        [command]: () => {
          main.publish('sessions', [{ ...busy, status: 'waiting', waitingReason: 'error', error: 'Stopped.' }, other]);
          throw new Error('The worktree is still there.');
        },
      },
    });
    fireEvent.click(inbox().getByRole('button', { name: 'Working' }));
    open('Busy');
    fireEvent.click(within(screen.getByRole('main', { name: 'Session' })).getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: item }));
    const dialog = within(await screen.findByRole('alertdialog'));
    await act(async () => {});
    await act(async () => fireEvent.click(dialog.getByRole('button', { name: confirm })));
    expect(current()).toBe('Busy');
    expect(screen.getByRole('alertdialog').textContent).toContain('The worktree is still there.');
  });

  it('goes on once the rest of a Session tree, held back partway, is deleted too', async () => {
    const plan = session(1, 'Plan', { updatedAt: 900 });
    const nested = session(2, 'Nested', { parentId: 1, treeId: 1, updatedAt: 800 });
    const after = session(3, 'After', { updatedAt: 700 });
    const main: FakeMain = renderApp([plan, nested, after], {
      handlers: {
        'sessions.delete': () => {
          main.publish('sessions', [plan, after]);
          return { deleted: false, unsavedWork: { uncommitted: true, unpushedCommits: 0, detached: false } };
        },
      },
    });
    open('Nested');
    fireEvent.contextMenu(inbox().getByRole('button', { name: 'Plan' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete…' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    await act(async () => fireEvent.click(dialog.getByRole('button', { name: 'Delete' })));
    expect(current()).toBe('After');
  });

  it('keeps the New Session form open when the Session behind it is archived and that is undone', async () => {
    renderApp(three);
    open('First');
    startNewSession();
    const form = () => screen.queryByRole('main', { name: 'New Session' });
    expect(form()).toBeTruthy();
    fireEvent.click(row('First').getByRole('button', { name: 'Archive' }));
    const undo = within(await toast()).getByRole('button', { name: 'Undo' });
    await act(async () => fireEvent.click(undo));
    expect(inbox().getByRole('listitem', { name: 'First' })).toBeTruthy();
    expect(form()).toBeTruthy();
  });

  it('goes to the next Session of its Session tree', async () => {
    renderApp([session(1, 'Plan', { updatedAt: 700 }), session(2, 'Nested', { parentId: 1, treeId: 1, updatedAt: 900 }), session(3, 'Newer', { updatedAt: 800 })]);
    open('Nested');
    pressE();
    await toast();
    expect(current()).toBe('Plan');
  });

  it('archives one Session however long e is held', async () => {
    const main = renderApp(three);
    open('First');
    pressE();
    await toast();
    pressE({ repeat: true });
    await act(async () => {});
    expect(main.calls('sessions.archive')).toHaveLength(1);
    expect(current()).toBe('Middle');
  });
});

describe('snoozing or deleting the Session shown', () => {
  const snooze = async (title: string) => {
    fireEvent.click(row(title).getByRole('button', { name: 'Snooze' }));
    await act(async () => fireEvent.click(screen.getByRole('menuitem', { name: '1 hour' })));
  };
  const remove = async (title: string) => {
    fireEvent.contextMenu(row(title).getByRole('button', { name: title }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete…' }));
    await act(async () => fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' })));
  };

  it.each([
    ['snoozing', snooze],
    ['deleting', remove],
  ])('goes to the one that took its place, and stays put when %s another', async (_, leave) => {
    renderApp(three);
    open('Middle');
    await leave('First');
    expect(current()).toBe('Middle');
    await leave('Middle');
    await waitFor(() => expect(current()).toBe('Last'));
  });

  it('goes to the next Session of the section it was in', async () => {
    const archived = { status: 'archived', waitingReason: undefined } as const;
    renderApp([session(1, 'In the Inbox'), session(2, 'Archived one', archived), session(3, 'Archived two', archived)]);
    fireEvent.click(inbox().getByRole('button', { name: 'Archived' }));
    open('Archived one');
    await remove('Archived one');
    await waitFor(() => expect(current()).toBe('Archived two'));
  });
});
