import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { ArchiveProgress, Project, Session } from '../../src/shared/api';
import { withDetails } from '../../src/shared/errors';
import { FakeMain } from './fake-main';
import { openFromSidebar } from './sidebar';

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

const done: Session = {
  id: 8,
  projectId: 1,
  title: 'Fix the login bug',
  workingCopy: { kind: 'worktree', path: '/home/dev/loom/worktrees/billing-api/login' },
  branch: 'loom/login',
  agent: 'OpenCode',
  status: 'waiting',
  waitingReason: 'finished',
  unread: false,
  createdAt: 1,
  updatedAt: 1_000,
};
const other: Session = { ...done, id: 9, title: 'Rate-limit webhooks', branch: 'loom/webhooks', updatedAt: 2_000 };

const STEPS: ArchiveProgress['steps'] = ['unsaved-work', 'stop-agent', 'remove-worktree', 'delete-branch'];
const archiving = (change: Partial<ArchiveProgress> = {}): Session => ({
  ...done,
  archiving: { steps: STEPS, done: 2, before: { status: 'waiting', waitingReason: 'finished', updatedAt: done.updatedAt }, startedAt: 5_000, ...change },
});

const inbox = () => within(screen.getByRole('complementary', { name: 'Inbox' }));
const inboxCards = () => within(inbox().getByRole('list', { name: 'Inbox' })).getAllByRole('listitem');
const card = () => inbox().getByRole('listitem', { name: done.title });
const header = () => within(screen.getByRole('region', { name: 'Session header' }));

describe('a Session being archived', () => {
  it("shows the step running and its count on its card's second line, with no spinner before it, in place of its branch", () => {
    renderApp(new FakeMain({ projects: [project], sessions: [archiving()] }));

    const line = card().querySelector('.l2')!;
    expect(line.textContent).toBe('Removing the worktree…3/4');
    expect(line.querySelector('svg')).toBeNull();
    expect(within(card()).queryByTitle('Branch')).toBeNull();
  });

  it('spins its status badge, fills a hairline in one part per step and lists every step in its tooltip', () => {
    renderApp(new FakeMain({ projects: [project], sessions: [archiving()] }));

    expect(within(within(card()).getByTitle('billing-api')).getByRole('img', { name: 'Archiving' }).querySelector('.spin')).not.toBeNull();
    expect([...card().querySelectorAll('.archive-bar i')].map((part) => part.className)).toEqual(['done', 'done', 'now', '']);
    expect(card().getAttribute('title')).toBe('✓ Checking for unsaved work\n✓ Stopping the agent\n… Removing the worktree\n· Deleting the merged branch');
    expect(card().classList.contains('archive-running')).toBe(true);
  });

  it('has no hover actions meanwhile, its badge the one spinner, its time showing as usual', () => {
    renderApp(new FakeMain({ projects: [project], sessions: [archiving()] }));

    expect(card().querySelector('.hover-actions')).toBeNull();
    expect(within(card()).queryByRole('button', { name: 'Archiving' })).toBeNull();
    expect(card().querySelectorAll('.spin')).toHaveLength(1);
    expect(card().querySelector('time')).not.toBeNull();
  });

  it("shows the step running in the open Session's header, beside a disabled spinner, archiving from e or the palette alike", async () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [done] }, { 'sessions.archive': () => new Promise(() => {}) }));
    openFromSidebar(done.title);

    fireEvent.keyDown(document.body, { key: 'e' });
    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'sessions.archive')).toHaveLength(1));
    act(() => main.publish('sessions', [archiving({ done: 1 })]));

    expect(header().getByRole('status', { name: '' }).textContent).toBe('Stopping the agent…');
    expect((header().getByRole('button', { name: 'Archiving' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(document.body, { key: 'e' });
    expect((await screen.findByRole('group', { name: 'What went wrong' })).textContent).toContain('This Session is being archived.');
    expect(main.invoked.filter((i) => i.command === 'sessions.archive')).toHaveLength(1);
  });

  it('says it is being archived when e asks again, archiving nothing more', async () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [archiving()] }));
    openFromSidebar(done.title);

    fireEvent.keyDown(document.body, { key: 'e' });

    expect((await screen.findByRole('group', { name: 'What went wrong' })).textContent).toContain('This Session is being archived.');
    expect(main.invoked.filter((i) => i.command === 'sessions.archive')).toEqual([]);
  });

  it('collapses out of the Inbox once archived, keeping its place meanwhile, then goes to Archived', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [archiving(), other] }));
    expect(inboxCards().map((c) => c.getAttribute('aria-label'))).toEqual([other.title, done.title]);

    act(() => main.publish('sessions', [{ ...archiving({ done: STEPS.length }), status: 'archived', waitingReason: undefined, updatedAt: 9_000 }, other]));

    expect(inboxCards().map((c) => c.getAttribute('aria-label'))).toEqual([other.title, done.title]);
    expect(card().classList.contains('archive-done')).toBe(true);
    expect(inbox().getByRole('button', { name: 'Archived' }).textContent).toContain('0');

    act(() => main.publish('sessions', [{ ...done, status: 'archived', waitingReason: undefined, updatedAt: 9_000 }, other]));

    expect(inboxCards().map((c) => c.getAttribute('aria-label'))).toEqual([other.title]);
    expect(inbox().getByRole('button', { name: 'Archived' }).textContent).toContain('1');
  });

  it('keeps its pinned place at the top of the Inbox until archiving is over', () => {
    const pinned: Session = { ...archiving({ before: { status: 'waiting', waitingReason: 'finished', updatedAt: done.updatedAt, pinned: true } }), status: 'archived', waitingReason: undefined, updatedAt: 9_000 };
    renderApp(new FakeMain({ projects: [project], sessions: [pinned, other] }));

    expect(inboxCards().map((c) => c.getAttribute('aria-label'))).toEqual([done.title, other.title]);
  });

  it('stays in the section it was in, Working say, until archiving is over, out of the Inbox', () => {
    const busy: Session = { ...archiving({ steps: ['stop-agent'], done: 0, before: { status: 'working', updatedAt: done.updatedAt } }), status: 'archived', waitingReason: undefined, updatedAt: 9_000 };
    renderApp(new FakeMain({ projects: [project], sessions: [busy, other] }));

    expect(inboxCards().map((c) => c.getAttribute('aria-label'))).toEqual([other.title]);
    fireEvent.click(inbox().getByRole('button', { name: 'Working' }));
    expect(within(inbox().getByRole('list', { name: 'Working' })).getByRole('listitem', { name: done.title }).querySelector('.l2')!.textContent).toBe('Stopping the agent…1/1');
    expect(inbox().getByRole('button', { name: 'Archived' }).textContent).toContain('0');
  });
});

