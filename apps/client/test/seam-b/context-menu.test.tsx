import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { Project, Session, TranscriptItem } from '../../src/shared/api';
import { FakeMain } from './fake-main';
import { promptText, selectIn, typeIn } from './prompt';

const NOW = new Date(2026, 10, 11, 10, 42).getTime();
const HOUR = 3_600_000;

let clipboard: string[];
let pasted: string;
let pastedImage: Blob | undefined;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  clipboard = [];
  pasted = '';
  pastedImage = undefined;
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (text: string) => void clipboard.push(text),
      readText: async () => pasted,
      read: async () => [
        pastedImage
          ? { types: [pastedImage.type], getType: async () => pastedImage! }
          : { types: ['text/plain'], getType: async () => new Blob([pasted], { type: 'text/plain' }) },
      ],
    },
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.getSelection()?.removeAllRanges();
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
    workingCopy: { kind: 'worktree', path: `/home/dev/loom/worktrees/s${id}` },
    branch: `loom/s${id}`,
    agent: 'OpenCode',
    status: 'waiting',
    waitingReason: 'finished',
    unread: false,
    createdAt: NOW - HOUR,
    updatedAt: NOW - 60_000,
    ...change,
  };
}

function renderApp(sessions: Session[], handlers: ConstructorParameters<typeof FakeMain>[1] = {}) {
  const main = new FakeMain({ projects: [loom], sessions }, handlers);
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  return main;
}

const inbox = () => screen.getByRole('complementary', { name: 'Inbox' });
const card = (title: string) => within(inbox()).getByRole('listitem', { name: title });
const menu = () => screen.getByRole('menu', { name: 'Context menu' });
const items = () =>
  [...menu().querySelectorAll('[role="menuitem"], [role="separator"]')].map((el) =>
    el.getAttribute('role') === 'separator' ? '—' : (el as HTMLButtonElement).disabled ? `(${el.getAttribute('aria-label')})` : el.getAttribute('aria-label'),
  );
const pick = (label: string) => fireEvent.click(within(menu()).getByRole('menuitem', { name: label }));
const invoked = (main: FakeMain, command: string) => main.invoked.filter((i) => i.command === command).map((i) => i.params);

function select(element: Element) {
  const range = document.createRange();
  range.selectNodeContents(element);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
}

