import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import type { Project, Session } from '../../src/shared/api';
import { FakeMain } from './fake-main';
import { typeIn } from './prompt';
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

const working = { status: 'working', waitingReason: undefined } as const;
const archived = { status: 'archived', waitingReason: undefined } as const;
const three = [session(1, 'First'), session(2, 'Middle'), session(3, 'Last')];

function renderApp(sessions: Session[], { groupByProject = false, ...handlers }: { groupByProject?: boolean } & ConstructorParameters<typeof FakeMain>[1] = {}) {
  const main: FakeMain = new FakeMain(
    { projects: [project(1, 'loom'), project(2, 'billing-api')], sessions, settings: { ...DEFAULT_SETTINGS, groupByProject } },
    {
      'sessions.archive': ({ id }) => {
        change(id, archived);
        return { archived: true };
      },
      'sessions.snooze': ({ id, until }) => change(id, { snoozedUntil: until ?? undefined }),
      ...handlers,
    },
  );
  const publish = (next: Session[]) => act(async () => main.publish('sessions', next));
  const change = (id: number, to: Partial<Session>) => main.publish('sessions', main.value('sessions').map((s) => (s.id === id ? { ...s, ...to } : s)));
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  return { main, publish, change: (id: number, to: Partial<Session>) => act(async () => change(id, to)) };
}

const inbox = () => within(screen.getByRole('complementary', { name: 'Inbox' }));
const button = (name: string) => inbox().getByRole('button', { name });
const action = (title: string, name: string) => within(inbox().getByRole('listitem', { name: title })).getByRole('button', { name });
const focus = (element: HTMLElement) => act(() => element.focus());
const press = (key: string, init = {}) => fireEvent.keyDown(document.activeElement!, { key, ...init });
const focused = () => document.activeElement!.getAttribute('aria-label') ?? document.activeElement!.textContent;
const walk = (key: string, times: number) => Array.from({ length: times }, () => (press(key), focused()));
const tabStops = () =>
  [...screen.getByRole('complementary', { name: 'Inbox' }).querySelectorAll<HTMLElement>('[data-sidebar-list]')].map((list) =>
    [...list.querySelectorAll<HTMLElement>('button, a[href], summary, [tabindex]')].filter((el) => el.tabIndex >= 0).map((el) => el.getAttribute('aria-label') ?? el.textContent),
  );
const shownTitle = () => within(screen.getByRole('region', { name: 'Session header' })).getByRole('heading').textContent;

function blurAsChromiumDoes(turnedOff: HTMLButtonElement) {
  turnedOff.disabled = false;
  turnedOff.blur();
  turnedOff.disabled = true;
}

describe('the sidebar lists in the Tab order', () => {
  it('are one stop each, however many Sessions and actions they hold', async () => {
    renderApp([...three, session(4, 'Reviewed', { mergeRequest: { number: 4, url: 'https://example.com/4' }, mergeRequestState: 'open' }), session(5, 'Later', { snoozedUntil: Date.now() + 1e7 }), session(6, 'Busy', working), session(7, 'Done', archived)]);
    for (const section of ['Pending approval', 'Snoozed', 'Working', 'Archived']) fireEvent.click(button(section));
    await waitFor(() => expect(tabStops()).toEqual([['First'], ['Pending approval'], ['Snoozed'], ['Working'], ['Archived']]));
  });

  it('stop where the focus was left, then on the Session shown once another one is', async () => {
    renderApp(three);
    focus(button('First'));
    press('ArrowDown');
    act(() => (document.activeElement as HTMLElement).blur());
    expect(tabStops()[0]).toEqual(['Middle']);
    fireEvent.keyDown(document.body, { key: 'k' });
    expect(shownTitle()).toBe('Last');
    await waitFor(() => expect(tabStops()[0]).toEqual(['Last']));
  });

  it('stop on the first Session until one is focused or shown, also when it came last', async () => {
    const { publish } = renderApp([session(2, 'Middle')]);
    await publish(three);
    expect(tabStops()[0]).toEqual(['First']);
  });

  it('give the New Session draft a stop of its own, its Discard action a Right away', async () => {
    renderApp(three);
    startNewSession();
    typeIn(screen.getByRole('textbox', { name: 'Prompt' }), 'Fix it');
    await waitFor(() => expect(tabStops()).toEqual([['New Session draft'], ['First'], ['Archived']]));
    focus(button('New Session draft'));
    press('ArrowRight');
    expect(focused()).toBe('Discard the draft');
    fireEvent.click(document.activeElement!);
    await waitFor(() => expect(focused()).toBe('First'));
  });
});

