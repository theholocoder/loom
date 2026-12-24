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

const frame = document.createElement('iframe');
document.documentElement.append(frame);
const over = within(frame.contentDocument!.body);

const lastPlace = (main: FakeMain) => main.calls('browser.place').at(-1);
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
    expect(main.calls('browser.open')).toEqual([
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
    expect(main.calls('browser.reload')).toEqual([{ id: 7 }]);
  });

  it.each([
    [{ kind: 'crashed' }, 'The page crashed', 'Open it again'],
    [{ kind: 'closed' }, 'The page closed itself', 'Open it again'],
    [{ kind: 'unreachable', why: 'ERR_CONNECTION_REFUSED' }, 'Can’t reach localhost:5173', 'Try again'],
  ] as const)('says that the page is gone: %j', (problem, title, again) => {
    const main = shown({ page: { ...PAGE, problem } });
    expect(screen.getByRole('alert').textContent).toContain(title);
    fireEvent.click(screen.getByRole('button', { name: again }));
    expect(main.calls('browser.reload')).toEqual([{ id: 7 }]);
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
    await waitFor(() => expect(main.calls('sessions.setPanels').at(-1)?.panels.side).toMatchObject({ shown: 'browser', open: true }));
    expect(main.calls('browser.open')).toEqual([{ id: 7, address: '5173' }]);

    openServers();
    fireEvent.click(screen.getByRole('button', { name: 'Open vite in your own browser' }));
    expect(main.calls('links.open')).toEqual([{ url: 'http://localhost:5173' }]);
  });

  it('opens in the user’s own browser while the experiment is off', () => {
    const main = shown({ servers: [server], browser: false, panels: HIDDEN_PANELS });
    openServers();
    fireEvent.click(screen.getByRole('button', { name: ':5173' }));
    expect(main.calls('links.open')).toEqual([{ url: 'http://localhost:5173' }]);
  });
});

