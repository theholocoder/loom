import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import type { Project, Session } from '../../src/shared/api';
import { FakeMain } from './fake-main';

beforeEach(() => {
  window.innerWidth = 800;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.innerWidth = 1440;
});

const project = (id: number, name: string): Project => ({
  id,
  name,
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: `/home/dev/${name}` },
  forge: { state: 'available', checking: false, kind: 'github', repository: `acme/${name}` },
});

const session = (id: number, title: string, change: Partial<Session> = {}): Session => ({
  id,
  projectId: 1,
  title,
  workingCopy: { kind: 'worktree', path: `/home/dev/loom/worktrees/loom/${id}` },
  agent: 'OpenCode',
  status: 'waiting',
  waitingReason: 'finished',
  unread: false,
  createdAt: 1,
  updatedAt: 1_000 - id,
  ...change,
});

const working = { status: 'working', waitingReason: undefined } as const;
const three = [session(1, 'First'), session(2, 'Middle', { projectId: 2 }), session(3, 'Last')];

function renderRail(sessions: Session[], { groupByProject = false, lastSession }: { groupByProject?: boolean; lastSession?: number } = {}) {
  const main: FakeMain = new FakeMain(
    { projects: [project(1, 'loom'), project(2, 'billing-api')], sessions, settings: { ...DEFAULT_SETTINGS, groupByProject, ...(lastSession && { lastSession }) } },
    { 'sessions.archive': ({ id }) => ({ archived: (change(id, { status: 'archived', waitingReason: undefined }), true) }) },
  );
  const change = (id: number, to: Partial<Session>) => main.publish('sessions', main.value('sessions').map((s) => (s.id === id ? { ...s, ...to } : s)));
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  return { main, change: (id: number, to: Partial<Session>) => act(async () => change(id, to)), publish: (next: Session[]) => act(async () => main.publish('sessions', next)) };
}

const sidebar = () => within(screen.getByRole('complementary', { name: 'Inbox' }));
const titlesIn = (list: string) => within(sidebar().getByRole('list', { name: list })).getAllByRole('button').map((button) => button.getAttribute('aria-label'));
const avatars = () => titlesIn('Inbox');
const avatar = (title: string) => sidebar().getByRole('button', { name: title });
const openApart = () => sidebar().queryByRole('list', { name: 'Open Session' });

function focusShows(visible: boolean) {
  const matches = Element.prototype.matches;
  // jsdom's :focus-visible is wrong while an event runs.
  const spy = vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
    return selector === ':focus-visible' ? visible && document.activeElement === this : matches.call(this, selector);
  });
  onTestFinished(() => spy.mockRestore());
}

describe("the Rail's Sessions", () => {
  it('are the Inbox’s, in its order, between Search and the page buttons', () => {
    renderRail([...three, session(4, 'Asks', { waitingReason: 'question' }), session(5, 'Pinned', { pinned: true }), session(6, 'Busy', working), session(7, 'Later', { snoozedUntil: Date.now() + 1e9 })]);
    expect(avatars()).toEqual(['Pinned', 'Asks', 'First', 'Middle', 'Last']);
    const names = sidebar().getAllByRole('button').map((button) => button.getAttribute('aria-label'));
    expect(names.slice(names.indexOf('Search Sessions and actions'), names.indexOf('Settings') + 1)).toEqual(['Search Sessions and actions', 'Pinned', 'Asks', 'First', 'Middle', 'Last', 'Settings']);
  });

  it('follow the Inbox’s Projects when it is grouped, a Session tree’s one by one', () => {
    renderRail([session(1, 'Parent', { treeId: 1 }), session(2, 'Billing', { projectId: 2 }), session(3, 'Alone'), session(4, 'Nested', { treeId: 1 })], { groupByProject: true });
    expect(avatars()).toEqual(['Billing', 'Parent', 'Nested', 'Alone']);
  });

  it('give their title, status and Project, and no browser tooltip', () => {
    renderRail([session(1, 'First', { unread: true }), session(2, 'Asks', { projectId: 2, waitingReason: 'question', asks: 'Which one?' })]);
    expect(avatar('First').getAttribute('aria-description')).toBe('Finished, loom');
    expect(avatar('Asks').getAttribute('aria-description')).toBe('Asked a question, billing-api');
    expect(avatar('First').querySelector('.unread-dot')).toBeTruthy();
    expect(avatar('Asks').querySelector('.unread-dot')).toBeNull();
    expect(avatar('First').closest('[title]')).toBeNull();
  });

  it('open on a click, the open one marked, and set apart when it is out of the Inbox', async () => {
    const { change } = renderRail(three);
    fireEvent.click(avatar('Middle'));
    expect(screen.getByRole('region', { name: 'Session header' }).textContent).toContain('Middle');
    expect(avatar('Middle').getAttribute('aria-current')).toBe('true');
    expect(avatar('First').getAttribute('aria-current')).toBeNull();
    expect(openApart()).toBeNull();

    await change(2, working);
    expect(avatars()).toEqual(['First', 'Last']);
    expect(titlesIn('Open Session')).toEqual(['Middle']);
    expect(avatar('Middle').getAttribute('aria-current')).toBe('true');
    fireEvent.click(avatar('Last'));
    expect(openApart()).toBeNull();
  });

  it('are none with an empty Inbox', () => {
    renderRail([session(1, 'Busy', working)]);
    expect(sidebar().queryByRole('list')).toBeNull();
    expect(sidebar().getByRole('button', { name: 'Settings' })).toBeTruthy();
  });
});

