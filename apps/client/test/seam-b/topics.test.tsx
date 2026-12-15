import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { LoomApi, Project, Session, TopicName } from '../../src/shared/api';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import { FakeMain } from './fake-main';

afterEach(cleanup);

const project: Project = {
  id: 1,
  name: 'billing-api',
  color: 'blue',
  defaultAgent: 'Claude Code',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/billing-api' },
  forge: { state: 'available', checking: false, kind: 'github', repository: 'acme/billing-api' },
};

const sessions: Session[] = Array.from({ length: 12 }, (_, at) => ({
  id: at + 1,
  projectId: 1,
  title: `Session ${at + 1}`,
  workingCopy: { kind: 'checkout', path: '/home/dev/billing-api' },
  branch: 'main',
  agent: 'Claude Code',
  status: 'waiting',
  waitingReason: 'finished',
  unread: false,
  createdAt: at + 1,
  updatedAt: at + 1,
}));

function countingSubscriptions(main: FakeMain): { api: LoomApi; open: Map<TopicName, number> } {
  const open = new Map<TopicName, number>();
  const subscribe: LoomApi['subscribe'] = (topic, listener, ...params) => {
    open.set(topic, (open.get(topic) ?? 0) + 1);
    const unsubscribe = main.subscribe(topic, listener, ...params);
    return () => {
      open.set(topic, open.get(topic)! - 1);
      unsubscribe();
    };
  };
  return { api: { ...main, subscribe }, open };
}

describe('topics the window listens to', () => {
  it('are subscribed to once, however many Session cards show them', () => {
    const main = new FakeMain({ projects: [project], sessions, settings: DEFAULT_SETTINGS });
    const { api, open } = countingSubscriptions(main);
    const { unmount } = render(
      <ApiProvider api={api}>
        <App />
      </ApiProvider>,
    );
    expect(screen.getAllByRole('listitem', { name: /^Session \d+$/ })).toHaveLength(12);

    expect(open.get('sessions')).toBe(1);
    expect(open.get('settings')).toBe(1);

    act(() => main.publish('sessions', sessions.map((s) => (s.id === 3 ? { ...s, title: 'Renamed' } : s))));
    expect(screen.getByRole('listitem', { name: 'Renamed' })).toBeTruthy();

    unmount();
    expect(open.get('sessions')).toBe(0);
  });
});