describe('archiving a Session with unsaved work', () => {
  const unsaved = { archived: false as const, unsavedWork: { uncommitted: true, unpushedCommits: 0, detached: false } };

  it('closes the warning once the user chose, the card going on from the step after the check', async () => {
    let finish = () => {};
    const main = renderApp(
      new FakeMain({ projects: [project], sessions: [done] }, { 'sessions.archive': ({ commitWork }) => (commitWork ? new Promise((resolve) => (finish = () => resolve({ archived: true }))) : unsaved) }),
    );
    fireEvent.click(within(card()).getByRole('button', { name: 'Archive' }));

    fireEvent.click(within(await screen.findByRole('alertdialog', { name: 'Archive with unsaved work?' })).getByRole('button', { name: 'Commit and archive' }));
    act(() => main.publish('sessions', [archiving({ steps: ['unsaved-work', 'stop-agent', 'commit-work', 'remove-worktree'], done: 1 })]));

    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(card().querySelector('.l2')!.textContent).toBe('Stopping the agent…2/4');
    act(() => finish());
    expect((await screen.findByRole('group', { name: 'What was done' })).textContent).toContain('Archived “Fix the login bug”');
  });

  it('archives once, however often e is pressed while the archive the warning started runs', async () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [done] }, { 'sessions.archive': ({ commitWork }) => (commitWork ? new Promise(() => {}) : unsaved) }));
    openFromSidebar(done.title);
    fireEvent.keyDown(document.body, { key: 'e' });
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Commit and archive' }));
    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'sessions.archive')).toHaveLength(2));

    fireEvent.keyDown(document.body, { key: 'e' });

    expect((await screen.findByRole('group', { name: 'What went wrong' })).textContent).toContain('This Session is being archived.');
    expect(main.invoked.filter((i) => i.command === 'sessions.archive').map((i) => i.params)).toEqual([{ id: done.id }, { id: done.id, commitWork: true }]);
  });

  it("doesn't bring the warning back when keeping the work fails once archiving began, its card saying what failed", async () => {
    const main: FakeMain = renderApp(
      new FakeMain({ projects: [project], sessions: [done] }, {
        'sessions.archive': ({ commitWork }) => {
          if (!commitWork) return unsaved;
          main.publish('sessions', [{ ...archiving({ steps: ['unsaved-work', 'stop-agent', 'commit-work', 'remove-worktree'], error: "Couldn't commit the work: index.lock exists" }), waitingReason: 'error' }]);
          return Promise.reject(new Error('Loom stopped the agent to archive this Session, but couldn\'t commit its work.'));
        },
      }),
    );
    fireEvent.click(within(card()).getByRole('button', { name: 'Archive' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Commit and archive' }));

    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'sessions.list')).toHaveLength(1));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(card().querySelector('.archive-line.failed')!.textContent).toBe("Couldn't commit the work: index.lock exists");
    expect(card().querySelector('.row-error')).toBeNull();
  });

  it('brings the warning back, saying what went wrong, when keeping the work fails before archiving began', async () => {
    renderApp(
      new FakeMain({ projects: [project], sessions: [done] }, { 'sessions.archive': ({ commitWork }) => (commitWork ? Promise.reject(new Error("Couldn't commit the work: no identity")) : unsaved) }),
    );
    fireEvent.click(within(card()).getByRole('button', { name: 'Archive' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Commit and archive' }));

    const warning = await screen.findByRole('alertdialog', { name: 'Archive with unsaved work?' });
    await waitFor(() => expect(within(warning).getByRole('alert').textContent).toBe("Couldn't commit the work: no identity"));
  });
});

describe('an archive that failed', () => {
  const failed = (): Session => ({
    ...archiving({ error: withDetails("Couldn't remove the worktree: cannot remove a locked working tree", "fatal: cannot remove a locked working tree;\nuse 'remove -f -f' to override") }),
    waitingReason: 'error',
  });

  it('says what failed in red on its card, with a red edge and Retry, which archives it again', async () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [failed()] }));

    const failure = card().querySelector<HTMLElement>('.archive-failure')!;
    expect(failure.querySelector('.archive-line.failed')!.textContent).toBe("Couldn't remove the worktree: cannot remove a locked working tree");
    expect(card().classList.contains('archive-failed')).toBe(true);
    const badge = within(within(card()).getByTitle('billing-api')).getByRole('img', { name: "Couldn't archive" });
    expect(badge.classList.contains('st-failed')).toBe(true);
    expect([...card().querySelectorAll('.archive-bar i')].map((part) => part.className)).toEqual(['done', 'done', 'failed', '']);

    fireEvent.click(within(failure).getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'sessions.archive').map((i) => i.params)).toEqual([{ id: done.id }]));
  });

  it("says it couldn't archive in the open Session's header too, the error in its tooltip, where Archive retries", async () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [failed()] }));
    openFromSidebar(done.title);

    const said = header().getByRole('alert');
    expect(said.textContent).toBe("Couldn't archive");
    expect(said.getAttribute('title')).toBe(failed().archiving!.error);
    fireEvent.click(header().getByRole('button', { name: 'Retry archiving' }));

    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'sessions.archive').map((i) => i.params)).toEqual([{ id: done.id }]));
  });

  it('shows the error once, not again under the card, when the retry fails too', async () => {
    const again = (): Session => ({ ...failed(), archiving: { ...failed().archiving!, startedAt: 6_000, error: "Couldn't remove the worktree: again" } });
    const main: FakeMain = renderApp(
      new FakeMain({ projects: [project], sessions: [failed()] }, {
        'sessions.archive': () => {
          main.publish('sessions', [again()]);
          return Promise.reject(new Error('The worktree is still there. again'));
        },
      }),
    );

    fireEvent.click(within(card()).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(card().querySelector('.archive-line.failed')!.textContent).toBe("Couldn't remove the worktree: again"));

    expect(card().querySelector('.row-error')).toBeNull();
  });

  it('starts one archive however many Retries are clicked, on the card or in the header', async () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [failed()] }, { 'sessions.archive': () => new Promise(() => {}) }));
    openFromSidebar(done.title);

    fireEvent.click(within(card()).getByRole('button', { name: 'Retry' }));
    fireEvent.click(header().getByRole('button', { name: 'Retry archiving' }));
    fireEvent.click(within(card()).getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'sessions.archive')).toHaveLength(1));
    expect((await within(card()).findByRole('alert')).textContent).toBe('This Session is being archived.');
    expect(main.invoked.filter((i) => i.command === 'sessions.archive')).toHaveLength(1);
  });

  it("still says why its other actions fail, apart from the archive's failure", async () => {
    renderApp(new FakeMain({ projects: [project], sessions: [failed()] }, { 'sessions.setUnread': () => Promise.reject(new Error('The database is locked.')) }));

    fireEvent.click(within(card()).getByRole('button', { name: 'Mark unread' }));

    expect((await within(card()).findByRole('alert')).textContent).toBe('The database is locked.');
    expect(card().querySelector('.archive-line.failed')!.textContent).toBe("Couldn't remove the worktree: cannot remove a locked working tree");
  });

  it('stays where it was, with its error and Retry, when it failed once marked archived', () => {
    const marked: Session = { ...failed(), status: 'archived', waitingReason: undefined, updatedAt: 9_000 };
    renderApp(new FakeMain({ projects: [project], sessions: [marked, other] }));

    expect(inboxCards().map((c) => c.getAttribute('aria-label'))).toEqual([other.title, done.title]);
    expect(card().querySelector('.archive-line.failed')!.textContent).toBe("Couldn't remove the worktree: cannot remove a locked working tree");
    expect(within(card()).getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(inbox().getByRole('button', { name: 'Archived' }).textContent).toContain('0');
  });

  it('says under the failure why archiving again could not begin', async () => {
    renderApp(new FakeMain({ projects: [project], sessions: [failed()] }, { 'sessions.archive': () => Promise.reject(new Error('This Session is being deleted.')) }));

    fireEvent.click(within(card()).getByRole('button', { name: 'Retry' }));

    expect((await within(card()).findByRole('alert')).textContent).toBe('This Session is being deleted.');
    expect(card().querySelector('.archive-line.failed')!.textContent).toBe("Couldn't remove the worktree: cannot remove a locked working tree");
  });
});
