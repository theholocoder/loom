import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { Project, Session } from '../../src/shared/api';
import { FakeMain } from './fake-main';
import { caretIn, promptText, typeIn } from './prompt';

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

function session(id: number, title: string): Session {
  return {
    id,
    projectId: loom.id,
    title,
    workingCopy: { kind: 'worktree', path: `/home/dev/loom/worktrees/s${id}` },
    branch: `loom/s${id}`,
    agent: 'OpenCode',
    status: 'waiting',
    waitingReason: 'finished',
    unread: false,
    createdAt: 1,
    updatedAt: 1,
  };
}

const login = session(1, 'Fix login');
const docs = session(2, 'Write docs');

function renderApp(handlers: ConstructorParameters<typeof FakeMain>[1] = {}) {
  const main = new FakeMain({ projects: [loom], sessions: [login, docs] }, handlers);
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  return main;
}

const inbox = () => within(screen.getByRole('complementary', { name: 'Inbox' }));
const open = (title: string) => fireEvent.click(inbox().getByRole('button', { name: title }));
const composer = () => within(screen.getByRole('form', { name: 'Composer' }));
const prompt = () => composer().getByRole('textbox', { name: 'Prompt' });

function type(text: string, caret = text.length) {
  typeIn(prompt(), text, caret);
}

describe("a Session's draft", () => {
  it('is still in the composer on coming back to the Session, and each Session has its own', () => {
    renderApp();
    open('Fix login');
    type('Look at the retry');
    open('Write docs');
    expect(promptText(prompt())).toBe('');
    type('Document the API');
    open('Fix login');
    expect(promptText(prompt())).toBe('Look at the retry');
    open('Write docs');
    expect(promptText(prompt())).toBe('Document the API');
  });

  it('keeps where the caret was', () => {
    renderApp();
    open('Fix login');
    type('Look at the retry', 'Look at'.length);
    open('Write docs');
    open('Fix login');
    expect(caretIn(prompt())).toBe('Look at'.length);
  });

  it('keeps the files attached', () => {
    renderApp();
    open('Fix login');
    fireEvent.change(composer().getByLabelText('Attach files or images'), { target: { files: [new File(['panic\n'], 'crash.log', { type: 'text/plain' })] } });
    open('Write docs');
    expect(composer().queryByRole('list', { name: 'Attachments' })).toBeNull();
    open('Fix login');
    expect(within(composer().getByRole('list', { name: 'Attachments' })).getByRole('listitem').textContent).toContain('crash.log');
  });

  it('keeps the comments waiting to go with the next message, and sends them', async () => {
    const main = renderApp();
    main.publish('transcript', [{ kind: 'agent', id: 2, text: 'The login form retries twice.', streaming: false }], { sessionId: login.id });
    open('Fix login');
    const passage = await screen.findByText('The login form retries twice.');
    const range = document.createRange();
    range.selectNodeContents(passage);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    fireEvent.contextMenu(passage);
    fireEvent.click(within(screen.getByRole('menu', { name: 'Context menu' })).getByRole('menuitem', { name: 'Comment…' }));
    const dialog = screen.getByRole('dialog', { name: 'Comment on the conversation' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Comment' }), { target: { value: 'Why twice?' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add comment' }));
    window.getSelection()!.removeAllRanges();

    open('Write docs');
    expect(composer().queryByRole('list', { name: 'Comments' })).toBeNull();
    open('Fix login');
    expect(within(composer().getByRole('list', { name: 'Comments' })).getByRole('listitem').textContent).toContain('Why twice?');
    fireEvent.click(composer().getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(main.invoked.filter((i) => i.command === 'sessions.send').map((i) => i.params)).toEqual([
        { id: login.id, prompt: '', comments: [{ quote: 'The login form retries twice.', note: 'Why twice?' }] },
      ]),
    );
  });

  it('is gone once sent', async () => {
    const main = renderApp();
    open('Fix login');
    type('Look at the retry');
    fireEvent.click(composer().getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(main.invoked.some((i) => i.command === 'sessions.send')).toBe(true));
    await waitFor(() => expect(promptText(prompt())).toBe(''));
    open('Write docs');
    open('Fix login');
    expect(promptText(prompt())).toBe('');
  });
});

