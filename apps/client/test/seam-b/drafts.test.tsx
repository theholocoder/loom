import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { Project, Session } from '../../src/shared/api';
import { fromTheNewMenu, pickedProject, startNewSession } from './new-session';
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
  it('is still there on starting a New Session again, after Settings and a Session', () => {
    renderApp();
    startNewSession();
    type('Add dark mode');
    fireEvent.change(composer().getByLabelText('Attach files or images'), { target: { files: [new File(['a'], 'mock.png', { type: 'image/png' })] } });
    fireEvent.click(inbox().getByRole('button', { name: 'Settings' }));
    open('Fix login');
    expect(promptText(prompt())).toBe('');
    startNewSession();
    expect(promptText(prompt())).toBe('Add dark mode');
    expect(within(composer().getByRole('list', { name: 'Attachments' })).getByRole('listitem').textContent).toContain('mock.png');
    expect((screen.getByRole('textbox', { name: 'Branch' }) as HTMLInputElement).value).toBe('loom/add-dark-mode');
  });

  it('is thrown away by Discard draft', () => {
    renderApp();
    startNewSession();
    type('Add dark mode');
    fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }));
    startNewSession();
    expect(promptText(prompt())).toBe('');
  });

  it('is gone once a Session starts from it', async () => {
    const main = renderApp({ 'sessions.start': () => login });
    startNewSession();
    type('Add dark mode');
    fireEvent.change(composer().getByLabelText('Attach files or images'), { target: { files: [new File(['a'], 'mock.png', { type: 'image/png' })] } });
    fireEvent.click(composer().getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(main.invoked.some((i) => i.command === 'sessions.start')).toBe(true));
    await screen.findByRole('heading', { name: 'Fix login' });
    startNewSession();
    expect(promptText(prompt())).toBe('');
    expect(composer().queryByRole('list', { name: 'Attachments' })).toBeNull();
  });

  it("isn't given up by Esc when it comes back with text in it", () => {
    renderApp();
    startNewSession();
    type('Add dark mode');
    open('Fix login');
    startNewSession();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.getByRole('main', { name: 'New Session' })).toBeTruthy();
  });
});

