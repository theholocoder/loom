import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { Project, Session, SubscriptionLimits } from '../../src/shared/api';
import { FakeMain } from './fake-main';
import { openFromSidebar } from './sidebar';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = new Date(2026, 11, 4, 14, 10).getTime();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const project: Project = {
  id: 1,
  name: 'billing-api',
  color: 'blue',
  defaultAgent: 'Claude Code',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/billing-api' },
  forge: { state: 'no-remote', checking: false },
};
const native = { id: 'native', label: 'Native', state: 'connected' as const, bridge: { protocolVersion: 1, version: '0.1.0', os: 'linux', arch: 'x64', home: '/home/dev' } };
const session: Session = {
  id: 7,
  projectId: 1,
  title: 'Fix login',
  workingCopy: { kind: 'checkout', path: '/home/dev/billing-api' },
  branch: 'main',
  agent: 'Claude Code',
  status: 'waiting',
  waitingReason: 'finished',
  context: { used: 50_000, size: 200_000 },
  usage: { tokens: 125_000, reportedCost: 0, costUnknown: true, workingMs: 6 * MINUTE },
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};
const MONDAY_9 = new Date(2026, 11, 7, 9, 0).getTime();
const limits: SubscriptionLimits = {
  agent: 'Claude Code',
  environmentId: 'native',
  fiveHour: { used: 0.71, resetsAt: NOW + 2 * HOUR + 15 * MINUTE },
  weekly: { used: 0.34, resetsAt: MONDAY_9 },
  fableWeekly: { used: 0.68, resetsAt: MONDAY_9 },
};

function renderApp(s: Session = session, subscriptionLimits: SubscriptionLimits[] = [limits]) {
  const main = new FakeMain({ projects: [project], sessions: [s], environments: [native], subscriptionLimits });
  render(
    <ApiProvider api={main}>
      <App systemLocale="en-GB" />
    </ApiProvider>,
  );
  openFromSidebar(s.title);
  return main;
}

const glance = () => screen.getByRole('group', { name: 'Session at a glance' });
const usageChip = () => within(glance()).getByRole('button', { name: /^Context/ });
const openUsage = () => {
  fireEvent.click(usageChip());
  return screen.getByRole('dialog', { name: 'Usage' });
};
const limitRow = (dialog: HTMLElement, name: string) => within(dialog).getByRole('listitem', { name });
const left = (row: HTMLElement) => within(row).getByRole('meter').getAttribute('aria-valuenow');

