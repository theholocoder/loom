import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { Project, Session, Settings } from '../../src/shared/api';
import { Dates, ownLocale } from '../../src/shared/dates';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import { FakeMain } from './fake-main';

const NOW = new Date(2026, 10, 11, 10, 42).getTime();
const HOUR = 3_600_000;
const clock = (hours: number, minutes: number) => new Dates(ownLocale()).time(new Date(2026, 0, 1, hours, minutes).getTime());

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: NOW }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const loom: Project = {
  id: 1,
  name: 'loom',
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/loom' },
  forge: { state: 'available', checking: false, kind: 'github', repository: 'theholocoder/loom' },
};

let nextId = 1;
function session(change: Partial<Session> = {}): Session {
  const id = nextId++;
  return {
    id,
    projectId: loom.id,
    title: `Session ${id}`,
    workingCopy: { kind: 'checkout', path: '/home/dev/loom' },
    agent: 'OpenCode',
    status: 'waiting',
    waitingReason: 'finished',
    unread: false,
    createdAt: NOW - HOUR,
    updatedAt: NOW - 60_000,
    ...change,
  };
}

function renderApp(sessions: Session[], settings: Partial<Settings> = {}) {
  const main = new FakeMain({ projects: [loom], sessions, settings: { ...DEFAULT_SETTINGS, ...settings } }, { 'settings.systemLocale': () => 'en-US' });
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  return main;
}

const inbox = () => screen.getByRole('complementary', { name: 'Inbox' });
const row = (title: string) => within(inbox()).getByRole('listitem', { name: title });
const openMenu = (title: string) => {
  fireEvent.click(within(row(title)).getByRole('button', { name: 'Snooze' }));
  return screen.getByRole('menu', { name: 'Snooze' });
};
const openCustom = (title: string) => {
  fireEvent.click(within(openMenu(title)).getByRole('menuitem', { name: 'Custom…' }));
  return screen.getByRole('dialog', { name: 'Snooze' });
};