describe("New Session's draft", () => {
  const startNew = () => {
    fireEvent.click(screen.getByRole('button', { name: 'New' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New Session' }));
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Filter Projects' }), { key: 'Enter' });
  };

  it('is still there on starting a New Session again, after Settings and a Session', () => {
    renderApp();
    startNew();
    type('Add dark mode');
    fireEvent.change(composer().getByLabelText('Attach files or images'), { target: { files: [new File(['a'], 'mock.png', { type: 'image/png' })] } });
    fireEvent.click(inbox().getByRole('button', { name: 'Settings' }));
    open('Fix login');
    expect(promptText(prompt())).toBe('');
    startNew();
    expect(promptText(prompt())).toBe('Add dark mode');
    expect(within(composer().getByRole('list', { name: 'Attachments' })).getByRole('listitem').textContent).toContain('mock.png');
    expect((screen.getByRole('textbox', { name: 'Branch' }) as HTMLInputElement).value).toBe('loom/add-dark-mode');
  });

  it('is thrown away by Cancel', () => {
    renderApp();
    startNew();
    type('Add dark mode');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    startNew();
    expect(promptText(prompt())).toBe('');
  });

  it('is gone once a Session starts from it', async () => {
    const main = renderApp({ 'sessions.start': () => login });
    startNew();
    type('Add dark mode');
    fireEvent.change(composer().getByLabelText('Attach files or images'), { target: { files: [new File(['a'], 'mock.png', { type: 'image/png' })] } });
    fireEvent.click(composer().getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(main.invoked.some((i) => i.command === 'sessions.start')).toBe(true));
    await screen.findByRole('heading', { name: 'Fix login' });
    startNew();
    expect(promptText(prompt())).toBe('');
    expect(composer().queryByRole('list', { name: 'Attachments' })).toBeNull();
  });

  it("isn't given up by Esc when it comes back with text in it", () => {
    renderApp();
    startNew();
    type('Add dark mode');
    open('Fix login');
    startNew();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.getByRole('main', { name: 'New Session' })).toBeTruthy();
  });
});

describe('drafts in the sidebar', () => {
  const startNew = () => {
    fireEvent.click(screen.getByRole('button', { name: 'New' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New Session' }));
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Filter Projects' }), { key: 'Enter' });
  };
  const drafts = () => inbox().queryByRole('list', { name: 'Drafts' });
  const newSessionDraft = () => within(drafts()!).getByRole('button', { name: 'New Session draft' });
  const card = (title: string) => inbox().getByRole('listitem', { name: title });
  const draftMark = (title: string) => within(card(title)).queryByRole('img', { name: 'Draft' });

  it("lists a New Session's draft as soon as its composer holds text, and leads back to it with its picks", async () => {
    renderApp();
    startNew();
    expect(drafts()).toBeNull();
    type('Add dark mode');
    expect(newSessionDraft().textContent).toContain('Add dark mode');
    fireEvent.click(await screen.findByRole('radio', { name: /^Stay on/ }));
    fireEvent.change(composer().getByLabelText('Attach files or images'), { target: { files: [new File(['a'], 'mock.png', { type: 'image/png' })] } });
    open('Fix login');
    fireEvent.click(newSessionDraft());
    expect(screen.getByRole('main', { name: 'New Session' })).toBeTruthy();
    expect(promptText(prompt())).toBe('Add dark mode');
    expect(within(composer().getByRole('list', { name: 'Attachments' })).getByRole('listitem').textContent).toContain('mock.png');
    expect(screen.getByRole('radio', { name: /^Stay on/ }).getAttribute('aria-checked')).toBe('true');
  });

  it("keeps a New Session's picks when the form opens again from the New menu", async () => {
    renderApp();
    startNew();
    type('Add dark mode');
    fireEvent.click(await screen.findByRole('radio', { name: /^Stay on/ }));
    open('Fix login');
    startNew();
    expect(screen.getByRole('radio', { name: /^Stay on/ }).getAttribute('aria-checked')).toBe('true');
  });

  it('leaves a Page open when its draft is discarded from the sidebar', () => {
    renderApp();
    startNew();
    type('Add dark mode');
    fireEvent.click(inbox().getByRole('button', { name: 'Settings' }));
    fireEvent.click(within(drafts()!).getByRole('button', { name: 'Discard the draft' }));
    expect(drafts()).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy();
  });

  it("lists a New Session's draft that holds only an Attachment", () => {
    renderApp();
    startNew();
    fireEvent.change(composer().getByLabelText('Attach files or images'), { target: { files: [new File(['a'], 'mock.png', { type: 'image/png' })] } });
    expect(newSessionDraft().textContent).toContain('mock.png');
  });

  it("drops a New Session's draft once its composer is emptied, or Cancel throws it away", () => {
    renderApp();
    startNew();
    type('Add dark mode');
    type('');
    expect(drafts()).toBeNull();
    type('Add dark mode');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(drafts()).toBeNull();
  });

  it("discards a New Session's draft from the sidebar", () => {
    renderApp();
    startNew();
    type('Add dark mode');
    open('Fix login');
    fireEvent.click(within(drafts()!).getByRole('button', { name: 'Discard the draft' }));
    expect(drafts()).toBeNull();
    startNew();
    expect(promptText(prompt())).toBe('');
  });

  it("doesn't count a draft in the Inbox", () => {
    renderApp();
    startNew();
    type('Add dark mode');
    expect(within(inbox().getByRole('list', { name: 'Inbox' })).getAllByRole('listitem').map((item) => item.getAttribute('aria-label'))).toEqual(['Fix login', 'Write docs']);
    fireEvent.click(inbox().getByRole('button', { name: 'Collapse the Inbox' }));
    expect(screen.getByRole('button', { name: 'Show the Inbox' }).getAttribute('aria-description')).toBe('2 in the Inbox');
  });

  it("marks a Session left with an unsent prompt, until it's emptied", () => {
    renderApp();
    open('Fix login');
    type('Look at the retry');
    expect(draftMark('Fix login')).toBeNull();
    open('Write docs');
    expect(draftMark('Fix login')).toBeTruthy();
    expect(draftMark('Write docs')).toBeNull();
    open('Fix login');
    type('');
    open('Write docs');
    expect(draftMark('Fix login')).toBeNull();
  });

  it('marks a Session left with only an Attachment', () => {
    renderApp();
    open('Fix login');
    fireEvent.change(composer().getByLabelText('Attach files or images'), { target: { files: [new File(['panic\n'], 'crash.log', { type: 'text/plain' })] } });
    open('Write docs');
    expect(draftMark('Fix login')).toBeTruthy();
  });

  it('unmarks a Session once its message is sent', async () => {
    const main = renderApp();
    open('Fix login');
    type('Look at the retry');
    fireEvent.click(composer().getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(main.invoked.some((i) => i.command === 'sessions.send')).toBe(true));
    await waitFor(() => expect(promptText(prompt())).toBe(''));
    open('Write docs');
    expect(draftMark('Fix login')).toBeNull();
  });
});

describe("a Session tree's draft", () => {
  it('shows on the folded tree that holds the Session left with it', () => {
    const notes: Session = { ...session(3, 'Release notes'), parentId: login.id, treeId: login.id };
    const main = new FakeMain({ projects: [loom], sessions: [login, notes, docs] });
    render(
      <ApiProvider api={main}>
        <App />
      </ApiProvider>,
    );
    open('Release notes');
    type('Mention the fix');
    open('Write docs');
    const head = inbox().getByRole('button', { name: /^Fix login/, expanded: true });
    expect(within(head).queryByRole('img', { name: 'Draft' })).toBeNull();
    fireEvent.click(head);
    expect(head.getAttribute('aria-expanded')).toBe('false');
    expect(within(head).getByRole('img', { name: 'Draft' })).toBeTruthy();
  });
});
