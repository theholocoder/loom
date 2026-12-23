import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { flushSync } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { Project, Session } from '../../src/shared/api';
import type { Schedule } from '../../src/shared/schedules';
import { FakeMain, HIDDEN_PANELS } from './fake-main';
import { openFromSidebar } from './sidebar';

const WHOLE: Record<string, number> = { branch: 200, schedule: 100, 'merge-request': 60, checks: 90, reviews: 80, changes: 130, issue: 60, usage: 100, sessions: 120, subagents: 100, servers: 80, commands: 160 };
const COMPACT: Record<string, number> = { ...WHOLE, reviews: 40, changes: 80 };
const MORE = 40;

let stripWidth = Infinity;
let observed: (() => void)[] = [];

beforeEach(() => {
  observed = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        observed.push(callback);
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('glance') ? stripWidth : 0;
  });
  const rect = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const compact = this.parentElement?.classList.contains('compact');
    const folded = this.classList.contains('folded');
    const width = this.classList.contains('more') ? (this.hidden ? 0 : MORE) : this.dataset.chip && !folded ? (compact ? COMPACT : WHOLE)[this.dataset.chip]! : undefined;
    return width === undefined ? rect.call(this) : new DOMRect(0, 0, width, 26);
  });
});

afterEach(() => {
  cleanup();
  stripWidth = Infinity;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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
  branch: 'loom/12-invoices-show-the-wrong-currency-for-customers-billed-in-another-one',
  agent: 'OpenCode',
  status: 'waiting',
  waitingReason: 'finished',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
  issue: { number: 31, url: 'https://github.com/acme/billing-api/issues/31' },
  mergeRequest: { number: 40, url: 'https://github.com/acme/billing-api/pull/40' },
  mergeRequestState: 'open',
  babysit: { ci: { status: 'failed', checks: [] }, reviews: { reviews: 1, comments: 0, changesRequested: true }, stale: false },
  diffStat: { files: 6, added: 75, removed: 3 },
  context: { used: 50_000, size: 200_000 },
  scheduleId: 3,
  runningSubagents: 1,
  backgroundCommands: 2,
};
const nested: Session = { ...session, id: 8, title: 'Nested', parentId: 7, treeId: 7 } as Session;
const schedule = { id: 3, name: 'Nightly triage', projectId: 1 } as Schedule;

function renderStrip(width: number, s: Session = session, p: Project = project) {
  stripWidth = width;
  const main = new FakeMain({ projects: [p], sessions: [s, nested], schedules: [schedule] });
  main.publish('panels', HIDDEN_PANELS, { sessionId: 7 });
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  openFromSidebar(s.title);
  act(() => main.publish('servers', [{ kind: 'local', key: 'vite', name: 'vite', pid: 42, command: 'npm run dev', ports: [5173] }], { sessionId: 7 }));
  return main;
}

function resizeStrip(width: number) {
  stripWidth = width;
  act(() => observed.forEach((callback) => callback()));
}

function clickAsAUser(element: HTMLElement) {
  // A browser runs microtasks, React's among them, between the capture and the bubble listeners of a user's click.
  element.addEventListener('click', () => flushSync(() => {}), { once: true });
  fireEvent.click(element);
}

const strip = () => screen.getByRole('group', { name: 'Session at a glance' });
const row = () => [...strip().querySelectorAll<HTMLElement>(':scope > [data-chip]')];
const shown = () => row().filter((chip) => !chip.classList.contains('folded')).map((chip) => chip.dataset.chip);
const more = () => strip().querySelector<HTMLElement>(':scope > .more')!;
const moreButton = () => within(strip()).getByRole('button', { name: /^\+\d+ more$/ });
const listed = () => [...screen.getByRole('dialog', { name: 'More at a glance' }).querySelectorAll<HTMLElement>('[data-chip]')].map((chip) => chip.dataset.chip);
const EVERY = ['branch', 'schedule', 'merge-request', 'checks', 'reviews', 'changes', 'issue', 'usage', 'sessions', 'subagents', 'servers', 'commands'];

describe('a Glance strip with every chip', () => {
  it('shows them all, whole, when they fit', () => {
    renderStrip(5000);
    expect(shown()).toEqual(EVERY);
    expect(more().hidden).toBe(true);
    expect(strip().classList.contains('compact')).toBe(false);
  });

  it('shortens the changes and the reviews before it folds any chip', () => {
    renderStrip(1200);
    expect(shown()).toEqual(EVERY);
    expect(strip().classList.contains('compact')).toBe(true);
    expect(more().hidden).toBe(true);
  });

  it.each([
    [1189, ['branch', 'merge-request', 'checks', 'reviews', 'changes', 'issue', 'usage', 'sessions', 'subagents', 'servers', 'commands']],
    [310, ['merge-request', 'checks', 'reviews', 'changes']],
    [309, ['merge-request', 'checks', 'reviews']],
    [170, ['checks', 'reviews']],
    [130, ['checks']],
    [20, ['checks']],
  ])('in %ipx, keeps what fits, CI and the reviews last to go', (width, kept) => {
    renderStrip(width);
    expect(shown()).toEqual(kept);
    expect(moreButton().textContent).toBe(`+${EVERY.length - kept.length}`);
    fireEvent.click(moreButton());
    expect(listed()).toEqual(EVERY.filter((chip) => !kept.includes(chip)));
  });

  it('follows its width, and the chips that come and go', () => {
    const main = renderStrip(310);
    expect(moreButton().textContent).toBe('+8');
    resizeStrip(5000);
    expect(shown()).toEqual(EVERY);
    resizeStrip(310);
    act(() => main.publish('servers', [], { sessionId: 7 }));
    expect(moreButton().textContent).toBe('+7');
  });
});

describe("the Glance strip's +N chip", () => {
  it('opens on its first chip and gives the focus back on Esc', () => {
    renderStrip(310);
    moreButton().focus();
    fireEvent.click(moreButton());
    const dialog = screen.getByRole('dialog', { name: 'More at a glance' });
    expect(document.activeElement).toBe(within(dialog).getAllByRole('button')[0]);
    expect(moreButton().getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(moreButton());
  });

  it('closes on Esc when all it lists is the Background commands', () => {
    const { issue: _issue, mergeRequest: _mergeRequest, babysit: _babysit, scheduleId: _scheduleId, ...bare } = session;
    renderStrip(440, bare, { ...project, checkout: { ...project.checkout, noGit: true }, forge: { state: 'unsupported', checking: false } as Project['forge'] });
    fireEvent.click(moreButton());
    expect(listed()).toEqual(['commands']);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(moreButton());
  });

  it.each([
    [/^Context 25% used/, 'Usage'],
    [/^1 Subagent/, 'Subagents'],
    ['1 server running', 'Servers'],
    [session.branch!, 'Session details'],
  ])("shows a folded chip's detail: %s", (chip, detail) => {
    renderStrip(310);
    fireEvent.click(moreButton());
    clickAsAUser(within(screen.getByRole('dialog', { name: 'More at a glance' })).getByRole('button', { name: chip }));
    expect(screen.getAllByRole('dialog').map((dialog) => dialog.getAttribute('aria-label'))).toEqual([detail]);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(moreButton());
  });

  it("opens a folded chip's Panel, and closes", () => {
    renderStrip(130);
    fireEvent.click(moreButton());
    clickAsAUser(within(screen.getByRole('dialog', { name: 'More at a glance' })).getByRole('button', { name: 'Show changes: 6 files, 75 added, 3 removed' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(screen.getByRole('complementary', { name: 'Side area' })).getByRole('tab', { name: 'Changes' })).toBeTruthy();
  });

  it('hands the focus over when the chips it stands for come back, and takes it from a chip that folds', () => {
    renderStrip(310);
    moreButton().focus();
    resizeStrip(5000);
    expect(document.activeElement).toBe(within(strip()).getByRole('button', { name: session.branch }));
    resizeStrip(310);
    expect(document.activeElement).toBe(moreButton());
  });
});
