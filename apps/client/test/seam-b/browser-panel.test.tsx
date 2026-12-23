import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { Commands, Project, Server, Session } from '../../src/shared/api';
import type { BrowserPage } from '../../src/shared/browser';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import type { SessionPanels } from '../../src/shared/panels';
import { openFromSidebar } from './sidebar';
import { FakeMain, HIDDEN_PANELS } from './fake-main';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const project: Project = {
  id: 1,
  name: 'shop',
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/shop' },
  forge: { state: 'available', checking: false, kind: 'github', repository: 'acme/shop' },
};
const session: Session = { id: 7, projectId: 1, title: 'Fix the cart', workingCopy: { kind: 'checkout', path: '/home/dev/shop' }, agent: 'OpenCode', status: 'waiting', waitingReason: 'finished', unread: false, createdAt: 1, updatedAt: 1 };
const server: Server = { kind: 'local', key: 'pid:42', name: 'vite', ports: [5173], pid: 42, command: 'vite' };
const PAGE: BrowserPage = { url: 'http://localhost:5173/', title: 'Shop', loading: false, control: 'agent' };
const SHOWN: SessionPanels = { side: { panels: ['browser'], shown: 'browser', open: true }, dock: { panels: [], shown: null, open: false } };

function shown({ page = null, panels = SHOWN, servers = [], browser = true, handlers = {} }: { page?: BrowserPage | null; panels?: SessionPanels; servers?: Server[]; browser?: boolean; handlers?: ConstructorParameters<typeof FakeMain>[1] } = {}) {
  const main = new FakeMain({ projects: [project], sessions: [session], settings: { ...DEFAULT_SETTINGS, browser } }, handlers);
  main.publish('panels', panels, { sessionId: session.id });
  main.publish('browserPage', page, { sessionId: session.id });
  main.publish('servers', servers, { sessionId: session.id });
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  openFromSidebar(session.title);
  return main;
}

const asked = <C extends keyof Commands>(main: FakeMain, command: C) => main.invoked.filter((c) => c.command === command).map((c) => c.params as Commands[C]['params']);
const lastPlace = (main: FakeMain) => asked(main, 'browser.place').at(-1);
const address = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Address' });

describe('the Browser Panel', () => {
  it.each([true, false])('is offered only while the experiment is on: %j', (browser) => {
    shown({ browser, panels: { ...SHOWN, side: { panels: ['changes'], shown: 'changes', open: true } } });
    fireEvent.click(screen.getByRole('button', { name: 'Add a Panel to the Side area' }));
    expect(!!screen.queryByRole('menuitem', { name: 'Browser' })).toBe(browser);
  });

  it('opens one of the Session’s servers, or a typed address', () => {
    const main = shown({ servers: [server] });
    fireEvent.click(within(screen.getByRole('list', { name: 'Servers to open' })).getByRole('button', { name: 'vite :5173' }));
    fireEvent.focus(address());
    fireEvent.change(address(), { target: { value: 'devbox:8080' } });
    fireEvent.submit(address().form!);
    expect(asked(main, 'browser.open')).toEqual([
      { id: 7, address: '5173' },
      { id: 7, address: 'devbox:8080' },
    ]);
  });

  it('says why an address was refused', async () => {
    shown({
      handlers: {
        'browser.open': () => {
          throw new Error('The browser only opens http and https addresses.');
        },
      },
    });
    fireEvent.focus(address());
    fireEvent.change(address(), { target: { value: 'file:///etc' } });
    fireEvent.submit(address().form!);
    expect((await screen.findByRole('alert')).textContent).toContain('only opens http and https');
  });

  it('shows the page where its place is, and hides it when the Panel goes', async () => {
    const main = shown({ page: PAGE });
    await waitFor(() => expect(lastPlace(main)).toMatchObject({ id: 7, visible: true }));
    act(() => main.publish('panels', HIDDEN_PANELS, { sessionId: session.id }));
    expect(lastPlace(main)).toEqual({ id: 7, visible: false });
  });

  it('reloads from the address bar', () => {
    const main = shown({ page: PAGE });
    expect(address().value).toBe('localhost:5173');
    fireEvent.click(screen.getByRole('button', { name: 'Reload the page' }));
    expect(asked(main, 'browser.reload')).toEqual([{ id: 7 }]);
  });

  it.each([
    [{ kind: 'crashed' }, 'The page crashed', 'Open it again'],
    [{ kind: 'closed' }, 'The page closed itself', 'Open it again'],
    [{ kind: 'unreachable', why: 'ERR_CONNECTION_REFUSED' }, 'Can’t reach localhost:5173', 'Try again'],
  ] as const)('says that the page is gone: %j', (problem, title, again) => {
    const main = shown({ page: { ...PAGE, problem } });
    expect(screen.getByRole('alert').textContent).toContain(title);
    fireEvent.click(screen.getByRole('button', { name: again }));
    expect(asked(main, 'browser.reload')).toEqual([{ id: 7 }]);
  });
});

