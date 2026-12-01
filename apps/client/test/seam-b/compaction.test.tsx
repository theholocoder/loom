import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { Project, Session, TranscriptItem } from '../../src/shared/api';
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
const working: Session = {
  id: 7,
  projectId: 1,
  title: 'Fix the cart total',
  workingCopy: { kind: 'checkout', path: '/home/dev/billing-api' },
  agent: 'Claude Code',
  status: 'working',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};

type Compaction = Extract<TranscriptItem, { kind: 'compaction' }>;

function openSession() {
  const main = new FakeMain({ projects: [project], sessions: [working] });
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Working' }));
  fireEvent.click(within(screen.getByRole('complementary', { name: 'Inbox' })).getByRole('button', { name: working.title }));
  const chat = () => screen.getByRole('log', { name: 'Conversation' });
  const show = (compaction: Omit<Compaction, 'kind' | 'id' | 'compactionId'>) =>
    act(() => main.publish('transcript', [{ kind: 'user', id: 0, text: '/compact' }, { kind: 'compaction', id: 1, compactionId: 'cmp_1', ...compaction }], { sessionId: 7 }));
  return { chat, show };
}

describe("a compaction in a Session's conversation", () => {
  it('is a divider from the tokens before it to the tokens after, which opens the summary the agent kept', () => {
    const { chat, show } = openSession();
    show({ status: 'completed', manual: true, before: 184200, after: 21700, summary: 'Fixed the **cart total**.' });

    expect(within(chat()).getByRole('separator', { name: 'Compacted, 184k → 22k tokens' })).toBeTruthy();
    const pill = within(chat()).getByRole('button', { name: /Compacted/ });
    expect(pill.getAttribute('title')).toBe('The agent now sees only a summary of the conversation above');
    expect(within(chat()).queryByText('cart total')).toBeNull();

    fireEvent.click(pill);

    expect(pill.getAttribute('aria-expanded')).toBe('true');
    expect(within(chat()).getByText('cart total').tagName).toBe('STRONG');
  });

  it("says it was automatic, and the tokens before it until the agent reports the context after", () => {
    const { chat, show } = openSession();
    show({ status: 'completed', before: 184200 });

    expect(within(chat()).getByRole('separator', { name: 'Auto-compacted, from 184k tokens' })).toBeTruthy();
    expect(within(chat()).queryByRole('button', { name: /compacted/i })).toBeNull();
  });

  it('shows the whole of a failure that its pill cuts short', () => {
    const { chat, show } = openSession();
    show({ status: 'failed', error: 'Prompt is too long' });

    expect(within(chat()).getByText('Compaction failed: Prompt is too long').closest('.compaction-pill')!.getAttribute('title')).toBe('Compaction failed: Prompt is too long');
  });

  it.each([
    [{ status: 'running', before: 184200 } as const, 'Compacting the conversation…, 184k tokens'],
    [{ status: 'failed', before: 184200, error: 'Prompt is too long' } as const, 'Compaction failed: Prompt is too long'],
    [{ status: 'cancelled', before: 184200 } as const, 'Compaction stopped'],
  ])('shows a %o compaction as %s', (compaction, label) => {
    const { chat, show } = openSession();
    show(compaction);

    expect(within(chat()).getByRole('separator', { name: label })).toBeTruthy();
  });
});
