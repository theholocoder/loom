import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import { type Project, type Session } from '../../src/shared/api';
import { DEFAULT_SETTINGS, type SettingsChange } from '../../src/shared/settings';
import { type PanelAreaState, type SessionPanels } from '../../src/shared/panels';
import type { InboxSettings } from '../../src/shared/window';
import { FakeMain, SHOWN_PANELS } from './fake-main';
import { recordScrollsIntoView } from './scrolling';

function resizeWindow(width: number) {
  act(() => {
    window.innerWidth = width;
    window.dispatchEvent(new Event('resize'));
  });
}

afterEach(() => {
  cleanup();
  window.innerWidth = 1440;
});

const project: Project = {
  id: 1,
  name: 'billing-api',
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/billing-api' },
  forge: { state: 'available', checking: false, kind: 'github', repository: 'acme/billing-api' },
};
const session: Session = {
  id: 7,
  projectId: 1,
  title: 'Fix login',
  workingCopy: { kind: 'worktree', path: '/home/dev/loom/worktrees/billing-api/fix-login' },
  branch: 'loom/fix-login',
  agent: 'OpenCode',
  status: 'waiting',
  waitingReason: 'finished',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};
const other: Session = { ...session, id: 8, title: 'Fix billing', workingCopy: { kind: 'worktree', path: '/home/dev/loom/worktrees/billing-api/fix-billing' } };

function renderApp({ side, inbox }: { side?: Partial<PanelAreaState>; inbox?: InboxSettings } = {}) {
  const main = new FakeMain({ projects: [project], sessions: [session, other], settings: { ...DEFAULT_SETTINGS, ...(inbox && { inbox }) } });
  if (side) main.publish('panels', { ...SHOWN_PANELS, side: { ...SHOWN_PANELS.side, ...side } }, { sessionId: session.id });
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  return main;
}