describe('Up and Down', () => {
  it('go through the Inbox in the order shown and stop at its ends', () => {
    renderApp(three);
    focus(button('First'));
    expect(walk('ArrowDown', 3)).toEqual(['Middle', 'Last', 'Last']);
    expect(walk('ArrowUp', 3)).toEqual(['Middle', 'First', 'First']);
  });

  it('go through Project groups and Session trees, over the Sessions of a folded one', async () => {
    renderApp([session(1, 'Parent', { treeId: 1 }), session(2, 'Child', { treeId: 1, parentId: 1 }), session(3, 'Alone'), session(4, 'Invoices', { projectId: 2 })], { groupByProject: true });
    const group = inbox().getByRole('button', { name: 'billing-api' });
    focus(group);
    expect(walk('ArrowDown', 6)).toEqual(['Invoices', 'loom', expect.stringContaining('Parent'), 'Parent', 'Child', 'Alone']);

    const [head] = inbox().getAllByRole('button', { name: /Parent/ });
    focus(head!);
    fireEvent.click(head!);
    expect(head!.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(head);
    expect(walk('ArrowDown', 1)).toEqual(['Alone']);
    fireEvent.click(group);
    focus(group);
    expect(group.getAttribute('aria-expanded')).toBe('false');
    expect(walk('ArrowDown', 1)[0]).toContain('loom');
  });

  it('go from a section head into its Sessions', () => {
    renderApp([session(1, 'Busy', working), session(2, 'Busier', working)]);
    fireEvent.click(button('Working'));
    focus(button('Working'));
    expect(walk('ArrowDown', 3)).toEqual(['Busy', 'Busier', 'Busier']);
  });

  it('go from a row’s action to the next Session', () => {
    renderApp(three);
    focus(action('First', 'Archive'));
    press('ArrowDown');
    expect(focused()).toBe('Middle');
  });

  it('are left alone with a modifier, in a text field and in a menu', () => {
    renderApp(three);
    focus(button('First'));
    expect(press('ArrowDown', { ctrlKey: true })).toBe(true);
    expect(focused()).toBe('First');
    fireEvent.click(button('First'));
    const prompt = screen.getByRole('textbox', { name: 'Prompt' });
    focus(prompt);
    press('ArrowUp');
    expect(document.activeElement).toBe(prompt);

    focus(action('First', 'Snooze'));
    fireEvent.click(document.activeElement!);
    press('ArrowDown');
    expect(focused()).toBe('3 hours');
    press('ArrowRight');
    expect(focused()).toBe('3 hours');
    press('Escape');
    expect(document.activeElement).toBe(action('First', 'Snooze'));
  });
});

describe('Right, Left and Enter', () => {
  it('go into the row’s actions, around them, and back out', () => {
    renderApp(three);
    focus(button('Middle'));
    expect(walk('ArrowRight', 4)).toEqual(['Snooze', 'Archive', 'Mark unread', 'Snooze']);
    press('ArrowRight');
    press('ArrowLeft');
    expect(focused()).toBe('Middle');
    press('ArrowLeft');
    expect(focused()).toBe('Middle');
  });

  it('Right stays on a Session without actions and on a head', () => {
    renderApp([session(1, 'Busy', working)]);
    fireEvent.click(button('Working'));
    focus(button('Working'));
    press('ArrowRight');
    expect(focused()).toBe('Working');
    press('ArrowDown');
    press('ArrowRight');
    expect(focused()).toBe('Busy');
  });

  it('a held Enter doesn’t run what the focus moves to', () => {
    renderApp(three);
    focus(button('First'));
    expect(press('Enter')).toBe(true);
    expect(press('Enter', { repeat: true })).toBe(false);
  });

  it('leave j, k and Ctrl 1…9 as they were from a row', () => {
    renderApp(three);
    focus(button('Last'));
    press('j');
    expect(shownTitle()).toBe('First');
    press('k');
    expect(shownTitle()).toBe('Last');
    press('2', { ctrlKey: true, code: 'Digit2' });
    expect(shownTitle()).toBe('Middle');
  });
});

describe('the focus, when its row changes', () => {
  it('goes to the Session that takes the place of one archived from its actions, then to the one before', async () => {
    renderApp(three);
    focus(button('Middle'));
    fireEvent.click(action('Middle', 'Archive'));
    focus(action('Middle', 'Archive'));
    await waitFor(() => expect(focused()).toBe('Last'));
    focus(action('Last', 'Archive'));
    fireEvent.click(document.activeElement!);
    await waitFor(() => expect(focused()).toBe('First'));
  });

  it('goes to the row once its actions go, as while it is archived', async () => {
    const { change } = renderApp(three);
    focus(action('Middle', 'Archive'));
    await change(2, { archiving: { steps: ['stop-agent'], done: 0, before: { status: 'waiting', waitingReason: 'finished', updatedAt: 998 }, startedAt: 1 } });
    expect(focused()).toBe('Middle');
  });

  it('goes to the next Session when a preset picked from its actions snoozes it', async () => {
    renderApp(three);
    focus(action('First', 'Snooze'));
    fireEvent.click(document.activeElement!);
    fireEvent.click(screen.getByRole('menuitem', { name: '1 hour' }));
    await waitFor(() => expect(focused()).toBe('Middle'));
  });

  it('goes to the next Session, over a Project’s head, when it starts Working', async () => {
    const { change } = renderApp([session(1, 'Invoices', { projectId: 2 }), session(2, 'Login')], { groupByProject: true });
    focus(button('Invoices'));
    await change(1, working);
    expect(focused()).toBe('Login');
  });

  it('goes to the next Session once one is deleted, though its dialog’s button lost the focus when it turned off', async () => {
    let deleted = () => {};
    const { main } = renderApp(three, { 'sessions.delete': ({ id }) => new Promise((done) => (deleted = () => (main.publish('sessions', three.filter((s) => s.id !== id)), done({ deleted: true })))) });
    focus(button('Middle'));
    fireEvent.contextMenu(document.activeElement!);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete…' }));
    const confirm = await within(await screen.findByRole('alertdialog')).findByRole('button', { name: 'Delete' });
    focus(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(true));
    await act(async () => blurAsChromiumDoes(confirm as HTMLButtonElement));
    expect(document.activeElement).toBe(document.body);
    await act(async () => deleted());
    await waitFor(() => expect(focused()).toBe('Last'));
  });

  it('goes from the header of a folded Session tree to the Session it leaves on its own', async () => {
    const { change } = renderApp([session(1, 'Parent', { treeId: 1 }), session(2, 'Child', { treeId: 1, parentId: 1 }), session(3, 'Alone')]);
    const [head] = inbox().getAllByRole('button', { name: /Parent/ });
    fireEvent.click(head!);
    focus(head!);
    await change(1, working);
    expect(focused()).toBe('Child');
  });

  it('stays on the Session when the list reorders or groups by Project', async () => {
    const { change, main } = renderApp(three);
    focus(button('Last'));
    await change(3, { updatedAt: 5_000 });
    expect(focused()).toBe('Last');
    expect(walk('ArrowDown', 1)).toEqual(['First']);
    focus(button('Last'));
    await act(async () => main.publish('settings', { ...DEFAULT_SETTINGS, groupByProject: true }));
    expect(focused()).toBe('Last');
  });

  it('goes to what says the Inbox is empty, then to the first Session that comes', async () => {
    const { publish } = renderApp([session(1, 'Only')]);
    focus(button('Only'));
    await publish([session(1, 'Only', working)]);
    expect(focused()).toBe('Nothing needs you right now.');
    await publish([session(1, 'Only', working), session(2, 'New')]);
    expect(focused()).toBe('New');
  });

  it('goes to the Inbox when its section goes, empty', async () => {
    const { change } = renderApp([...three, session(4, 'Busy', working)]);
    fireEvent.click(button('Working'));
    focus(button('Busy'));
    await change(4, archived);
    expect(focused()).toBe('First');
  });

  it('is left where the user put it once out of the list', async () => {
    const { change } = renderApp(three);
    focus(button('Middle'));
    act(() => (document.activeElement as HTMLElement).blur());
    await act(async () => {});
    await change(2, working);
    expect(document.activeElement).toBe(document.body);
  });
});

describe('a sidebar folded and unfolded again', () => {
  const foldBy = () => press('B', { ctrlKey: true, shiftKey: true });

  it('keeps its Tab stop, and gives the focus back to the card that had it', async () => {
    renderApp(three);
    focus(button('Middle'));
    expect(tabStops()[0]).toEqual(['Middle']);
    await act(async () => foldBy());
    expect(focused()).toBe('Show the Inbox');
    await act(async () => foldBy());
    expect(focused()).toBe('Middle');
    expect(tabStops()[0]).toEqual(['Middle']);
    press('ArrowDown');
    expect(focused()).toBe('Last');
  });

  it('gives the focus to the next Tab stop when that card left meanwhile', async () => {
    const { publish } = renderApp(three);
    focus(button('Middle'));
    await act(async () => foldBy());
    await publish([three[0]!, three[2]!]);
    expect(focused()).toBe('Show the Inbox');
    await act(async () => foldBy());
    expect([focused()]).toEqual(tabStops()[0]);
  });

  it('gives the focus to that card where it moved meanwhile', async () => {
    const { change } = renderApp(three);
    focus(button('Middle'));
    await act(async () => foldBy());
    await change(2, { mergeRequest: { number: 4, url: 'https://github.com/acme/loom/pull/4' }, pinned: true });
    await act(async () => foldBy());
    expect(focused()).toBe('Middle');
    expect(tabStops()[0]).toEqual(['Middle']);
  });

  it('leaves the focus where the user took it meanwhile', async () => {
    renderApp(three);
    fireEvent.click(button('First'));
    focus(button('Middle'));
    await act(async () => foldBy());
    const title = within(screen.getByRole('region', { name: 'Session header' })).getByRole('button', { name: 'First' });
    focus(title);
    await act(async () => foldBy());
    expect(document.activeElement).toBe(title);
  });
});
