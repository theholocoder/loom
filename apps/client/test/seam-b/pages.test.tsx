import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { Project, Session, TranscriptItem } from '../../src/shared/api';
import { openFromSidebar } from './sidebar';
import { FakeMain } from './fake-main';

let userActive = true;
beforeEach(() => {
  userActive = true;
  Object.defineProperty(navigator, 'userActivation', { configurable: true, value: { get isActive() { return userActive; } } });
});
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
const session: Session = {
  id: 7,
  projectId: 1,
  title: 'Chart the sales',
  workingCopy: { kind: 'checkout', path: '/home/dev/billing-api' },
  agent: 'OpenCode',
  status: 'waiting',
  waitingReason: 'finished',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};
const page: TranscriptItem = { kind: 'html', id: 2, title: 'Sales', key: 'c0ffee', source: 'a', page: 'b' };
const turn: TranscriptItem[] = [
  { kind: 'user', id: 0, text: 'Chart it', at: 1 },
  { kind: 'tool', id: 1, toolCallId: 'call_1', title: 'loom_render_html', status: 'completed' },
  page,
  { kind: 'agent', id: 3, text: 'There it is.', streaming: false, at: 2, endedRun: { at: 2, lastItem: 3 } },
];

function open(items = turn) {
  const main = new FakeMain({ projects: [project], sessions: [session] }, { 'sessions.pageSource': () => '<h1>Q3</h1>' });
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  openFromSidebar(session.title);
  act(() => main.publish('transcript', items, { sessionId: 7 }));
  return main;
}

const iframe = () => document.querySelector('iframe')!;
const report = (data: unknown, source: MessageEventSource | null = iframe().contentWindow) => act(() => void window.dispatchEvent(new MessageEvent('message', { data, source })));

