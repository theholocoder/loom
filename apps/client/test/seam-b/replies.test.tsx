import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { Project, Session, TranscriptItem } from '../../src/shared/api';
import { replyExcerpt } from '../../src/shared/quotes';
import { FakeMain } from './fake-main';
import { typeIn } from './prompt';

const NOW = new Date(2026, 10, 11, 10, 42).getTime();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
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

const fix: Session = {
  id: 1,
  projectId: loom.id,
  title: 'Fix login',
  workingCopy: { kind: 'worktree', path: '/home/dev/loom/worktrees/s1' },
  branch: 'loom/s1',
  agent: 'OpenCode',
  status: 'waiting',
  waitingReason: 'finished',
  unread: false,
  createdAt: NOW - 3_600_000,
  updatedAt: NOW - 60_000,
};

const LONG =
  'The login form retries twice because the submit handler is bound on both the form and its button, so a single click fires two requests, and the second one races the first to set the session cookie, which explains the flaky logout you saw.';

async function openSession(transcript: TranscriptItem[], session: Session = fix, others: Session[] = []) {
  const main = new FakeMain({ projects: [loom], sessions: [session, ...others] });
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  main.publish('transcript', transcript, { sessionId: fix.id });
  fireEvent.click(within(screen.getByRole('complementary', { name: 'Inbox' })).getByRole('button', { name: session.title }));
  await screen.findByText('Fix the login bug');
  return main;
}

const answer = (id: number, text: string): TranscriptItem => ({ kind: 'agent', id, text, streaming: false, endedRun: { at: 9, lastItem: id } });
const replyButtons = () => within(screen.getByRole('log', { name: 'Conversation' })).getAllByRole('button', { name: 'Reply' });
const prompt = () => screen.getByRole('textbox', { name: 'Prompt' });
const replyChip = () => screen.queryByRole('list', { name: 'Reply' });
const sent = (main: FakeMain) => main.invoked.filter((i) => i.command === 'sessions.send').map((i) => i.params);

describe("replying to an agent's message", () => {
  it('quotes the message above what is typed, then clears the reply', async () => {
    const main = await openSession([{ kind: 'user', id: 1, text: 'Fix the login bug' }, answer(2, 'The login form retries twice.')]);

    fireEvent.click(replyButtons()[0]!);

    expect(replyChip()!.textContent).toBe('Reply · “The login form retries twice.”');
    expect(document.activeElement).toBe(prompt());
    typeIn(prompt(), 'Why twice?');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sent(main)).toEqual([{ id: fix.id, prompt: 'Replying to your message:\n\n> The login form retries twice.\n\nWhy twice?' }]));
    await waitFor(() => expect(replyChip()).toBeNull());
  });

  it('quotes a long message up to a word near its 200th character', async () => {
    const main = await openSession([{ kind: 'user', id: 1, text: 'Fix the login bug' }, answer(2, LONG)]);

    fireEvent.click(replyButtons()[0]!);
    typeIn(prompt(), 'Unbind one.');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() =>
      expect(sent(main)).toEqual([
        {
          id: fix.id,
          prompt:
            'Replying to your message:\n\n> The login form retries twice because the submit handler is bound on both the form and its button, so a single click fires two requests, and the second one races the first to set the session cookie…\n\nUnbind one.',
        },
      ]),
    );
  });

  it('keeps one reply at a time, and drops it on ✕', async () => {
    const main = await openSession([{ kind: 'user', id: 1, text: 'Fix the login bug' }, answer(2, 'First answer.'), { kind: 'user', id: 3, text: 'And?' }, answer(4, 'Second answer.')]);

    const [first, second] = replyButtons();
    fireEvent.click(first!);
    fireEvent.click(second!);
    expect(replyChip()!.textContent).toBe('Reply · “Second answer.”');

    fireEvent.click(within(replyChip()!).getByRole('button', { name: 'Remove reply' }));
    expect(replyChip()).toBeNull();
    typeIn(prompt(), 'Thanks');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sent(main)).toEqual([{ id: fix.id, prompt: 'Thanks' }]));
  });

  it('shows the quote as a blockquote above the text in the message sent', async () => {
    await openSession([{ kind: 'user', id: 1, text: 'Fix the login bug' }, answer(2, 'The login form retries twice.'), { kind: 'user', id: 3, text: 'Replying to your message:\n\n> The login form retries twice.\n\nWhy twice?' }]);

    const bubble = screen.getByText('Why twice?').closest('.bubble')!;
    expect(bubble.querySelector('blockquote')?.textContent?.trim()).toBe('The login form retries twice.');
  });

  it('replies the same way in a Session with Nested sessions', async () => {
    const parent: Session = { ...fix, title: 'Ship the release' };
    const nested: Session = { ...fix, id: fix.id + 1, title: 'Write the changelog', parentId: fix.id, treeId: fix.id, status: 'working', waitingReason: undefined };
    const main = await openSession([{ kind: 'user', id: 1, text: 'Fix the login bug' }, answer(2, 'Two Sessions are on it.')], parent, [nested]);

    fireEvent.click(replyButtons()[0]!);
    typeIn(prompt(), 'Which ones?');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(sent(main)).toEqual([{ id: fix.id, prompt: 'Replying to your message:\n\n> Two Sessions are on it.\n\nWhich ones?' }]));
  });

  it('sends a command as it is, keeping the reply for the next message', async () => {
    const main = await openSession([{ kind: 'user', id: 1, text: 'Fix the login bug' }, answer(2, 'The login form retries twice.')]);

    fireEvent.click(replyButtons()[0]!);
    typeIn(prompt(), '/compact');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(sent(main)).toEqual([{ id: fix.id, prompt: '/compact' }]));
    expect(replyChip()!.textContent).toBe('Reply · “The login form retries twice.”');
  });
});

describe('replyExcerpt', () => {
  it('quotes what the message says, not its Markdown, on one line', () => {
    expect(replyExcerpt('## Fixed\n\nThe reducer added `1` **twice**:\n\n```ts\nexport const app = 2;\n```\n\nSee [the docs](https://example.com).')).toBe('Fixed The reducer added 1 twice: export const app = 2; See the docs.');
  });

  it('cuts a message with no space near its end at its 200th character, whole emoji kept', () => {
    const excerpt = replyExcerpt(`See ${'🙂'.repeat(250)}`);

    expect(Array.from(excerpt)).toHaveLength(201);
    expect(excerpt).toBe(`See ${'🙂'.repeat(196)}…`);
  });
});