describe("an avatar's hover card", () => {
  const card = () => screen.queryByRole('tooltip');
  const wait = (ms: number) => act(async () => vi.advanceTimersByTime(ms));
  const hover = async (title: string) => {
    fireEvent.mouseLeave(avatar(title));
    fireEvent.mouseMove(avatar(title));
    await wait(1_000);
  };
  const press = (key: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key });
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  });

  it('shows what the sidebar row shows, with the Project and the branch', async () => {
    const mergeRequest = { number: 40, url: 'https://github.com/acme/billing-api/pull/40' };
    const { change } = renderRail([
      session(2, 'Show the invoices', {
        projectId: 2,
        waitingReason: 'question',
        asks: 'Which currency?',
        branch: 'loom/12-show-the-invoices',
        issue: { number: 12, url: 'https://github.com/acme/billing-api/issues/12' },
        mergeRequest,
        pinned: true,
        unread: true,
        fullAccess: true,
      }),
    ]);
    await hover('Show the invoices');
    expect(card()!.textContent).toContain('Show the invoices');
    for (const text of ['Asked', 'Which currency?', '#12', '#40', 'billing-api', 'loom/12-show-the-invoices']) expect(within(card()!).getByText(text)).toBeTruthy();
    for (const mark of ['Pinned', 'Unread', 'Full access']) expect(within(card()!).getByRole('img', { name: mark })).toBeTruthy();
    expect(card()!.querySelector('time')).toBeTruthy();
    expect(within(card()!).queryByRole('button')).toBeNull();

    await change(2, { worktreeMissing: true });
    expect(within(card()!).getByRole('status', { name: 'Worktree missing' })).toBeTruthy();
  });

  it('opens after a delay, then at once on the next avatar', async () => {
    renderRail(three);
    fireEvent.mouseMove(avatar('First'));
    expect(card()).toBeNull();
    await wait(1_000);
    expect(card()!.textContent).toContain('First');
    fireEvent.mouseLeave(avatar('First'));
    expect(card()).toBeNull();
    fireEvent.mouseMove(avatar('Middle'));
    expect(card()!.textContent).toContain('Middle');

    fireEvent.mouseLeave(avatar('Middle'));
    await wait(1_000);
    fireEvent.mouseMove(avatar('Last'));
    expect(card()).toBeNull();
    fireEvent.mouseLeave(avatar('Last'));
    await wait(1_000);
    expect(card()).toBeNull();
  });

  it('closes on Esc, on scroll, on a click and with its Session', async () => {
    const { publish } = renderRail(three);
    await hover('First');
    expect(fireEvent.keyDown(document.body, { key: 'Escape' })).toBe(false);
    expect(card()).toBeNull();
    expect(fireEvent.keyDown(document.body, { key: 'Escape' })).toBe(true);

    await hover('First');
    const list = sidebar().getByRole('list', { name: 'Inbox' });
    list.scrollTop = 40;
    fireEvent.scroll(list);
    expect(card()).toBeNull();

    fireEvent.mouseLeave(avatar('First'));
    fireEvent.mouseMove(avatar('First'));
    fireEvent.scroll(list);
    await wait(1_000);
    expect(card()!.textContent).toContain('First');
    fireEvent.click(avatar('First'));
    expect(card()).toBeNull();
    fireEvent.mouseMove(avatar('Last'));
    fireEvent.click(avatar('Last'));
    await wait(1_000);
    expect(card()).toBeNull();

    await hover('Middle');
    await publish([three[0]!, three[2]!]);
    expect(card()).toBeNull();
    await publish(three);
    expect(card()).toBeNull();
  });

  it('leaves the place to the context menu, which is the one of the sidebar row', async () => {
    const { main } = renderRail(three);
    await hover('First');
    fireEvent.contextMenu(avatar('First'));
    expect(card()).toBeNull();
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(expect.arrayContaining(['Pin', 'Snooze…', 'Rename…', 'Delete…']));
    await hover('Last');
    expect(card()).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pin' }));
    expect(main.calls('sessions.pin')).toEqual([{ id: 1, pinned: true }]);
  });

  it('shows on the keyboard focus, one Tab stop moved by Up and Down', async () => {
    focusShows(true);
    renderRail(three);
    await act(async () => {});
    const stops = () => ['First', 'Middle', 'Last'].filter((title) => avatar(title).tabIndex === 0);
    expect(stops()).toEqual(['First']);
    act(() => avatar('First').focus());
    expect(card()!.textContent).toContain('First');
    press('ArrowDown');
    expect(document.activeElement).toBe(avatar('Middle'));
    expect(card()!.textContent).toContain('Middle');
    expect(stops()).toEqual(['Middle']);
    press('ArrowUp');
    press('ArrowUp');
    expect(document.activeElement).toBe(avatar('First'));
    act(() => avatar('First').blur());
    expect(card()).toBeNull();
  });

  it('stays closed when the list moves an avatar under a resting pointer', async () => {
    renderRail(three);
    fireEvent.mouseEnter(avatar('First'));
    await wait(1_000);
    expect(card()).toBeNull();
  });

  it('stays closed when the pointer leaves as it opens', async () => {
    renderRail(three);
    fireEvent.mouseMove(avatar('First'));
    act(() => {
      vi.advanceTimersByTime(1_000);
      fireEvent.mouseLeave(avatar('First'));
    });
    expect(card()).toBeNull();
  });

  it('stays closed on the focus a click gives', () => {
    focusShows(false);
    renderRail(three);
    act(() => avatar('First').focus());
    expect(card()).toBeNull();
  });
});

