import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import { type Project, type Session } from '../../src/shared/api';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import { FakeMain } from './fake-main';
import { billingApi, workingSession } from './fixtures';

afterEach(cleanup);

const project: Project = { ...billingApi, defaultAgent: 'Claude Code' };

const cart: Session = {
  ...workingSession,
  id: 8,
  title: 'Cart',
  branch: 'main',
  agent: 'Claude Code',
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