describe("a Claude Code Session's usage chip", () => {
  it('shows the context used and, beside it, how much is left of the limit closest to running out before it resets', () => {
    renderApp();
    const chip = usageChip();
    expect(chip.getAttribute('aria-label')).toBe('Context 25% used · 5-hour limit 29% left');
    expect(chip.textContent).toBe('25%5h29%');
    expect(chip.title).toBe(
      'Context 25%: 50k of 200k tokens\n125k tokens · 6m working\n5-hour limit: 29% left, resets 16:25\nWeekly limit: 66% left, resets Mon 09:00\nFable weekly limit: 32% left, resets Mon 09:00',
    );
  });

  it('picks the limit furthest ahead of its time, not the one with least left', () => {
    renderApp(session, [{ ...limits, fiveHour: { used: 0.8, resetsAt: NOW + 10 * MINUTE }, weekly: { used: 0.7, resetsAt: MONDAY_9 }, fableWeekly: undefined }]);
    expect(usageChip().getAttribute('aria-label')).toBe('Context 25% used · Weekly limit 30% left');
  });

  it('shows a used-up limit before any other, however far ahead of its time another is', () => {
    renderApp(session, [{ ...limits, fiveHour: { used: 1, resetsAt: NOW + 90 * MINUTE }, weekly: { used: 0.8, resetsAt: NOW + 5 * 24 * HOUR }, fableWeekly: undefined }]);
    expect(usageChip().getAttribute('aria-label')).toBe('Context 25% used · 5-hour limit 0% left');
  });

  it('opens the context and every limit: what is left of it as a bar marked with the time left, what is left of it, and when it resets', () => {
    renderApp();
    const usage = openUsage();
    expect(within(usage).getAllByRole('listitem').map((row) => row.getAttribute('aria-label'))).toEqual(['Context', '5-hour limit', 'Weekly limit', 'Fable weekly limit', 'Tokens']);
    expect(within(usage).getByRole('meter', { name: 'Context used' }).getAttribute('aria-valuenow')).toBe('25');

    const fiveHour = limitRow(usage, '5-hour limit');
    expect(left(fiveHour)).toBe('29');
    expect(within(fiveHour).getByRole('meter').getAttribute('aria-valuetext')).toBe('29% left, 45% of the time left');
    expect(fiveHour.textContent).toContain('29% left');
    expect(fiveHour.textContent).toContain('resets 16:25');
    expect(within(fiveHour).getByText('resets 16:25').title).toBe('in 2h 15m');
    expect(fiveHour.textContent).toContain('Runs out ~15:17');

    const weekly = limitRow(usage, 'Weekly limit');
    expect(left(weekly)).toBe('66');
    expect(weekly.textContent).toContain('66% left');
    expect(weekly.textContent).toContain('resets Mon 09:00');
    expect(within(weekly).getByText('resets Mon 09:00').title).toBe('in 2d 19h');
    expect(weekly.textContent).toContain('On pace');

    expect(left(limitRow(usage, 'Fable weekly limit'))).toBe('32');
    expect(limitRow(usage, 'Fable weekly limit').textContent).toContain('Runs out ~Sun 13:46');
  });

  it('leaves out a limit whose window has reset since Claude Code reported it', () => {
    renderApp(session, [{ ...limits, fiveHour: { used: 0.71, resetsAt: NOW - MINUTE } }]);
    expect(usageChip().getAttribute('aria-label')).toBe('Context 25% used · Fable weekly limit 32% left');
    expect(within(openUsage()).queryByRole('listitem', { name: '5-hour limit' })).toBeNull();
  });

  it('follows new reports live', () => {
    const main = renderApp();
    act(() => main.publish('subscriptionLimits', [{ ...limits, fiveHour: { used: 0.95, resetsAt: NOW + 2 * HOUR + 15 * MINUTE } }]));
    expect(usageChip().getAttribute('aria-label')).toBe('Context 25% used · 5-hour limit 5% left');
  });
});

const menuItems = (menu: HTMLElement) => within(menu).getAllByRole('menuitem').map((item) => [item.getAttribute('aria-label'), (item as HTMLButtonElement).disabled]);
const rightClickChip = () => {
  fireEvent.contextMenu(usageChip());
  return screen.getByRole('menu', { name: 'Context menu' });
};

describe('picking the limit the usage chip shows', () => {
  it('offers, first on a right-click, the limits reported besides the one closest to running out', () => {
    renderApp(session, [{ ...limits, fableWeekly: undefined }]);
    expect(menuItems(rightClickChip()).slice(0, 4)).toEqual([
      ['Closest to running out', false],
      ['5-hour limit', false],
      ['Weekly limit', false],
      ['Fable weekly limit', true],
    ]);
  });

  it('shows the limit picked, kept in the settings', () => {
    const main = renderApp();
    fireEvent.click(within(rightClickChip()).getByRole('menuitem', { name: 'Weekly limit' }));
    expect(main.calls('settings.set')).toEqual([{ usageChipLimit: 'weekly' }]);
    expect(usageChip().getAttribute('aria-label')).toBe('Context 25% used · Weekly limit 66% left');
    expect(usageChip().textContent).toBe('25%wk66%');
  });

  it('falls back to the one closest to running out while the limit picked is not reported', () => {
    const main = renderApp(session, [{ ...limits, fableWeekly: undefined }]);
    act(() => main.publish('settings', { ...main.value('settings'), usageChipLimit: 'fableWeekly' }));
    expect(usageChip().getAttribute('aria-label')).toBe('Context 25% used · 5-hour limit 29% left');
  });
});

describe('the usage chip without limits', () => {
  it("shows only the context for an agent with no limits reported, or another Environment's", () => {
    renderApp({ ...session, agent: 'OpenCode' });
    expect(usageChip().getAttribute('aria-label')).toBe('Context 25% used');
    expect(usageChip().textContent).toBe('25%');
    const usage = openUsage();
    expect(within(usage).getByRole('meter', { name: 'Context used' })).toBeTruthy();
    expect(within(usage).queryByRole('listitem', { name: '5-hour limit' })).toBeNull();
    cleanup();

    renderApp(session, [{ ...limits, environmentId: 'wsl:Ubuntu' }]);
    expect(usageChip().getAttribute('aria-label')).toBe('Context 25% used');
  });
});