describe('who has control of the page', () => {
  beforeEach(() => void vi.spyOn(window, 'open').mockReturnValue(frame.contentWindow));

  it('is the agent, until the user takes it, then gives it back', async () => {
    const main = shown({ page: PAGE });
    expect(screen.getByRole('img', { name: 'The agent has control of the page' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Take control' }));
    act(() => main.publish('browserPage', { ...PAGE, control: 'user' }, { sessionId: session.id }));
    expect(screen.getByRole('img', { name: 'You have control of the page' })).toBeTruthy();
    expect(over.queryByTestId('browser-veil')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Give back' }));

    expect(main.calls('browser.control')).toEqual([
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

    expect(main.calls('browser.scroll')).toEqual([{ id: session.id, at: { x: 5, y: 6 }, by: { x: 0, y: 120 } }]);
    expect(main.calls('browser.control')).toEqual([{ id: session.id, control: 'user' }]);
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
    await waitFor(() => expect(lastPlace(main)).toMatchObject({ visible: true, over: { width: 100 } }));

    fireEvent.click(screen.getByRole('button', { name: 'More for Browser' }));

    await waitFor(() => expect(lastPlace(main)).toEqual({ id: 7, visible: false }));
  });
});

describe('picking an element', () => {
  beforeEach(() => void vi.spyOn(window, 'open').mockReturnValue(frame.contentWindow));
  const GRACE = { tag: 'li "Grace"', page: 'http://localhost:5173/', selector: 'li', html: '<li>Grace</li>' };
  const box = { x: 10, y: 40, width: 80, height: 20 };
  const picks = { 'browser.pointAt': () => ({ tag: GRACE.tag, box }), 'browser.pick': () => GRACE };
  const startsPicking = () => fireEvent.click(over.getByRole('button', { name: 'Pick an element for the agent' }));
  const status = () => screen.queryByText('Click what the agent should look at');

  it('outlines the element under the pointer, then puts it in the composer as a tag the user can remove', async () => {
    const main = shown({ page: PAGE, handlers: picks });
    startsPicking();
    expect(status()).not.toBeNull();
    const layer = over.getByTestId('browser-pick');

    fireEvent.pointerMove(layer, { clientX: 12, clientY: 45 });
    expect((await over.findByText('li "Grace"')).parentElement!.style).toMatchObject({ left: '10px', top: '40px', width: '80px', height: '20px' });
    fireEvent.wheel(layer, { clientX: 12, clientY: 45, deltaY: 50 });
    fireEvent.click(layer, { clientX: 12, clientY: 45 });

    const picked = await within(await screen.findByRole('list', { name: 'Comments' })).findByText('li "Grace"');
    expect(picked).toBeTruthy();
    expect(main.calls('browser.pick')).toEqual([{ id: session.id, at: { x: 12, y: 45 } }]);
    expect(main.calls('browser.scroll')).toEqual([{ id: session.id, at: { x: 12, y: 45 }, by: { x: 0, y: 50 } }]);
    expect(status()).toBeNull();
    expect(over.queryByTestId('browser-pick')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Prompt' })));

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(main.calls('sessions.send')).toEqual([{ id: session.id, prompt: '', comments: [{ element: GRACE }] }]));
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Comments' })).toBeNull());

    startsPicking();
    fireEvent.click(over.getByTestId('browser-pick'));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove the picked element li "Grace"' }));
    expect(screen.queryByRole('list', { name: 'Comments' })).toBeNull();
  });

  it('is cancelled with Escape, and ends when an alert blocks the page', () => {
    const main = shown({ page: PAGE, handlers: picks });
    startsPicking();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(status()).toBeNull();

    startsPicking();
    act(() => main.publish('browserPage', { ...PAGE, alert: { id: 1, kind: 'alert', text: 'Sure?' } }, { sessionId: session.id }));
    expect(status()).toBeNull();
    expect(over.queryByRole('button', { name: 'Pick an element for the agent' })).toBeNull();
    expect(main.calls('browser.pick')).toEqual([]);
  });

  it('says why it failed, and lets the user pick again', async () => {
    shown({
      page: PAGE,
      handlers: {
        'browser.pick': () => {
          throw new Error('The page changed.');
        },
      },
    });
    startsPicking();
    fireEvent.click(over.getByTestId('browser-pick'));

    expect((await screen.findByRole('alert')).textContent).toContain('The page changed.');
    expect(status()).not.toBeNull();
  });

  it('is offered over the page the user has, while they hover it, in its corner only', async () => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 300));
    const main = shown({ page: { ...PAGE, control: 'user' } });
    await waitFor(() => expect(lastPlace(main)).toMatchObject({ visible: true }));
    expect(lastPlace(main)!.over).toBeUndefined();

    act(() => main.publish('browserPage', { ...PAGE, control: 'user', hovered: true }, { sessionId: session.id }));
    await waitFor(() => expect(lastPlace(main)!.over).toEqual({ x: 342, y: 0, width: 44, height: 44 }));
    startsPicking();

    await waitFor(() => expect(lastPlace(main)!.over).toEqual({ x: 0, y: 0, width: 400, height: 300 }));
  });
});

describe('an alert of the page', () => {
  const answers = (alert: BrowserPage['alert'], page: Partial<BrowserPage> = {}) => shown({ page: { ...PAGE, ...page, alert } });
  const box = () => within(screen.getByRole('alertdialog'));

  it('is answered by the user in the Panel, whoever has control', () => {
    const main = answers({ id: 1, kind: 'prompt', text: 'Your name?', preset: 'Ada', site: 'localhost' }, { control: 'user' });
    expect(box().getByText('localhost asks')).toBeTruthy();
    fireEvent.change(box().getByRole('textbox', { name: 'Answer' }), { target: { value: 'Grace' } });
    fireEvent.click(box().getByRole('button', { name: 'OK' }));
    act(() => main.publish('browserPage', { ...PAGE, alert: { id: 2, kind: 'confirm', text: 'Sure?' } }, { sessionId: session.id }));
    fireEvent.click(box().getByRole('button', { name: 'Cancel' }));
    act(() => main.publish('browserPage', { ...PAGE, alert: { id: 3, kind: 'alert', text: 'Saved' } }, { sessionId: session.id }));
    expect(box().queryByRole('button', { name: 'Cancel' })).toBeNull();
    fireEvent.click(box().getByRole('button', { name: 'OK' }));

    expect(main.calls('browser.answer')).toEqual([
      { id: session.id, alert: 1, answer: { accept: true, text: 'Grace' } },
      { id: session.id, alert: 2, answer: { accept: false } },
      { id: session.id, alert: 3, answer: { accept: true } },
    ]);
  });
});

describe('the size of the page', () => {
  const sizes = () => screen.getAllByRole('menuitemradio').map((item) => `${item.getAttribute('aria-checked') === 'true' ? '✓ ' : ''}${item.textContent}`);
  const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'More for Browser' }));

  it('is chosen in the Panel’s menu, which shows a size the agent set too', async () => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 50, 400, 422));
    const main = shown({ page: PAGE });
    openMenu();
    expect(sizes()).toEqual(['✓ Fill the Panel', 'Phone, 390 × 844', 'Desktop, 1280 × 800']);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Phone, 390 × 844' }));

    act(() => main.publish('browserPage', { ...PAGE, control: 'user', size: { width: 500, height: 844 } }, { sessionId: session.id }));
    await waitFor(() => expect(lastPlace(main)!.rect).toEqual({ x: 175, y: 50, width: 250, height: 422 }));
    openMenu();
    expect(sizes()).toEqual(['Fill the Panel', 'Phone, 390 × 844', 'Desktop, 1280 × 800', '✓ Custom, 500 × 844']);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Fill the Panel' }));

    expect(main.calls('browser.resize')).toEqual([{ id: session.id, size: { width: 390, height: 844 } }, { id: session.id }]);
  });

  it('is not offered with no page', () => {
    shown();
    openMenu();
    expect(screen.queryByRole('menuitemradio')).toBeNull();
  });
});