const inbox = () => screen.getByRole('complementary', { name: 'Inbox' });
const openSession = (title = session.title) => fireEvent.click(within(inbox()).getByRole('button', { name: title }));
const header = () => screen.getByRole('region', { name: 'Session header' });
const sideArea = () => screen.queryByRole('complementary', { name: 'Side area' });
const scrim = () => document.querySelector<HTMLElement>('.drawer-scrim');
const press = (key: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(document.activeElement ?? document.body, { key, ...init });
const kept = (main: FakeMain) =>
  main.invoked.filter((c) => c.command === 'sessions.setPanels' && (c.params as { id: number }).id === session.id).map((c) => (c.params as { panels: SessionPanels }).panels.side);
const inboxCalls = (main: FakeMain) => main.calls('settings.set').map((change) => (change as SettingsChange).inbox);
const inboxWidth = () => (document.querySelector('.app') as HTMLElement).style.getPropertyValue('--inbox-width');

const KEPT_OPEN: InboxSettings = { width: null, open: true };

describe('without room for the Inbox the user keeps open, the conversation and a Panel, the Side area', () => {
  it('is a drawer over the conversation, closed when a Session opens, opened by the header icon and closed by the scrim', () => {
    window.innerWidth = 900;
    const main = renderApp({ inbox: KEPT_OPEN });
    openSession();
    expect(sideArea()).toBeNull();
    const toggle = within(header()).getByRole('button', { name: 'Show the Side area' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(toggle);
    expect(sideArea()!.classList.contains('drawer')).toBe(true);
    expect(within(header()).getByRole('button', { name: 'Hide the Side area' }).getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(within(sideArea()!).getByRole('tab', { name: 'Changes' }));

    fireEvent.pointerDown(scrim()!);
    expect(sideArea()).toBeNull();
    expect(scrim()).toBeNull();
    expect(kept(main)).toEqual([]);

    fireEvent.click(within(header()).getByRole('button', { name: 'Show the Side area' }));
    fireEvent.pointerDown(within(sideArea()!).getByRole('tab', { name: 'Changes' }));
    expect(sideArea()).toBeTruthy();
    fireEvent.pointerDown(within(inbox()).getByRole('button', { name: 'Search Sessions and actions' }));
    expect(sideArea()).toBeNull();
  });

  it('closes when its last Panel is closed, and opens again on the next one shown', () => {
    window.innerWidth = 900;
    renderApp({ inbox: KEPT_OPEN });
    openSession();
    fireEvent.click(within(header()).getByRole('button', { name: 'Show the Side area' }));
    fireEvent.click(within(sideArea()!).getByRole('button', { name: 'Close Changes' }));
    expect(sideArea()).toBeNull();
    (document.activeElement as HTMLElement | null)?.blur();
    press('d');
    expect(within(sideArea()!).getByRole('tab', { name: 'Changes' }).getAttribute('aria-selected')).toBe('true');
  });

  it('closes on Esc, the focus going back where it was', () => {
    window.innerWidth = 900;
    renderApp({ inbox: KEPT_OPEN });
    openSession();
    const toggle = within(header()).getByRole('button', { name: 'Show the Side area' });
    toggle.focus();
    fireEvent.click(toggle);
    expect(sideArea()).toBeTruthy();
    press('Escape');
    expect(sideArea()).toBeNull();
    expect(document.activeElement).toBe(within(header()).getByRole('button', { name: 'Show the Side area' }));
  });

  it("leaves Esc to a menu open in it", () => {
    window.innerWidth = 900;
    renderApp({ inbox: KEPT_OPEN });
    openSession();
    fireEvent.click(within(header()).getByRole('button', { name: 'Show the Side area' }));
    fireEvent.click(within(sideArea()!).getByRole('button', { name: 'Add a Panel to the Side area' }));
    fireEvent.keyDown(screen.getByRole('menu', { name: 'Add a Panel to the Side area' }), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(sideArea()).toBeTruthy();
  });

  it('opens when a Panel is shown in it, and Ctrl+B and d open and close it', () => {
    window.innerWidth = 900;
    const main = renderApp({ inbox: KEPT_OPEN, side: { open: false } });
    openSession();
    (document.activeElement as HTMLElement | null)?.blur();
    press('d');
    expect(sideArea()!.classList.contains('drawer')).toBe(true);
    expect(within(sideArea()!).getByRole('tab', { name: 'Changes' }).getAttribute('aria-selected')).toBe('true');
    press('d');
    expect(sideArea()).toBeNull();

    (document.activeElement as HTMLElement | null)?.blur();
    press('d');
    expect(within(sideArea()!).getByRole('tab', { name: 'Changes' }).getAttribute('aria-selected')).toBe('true');
    press('b', { ctrlKey: true });
    expect(sideArea()).toBeNull();
    press('b', { ctrlKey: true });
    expect(sideArea()).toBeTruthy();
    expect(kept(main).at(0)).toEqual({ panels: ['changes'], shown: 'changes', open: true });
  });

  it('is closed by opening another Session, and when the window no longer has the room', () => {
    window.innerWidth = 900;
    renderApp({ inbox: KEPT_OPEN, side: { panels: ['changes'], shown: 'changes', open: true } });
    openSession();
    fireEvent.click(within(header()).getByRole('button', { name: 'Show the Side area' }));
    expect(sideArea()).toBeTruthy();
    openSession('Fix billing');
    expect(sideArea()).toBeNull();

    openSession();
    expect(sideArea()).toBeNull();
    fireEvent.click(within(header()).getByRole('button', { name: 'Show the Side area' }));
    resizeWindow(1200);
    expect(sideArea()!.classList.contains('drawer')).toBe(false);
    resizeWindow(900);
    expect(sideArea()).toBeNull();
  });

  it('covers at most 94% of the conversation', () => {
    window.innerWidth = 900;
    renderApp({ inbox: KEPT_OPEN, side: { panels: ['changes'], shown: 'changes', open: true } });
    openSession();
    fireEvent.click(within(header()).getByRole('button', { name: 'Show the Side area' }));
    // Changes prefers 640px; the conversation is 900 - 280 = 620px wide.
    expect(sideArea()!.style.width).toBe('582px');
  });
});

describe('in a narrow window', () => {
  const rail = () => inbox().classList.contains('rail');
  const toggleSide = () => fireEvent.click(within(header()).getByRole('button', { name: /^(Show|Hide) the Side area$/ }));
  const toggleInbox = () => press('B', { ctrlKey: true, shiftKey: true });

  it.each([
    [1100, '360px'],
    [1099, '280px'],
    [860, '280px'],
    [859, '48px'],
    [720, '48px'],
  ])('at %ipx, the Inbox takes %s until the user chooses', (width, taken) => {
    window.innerWidth = width;
    const main = renderApp();
    expect(inboxWidth()).toBe(taken);
    expect(rail()).toBe(taken === '48px');
    resizeWindow(1440);
    expect(inboxWidth()).toBe('360px');
    expect(inboxCalls(main)).toEqual([]);
  });

  it('the Inbox folds while a Panel is open in the Side area, beside the conversation, and comes back when it closes', () => {
    window.innerWidth = 1000;
    const main = renderApp({ side: { open: false } });
    openSession();
    expect(rail()).toBe(false);
    toggleSide();
    expect(rail()).toBe(true);
    expect(sideArea()!.classList.contains('drawer')).toBe(false);
    expect(scrim()).toBeNull();
    // 1000 - 48 - 360.
    expect(sideArea()!.style.width).toBe('592px');
    fireEvent.click(within(sideArea()!).getByRole('button', { name: 'Close Changes' }));
    expect(sideArea()).toBeNull();
    expect(rail()).toBe(false);
    expect(inboxCalls(main)).toEqual([]);
  });

  it('the Inbox folds in Review mode too, and stays open in a wider window', () => {
    window.innerWidth = 1000;
    renderApp({ side: { open: false } });
    openSession();
    (document.activeElement as HTMLElement | null)?.blur();
    press('D', { ctrlKey: true, shiftKey: true });
    expect(screen.getByRole('region', { name: 'Review mode' })).toBeTruthy();
    expect(rail()).toBe(true);
    resizeWindow(1100);
    expect(rail()).toBe(false);
    resizeWindow(1000);
    press('Escape');
    expect(rail()).toBe(false);
  });

  it('the Inbox is back once no Session is shown with its Panel', () => {
    window.innerWidth = 1000;
    renderApp({ side: { open: true } });
    openSession();
    expect(rail()).toBe(true);
    fireEvent.click(within(inbox()).getByRole('button', { name: 'New Session' }));
    expect(rail()).toBe(false);
  });

  it('the Inbox stays open from the New Session form to a Session without a Panel shown', async () => {
    window.innerWidth = 1000;
    const main = renderApp({ side: { open: true } });
    main.publish('panels', { ...SHOWN_PANELS, side: { ...SHOWN_PANELS.side, open: false } }, { sessionId: other.id });
    openSession();
    fireEvent.click(within(inbox()).getByRole('button', { name: 'New Session' }));
    const seen: boolean[] = [];
    const watching = new MutationObserver(() => seen.push(rail()));
    watching.observe(inbox(), { attributes: true, attributeFilter: ['class'] });
    openSession('Fix billing');
    await act(async () => {});
    watching.disconnect();
    expect(rail()).toBe(false);
    expect(seen).toEqual([]);
  });

  it('the Inbox comes back as it was left, the focus it had on its rail meanwhile', () => {
    window.innerWidth = 1000;
    renderApp({ side: { open: false } });
    openSession();
    const archived = () => within(inbox()).getByRole('button', { name: 'Archived' });
    const was = archived().getAttribute('aria-expanded');
    fireEvent.click(archived());
    archived().focus();
    toggleSide();
    expect(rail()).toBe(true);
    expect(document.activeElement).toBe(within(inbox()).getByRole('button', { name: 'Show the Inbox' }));
    toggleSide();
    expect(archived().getAttribute('aria-expanded')).not.toBe(was);
    expect(document.activeElement).toBe(archived());
  });

  it('the Inbox comes back where it was, or on the Session opened meanwhile', () => {
    window.innerWidth = 1440;
    renderApp({ side: { open: false } });
    openSession();
    const scrolled = recordScrollsIntoView();
    toggleInbox();
    scrolled.length = 0;
    toggleInbox();
    expect(scrolled).toEqual([]);
    toggleInbox();
    (document.activeElement as HTMLElement | null)?.blur();
    press('j');
    scrolled.length = 0;
    toggleInbox();
    expect(scrolled).toEqual([within(inbox()).getByRole('button', { name: other.title })]);
  });

  it('the Inbox comes back on the open Session when its card moved meanwhile', () => {
    const main = renderApp({ side: { open: false } });
    const last = within(inbox()).getAllByRole('button', { name: /^Fix (login|billing)$/ }).at(-1)!.getAttribute('aria-label')!;
    openSession(last);
    const scrolled = recordScrollsIntoView();
    toggleInbox();
    act(() => main.publish('sessions', [session, other].map((s) => (s.title === last ? { ...s, pinned: true } : s))));
    scrolled.length = 0;
    toggleInbox();
    expect(scrolled).toEqual([within(inbox()).getByRole('button', { name: last })]);
  });

  it('an Inbox kept open is not dragged over the room of the Panel beside the conversation', () => {
    window.innerWidth = 1000;
    renderApp({ side: { open: true }, inbox: KEPT_OPEN });
    openSession();
    const edge = within(inbox()).getByRole('separator', { name: 'Resize the Inbox' });
    fireEvent.mouseDown(edge, { clientX: 280 });
    fireEvent.mouseMove(window, { clientX: 400 });
    fireEvent.mouseUp(window, { clientX: 400 });
    // 1000 - 360 - 320.
    expect(inboxWidth()).toBe('320px');
    expect(sideArea()!.classList.contains('drawer')).toBe(false);
  });

  it('the Side area is a drawer only when the rail, the conversation and a Panel cannot fit', () => {
    renderApp({ side: { open: true } });
    openSession();
    resizeWindow(728);
    expect(sideArea()!.classList.contains('drawer')).toBe(false);
    expect(sideArea()!.style.width).toBe('320px');
    resizeWindow(727);
    expect(sideArea()).toBeNull();
    toggleSide();
    expect(sideArea()!.classList.contains('drawer')).toBe(true);
    resizeWindow(728);
    expect(sideArea()!.classList.contains('drawer')).toBe(false);
  });

  it('an Inbox unfolded by hand while folded by the window stays open through resizes and Panels', () => {
    window.innerWidth = 800;
    const main = renderApp({ side: { open: false } });
    fireEvent.click(within(inbox()).getByRole('button', { name: 'Show the Inbox' }));
    expect(inboxWidth()).toBe('280px');
    openSession();
    for (const width of [859, 860, 1000, 1200, 1000]) {
      resizeWindow(width);
      expect(rail()).toBe(false);
    }
    toggleSide();
    expect(rail()).toBe(false);
    toggleSide();
    expect(rail()).toBe(false);
    expect(inboxCalls(main)).toEqual([{ open: true }]);
  });

  it('an Inbox folded by hand stays folded at every size, until it is unfolded by hand', () => {
    window.innerWidth = 1000;
    const main = renderApp();
    toggleInbox();
    for (const width of [800, 1000, 1440]) {
      resizeWindow(width);
      expect(rail()).toBe(true);
    }
    toggleInbox();
    expect(rail()).toBe(false);
    resizeWindow(800);
    expect(rail()).toBe(true);
    expect(inboxCalls(main)).toEqual([{ open: false }, { open: null }]);
  });

  it('a width the user chose is the one the Inbox has when open', () => {
    window.innerWidth = 1000;
    renderApp({ inbox: { width: 420, open: null } });
    expect(inboxWidth()).toBe('420px');
    resizeWindow(800);
    expect(inboxWidth()).toBe('48px');
    resizeWindow(1440);
    expect(inboxWidth()).toBe('420px');
  });

  it('a click on the edge of the Inbox chooses no width', () => {
    window.innerWidth = 1000;
    const main = renderApp();
    const edge = within(inbox()).getByRole('separator', { name: 'Resize the Inbox' });
    fireEvent.mouseDown(edge, { clientX: 280 });
    fireEvent.mouseMove(window, { clientX: 280 });
    fireEvent.mouseUp(window, { clientX: 280 });
    expect(inboxCalls(main)).toEqual([]);
  });
});

describe('the Inbox', () => {
  it('collapses to a rail and comes back, by its buttons and Ctrl+Shift+B, kept in settings', () => {
    const main = renderApp();
    fireEvent.click(within(inbox()).getByRole('button', { name: 'Collapse the Inbox' }));
    expect(inbox().classList.contains('rail')).toBe(true);
    expect(within(inbox()).queryByRole('button', { name: 'Archived' })).toBeNull();
    expect(inboxWidth()).toBe('48px');
    expect(within(inbox()).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Show the Inbox', 'New Session', 'More ways to start', 'Search Sessions and actions', 'Fix login', 'Fix billing', 'Settings', 'Projects', 'My merge requests', 'My issues', 'Schedules', 'Send feedback', 'Dashboard']);
    expect(within(inbox()).getByRole('button', { name: 'Show the Inbox' }).getAttribute('aria-description')).toBe('2 in the Inbox');

    fireEvent.click(within(inbox()).getByRole('button', { name: 'Show the Inbox' }));
    expect(within(inbox()).getByRole('button', { name: 'Fix login' })).toBeTruthy();
    press('b', { ctrlKey: true, shiftKey: true, key: 'B' });
    expect(inbox().classList.contains('rail')).toBe(true);
    press('b', { ctrlKey: true, shiftKey: true, key: 'B' });
    expect(inbox().classList.contains('rail')).toBe(false);
    expect(inboxCalls(main)).toEqual([{ open: false }, { open: null }, { open: false }, { open: null }]);
  });

  it('opens collapsed when settings say so', () => {
    renderApp({ inbox: { width: 300, open: false } });
    expect(inbox().classList.contains('rail')).toBe(true);
  });

  it('is resized by its right edge, kept once let go, and back to its default on a double click', () => {
    const main = renderApp({ inbox: { width: 300, open: true } });
    expect(inboxWidth()).toBe('300px');
    const edge = within(inbox()).getByRole('separator', { name: 'Resize the Inbox' });
    fireEvent.mouseDown(edge, { clientX: 300 });
    fireEvent.mouseMove(window, { clientX: 340 });
    expect(inboxWidth()).toBe('340px');
    expect(inboxCalls(main)).toEqual([]);
    fireEvent.mouseUp(window, { clientX: 350 });
    expect(inboxCalls(main)).toEqual([{ width: 350 }]);

    fireEvent.mouseDown(edge, { clientX: 350 });
    fireEvent.mouseUp(window, { clientX: 0 });
    expect(inboxCalls(main).at(-1)).toEqual({ width: 240 });

    fireEvent.doubleClick(edge);
    expect(inboxWidth()).toBe('360px');
    expect(inboxCalls(main).at(-1)).toEqual({ width: null });

    fireEvent.keyDown(edge, { key: 'ArrowRight' });
    expect(inboxCalls(main).at(-1)).toEqual({ width: 384 });
  });

  it('gives way to the conversation, and in a wide window to the Side area, in a smaller window', () => {
    renderApp({ inbox: { width: 560, open: true } });
    expect(inboxWidth()).toBe('560px');
    // 1100px: the conversation's 360px and a Panel's least, 320px, come first.
    resizeWindow(1100);
    expect(inboxWidth()).toBe('420px');
    expect(within(inbox()).getByRole('separator', { name: 'Resize the Inbox' }).getAttribute('aria-valuemax')).toBe('420');
    // 1000px: a narrow window's Side area folds it or is a drawer, so the conversation's 360px only.
    resizeWindow(1000);
    expect(inboxWidth()).toBe('560px');
    resizeWindow(720);
    expect(inboxWidth()).toBe('360px');
  });

  it('leaves the Side area what the conversation does not need', () => {
    renderApp({ inbox: { width: 240, open: true }, side: { panels: ['changes'], shown: 'changes', open: true } });
    resizeWindow(1100);
    openSession();
    // 1100 - 240 - 360.
    expect(sideArea()!.style.width).toBe('500px');
    fireEvent.click(within(inbox()).getByRole('button', { name: 'Collapse the Inbox' }));
    expect(sideArea()!.style.width).toBe('640px');
  });
});
