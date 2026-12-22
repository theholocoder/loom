import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { AgentRun, EnvironmentStatus, Project, Session, TranscriptItem } from '../../src/shared/api';
import { FakeMain } from './fake-main';
import { openFromSidebar } from './sidebar';

const conversationRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock('../../src/renderer/MessageTimes', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/MessageTimes')>();
  return {
    ...actual,
    withDays: (...args: Parameters<typeof actual.withDays>) => {
      conversationRenders.count++;
      return actual.withDays(...args);
    },
  };
});

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const START = new Date('2026-12-22T10:00:00Z').getTime();

beforeEach(() => {
  vi.useFakeTimers({ now: START });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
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
const working: Session = {
  id: 7,
  projectId: 1,
  title: 'Upgrade React',
  workingCopy: { kind: 'checkout', path: '/home/dev/billing-api' },
  agent: 'OpenCode',
  status: 'working',
  unread: false,
  createdAt: START,
  updatedAt: START,
};
const other: Session = { ...working, id: 8, title: 'Fix the tests', status: 'waiting', waitingReason: 'finished' };
const asked: TranscriptItem = { kind: 'user', id: 0, text: 'Upgrade React', at: START };
const approval: TranscriptItem = { kind: 'approval', id: 1, title: 'push', tool: 'bash', detail: 'git push', state: 'asked' };
const question: TranscriptItem = { kind: 'question', id: 1, message: 'Which one?', fields: [], state: 'asked' };

function openSession(session: Session = working, environments: EnvironmentStatus[] = []) {
  const main = new FakeMain({ projects: [project], sessions: [session, other], environments });
  main.publish('transcript', [asked], { sessionId: session.id });
  runs(main);
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  openFromSidebar(session.title);
  return main;
}

const runs = (main: FakeMain, run: Partial<AgentRun> = {}) => main.publish('agentRun', { workingSince: START, lastOutputAt: START, ...run }, { sessionId: working.id });
const line = () => within(screen.getByRole('log', { name: 'Conversation' })).queryByRole('timer', { name: 'Working' });
const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const become = (main: FakeMain, change: Partial<Session>) => act(() => main.publish('sessions', [{ ...working, ...change }, other]));

describe('the line that ends the conversation of a Working Session', () => {
  it('tells how long the agent has worked, after everything it said', () => {
    openSession();
    expect(line()?.textContent).toBe('Working · 0s');

    pass(12 * SECOND);

    expect(line()?.textContent).toBe('Working · 12s');
    expect(screen.getByRole('log', { name: 'Conversation' }).lastElementChild).toBe(line());
  });

  it("counts from the agent's run, not from when the Session became Working", () => {
    const main = openSession({ ...working, updatedAt: START - 30 * MINUTE });

    pass(5 * SECOND);
    expect(line()?.textContent).toBe('Working · 5s');

    act(() => main.publish('agentRun', null, { sessionId: working.id }));
    expect(line()?.textContent).toBe('Working');
  });

  it('says for how long nothing came, from 60 seconds on, until something does', () => {
    const main = openSession();
    act(() => runs(main, { lastOutputAt: START + 10 * SECOND }));

    pass(69 * SECOND);
    expect(line()?.textContent).toBe('Working · 1m 9s');
    pass(SECOND);
    expect(line()?.textContent).toBe('Working · 1m 10s · no output for 1m');
    pass(MINUTE);
    expect(line()?.textContent).toBe('Working · 2m 10s · no output for 2m');

    act(() => runs(main, { lastOutputAt: START + 130 * SECOND }));
    expect(line()?.textContent).toBe('Working · 2m 10s');
  });

  it('keeps both times right after going to another Session and back', () => {
    const main = openSession();
    act(() => runs(main, { lastOutputAt: START + 10 * SECOND }));
    pass(20 * SECOND);

    openFromSidebar(other.title);
    expect(line()).toBeNull();
    pass(3 * MINUTE);
    openFromSidebar(working.title);

    expect(line()?.textContent).toBe('Working · 3m 20s · no output for 3m');
  });

  it.each([
    ['an Approval request', 'approval', approval, { ...approval, state: 'approved' }],
    ['a question', 'question', question, { ...question, state: 'answered' }],
  ] as const)('is not there while %s waits, and counts from the answer', (_, waitingReason, item, answered) => {
    const main = openSession();
    act(() => main.publish('transcript', [asked, item], { sessionId: working.id }));
    become(main, { status: 'waiting', waitingReason });
    expect(line()).toBeNull();

    pass(5 * MINUTE);
    act(() => main.publish('transcript', [asked, answered], { sessionId: working.id }));
    act(() => runs(main, { workingSince: START + 5 * MINUTE, lastOutputAt: START + 5 * MINUTE }));
    become(main, {});

    expect(line()?.textContent).toBe('Working · 0s');
  });

  it("is not there while a Subagent's request waits, though the agent works on a message sent meanwhile", () => {
    const main = openSession();

    act(() => main.publish('transcript', [asked, { ...approval, subagent: { id: 'a_sub', description: 'Explore' } } as TranscriptItem], { sessionId: working.id }));

    expect(line()).toBeNull();
  });

  it.each(['finished', 'stopped', 'error', 'stuck'] as const)('goes away once the run is %s', (waitingReason) => {
    const main = openSession();
    expect(line()).toBeTruthy();

    become(main, { status: 'waiting', waitingReason });

    expect(line()).toBeNull();
  });

  it('is not there while only a background command runs', () => {
    openSession({ ...working, backgroundOnly: true, backgroundCommands: 1 });

    expect(line()).toBeNull();
  });

  it('leaves the word to the card of an Environment that starts', () => {
    openSession(working, [{ id: 'native', kind: 'native', label: 'This computer', state: 'starting' } as EnvironmentStatus]);

    expect(screen.getByText('Starting This computer…')).toBeTruthy();
    expect(line()).toBeNull();
  });

  it("doesn't render the conversation again as it counts", () => {
    openSession();
    const renders = conversationRenders.count;

    pass(30 * SECOND);

    expect(line()?.textContent).toBe('Working · 30s');
    expect(conversationRenders.count).toBe(renders);
  });
});