describe('snoozing a Session from its Inbox row', () => {
  it.each([
    ['1 hour', NOW + HOUR],
    ['3 hours', NOW + 3 * HOUR],
    ['Tomorrow', new Date(2026, 10, 12, 9, 0).getTime()],
    ['Next week', new Date(2026, 10, 16, 9, 0).getTime()],
  ])('snoozes for %s', async (label, until) => {
    const later = session({ title: 'Later' });
    const main = renderApp([later]);
    fireEvent.click(within(openMenu('Later')).getByRole('menuitem', { name: label }));
    await waitFor(() => expect(main.calls('sessions.snooze')).toEqual([{ id: later.id, until }]));
    expect(screen.queryByRole('menu', { name: 'Snooze' })).toBeNull();
  });

  it('snoozes on a Monday until the Monday after', async () => {
    vi.setSystemTime(new Date(2026, 10, 16, 8, 0));
    const later = session({ title: 'Later' });
    const main = renderApp([later]);
    fireEvent.click(within(openMenu('Later')).getByRole('menuitem', { name: 'Next week' }));
    await waitFor(() => expect(main.calls('sessions.snooze')).toEqual([{ id: later.id, until: new Date(2026, 10, 23, 9, 0).getTime() }]));
  });

  it('snoozes until a date and time picked', async () => {
    const later = session({ title: 'Later' });
    const main = renderApp([later], { dateFormat: 'en-US', hourCycle: '12h' });
    fireEvent.click(within(openMenu('Later')).getByRole('menuitem', { name: 'Custom…' }));
    const custom = screen.getByRole('dialog', { name: 'Snooze' });
    expect(within(custom).getByLabelText<HTMLInputElement>('Date').placeholder).toBe('mm/dd/yyyy');
    fireEvent.change(within(custom).getByLabelText('Date'), { target: { value: '11/20/2026' } });
    fireEvent.change(within(custom).getByLabelText('Time'), { target: { value: '2:30 pm' } });
    fireEvent.click(within(custom).getByRole('button', { name: 'Snooze' }));
    await waitFor(() => expect(main.calls('sessions.snooze')).toEqual([{ id: later.id, until: new Date(2026, 10, 20, 14, 30).getTime() }]));
    expect(screen.queryByRole('dialog', { name: 'Snooze' })).toBeNull();
  });

  it('asks for the date and time in the regional format picked', async () => {
    const later = session({ title: 'Later' });
    const main = renderApp([later], { dateFormat: 'fr-FR', hourCycle: '24h' });
    fireEvent.click(within(openMenu('Later')).getByRole('menuitem', { name: 'Custom…' }));
    const custom = screen.getByRole('dialog', { name: 'Snooze' });
    const date = within(custom).getByLabelText<HTMLInputElement>('Date');
    const time = within(custom).getByLabelText<HTMLInputElement>('Time');
    expect([date.value, date.placeholder, time.value]).toEqual(['11/11/2026', 'dd/mm/yyyy', '11:42']);
    fireEvent.change(date, { target: { value: '03/12/2026' } });
    fireEvent.change(time, { target: { value: '14:30' } });
    fireEvent.click(within(custom).getByRole('button', { name: 'Snooze' }));
    await waitFor(() => expect(main.calls('sessions.snooze')).toEqual([{ id: later.id, until: new Date(2026, 11, 3, 14, 30).getTime() }]));
  });

  it.each([
    ['sv-SE', 'yyyy-mm-dd', '2026-12-03'],
    ['ja-JP', 'yyyy/mm/dd', '2026/12/03'],
    ['zh-CN', 'yyyy/mm/dd', '2026/12/03'],
    ['ko-KR', 'yyyy/mm/dd', '2026/12/03'],
  ] as const)('asks for the year first where the %s format writes it first', async (dateFormat, pattern, typed) => {
    const later = session({ title: 'Later' });
    const main = renderApp([later], { dateFormat, hourCycle: '24h' });
    const custom = openCustom('Later');
    expect(within(custom).getByLabelText<HTMLInputElement>('Date').placeholder).toBe(pattern);
    fireEvent.change(within(custom).getByLabelText('Date'), { target: { value: typed } });
    fireEvent.change(within(custom).getByLabelText('Time'), { target: { value: '14:30' } });
    fireEvent.click(within(custom).getByRole('button', { name: 'Snooze' }));
    await waitFor(() => expect(main.calls('sessions.snooze')).toEqual([{ id: later.id, until: new Date(2026, 11, 3, 14, 30).getTime() }]));
  });

  it.each([
    ['12h', 'h:mm\u202fAM'],
    ['24h', 'hh:mm'],
  ] as const)('shows the %s clock the time is asked on', (hourCycle, pattern) => {
    renderApp([session({ title: 'Later' })], { dateFormat: 'en-US', hourCycle });
    expect(within(openCustom('Later')).getByLabelText<HTMLInputElement>('Time').placeholder).toBe(pattern);
  });

  const typeTime = (typed: string) => {
    renderApp([session({ title: 'Later' })], { dateFormat: 'en-US', hourCycle: '12h' });
    const custom = openCustom('Later');
    fireEvent.change(within(custom).getByLabelText('Date'), { target: { value: '12/03/2026' } });
    fireEvent.change(within(custom).getByLabelText('Time'), { target: { value: typed } });
    return within(custom).queryByRole('status')?.textContent;
  };

  it.each([
    { typed: '2pm', hours: 14, minutes: 0 },
    { typed: '14:30', hours: 14, minutes: 30 },
    { typed: '12:05 am', hours: 0, minutes: 5 },
  ])('on a 12-hour clock, reads $typed', ({ typed, hours, minutes }) => {
    const dates = new Dates('en-US', { dateFormat: 'en-US', hourCycle: '12h' });
    expect(typeTime(typed)).toBe(`Comes back ${dates.upcoming(new Date(2026, 11, 3, hours, minutes).getTime(), NOW)}`);
  });

  it.each(['2:30', '13:00 pm', '0:30 am'])('on a 12-hour clock, refuses %s, which could be morning or afternoon or is no time', (typed) => {
    expect(typeTime(typed)).toBeUndefined();
  });

  it('snoozes for a duration given', async () => {
    const later = session({ title: 'Later' });
    const main = renderApp([later]);
    fireEvent.click(within(openMenu('Later')).getByRole('menuitem', { name: 'Custom…' }));
    const custom = screen.getByRole('dialog', { name: 'Snooze' });
    fireEvent.click(within(custom).getByRole('radio', { name: 'For' }));
    fireEvent.change(within(custom).getByLabelText('Hours'), { target: { value: '2' } });
    fireEvent.change(within(custom).getByLabelText('Minutes'), { target: { value: '15' } });
    fireEvent.click(within(custom).getByRole('button', { name: 'Snooze' }));
    await waitFor(() => expect(main.calls('sessions.snooze')).toEqual([{ id: later.id, until: NOW + 2 * HOUR + 15 * 60_000 }]));
  });

  it('will not snooze until a time that has passed, nor for no time at all', () => {
    const main = renderApp([session({ title: 'Later' })]);
    fireEvent.click(within(openMenu('Later')).getByRole('menuitem', { name: 'Custom…' }));
    const custom = screen.getByRole('dialog', { name: 'Snooze' });
    fireEvent.change(within(custom).getByLabelText('Date'), { target: { value: '11/11/2026' } });
    fireEvent.change(within(custom).getByLabelText('Time'), { target: { value: '9:00 AM' } });
    expect((within(custom).getByRole('button', { name: 'Snooze' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(custom).getByLabelText('Date'), { target: { value: '11/31/2026' } });
    fireEvent.change(within(custom).getByLabelText('Time'), { target: { value: '10:00 AM' } });
    expect((within(custom).getByRole('button', { name: 'Snooze' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(custom).getByRole('radio', { name: 'For' }));
    fireEvent.change(within(custom).getByLabelText('Hours'), { target: { value: '0' } });
    fireEvent.change(within(custom).getByLabelText('Minutes'), { target: { value: '0' } });
    expect((within(custom).getByRole('button', { name: 'Snooze' }) as HTMLButtonElement).disabled).toBe(true);
    expect(main.calls('sessions.snooze')).toEqual([]);
  });
});

describe('a snoozed Session', () => {
  it('leaves the Inbox for the Snoozed section, as the same cards in one list, soonest back first', () => {
    renderApp([
      session({ title: 'Now' }),
      session({ title: 'Next week', snoozedUntil: new Date(2026, 10, 16, 9, 0).getTime() }),
      session({ title: 'Later', snoozedUntil: new Date(2026, 10, 12, 9, 0).getTime(), branch: 'loom/later' }),
    ]);
    expect(within(inbox()).getAllByRole('listitem').map((item) => item.getAttribute('aria-label'))).toEqual(['Now']);
    const section = within(inbox()).getByRole('button', { name: 'Snoozed' });
    expect(section.textContent).toContain('2');
    fireEvent.click(section);
    expect(within(within(inbox()).getByRole('list', { name: 'Inbox' })).getAllByRole('listitem').map((item) => item.getAttribute('aria-label'))).toEqual(['Now']);
    const list = within(inbox()).getByRole('list', { name: 'Snoozed' });
    expect(within(list).getAllByRole('listitem').map((item) => item.getAttribute('aria-label'))).toEqual(['Later', 'Next week']);
    const later = within(row('Later'));
    expect(later.getByRole('time').textContent).toBe(`until Tomorrow ${clock(9, 0)}`);
    expect(later.getByTitle('loom').textContent).toContain('LO');
    expect(later.getByTitle('Branch').textContent).toBe('loom/later');
  });

  it('keeps Snoozed collapsed when the viewed Session is snoozed, showing only its card under it', () => {
    const viewed = session({ title: 'Mine' });
    const other = session({ title: 'Snoozed before', snoozedUntil: NOW + HOUR });
    const main = renderApp([viewed, other]);
    fireEvent.click(within(inbox()).getByRole('button', { name: 'Mine' }));

    act(() => main.publish('sessions', [{ ...viewed, snoozedUntil: NOW + 2 * HOUR }, other]));

    const head = within(inbox()).getByRole('button', { name: 'Snoozed' });
    const shown = () => within(within(inbox()).getByRole('list', { name: 'Snoozed' })).getAllByRole('listitem').map((item) => item.getAttribute('aria-label'));
    expect(head.getAttribute('aria-expanded')).toBe('false');
    expect(head.textContent).toContain('2');
    expect(shown()).toEqual(['Mine']);
    expect(within(inbox()).getByRole('button', { name: 'Mine' }).getAttribute('aria-current')).toBe('true');

    fireEvent.click(head);
    expect(shown()).toEqual(['Snoozed before', 'Mine']);
    fireEvent.click(head);
    expect(shown()).toEqual(['Mine']);
  });

  it('is woken from its card, where Snooze was', async () => {
    const later = session({ title: 'Later', snoozedUntil: NOW + HOUR });
    const main = renderApp([later]);
    fireEvent.click(within(inbox()).getByRole('button', { name: 'Snoozed' }));
    const card = within(row('Later'));
    expect(card.queryByRole('button', { name: 'Snooze' })).toBeNull();
    fireEvent.click(card.getByRole('button', { name: 'Wake' }));
    await waitFor(() => expect(main.calls('sessions.snooze')).toEqual([{ id: later.id, until: null }]));
  });

  it('is skipped by j and k', () => {
    renderApp([session({ title: 'First' }), session({ title: 'Later', snoozedUntil: NOW + HOUR, updatedAt: NOW }), session({ title: 'Second', updatedAt: NOW - 120_000 })]);
    fireEvent.keyDown(document.body, { key: 'j' });
    fireEvent.keyDown(document.body, { key: 'j' });
    expect(within(screen.getByRole('region', { name: 'Session header' })).getByRole('heading').textContent).toBe('Second');
  });

  it('says so in its header, where it can be woken now', async () => {
    const later = session({ title: 'Later', snoozedUntil: NOW + HOUR });
    const main = renderApp([later]);
    fireEvent.click(within(inbox()).getByRole('button', { name: 'Snoozed' }));
    fireEvent.click(within(inbox()).getByRole('button', { name: 'Later' }));
    const header = within(screen.getByRole('region', { name: 'Session header' }));
    expect(header.getByRole('status', { name: 'Snoozed' }).textContent).toBe(`Snoozed until ${clock(11, 42)}`);
    fireEvent.click(header.getByRole('button', { name: 'Wake' }));
    await waitFor(() => expect(main.calls('sessions.snooze')).toEqual([{ id: later.id, until: null }]));
  });

  it('keeps its header up to date as time passes', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW });
    renderApp([session({ title: 'Later', snoozedUntil: new Date(2026, 10, 12, 9, 0).getTime() })]);
    fireEvent.click(within(inbox()).getByRole('button', { name: 'Snoozed' }));
    fireEvent.click(within(inbox()).getByRole('button', { name: 'Later' }));
    const status = () => within(screen.getByRole('region', { name: 'Session header' })).getByRole('status', { name: 'Snoozed' }).textContent;
    expect(status()).toBe(`Snoozed until Tomorrow ${clock(9, 0)}`);
    act(() => vi.advanceTimersByTime(14 * HOUR));
    expect(status()).toBe(`Snoozed until ${clock(9, 0)}`);
  });
});