describe('a page in the conversation', () => {
  it('runs in a frame of its own, with scripts and nothing else allowed', () => {
    open();
    expect(iframe().getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe().getAttribute('src')).toBe('loom-html://session-7-item-2-c0ffee/');
    expect(iframe().hasAttribute('srcdoc')).toBe(false);
    expect(iframe().hasAttribute('allow')).toBe(false);
  });

  it("stays out of the turn's folded work", () => {
    open();
    expect(screen.queryByText('loom_render_html')).toBeNull();
    expect(screen.getByRole('region', { name: 'Sales' })).toBeTruthy();
  });

  it('shows the same when the agent gave it as a file', () => {
    open(turn.map((i) => (i.kind === 'tool' ? { ...i, input: '{\n  "title": "Sales",\n  "path": "docs/sales.html"\n}' } : i)));
    expect(screen.queryByText('loom_render_html')).toBeNull();
    expect(screen.getAllByRole('region', { name: 'Sales' })).toHaveLength(1);
    expect(iframe().getAttribute('src')).toBe('loom-html://session-7-item-2-c0ffee/');
  });

  it('is as high as the page says, within bounds', () => {
    open();
    report({ loom: 'height', height: 250 });
    expect(iframe().style.height).toBe('250px');
    report({ loom: 'height', height: 2_400 });
    expect(iframe().style.height).toBe('2400px');
    report({ loom: 'height', height: 90_000 });
    expect(iframe().style.height).toBe('10000px');
    report({ loom: 'height', height: -5 });
    expect(iframe().style.height).toBe('40px');
    report({ loom: 'height', height: 'huge' });
    expect(iframe().style.height).toBe('40px');
  });

  it('ignores messages from anywhere else', () => {
    open();
    report({ loom: 'height', height: 250 });
    report({ loom: 'height', height: 400 }, window);
    report({ loom: 'height', height: 400 }, null);
    expect(iframe().style.height).toBe('250px');
    act(() => iframe().focus());
    report({ loom: 'link', url: 'https://example.com' }, window);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('opens large in the same frame, until Escape', () => {
    open();
    const before = iframe();
    fireEvent.click(screen.getByRole('button', { name: 'Open large' }));
    expect(document.querySelector('[role=dialog][aria-label=Sales]')).toBeTruthy();
    expect(iframe()).toBe(before);
    expect(iframe().isConnected).toBe(true);

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(document.querySelector('[role=dialog][aria-label=Sales]')).toBeNull();
    expect(iframe()).toBe(before);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open large' }));

    fireEvent.click(screen.getByRole('button', { name: 'Open large' }));
    act(() => iframe().focus());
    report({ loom: 'key', key: 'Escape', code: 'Escape' });
    expect(document.querySelector('[role=dialog][aria-label=Sales]')).toBeNull();
  });

  it('shows its title and actions under it, and above it once large', () => {
    open();
    const follows = (element: Element) => !!(iframe().compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(screen.getByText('Sales'))).toBe(true);
    expect(follows(screen.getByRole('button', { name: 'Copy source' }))).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Open large' }));
    expect(follows(screen.getByText('Sales'))).toBe(false);
    expect(follows(screen.getByTitle('Close (Esc)'))).toBe(false);
  });

  it('copies its source', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Copy source' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('<h1>Q3</h1>'));
    await screen.findByRole('button', { name: 'Copied' });
    vi.unstubAllGlobals();
  });

  it("asks, showing a link's URL, before opening it in the browser", () => {
    const main = open();
    const opened = () => main.calls('links.open');
    report({ loom: 'link', url: 'https://example.com/' });
    expect(screen.queryByRole('alertdialog')).toBeNull();

    act(() => iframe().focus());
    report({ loom: 'link', url: 'file:///etc/passwd' });
    expect(screen.queryByRole('alertdialog')).toBeNull();

    report({ loom: 'link', url: 'https://example.com/a' });
    expect(screen.getByRole('alertdialog').textContent).toContain('https://example.com/a');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(opened()).toEqual([]);

    act(() => iframe().focus());
    report({ loom: 'link', url: 'https://example.com/a' });
    fireEvent.click(screen.getByRole('button', { name: 'Open link' }));
    expect(opened()).toEqual([{ url: 'https://example.com/a' }]);
  });

  it('opens no link and runs no shortcut the user did not act for', () => {
    open();
    act(() => iframe().focus());
    userActive = false;
    report({ loom: 'link', url: 'https://example.com/' });
    report({ loom: 'key', key: 'k', code: 'KeyK', ctrlKey: true });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('cannot change the link being asked about', () => {
    open();
    act(() => iframe().focus());
    report({ loom: 'link', url: 'https://example.com/a' });
    act(() => iframe().focus());
    report({ loom: 'link', url: 'https://example.com/b' });
    expect(screen.getByRole('alertdialog').textContent).toContain('https://example.com/a');
  });

  it("runs Loom's Ctrl shortcuts pressed in it, and no other key", () => {
    open();
    const ctrlK = { loom: 'key', key: 'k', code: 'KeyK', ctrlKey: true };
    report(ctrlK);
    expect(screen.queryByRole('dialog')).toBeNull();

    act(() => iframe().focus());
    const keys: string[] = [];
    const listen = (event: KeyboardEvent) => keys.push(event.key);
    window.addEventListener('keydown', listen);
    report({ loom: 'key', key: 'e', code: 'KeyE' });
    report({ loom: 'key', key: 'z', code: 'KeyZ', ctrlKey: true });
    report({ loom: 'key', key: 'q', code: 'KeyQ', ctrlKey: true });
    expect(keys).toEqual([]);
    report(ctrlK);
    expect(keys).toEqual(['k']);
    window.removeEventListener('keydown', listen);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it("gets the theme's colours, and again when they change", async () => {
    document.documentElement.style.setProperty('--ok', '#123456');
    open();
    expect(iframe().name).toContain('--ok: #123456');
    const post = vi.spyOn(iframe().contentWindow!, 'postMessage');
    document.documentElement.style.setProperty('--ok', '#abcdef');
    await waitFor(() => expect(post).toHaveBeenCalledWith({ loomTheme: expect.stringContaining('--ok: #abcdef') }, '*'));
    expect(iframe().name).toContain('--ok: #123456');
    document.documentElement.style.removeProperty('--ok');
  });

  it("says so while it isn't ready, or couldn't be kept", () => {
    const main = open([turn[0]!, { kind: 'html', id: 1, title: 'Sales', key: 'c0ffee' }]);
    expect(screen.getByText('Preparing the page…')).toBeTruthy();
    expect(document.querySelector('iframe')).toBeNull();
    act(() => main.publish('transcript', [turn[0]!, { kind: 'html', id: 1, title: 'Sales', key: 'c0ffee', error: "Loom couldn't keep this page." }], { sessionId: 7 }));
    expect(screen.getByText("Loom couldn't keep this page.")).toBeTruthy();
  });
});