describe('the shortcuts on an avatar', () => {
  const focus = (title: string) => act(() => avatar(title).focus());

  it('archive its Session, the focus going to the next one', async () => {
    const { main } = renderRail(three);
    focus('First');
    fireEvent.keyDown(document.activeElement!, { key: 'e' });
    await waitFor(() => expect(avatars()).toEqual(['Middle', 'Last']));
    expect(main.calls('sessions.archive')).toEqual([{ id: 1 }]);
    expect(document.activeElement).toBe(avatar('Middle'));
  });

  it('keep the focus on its Session when the sidebar unfolds', () => {
    renderRail(three);
    focus('Middle');
    fireEvent.keyDown(document.activeElement!, { key: 'B', ctrlKey: true, shiftKey: true });
    expect(sidebar().getByRole('button', { name: 'Collapse the Inbox' })).toBeTruthy();
    expect(document.activeElement).toBe(avatar('Middle'));
  });

  it('ask in a dialog in sight before archiving Nested sessions', async () => {
    renderRail([session(1, 'Parent', { treeId: 1 }), session(2, 'Nested', { treeId: 1, parentId: 1 })]);
    focus('Parent');
    fireEvent.keyDown(document.activeElement!, { key: 'e' });
    expect(await screen.findByRole('alertdialog')).toBeTruthy();
  });
});
