import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { Branches, EnvironmentStatus, Project, Session, TranscriptItem } from '../../src/shared/api';
import { FakeMain } from './fake-main';
import { startNewSession } from './new-session';
import { promptText, typeIn } from './prompt';

afterEach(cleanup);

const loom: Project = {
  id: 1,
  name: 'loom',
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/loom' },
  forge: { state: 'available', checking: false, kind: 'github', repository: 'theholocoder/loom' },
};

const native: EnvironmentStatus = { id: 'native', label: 'Native', state: 'connected', agents: [{ name: 'OpenCode', state: 'ready', checking: false }, { name: 'Claude Code', state: 'ready', checking: false }] } as EnvironmentStatus;

const WORKTREE = { path: '/home/dev/loom/worktrees/s1', branch: 'loom/s1' };
const issue = { number: 7, url: 'https://github.com/theholocoder/loom/issues/7' };

const source: Session = {
  id: 1,
  projectId: loom.id,
  title: 'Fix login',
  workingCopy: { kind: 'worktree', path: WORKTREE.path },
  branch: WORKTREE.branch,
  issue,
  agent: 'Claude Code',
  model: 'haiku',
  status: 'waiting',
  waitingReason: 'finished',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};

const notes = { name: 'notes.txt', mimeType: 'text/plain', size: 9, hash: 'a'.repeat(64) };
const conversation: TranscriptItem[] = [
  { kind: 'user', id: 0, text: 'Fix the login bug', attachments: [notes] },
  { kind: 'agent', id: 1, text: 'Fixed it.', streaming: false, endedRun: { at: 9, lastItem: 1 } },
  { kind: 'user', id: 2, text: 'Now the logout' },
  { kind: 'agent', id: 3, text: 'On it', streaming: false, endedRun: { at: 9, lastItem: 3 } },
];

const branches: Branches = { bases: [{ name: 'main', remote: true }], existing: [], worktrees: [WORKTREE], checkoutBranch: 'main' };

async function openSource({ session = source, transcript = conversation, handlers = {} }: { session?: Session; transcript?: TranscriptItem[]; handlers?: ConstructorParameters<typeof FakeMain>[1] } = {}) {
  const main = new FakeMain({ projects: [loom], sessions: [session], environments: [native] }, { 'projects.branches': () => branches, 'sessions.start': () => ({ ...source, id: 2, title: 'Fork' }), ...handlers });
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  main.publish('transcript', transcript, { sessionId: session.id });
  const inbox = within(screen.getByRole('complementary', { name: 'Inbox' }));
  if (session.status === 'working') fireEvent.click(inbox.getByRole('button', { name: 'Working' }));
  fireEvent.click(inbox.getAllByRole('button', { name: new RegExp(session.title) })[0]!);
  await screen.findByText('Fix the login bug');
  return main;
}

const message = (text: string) => screen.getByText(text).closest<HTMLElement>('.msg')!;
const forkOf = (text: string) => within(message(text)).queryByRole('button', { name: 'Fork into a new Session' });
const forkMessage = (text: string) => fireEvent.click(forkOf(text)!);
const form = () => screen.findByRole('main', { name: 'New Session' });
const prompt = () => screen.getByRole('textbox', { name: 'Prompt' });
const send = () => fireEvent.click(screen.getByRole('button', { name: 'Send' }));
const started = (main: FakeMain) => waitFor(() => main.invoked.find((i) => i.command === 'sessions.start')!.params);