describe('what Loom draws over the page', () => {
  const everythingOverlaps = () => vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 100));

  it('replaces the page with a still image while a menu is open, then shows it again', async () => {
    everythingOverlaps();
    const main = shown({ page: PAGE });
    await waitFor(() => expect(lastPlace(main)?.visible).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: 'Add a Panel to the Side area' }));
    await waitFor(() => expect(lastPlace(main)?.visible).toBe(false));
    expect(document.querySelector('.browser-page img')).not.toBeNull();

    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    await waitFor(() => expect(lastPlace(main)?.visible).toBe(true));
    await waitFor(() => expect(document.querySelector('.browser-page img')).toBeNull());
  });

  it('includes a tab being dragged', async () => {
    const main = shown({ page: PAGE });
    await waitFor(() => expect(lastPlace(main)?.visible).toBe(true));
    fireEvent.dragStart(screen.getByRole('tab', { name: 'Browser' }));
    await waitFor(() => expect(lastPlace(main)?.visible).toBe(false));
  });

  it('is always drawn by a component that says it covers the page', () => {
    const folder = join(__dirname, '../../src/renderer');
    const strays = readdirSync(folder).filter((file) => file.endsWith('.tsx') && file !== 'page-cover.tsx' && /<div[^>]*className=(?:"|\{[^}]*')(?:page-window-)?scrim/.test(readFileSync(join(folder, file), 'utf8')));
    expect(strays).toEqual([]);
  });
});

describe('a server in the Glance strip', () => {
  const openServers = () => fireEvent.click(screen.getByRole('button', { name: '1 server running' }));

  it('opens in the Browser Panel in one click, or in the user’s own browser', async () => {
    const main = shown({ servers: [server], panels: HIDDEN_PANELS });
    openServers();
    fireEvent.click(screen.getByRole('button', { name: ':5173' }));
    await waitFor(() => expect(asked(main, 'sessions.setPanels').at(-1)?.panels.side).toMatchObject({ shown: 'browser', open: true }));
    expect(asked(main, 'browser.open')).toEqual([{ id: 7, address: '5173' }]);

    openServers();
    fireEvent.click(screen.getByRole('button', { name: 'Open vite in your own browser' }));
    expect(asked(main, 'links.open')).toEqual([{ url: 'http://localhost:5173' }]);
  });

  it('opens in the user’s own browser while the experiment is off', () => {
    const main = shown({ servers: [server], browser: false, panels: HIDDEN_PANELS });
    openServers();
    fireEvent.click(screen.getByRole('button', { name: ':5173' }));
    expect(asked(main, 'links.open')).toEqual([{ url: 'http://localhost:5173' }]);
  });
});

describe('who has control of the page', () => {
  const frame = document.createElement('iframe');
  document.documentElement.append(frame);
  const over = within(frame.contentDocument!.body);
  beforeEach(() => void vi.spyOn(window, 'open').mockReturnValue(frame.contentWindow));

  it('is the agent, until the user takes it, then gives it back', async () => {
    const main = shown({ page: PAGE });
    expect(screen.getByRole('img', { name: 'The agent has control of the page' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Take control' }));
    act(() => main.publish('browserPage', { ...PAGE, control: 'user' }, { sessionId: session.id }));
    expect(screen.getByRole('img', { name: 'You have control of the page' })).toBeTruthy();
    expect(over.queryByTestId('browser-veil')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Give back' }));

    expect(asked(main, 'browser.control')).toEqual([
      { id: session.id, control: 'user' },
      { id: session.id, control: 'agent' },
    ]);
  });

  it('shows what the agent does over the page, and leaves it readable for a moment', () => {
    vi.useFakeTimers();
    try {
      const main = shown({ page: PAGE });
      const veil = () => over.getByTestId('browser-veil').className;
      expect(veil()).toBe('browser-veil');

      act(() => main.publish('browserPage', { ...PAGE, acting: 'Typing in “Name”' }, { sessionId: session.id }));
      expect(over.getByText('Typing in “Name”')).toBeTruthy();
      expect(veil()).toBe('browser-veil acting');
      act(() => main.publish('browserPage', PAGE, { sessionId: session.id }));
      expect(over.getByText('Typing in “Name”')).toBeTruthy();
      act(() => void vi.advanceTimersByTime(1200));

      expect(over.queryByText('Typing in “Name”')).toBeNull();
      expect(veil()).toBe('browser-veil');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the user’s clicks from the page, offering control, and passes their scrolling on', () => {
    const main = shown({ page: PAGE });
    const veil = over.getByTestId('browser-veil');

    fireEvent.wheel(veil, { clientX: 5, clientY: 6, deltaY: 120 });
    fireEvent.pointerDown(veil);
    fireEvent.click(over.getByRole('button', { name: 'Take control' }));

    expect(asked(main, 'browser.scroll')).toEqual([{ id: session.id, at: { x: 5, y: 6 }, by: { x: 0, y: 120 } }]);
    expect(asked(main, 'browser.control')).toEqual([{ id: session.id, control: 'user' }]);
  });

  it('is not offered with no page, or one that is gone', () => {
    const main = shown();
    expect(screen.queryByRole('button', { name: 'Take control' })).toBeNull();
    act(() => main.publish('browserPage', { ...PAGE, problem: { kind: 'crashed' } }, { sessionId: session.id }));
    expect(screen.queryByRole('button', { name: 'Take control' })).toBeNull();
  });

  it('steps aside while Loom draws over the page', async () => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 100));
    const main = shown({ page: PAGE });
    await waitFor(() => expect(asked(main, 'browser.overlay').at(-1)?.visible).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: 'More for Browser' }));

    await waitFor(() => expect(asked(main, 'browser.overlay').at(-1)).toEqual({ visible: false }));
  });
});
