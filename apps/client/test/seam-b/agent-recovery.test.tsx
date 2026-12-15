import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import { type Project, type Session } from '../../src/shared/api';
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

const cart: Session = {
  id: 8,
  projectId: 1,
  title: 'Cart',
  workingCopy: { kind: 'checkout', path: '/home/dev/billing-api' },
  branch: 'main',
  agent: 'Claude Code',
  status: 'working',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};

describe('a Session whose agent Loom had to look for again', () => {
  const toast = () => within(screen.getByRole('group', { name: 'What was done' }));

  it('is told in a toast, Open showing it', () => {
    const main = new FakeMain({ projects: [project], sessions: [cart], settings: DEFAULT_SETTINGS });
    render(
      <ApiProvider api={main}>
        <App />
      </ApiProvider>,
    );

    act(() => main.publish('agentRecovered', { sessionId: cart.id, agent: 'Claude Code' }));

    expect(toast().getByText('Loom had to look for Claude Code again to run “Cart”.')).toBeTruthy();
    fireEvent.click(toast().getByRole('button', { name: 'Open' }));
    expect(within(screen.getByRole('region', { name: 'Session header' })).getByText('Cart')).toBeTruthy();
  });
});