describe("discarding New Session's draft", () => {
  const web: Project = { ...loom, id: 2, name: 'web', checkout: { environmentId: 'native', path: '/home/dev/web' } };
  const issue = { number: 31, title: 'Fix the login bug', body: '', url: 'https://github.com/theholocoder/loom/issues/31' };
  const form = () => screen.queryByRole('main', { name: 'New Session' });
  const attachMock = () => fireEvent.change(composer().getByLabelText('Attach files or images'), { target: { files: [new File(['a'], 'mock.png', { type: 'image/png' })] } });
  const attached = () => composer().queryByRole('list', { name: 'Attachments' })?.textContent ?? '';
  const discard = () => fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }));
  const undo = () => fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  const replacing = () => screen.queryByRole('alertdialog', { name: 'Replace your unsent prompt?' });
  const answer = (name: string) => fireEvent.click(within(replacing()!).getByRole('button', { name }));
  const renderTwo = () => {
    const main = new FakeMain({ projects: [loom, web], sessions: [login, docs] }, { 'projects.issues': () => [issue] });
    render(
      <ApiProvider api={main}>
        <App />
      </ApiProvider>,
    );
    return main;
  };

  it('is offered with text or files in the form, which only cancels without any', () => {
    renderApp();
    startNewSession();
    expect(screen.queryByRole('button', { name: 'Discard draft' })).toBeNull();
    type('Add dark mode');
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    type('');
    attachMock();
    expect(screen.getByRole('button', { name: 'Discard draft' })).toBeTruthy();
    fireEvent.click(composer().getByRole('button', { name: 'Remove mock.png' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(form()).toBeNull();
    expect(screen.queryByText('Draft discarded')).toBeNull();
  });

  it('can be undone, the form coming back with its text, files and picks', async () => {
    renderTwo();
    open('Fix login');
    const pane = startNewSession();
    fireEvent.click(within(pane).getByRole('button', { name: 'Project' }));
    fireEvent.click(screen.getByRole('option', { name: 'web' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Link an issue…' }));
    fireEvent.click(await screen.findByRole('option', { name: /Fix the login bug/ }));
    fireEvent.change(within(pane).getByRole('textbox', { name: 'Branch' }), { target: { value: 'loom/mine' } });
    type('Add dark mode');
    attachMock();

    discard();
    expect(form()).toBeNull();
    expect(screen.getByRole('heading', { name: 'Fix login' })).toBeTruthy();
    expect(screen.getByText('Draft discarded')).toBeTruthy();

    undo();
    const back = await screen.findByRole('main', { name: 'New Session' });
    expect(promptText(prompt())).toBe('Add dark mode');
    expect(attached()).toContain('mock.png');
    expect(pickedProject(back)).toBe('web');
    expect(within(back).getByTitle(issue.url).textContent).toContain('#31 Fix the login bug');
    expect((within(back).getByRole('textbox', { name: 'Branch' }) as HTMLInputElement).value).toBe('loom/mine');
    fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }));
    expect(screen.getByRole('heading', { name: 'Fix login' })).toBeTruthy();
  });

  it('from the sidebar can be undone too, staying where the user is', async () => {
    renderApp();
    startNewSession();
    type('Add dark mode');
    open('Fix login');
    fireEvent.click(inbox().getByRole('button', { name: 'Discard the draft' }));
    undo();
    await waitFor(() => expect(inbox().getByRole('button', { name: 'New Session draft' })).toBeTruthy());
    expect(form()).toBeNull();
  });

  it('asks on Undo before it replaces another prompt typed since', async () => {
    renderApp();
    startNewSession();
    type('Add dark mode');
    discard();
    startNewSession();
    type('Something newer');
    undo();
    await waitFor(() => expect(replacing()).toBeTruthy());
    expect(promptText(prompt())).toBe('Something newer');
    answer('Replace');
    expect(promptText(prompt())).toBe('Add dark mode');
  });

  it('can still be undone after refusing to replace the prompt typed since, which gets the focus back', async () => {
    renderApp();
    startNewSession();
    type('Add dark mode');
    discard();
    startNewSession();
    type('Something newer');
    prompt().focus();
    screen.getByRole('button', { name: 'Undo' }).focus();
    undo();
    await waitFor(() => expect(replacing()).toBeTruthy());
    expect(fireEvent.keyDown(document.activeElement!, { key: 'Escape' })).toBe(false);
    expect(replacing()).toBeNull();
    expect(promptText(prompt())).toBe('Something newer');
    expect(document.activeElement).toBe(prompt());

    undo();
    await waitFor(() => expect(replacing()).toBeTruthy());
    answer('Replace');
    expect(promptText(prompt())).toBe('Add dark mode');
  });

  it('fills the empty form opened since, on Undo', async () => {
    renderApp();
    startNewSession();
    type('Add dark mode');
    discard();
    startNewSession();
    undo();
    await waitFor(() => expect(promptText(prompt())).toBe('Add dark mode'));
  });
});

describe("opening the form over New Session's draft", () => {
  const web: Project = { ...loom, id: 2, name: 'web', checkout: { environmentId: 'native', path: '/home/dev/web' } };
  const webSession: Session = { ...session(3, 'Fix the header'), projectId: web.id, updatedAt: 9 };
  const issue = { number: 31, title: 'Fix the login bug', body: '', url: 'https://github.com/theholocoder/loom/issues/31' };
  const replacing = () => screen.queryByRole('alertdialog', { name: 'Replace your unsent prompt?' });
  const answer = (name: string) => fireEvent.click(within(replacing()!).getByRole('button', { name }));
  const pane = () => screen.getByRole('main', { name: 'New Session' });
  const fromIssueIn = (name: string) => {
    fromTheNewMenu('New Session from an issue…');
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter Projects' }), { target: { value: name } });
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Filter Projects' }), { key: 'Enter' });
  };
  const draftInLoom = () => {
    render(
      <ApiProvider api={new FakeMain({ projects: [loom, web], sessions: [login, webSession] }, { 'projects.issues': () => [issue] })}>
        <App />
      </ApiProvider>,
    );
    open('Fix login');
    fireEvent.click(within(startNewSession()).getByRole('radio', { name: 'Checkout' }));
    type('Add dark mode');
    open('Fix the header');
  };
  const expectDraft = () => {
    expect(promptText(prompt())).toBe('Add dark mode');
    expect(pickedProject(pane())).toBe('loom');
    expect(within(pane()).getByRole('radio', { name: 'Checkout' }).getAttribute('aria-checked')).toBe('true');
  };

  it.each([
    ['the + button', () => void startNewSession()],
    ['Ctrl N', () => void fireEvent.keyDown(document.body, { key: 'n', ctrlKey: true })],
  ])('with %s, shows it as it was left, even from a Session of another Project', (_, start) => {
    draftInLoom();
    start();
    expect(replacing()).toBeNull();
    expectDraft();
  });

  it('from an issue of another Project, asks first, and starts afresh once told to', async () => {
    draftInLoom();
    fromIssueIn('web');
    answer('Cancel');
    expect(screen.queryByRole('main', { name: 'New Session' })).toBeNull();
    startNewSession();
    expectDraft();

    fromIssueIn('web');
    answer('Replace');
    expect(promptText(prompt())).toBe('');
    expect(pickedProject(pane())).toBe('web');
    expect(await screen.findByRole('listbox', { name: 'Open issues' })).toBeTruthy();
  });

  it('from an issue of its own Project, keeps it and lists the issues, unless it already has one', async () => {
    draftInLoom();
    fromIssueIn('loom');
    expect(replacing()).toBeNull();
    expectDraft();
    fireEvent.click(await screen.findByRole('option', { name: /Fix the login bug/ }));

    fromIssueIn('loom');
    expect(replacing()).toBeTruthy();
  });

  it("on a Session's working copy, asks first", () => {
    draftInLoom();
    fireEvent.contextMenu(inbox().getByRole('listitem', { name: 'Fix login' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New Session in this worktree' }));
    answer('Replace');
    expect(promptText(prompt())).toBe('');
    expect(within(pane()).getByRole('button', { name: 'Existing branch' }).textContent).toBe('loom/s1');
  });

  it('keeps showing its files while the working copy waits for a branch', () => {
    renderApp({ 'projects.branches': () => ({ bases: [{ name: 'main', remote: false }], existing: [{ name: 'spike', remote: false }], worktrees: [] }) });
    startNewSession();
    fireEvent.change(composer().getByLabelText('Attach files or images'), { target: { files: [new File(['a'], 'mock.png', { type: 'image/png' })] } });
    fireEvent.click(screen.getByRole('radio', { name: 'Existing branch' }));
    expect(composer().getByRole('list', { name: 'Attachments' }).textContent).toContain('mock.png');
    expect((composer().getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('drafts in the sidebar', () => {
  const drafts = () => inbox().queryByRole('list', { name: 'Drafts' });
  const newSessionDraft = () => within(drafts()!).getByRole('button', { name: 'New Session draft' });
  const card = (title: string) => inbox().getByRole('listitem', { name: title });
  const draftMark = (title: string) => within(card(title)).queryByRole('img', { name: 'Draft' });

  it("lists a New Session's draft as soon as its composer holds text, and leads back to it with its picks", async () => {
    renderApp();
    startNewSession();
    expect(drafts()).toBeNull();
    type('Add dark mode');
    expect(newSessionDraft().textContent).toContain('Add dark mode');
    fireEvent.click(await screen.findByRole('radio', { name: /^Checkout/ }));
    fireEvent.change(composer().getByLabelText('Attach files or images'), { target: { files: [new File(['a'], 'mock.png', { type: 'image/png' })] } });
    open('Fix login');
    fireEvent.click(newSessionDraft());
    expect(screen.getByRole('main', { name: 'New Session' })).toBeTruthy();
    expect(promptText(prompt())).toBe('Add dark mode');
    expect(within(composer().getByRole('list', { name: 'Attachments' })).getByRole('listitem').textContent).toContain('mock.png');
    expect(screen.getByRole('radio', { name: /^Checkout/ }).getAttribute('aria-checked')).toBe('true');
  });

  it("keeps a New Session's picks when the form opens again from the New menu", async () => {
    renderApp();
    startNewSession();
    type('Add dark mode');
    fireEvent.click(await screen.findByRole('radio', { name: /^Checkout/ }));
    open('Fix login');
    startNewSession();
    expect(screen.getByRole('radio', { name: /^Checkout/ }).getAttribute('aria-checked')).toBe('true');
  });

  it('leaves a Page open when its draft is discarded from the sidebar', () => {
    renderApp();
    startNewSession();
    type('Add dark mode');
    fireEvent.click(inbox().getByRole('button', { name: 'Settings' }));
    fireEvent.click(within(drafts()!).getByRole('button', { name: 'Discard the draft' }));
    expect(drafts()).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy();
  });

  it("lists a New Session's draft that holds only an Attachment", () => {
    renderApp();
    startNewSession();
    fireEvent.change(composer().getByLabelText('Attach files or images'), { target: { files: [new File(['a'], 'mock.png', { type: 'image/png' })] } });
    expect(newSessionDraft().textContent).toContain('mock.png');
  });

  it("drops a New Session's draft once its composer is emptied, or Discard draft throws it away", () => {
    renderApp();
    startNewSession();
    type('Add dark mode');
    type('');
    expect(drafts()).toBeNull();
    type('Add dark mode');
    fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }));
    expect(drafts()).toBeNull();
  });

  it("discards a New Session's draft from the sidebar", () => {
    renderApp();
    startNewSession();
    type('Add dark mode');
    open('Fix login');
    fireEvent.click(within(drafts()!).getByRole('button', { name: 'Discard the draft' }));
    expect(drafts()).toBeNull();
    startNewSession();
    expect(promptText(prompt())).toBe('');
  });

  it("doesn't count a draft in the Inbox", () => {
    renderApp();
    startNewSession();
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
