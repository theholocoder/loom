import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { Project, Session, TranscriptItem } from '../../src/shared/api';
import { Dates, ownLocale } from '../../src/shared/dates';
import { FakeMain } from './fake-main';
import { openFromSidebar } from './sidebar';

const NOW = new Date(2026, 11, 4, 14, 10).getTime();
const RESET = new Date(2026, 11, 4, 16, 25).getTime();
const clock = (hours: number, minutes: number) => new Dates(ownLocale()).time(new Date(2026, 0, 1, hours, minutes).getTime());
const LIMIT_ERROR = "You've hit your limit · resets 4:25pm";

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: NOW }));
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
  forge: { state: 'available', checking: false, kind: 'github', repository: 'acme/billing-api' },
};

const refused: Session = {
  id: 7,
  projectId: 1,
  title: 'Fix the total',
  workingCopy: { kind: 'checkout', path: '/home/dev/billing-api' },
  agent: 'Claude Code',
  status: 'waiting',
  waitingReason: 'error',
  error: LIMIT_ERROR,
  unread: false,
  createdAt: NOW - 60_000,
  updatedAt: NOW,
};

const transcript = (error: Partial<Extract<TranscriptItem, { kind: 'error' }>> = {}): TranscriptItem[] => [
  { kind: 'user', id: 0, text: 'Fix the total' },
  { kind: 'agent', id: 1, text: 'Looking at the total', streaming: false },
  { kind: 'error', id: 2, message: LIMIT_ERROR, limitResetsAt: RESET, ...error },
];

function openSession(session: Session, items: TranscriptItem[]) {
  const main = new FakeMain({ projects: [project], sessions: [session] });
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  openFromSidebar(session.title);
  act(() => main.publish('transcript', items, { sessionId: session.id }));
  return { main, chat: within(screen.getByRole('log', { name: 'Conversation' })) };
}

describe('a run its Subscription limit refused', () => {
  it('offers to continue when the limit resets', async () => {
    const { main, chat } = openSession(refused, transcript());

    fireEvent.click(chat.getByRole('button', { name: 'Continue when the limit resets' }));

    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'sessions.continueAtReset')).toEqual([{ command: 'sessions.continueAtReset', params: { id: 7, scheduled: true } }]));
  });

  it('offers nothing of the kind for a run that failed for another reason', () => {
    const { chat } = openSession({ ...refused, error: 'Credit balance is too low' }, transcript({ message: 'Credit balance is too low', limitResetsAt: undefined }));

    expect(chat.getByRole('button', { name: 'Continue' })).toBeTruthy();
    expect(chat.queryByRole('button', { name: 'Continue when the limit resets' })).toBeNull();
  });

  it('says when it continues once scheduled, and can be cancelled', async () => {
    const { main, chat } = openSession({ ...refused, continuesAt: RESET + 30_000 }, transcript());

    expect(chat.getByRole('status', { name: 'Continue scheduled' }).textContent).toBe(`Continues ${clock(16, 25)}`);
    expect(chat.queryByRole('button', { name: 'Continue when the limit resets' })).toBeNull();
    fireEvent.click(chat.getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'sessions.continueAtReset')).toEqual([{ command: 'sessions.continueAtReset', params: { id: 7, scheduled: false } }]));
  });
});