describe("a Session's right-click menu", () => {
  it('offers, on its Inbox card, a new Session in its worktree, Pin and Snooze, Rename and Mark unread, then Archive and Delete', () => {
    renderApp([session({ title: 'Fix login' })]);
    fireEvent.contextMenu(card('Fix login'));
    expect(items()).toEqual(['New Session in this worktree', 'Pin', 'Snooze…', '—', 'Rename…', 'Mark unread', '—', 'Archive', 'Delete…']);
  });

  it('offers the same on the Session header', async () => {
    const main = renderApp([session({ title: 'Fix login' })]);
    fireEvent.click(within(card('Fix login')).getByRole('button', { name: 'Fix login' }));
    fireEvent.contextMenu(screen.getByRole('heading', { name: 'Fix login' }));
    expect(items()).toEqual(['New Session in this worktree', 'Pin', 'Snooze…', '—', 'Rename…', 'Mark unread', '—', 'Archive', 'Delete…']);
    pick('Archive');
    await waitFor(() => expect(invoked(main, 'sessions.archive')).toEqual([{ id: main.value('sessions')[0]!.id }]));
  });

  it("can't snooze a Working Session nor mark an unread one unread, and offers an archived one Reopen instead of Pin, Snooze and Archive", async () => {
    const main = renderApp([session({ title: 'Busy', status: 'working', waitingReason: undefined }), session({ title: 'Done', status: 'archived', waitingReason: undefined, unread: true })]);
    fireEvent.click(screen.getByRole('button', { name: 'Working' }));
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Busy' }));
    expect(items()).toContain('(Snooze…)');
    fireEvent.keyDown(menu(), { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Archived' }));
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Done' }));
    expect(items()).toEqual(['New Session on this branch', '—', 'Rename…', '(Mark unread)', '—', 'Reopen', 'Delete…']);
    pick('Reopen');
    await waitFor(() => expect(invoked(main, 'sessions.unarchive')).toEqual([{ id: main.value('sessions').find((s) => s.title === 'Done')!.id }]));
  });

  it('pins a Session and unpins a pinned one', async () => {
    const main = renderApp([session({ title: 'Fix login' }), session({ title: 'Keep handy', pinned: true })]);
    const [fix, handy] = main.value('sessions');
    fireEvent.contextMenu(card('Fix login'));
    pick('Pin');
    fireEvent.contextMenu(card('Keep handy'));
    expect(items()).toContain('Unpin');
    pick('Unpin');
    await waitFor(() => expect(invoked(main, 'sessions.pin')).toEqual([{ id: fix!.id, pinned: true }, { id: handy!.id, pinned: false }]));
  });

  it("can't mark unread an archived Session, nor one whose worktree is missing, as main refuses the one and the palette the other", () => {
    renderApp([session({ title: 'Gone', worktreeMissing: true }), session({ title: 'Done', status: 'archived', waitingReason: undefined })]);
    fireEvent.click(screen.getByRole('button', { name: 'Archived' }));
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Done' }));
    expect(items()).toContain('(Mark unread)');
    fireEvent.keyDown(menu(), { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    fireEvent.contextMenu(screen.getByRole('heading', { name: 'Done' }));
    expect(items()).toContain('(Mark unread)');
    fireEvent.keyDown(menu(), { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Archived' }));
    fireEvent.contextMenu(card('Gone'));
    expect(items()).toContain('(Mark unread)');
  });

  it("can't mark unread a Session being archived, as main refuses it", () => {
    renderApp([session({ title: 'Going', archiving: { steps: ['unsaved-work', 'stop-agent', 'remove-worktree'], done: 1, before: { status: 'waiting', waitingReason: 'finished', updatedAt: NOW }, startedAt: NOW } })]);
    fireEvent.contextMenu(card('Going'));
    expect(items()).toContain('(Mark unread)');
    fireEvent.keyDown(menu(), { key: 'Escape' });
    fireEvent.click(within(card('Going')).getByRole('button', { name: 'Going' }));
    fireEvent.contextMenu(screen.getByRole('heading', { name: 'Going' }));
    expect(items()).toContain('(Mark unread)');
  });

  it('snoozes from the snooze times the Inbox card offers', async () => {
    const later = session({ title: 'Later' });
    const main = renderApp([later]);
    fireEvent.contextMenu(card('Later'));
    pick('Snooze…');
    fireEvent.click(within(screen.getByRole('menu', { name: 'Snooze' })).getByRole('menuitem', { name: '3 hours' }));
    await waitFor(() => expect(invoked(main, 'sessions.snooze')).toEqual([{ id: later.id, until: NOW + 3 * HOUR }]));
  });

  it('wakes a Snoozed Session', async () => {
    const later = session({ title: 'Later', snoozedUntil: NOW + HOUR });
    const main = renderApp([later]);
    fireEvent.click(screen.getByRole('button', { name: 'Snoozed' }));
    fireEvent.contextMenu(card('Later'));
    pick('Wake');
    await waitFor(() => expect(invoked(main, 'sessions.snooze')).toEqual([{ id: later.id, until: null }]));
  });

  it('renames the Session to the title typed', async () => {
    const fix = session({ title: 'Fix login' });
    const main = renderApp([fix]);
    fireEvent.contextMenu(card('Fix login'));
    pick('Rename…');
    const dialog = screen.getByRole('dialog', { name: 'Rename Session' });
    const title = within(dialog).getByRole('textbox', { name: 'Title' });
    expect(title).toHaveProperty('value', 'Fix login');
    fireEvent.change(title, { target: { value: 'Login 500s' } });
    fireEvent.submit(title);
    await waitFor(() => expect(invoked(main, 'sessions.rename')).toEqual([{ id: fix.id, title: 'Login 500s' }]));
    expect(screen.queryByRole('dialog', { name: 'Rename Session' })).toBeNull();
  });

  it('marks it unread, and asks before deleting it', async () => {
    const fix = session({ title: 'Fix login' });
    const main = renderApp([fix]);
    fireEvent.contextMenu(card('Fix login'));
    pick('Mark unread');
    await waitFor(() => expect(invoked(main, 'sessions.setUnread')).toEqual([{ id: fix.id, unread: true }]));
    fireEvent.contextMenu(card('Fix login'));
    pick('Delete…');
    fireEvent.click(within(screen.getByRole('alertdialog', { name: 'Delete “Fix login”?' })).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(invoked(main, 'sessions.delete')).toEqual([{ id: fix.id }]));
  });

  it('starts a new Session in the same worktree', async () => {
    const fix = session({ title: 'Fix login', workingCopy: { kind: 'worktree', path: '/wt/fix-login' }, branch: 'loom/fix-login' });
    const main = renderApp([fix], { 'sessions.start': () => session({ title: 'Also this' }) });
    fireEvent.contextMenu(card('Fix login'));
    pick('New Session in this worktree');
    const composer = screen.getByRole('form', { name: 'Composer' });
    expect(screen.getByRole('button', { name: 'Existing branch' }).textContent).toContain('loom/fix-login');
    typeIn(within(composer).getByRole('textbox', { name: 'Prompt' }), 'Also this');
    fireEvent.click(within(composer).getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(invoked(main, 'sessions.start')).toEqual([{ projectId: loom.id, workingCopy: 'worktree', agent: 'OpenCode', existing: { worktree: '/wt/fix-login' }, approvalMode: 'supervised', prompt: 'Also this' }]),
    );
  });

  it("starts a new Session on an archived worktree Session's branch, or in the checkout for a checkout Session", async () => {
    const main = renderApp([
      session({ title: 'Old', status: 'archived', waitingReason: undefined, branch: 'loom/old' }),
      session({ title: 'Here', workingCopy: { kind: 'checkout', path: '/home/dev/loom' }, branch: 'main' }),
    ]);
    fireEvent.contextMenu(card('Here'));
    pick('New Session in the checkout');
    expect(screen.getByRole('radio', { name: 'Checkout' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Archived' }));
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Old' }));
    pick('New Session on this branch');
    expect(screen.getByRole('button', { name: 'Existing branch' }).textContent).toContain('loom/old');
    expect(main.invoked.filter((i) => i.command === 'sessions.start')).toEqual([]);
  });

  it.each([
    ['a worktree', { worktrees: [{ path: '/wt/old', branch: 'loom/old' }], checkoutBranch: 'main' }, 'Existing branch', { workingCopy: 'worktree', existing: { worktree: '/wt/old' } }],
    ['the checkout', { worktrees: [], checkoutBranch: 'loom/old' }, 'Checkout (loom/old)', { workingCopy: 'checkout' }],
  ])("starts a new Session on an archived Session's branch where it now is, in %s", async (_where, place, workIn, params) => {
    const main = renderApp([session({ title: 'Old', status: 'archived', waitingReason: undefined, branch: 'loom/old' })], {
      'projects.branches': () => ({ bases: [{ name: 'main', remote: true }], existing: [], ...place }),
      'sessions.start': () => session({ title: 'Again' }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Archived' }));
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Old' }));
    pick('New Session on this branch');
    await screen.findByRole('radio', { name: `Checkout (${place.checkoutBranch})` });
    expect(screen.getByRole('radio', { name: workIn }).getAttribute('aria-checked')).toBe('true');
    const composer = screen.getByRole('form', { name: 'Composer' });
    typeIn(within(composer).getByRole('textbox', { name: 'Prompt' }), 'Again');
    fireEvent.click(within(composer).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(invoked(main, 'sessions.start')).toEqual([expect.objectContaining(params)]));
  });

  it('closes on Escape, giving focus back', () => {
    renderApp([session({ title: 'Fix login' })]);
    const open = within(card('Fix login')).getByRole('button', { name: 'Fix login' });
    open.focus();
    fireEvent.contextMenu(open);
    fireEvent.keyDown(menu(), { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Context menu' })).toBeNull();
    expect(document.activeElement).toBe(open);
  });
});

describe("the composer's right-click menu", () => {
  const prompt = () => screen.getByRole('textbox', { name: 'Prompt' });
  function openSession() {
    const fix = session({ title: 'Fix login' });
    const main = renderApp([fix]);
    fireEvent.click(within(card('Fix login')).getByRole('button', { name: 'Fix login' }));
    return main;
  }

  it('cuts and copies what is selected in the prompt', async () => {
    openSession();
    typeIn(prompt(), 'Fix the login bug');
    selectIn(prompt(), 4, 13);
    fireEvent.contextMenu(prompt());
    expect(items()).toEqual(['Cut', 'Copy', 'Paste']);
    pick('Copy');
    await waitFor(() => expect(clipboard).toEqual(['the login']));
    selectIn(prompt(), 4, 14);
    fireEvent.contextMenu(prompt());
    pick('Cut');
    await waitFor(() => expect(promptText(prompt())).toBe('Fix bug'));
    expect(clipboard).toEqual(['the login', 'the login ']);
  });

  it("pastes the clipboard's text in place of the selection", async () => {
    openSession();
    typeIn(prompt(), 'Fix the bug');
    selectIn(prompt(), 4, 7);
    pasted = 'a login';
    fireEvent.contextMenu(prompt());
    pick('Paste');
    await waitFor(() => expect(promptText(prompt())).toBe('Fix a login bug'));
  });

  it('attaches an image on the clipboard, as Ctrl+V does, referring to it at the caret', async () => {
    openSession();
    typeIn(prompt(), 'Look');
    pastedImage = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
    fireEvent.contextMenu(prompt());
    pick('Paste');
    const attachments = await screen.findByRole('list', { name: 'Attachments' });
    expect(within(attachments).getByRole('listitem').textContent).toContain('image.png');
    expect(promptText(prompt())).toBe('Look[image.png]');
  });

  it("can't cut or copy with nothing selected", () => {
    openSession();
    fireEvent.contextMenu(prompt());
    expect(items()).toEqual(['(Cut)', '(Copy)', 'Paste']);
  });
});

describe('commenting on the conversation', () => {
  const transcript: TranscriptItem[] = [
    { kind: 'user', id: 1, text: 'Fix the login bug' },
    { kind: 'agent', id: 2, text: 'The login form retries twice.', streaming: false },
  ];

  it('adds the passage selected and a note to the composer, sent with the next message', async () => {
    const fix = session({ title: 'Fix login' });
    const main = renderApp([fix]);
    main.publish('transcript', transcript, { sessionId: fix.id });
    fireEvent.click(within(card('Fix login')).getByRole('button', { name: 'Fix login' }));
    const passage = await screen.findByText('The login form retries twice.');
    select(passage);
    fireEvent.contextMenu(passage);
    expect(items()).toEqual(['Comment…', '—', 'Copy']);
    pick('Comment…');
    const dialog = screen.getByRole('dialog', { name: 'Comment on the conversation' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Comment' }), { target: { value: 'Why twice?' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add comment' }));

    const chips = within(screen.getByRole('list', { name: 'Comments' }));
    expect(chips.getByRole('listitem').textContent).toContain('“The login form retries twice.”');
    expect(screen.getByRole('textbox', { name: 'Prompt' }).getAttribute('aria-placeholder')).toBe('Reply to OpenCode… @ to mention a file or Subagent, ! to run a command');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(invoked(main, 'sessions.send')).toEqual([{ id: fix.id, prompt: '', comments: [{ quote: 'The login form retries twice.', note: 'Why twice?' }] }]));
  });

  it("isn't offered with nothing selected", async () => {
    const fix = session({ title: 'Fix login' });
    const main = renderApp([fix]);
    main.publish('transcript', transcript, { sessionId: fix.id });
    fireEvent.click(within(card('Fix login')).getByRole('button', { name: 'Fix login' }));
    fireEvent.contextMenu(await screen.findByText('The login form retries twice.'));
    expect(screen.queryByRole('menu', { name: 'Context menu' })).toBeNull();
  });
});

describe("a link's and a code block's right-click menu in the conversation", () => {
  const reply = (text: string): TranscriptItem[] => [
    { kind: 'user', id: 1, text: 'Fix the login bug' },
    { kind: 'agent', id: 2, text, streaming: false },
  ];
  async function openConversation(text: string) {
    const fix = session({ title: 'Fix login' });
    const main = renderApp([fix]);
    main.publish('transcript', reply(text), { sessionId: fix.id });
    fireEvent.click(within(card('Fix login')).getByRole('button', { name: 'Fix login' }));
    await screen.findByRole('log', { name: 'Conversation' });
    return { main, fix };
  }

  it('opens a link in the browser, or copies its address', async () => {
    const { main } = await openConversation('See [the docs](https://example.com/login) first.');
    const link = await screen.findByRole('link', { name: 'the docs' });
    fireEvent.contextMenu(link);
    expect(items()).toEqual(['Open link', 'Copy link address']);
    pick('Open link');
    await waitFor(() => expect(invoked(main, 'links.open')).toEqual([{ url: 'https://example.com/login' }]));
    fireEvent.contextMenu(link);
    pick('Copy link address');
    await waitFor(() => expect(clipboard).toEqual(['https://example.com/login']));
  });

  const codeBlock = () =>
    waitFor(() => {
      const code = screen.getByRole('log', { name: 'Conversation' }).querySelector('pre code');
      if (!code) throw new Error('no code block in the conversation');
      return code;
    });
  const code = 'Here is the fix:\n\n```ts\nconst retries = 1;\nlogin(retries);\n```\n';

  it("copies a code block's code", async () => {
    await openConversation(code);
    const block = await codeBlock();
    fireEvent.contextMenu(block);
    expect(items()[0]).toBe('Copy code');
    pick('Copy code');
    await waitFor(() => expect(clipboard).toEqual(['const retries = 1;\nlogin(retries);']));
  });

  it('comments on the whole code block, with nothing selected', async () => {
    const { main, fix } = await openConversation(code);
    fireEvent.contextMenu(await codeBlock());
    expect(items()).toEqual(['Copy code', '—', 'Comment…']);
    pick('Comment…');
    const dialog = screen.getByRole('dialog', { name: 'Comment on the conversation' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Comment' }), { target: { value: 'Why once?' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add comment' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(invoked(main, 'sessions.send')).toEqual([{ id: fix.id, prompt: '', comments: [{ quote: 'const retries = 1;\nlogin(retries);', note: 'Why once?' }] }]),
    );
  });

  it('comments on the part of a code block selected, its indentation kept', async () => {
    const { main, fix } = await openConversation('```ts\nif (retry) {\n  login(retries);\n}\n```');
    const block = await codeBlock();
    const indent = [...block.childNodes].find((node) => node.textContent?.includes('\n  '))!;
    const call = [...block.querySelectorAll('span')].find((span) => span.textContent === 'login')!;
    const range = document.createRange();
    range.setStart(indent, indent.textContent!.indexOf('\n  ') + 1);
    range.setEnd(call.nextSibling!, '(retries);'.length);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    fireEvent.contextMenu(call);
    expect(items()).toEqual(['Copy code', '—', 'Comment…', '—', 'Copy']);
    pick('Comment…');
    const dialog = screen.getByRole('dialog', { name: 'Comment on the conversation' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Comment' }), { target: { value: 'Why?' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add comment' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(invoked(main, 'sessions.send')).toEqual([{ id: fix.id, prompt: '', comments: [{ quote: '  login(retries);', note: 'Why?' }] }]));
  });

  it('comments on the text selected rather than the code block, when the selection is elsewhere in the conversation', async () => {
    await openConversation(`Retry once.\n\n${code}`);
    select(await screen.findByText('Retry once.'));
    fireEvent.contextMenu(await codeBlock());
    pick('Comment…');
    const dialog = screen.getByRole('dialog', { name: 'Comment on the conversation' });
    expect(dialog.querySelector('blockquote')!.getAttribute('title')).toBe('Retry once.');
  });
});

describe('copying from any right-click', () => {
  it('copies the text selected', async () => {
    const fix = session({ title: 'Fix login' });
    renderApp([fix]);
    const title = within(card('Fix login')).getByText('Fix login');
    select(title);
    fireEvent.contextMenu(title);
    pick('Copy');
    await waitFor(() => expect(clipboard).toEqual(['Fix login']));
  });

  it("copies a branch's name, and a worktree's path and name", async () => {
    const fix = session({ title: 'Fix login', workingCopy: { kind: 'worktree', path: '/wt/fix-login' }, branch: 'loom/fix-login' });
    renderApp([fix]);
    fireEvent.contextMenu(within(card('Fix login')).getByText('Finished'));
    expect(items().slice(-2)).toEqual(['—', 'Copy branch name']);
    pick('Copy branch name');
    await waitFor(() => expect(clipboard).toEqual(['loom/fix-login']));

    fireEvent.click(within(card('Fix login')).getByRole('button', { name: 'Fix login' }));
    fireEvent.keyDown(document.body, { key: 'i', ctrlKey: true });
    fireEvent.contextMenu(within(screen.getByRole('dialog', { name: 'Session details' })).getByText('fix-login'));
    expect(items()).toEqual(['Copy worktree name', 'Copy worktree path']);
    pick('Copy worktree name');
    await waitFor(() => expect(clipboard).toEqual(['loom/fix-login', 'fix-login']));
  });
});