describe('forking a message', () => {
  it("opens the form with the user's message, on the source's agent, model, issue and worktree", async () => {
    const main = await openSource();
    forkMessage('Now the logout');

    const shown = within(await form());
    expect(shown.getByText('Fix login')).toBeTruthy();
    expect(shown.queryByRole('combobox', { name: 'Project' })).toBeNull();
    expect(shown.getByRole('radio', { name: 'Same worktree' }).getAttribute('aria-checked')).toBe('true');
    expect(promptText(prompt())).toBe('Now the logout');
    expect(main.invoked.some((i) => i.command === 'sessions.start')).toBe(false);
    send();

    expect(await started(main)).toMatchObject({
      projectId: 1,
      fork: { sessionId: 1, itemId: 2 },
      workingCopy: 'worktree',
      existing: { worktree: WORKTREE.path },
      agent: 'Claude Code',
      model: 'haiku',
      issue,
      prompt: 'Now the logout',
    });
  });

  it("starts on the effort the source's agent runs at when the user picked none", async () => {
    const main = await openSource({ session: { ...source, agentConfig: { model: 'haiku', effort: 'high', models: [{ id: 'haiku', name: 'Haiku' }], efforts: ['high'] } }, handlers: { 'projects.models': () => [{ id: 'haiku', name: 'Haiku', efforts: ['high'] }] } });
    forkMessage('Now the logout');
    await form();
    send();

    expect(await started(main)).toMatchObject({ effort: 'high' });
  });

  it("opens the form with an empty, focused composer from the agent's reply", async () => {
    const main = await openSource();
    forkMessage('Fixed it.');

    await form();
    expect(promptText(prompt())).toBe('');
    expect(document.activeElement).toBe(prompt());
    typeIn(prompt(), 'Try it without cookies');
    send();

    expect(await started(main)).toMatchObject({ fork: { sessionId: 1, itemId: 1 }, prompt: 'Try it without cookies' });
  });

  it('shows the last turns it carries above the form, without what came after the message', async () => {
    const turn = (n: number): TranscriptItem[] => [
      { kind: 'user', id: n * 2, text: `Ask ${n}` },
      { kind: 'agent', id: n * 2 + 1, text: `Answer ${n}`, streaming: false, endedRun: { at: 9, lastItem: n * 2 + 1 } },
    ];
    await openSource({ transcript: [{ kind: 'user', id: 0, text: 'Fix the login bug' }, { kind: 'agent', id: 1, text: 'Fixed it.', streaming: false, endedRun: { at: 9, lastItem: 1 } }, ...[1, 2, 3, 4, 5].flatMap(turn)] });
    forkMessage('Ask 5');

    const carried = within(within(await form()).getByRole('log', { name: 'Conversation so far' }));
    expect(['Ask 2', 'Answer 2', 'Ask 3', 'Answer 3', 'Ask 4', 'Answer 4'].map((text) => carried.queryByText(text)?.textContent)).toEqual(['Ask 2', 'Answer 2', 'Ask 3', 'Answer 3', 'Ask 4', 'Answer 4']);
    for (const text of ['Fixed it.', 'Answer 1', 'Ask 5', 'Answer 5']) expect(carried.queryByText(text)).toBeNull();
    expect(carried.getByText('2 earlier turns are carried over too.')).toBeTruthy();
    expect(carried.queryByRole('button', { name: 'Fork into a new Session' })).toBeNull();
  });

  it('shows no conversation above the form when the first message is forked', async () => {
    await openSource({ transcript: conversation.map((item) => ({ ...item, attachments: undefined }) as TranscriptItem) });
    forkMessage('Fix the login bug');

    expect(within(await form()).queryByRole('log')).toBeNull();
  });

  it('can work in a copy of the worktree', async () => {
    const main = await openSource();
    forkMessage('Now the logout');
    fireEvent.click(within(await form()).getByRole('radio', { name: 'Copy of the worktree' }));
    send();

    const params = await started(main);
    expect(params).toMatchObject({ workingCopy: 'worktree', copyOf: WORKTREE.path });
    expect(params).not.toHaveProperty('existing');
  });

  it("stays in the checkout when the source works there", async () => {
    const main = await openSource({ session: { ...source, workingCopy: { kind: 'checkout', path: loom.checkout.path }, branch: 'main' } });
    forkMessage('Now the logout');

    expect(within(await form()).getAllByRole('radio').map((radio) => radio.textContent)).toEqual([expect.stringMatching(/^Checkout/)]);
    send();

    expect(await started(main)).toMatchObject({ workingCopy: 'checkout' });
  });

  it("offers the usual working copies once the source's worktree is gone", async () => {
    await openSource({ handlers: { 'projects.branches': () => ({ ...branches, worktrees: [] }) } });
    forkMessage('Now the logout');

    const shown = within(await form());
    await waitFor(() => expect(shown.getByRole('radio', { name: 'New worktree' }).getAttribute('aria-checked')).toBe('true'));
    expect(shown.queryByRole('radio', { name: 'Same worktree' })).toBeNull();
  });

  it("brings the message's Attachments, and says which it couldn't", async () => {
    const main = await openSource({ handlers: { 'sessions.attachmentPath': () => '/kept/notes.txt', 'sessions.attachment': () => new TextEncoder().encode('remember\n') } });
    forkMessage('Fix the login bug');
    await form();
    expect(within(screen.getByRole('list', { name: 'Attachments' })).getByRole('listitem').textContent).toContain('notes.txt');
    send();
    expect(await started(main)).toMatchObject({ fork: { itemId: 0 }, attachments: [{ name: 'notes.txt', mimeType: 'text/plain', path: '/kept/notes.txt' }] });
  });

  it('keeps the text when an Attachment is gone', async () => {
    await openSource({
      handlers: {
        'sessions.attachmentPath': () => {
          throw new Error('Loom no longer has "notes.txt".');
        },
      },
    });
    forkMessage('Fix the login bug');
    await form();
    expect(promptText(prompt())).toBe('Fix the login bug');
    expect(screen.getByRole('alert').textContent).toContain('Loom no longer has "notes.txt".');
  });

  it('asks before it replaces an unsent prompt', async () => {
    await openSource();
    startNewSession();
    typeIn(prompt(), 'Something else');
    fireEvent.click(within(screen.getByRole('complementary', { name: 'Inbox' })).getAllByRole('button', { name: source.title })[0]!);
    await screen.findByText('Now the logout');

    forkMessage('Now the logout');
    fireEvent.click(within(await screen.findByRole('alertdialog', { name: 'Replace your unsent prompt?' })).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('main', { name: 'New Session' })).toBeNull();

    forkMessage('Now the logout');
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Replace' }));
    await form();
    expect(promptText(prompt())).toBe('Now the logout');
  });

  it('asks too when the prompt was typed while the files of the message were loading', async () => {
    let load: (path: string) => void = () => {};
    await openSource({ handlers: { 'sessions.attachmentPath': () => new Promise<string>((resolve) => (load = resolve)) } });
    forkMessage('Fix the login bug');
    startNewSession();
    typeIn(prompt(), 'Something else');
    load('/kept/notes.txt');
    fireEvent.click(within(await screen.findByRole('alertdialog', { name: 'Replace your unsent prompt?' })).getByRole('button', { name: 'Cancel' }));
    expect(promptText(prompt())).toBe('Something else');
  });

  it('is offered on finished turns only', async () => {
    await openSource({
      session: { ...source, status: 'working', waitingReason: undefined },
      transcript: [...conversation.slice(0, 3), { kind: 'agent', id: 3, text: 'On it', streaming: true }],
    });

    expect(forkOf('Fixed it.')).toBeTruthy();
    expect(forkOf('Now the logout')).toBeTruthy();
    expect(forkOf('On it')).toBeNull();
  });
});

it('marks where a Session was forked, and opens the one it came from', async () => {
  const fork: Session = { ...source, id: 2, title: 'The fork' };
  const main = await openSource({ session: fork, transcript: [...conversation.slice(0, 2), { kind: 'forked', id: 2, sessionId: 1, title: 'Old title', length: 2, handedOver: true }] });
  expect(screen.getByText(/Forked from/).textContent).toBe('Forked from Old title');

  main.publish('sessions', [fork, source]);

  fireEvent.click(await within(screen.getByRole('note')).findByRole('button', { name: source.title }));
  expect(screen.queryByText(/Forked from/)).toBeNull();
});
