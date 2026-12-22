import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { AgentCommand, Attachment, Project, SendResult, Session, SubagentType } from '../../src/shared/api';
import { openFromSidebar } from './sidebar';
import { FakeMain } from './fake-main';
import { promptText, selectIn, typeAtCaret, typeIn } from './prompt';

vi.mock('@pierre/diffs/react', () => ({
  File: ({ file, options }: { file: { name: string; contents: string }; options: { theme: string } }) => (
    <pre data-testid="highlighted" data-name={file.name} data-theme-name={options.theme}>
      {file.contents}
    </pre>
  ),
}));

afterEach(cleanup);

function renderApp(main: FakeMain) {
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  return main;
}

const project: Project = {
  id: 1,
  name: 'billing-api',
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/billing-api' },
  forge: { state: 'available', checking: false, kind: 'github', repository: 'acme/billing-api' },
};

const finished: Session = {
  id: 7,
  projectId: 1,
  title: 'Fix the timeout',
  workingCopy: { kind: 'checkout', path: '/home/dev/billing-api' },
  agent: 'OpenCode',
  status: 'waiting',
  waitingReason: 'finished',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};

function openSession(main: FakeMain, session: Session = finished) {
  renderApp(main);
  openFromSidebar(session.title);
  const composer = within(screen.getByRole('form', { name: 'Composer' }));
  const prompt = composer.getByRole('textbox', { name: 'Prompt' });
  return { composer, prompt };
}

function type(prompt: HTMLElement, text: string) {
  typeIn(prompt, text);
}

describe('attachments in the composer', () => {
  it('attaches chosen files, shows them as chips, and sends their content with the prompt', async () => {
    const main = new FakeMain({ projects: [project], sessions: [finished] });
    const { composer, prompt } = openSession(main);

    const input = composer.getByLabelText('Attach files or images') as HTMLInputElement;
    const log = new File(['panic: timeout\n'], 'crash.log', { type: 'text/plain' });
    const shot = new File([new Uint8Array([1, 2, 3])], 'screenshot.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [log, shot] } });

    const chips = within(composer.getByRole('list', { name: 'Attachments' }));
    expect(chips.getAllByRole('listitem').map((li) => li.textContent)).toEqual([expect.stringContaining('crash.log'), expect.stringContaining('screenshot.png')]);
    fireEvent.click(chips.getByRole('button', { name: 'Remove screenshot.png' }));
    type(prompt, 'Why?');
    fireEvent.click(composer.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(main.invoked.some((i) => i.command === 'sessions.send')).toBe(true));
    const sent = main.invoked.find((i) => i.command === 'sessions.send')!.params as { prompt: string; attachments: Array<{ name: string; mimeType: string; data: Uint8Array }> };
    expect(sent.prompt).toBe('Why?');
    expect(sent.attachments.map(({ name, mimeType }) => ({ name, mimeType }))).toEqual([{ name: 'crash.log', mimeType: 'text/plain' }]);
    expect(new TextDecoder().decode(sent.attachments[0]!.data)).toBe('panic: timeout\n');
    await waitFor(() => expect(composer.queryByRole('list', { name: 'Attachments' })).toBeNull());
  });

  it('sends the path of a file that has one, rather than its content', async () => {
    const main = new FakeMain({ projects: [project], sessions: [finished] });
    const { composer, prompt } = openSession(main);
    const dump = new File(['insert;\n'], 'dump.sql', { type: 'application/sql' });
    main.paths.set(dump, '/home/dev/Downloads/dump.sql');

    fireEvent.change(composer.getByLabelText('Attach files or images'), { target: { files: [dump] } });
    type(prompt, 'Load it');
    fireEvent.click(composer.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(main.invoked.some((i) => i.command === 'sessions.send')).toBe(true));
    const sent = main.invoked.find((i) => i.command === 'sessions.send')!.params as { attachments: unknown[] };
    expect(sent.attachments).toEqual([{ name: 'dump.sql', mimeType: 'application/sql', path: '/home/dev/Downloads/dump.sql' }]);
  });

  it('turns down a file too big to attach as soon as it is attached, and keeps the rest', () => {
    const main = new FakeMain({ projects: [project], sessions: [finished] });
    const { composer, prompt } = openSession(main);
    const sized = (name: string, size: number) => {
      const file = new File(['x'], name);
      Object.defineProperty(file, 'size', { value: size });
      return file;
    };
    const video = sized('capture.mp4', 1024 * 1024 * 1024 + 1);
    main.paths.set(video, '/home/dev/capture.mp4');
    const trace = sized('trace.bin', 600 * 1024 * 1024);
    main.paths.set(trace, '/home/dev/trace.bin');

    fireEvent.change(composer.getByLabelText('Attach files or images'), { target: { files: [video, trace] } });
    fireEvent.paste(prompt, { clipboardData: { files: [sized('image.png', 32 * 1024 * 1024 + 1)] } });

    const chips = within(composer.getByRole('list', { name: 'Attachments' }));
    expect(chips.getAllByRole('listitem').map((li) => li.textContent)).toEqual([expect.stringContaining('trace.bin')]);
    expect(composer.getByRole('alert').textContent).toBe('"image.png" is over 32 MB, too big to attach.');
  });

  it('refers to each pasted image where it was pasted, under a name of its own, and sends it under that name', async () => {
    const main = new FakeMain({ projects: [project], sessions: [finished] });
    const { composer, prompt } = openSession(main);
    const screenshot = () => new File([new Uint8Array([1])], 'image.png', { type: 'image/png' });

    type(prompt, 'The error: ');
    fireEvent.paste(prompt, { clipboardData: { files: [screenshot()] } });
    type(prompt, `${promptText(prompt)} then after a reload: `);
    fireEvent.paste(prompt, { clipboardData: { files: [screenshot()] } });

    expect(promptText(prompt)).toBe('The error: [image.png] then after a reload: [image-2.png]');
    const chips = within(composer.getByRole('list', { name: 'Attachments' }));
    expect(chips.getAllByRole('listitem').map((li) => li.textContent)).toEqual([expect.stringContaining('image.png'), expect.stringContaining('image-2.png')]);
    fireEvent.click(composer.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(main.invoked.some((i) => i.command === 'sessions.send')).toBe(true));
    const sent = main.invoked.find((i) => i.command === 'sessions.send')!.params as { prompt: string; attachments: Array<{ name: string }> };
    expect(sent.prompt).toBe('The error: [image.png] then after a reload: [image-2.png]');
    expect(sent.attachments.map(({ name }) => name)).toEqual(['image.png', 'image-2.png']);
  });

  it('refers to several files pasted at once, separated by spaces', () => {
    const main = new FakeMain({ projects: [project], sessions: [finished] });
    const { prompt } = openSession(main);

    type(prompt, 'See ');
    fireEvent.paste(prompt, {
      clipboardData: { files: [new File(['a'], 'before.png', { type: 'image/png' }), new File(['b'], 'after.png', { type: 'image/png' })] },
    });

    expect(promptText(prompt)).toBe('See [before.png] [after.png]');
  });

  it('names a file pasted while a send is going against the ones sent, so that they still differ if it fails', async () => {
    let fail!: (error: Error) => void;
    const main = new FakeMain({ projects: [project], sessions: [finished] }, { 'sessions.send': () => new Promise<SendResult>((_, reject) => (fail = reject)) });
    const { composer, prompt } = openSession(main);
    const screenshot = () => new File([new Uint8Array([1])], 'image.png', { type: 'image/png' });

    fireEvent.paste(prompt, { clipboardData: { files: [screenshot()] } });
    fireEvent.click(composer.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(main.invoked.some((i) => i.command === 'sessions.send')).toBe(true));
    fireEvent.paste(prompt, { clipboardData: { files: [screenshot()] } });
    fail(new Error('offline'));

    await waitFor(() => expect(promptText(prompt)).toBe('[image.png]\n[image-2.png]'));
    const chips = within(composer.getByRole('list', { name: 'Attachments' }));
    expect(chips.getAllByRole('listitem').map((li) => li.textContent)).toEqual([expect.stringContaining('image.png'), expect.stringContaining('image-2.png')]);
  });

  it("removes a pasted image's reference from the prompt with its chip", () => {
    const main = new FakeMain({ projects: [project], sessions: [finished] });
    const { composer, prompt } = openSession(main);

    type(prompt, 'Look: ');
    fireEvent.paste(prompt, { clipboardData: { files: [new File([new Uint8Array([1])], 'image.png', { type: 'image/png' })] } });
    type(prompt, `${promptText(prompt)} and fix it`);
    fireEvent.click(composer.getByRole('button', { name: 'Remove image.png' }));

    expect(promptText(prompt)).toBe('Look: and fix it');
    expect(composer.queryByRole('list', { name: 'Attachments' })).toBeNull();
  });

  it("shows what a sent message had attached, and a queued message's attachments", () => {
    const attachment = { name: 'crash.log', mimeType: 'text/plain', size: 2048, hash: 'ab'.repeat(32) };
    const working: Session = { ...finished, status: 'working', waitingReason: undefined, queue: [{ id: 3, text: 'And this', attachments: [attachment] }] };
    const main = new FakeMain({ projects: [project], sessions: [working] });
    main.publish('transcript', [{ kind: 'user', id: 0, text: 'Why?', attachments: [attachment] }], { sessionId: working.id });
    renderApp(main);
    fireEvent.click(screen.getByRole('button', { name: 'Working' }));
    openFromSidebar(working.title);

    const conversation = within(screen.getByRole('log', { name: 'Conversation' }));
    expect(within(conversation.getByRole('list', { name: 'Attachments' })).getByRole('listitem').textContent).toBe('crash.log2 KB');
    expect(within(screen.getByRole('list', { name: 'Queued messages' })).getByLabelText('1 attached')).toBeTruthy();
  });
});

describe('attachment previews', () => {
  const sent = { name: 'screenshot.png', mimeType: 'image/png', size: 3, hash: 'ab'.repeat(32) };

  function openSent(attachments: Attachment[], read: (params: { id: number; name: string; hash: string }) => Uint8Array) {
    const main = new FakeMain({ projects: [project], sessions: [finished] }, { 'sessions.attachment': read });
    main.publish('transcript', [{ kind: 'user', id: 0, text: 'Why?', attachments }], { sessionId: finished.id });
    openSession(main);
    const chips = within(within(screen.getByRole('log', { name: 'Conversation' })).getByRole('list', { name: 'Attachments' }));
    return { main, chips };
  }


  it('shows an image sent with a message, and no preview of any other file', async () => {
    const { main, chips } = openSent([sent, { ...sent, name: 'logs.zip', mimeType: 'application/zip' }], () => new Uint8Array([1, 2, 3]));

    const image = (await chips.findByRole('img', { name: 'Preview of screenshot.png' })) as HTMLImageElement;
    expect(image.src).toMatch(/^blob:/);
    expect(chips.getAllByRole('img')).toHaveLength(1);
    expect(chips.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['screenshot.png3 B', 'logs.zip3 B']);
    expect(main.calls('sessions.attachment')).toEqual([{ id: finished.id, name: 'screenshot.png', hash: sent.hash }]);
  });

  it('leaves an image too big to preview as a plain chip', () => {
    const { main, chips } = openSent([{ ...sent, size: 10 * 1024 * 1024 + 1 }], () => new Uint8Array([1]));

    expect(chips.queryByLabelText('Preview of screenshot.png')).toBeNull();
    expect(main.calls('sessions.attachment')).toEqual([]);
  });

  it('goes back to a plain chip when the image is gone', async () => {
    const { chips } = openSent([sent], () => {
      throw new Error('gone');
    });

    await waitFor(() => expect(chips.getByRole('listitem').className).toBe('chip'));
    expect(chips.getByRole('listitem').textContent).toBe('screenshot.png3 B');
  });

  it('goes back to a plain chip when the image cannot be shown', async () => {
    const { chips } = openSent([sent], () => new Uint8Array([1]));

    fireEvent.error(await chips.findByRole('img'));

    expect(chips.queryByRole('img')).toBeNull();
    expect(chips.getByRole('listitem').textContent).toBe('screenshot.png3 B');
  });

  it('shows the start of a text file, whatever media type it came with', async () => {
    const { chips } = openSent([{ ...sent, name: 'timeout.ts', mimeType: 'video/mp2t' }], () => new TextEncoder().encode('const timeout = 30;'));

    expect((await chips.findByRole('button', { name: 'Open timeout.ts' })).textContent).toBe('const timeout = 30;');
  });

  it.each(['Dockerfile', 'gitignore', 'docs.rst'])('shows the start of %s, text with no media type', async (name) => {
    const { chips } = openSent([{ ...sent, name, mimeType: 'application/octet-stream' }], () => new TextEncoder().encode('some text'));

    expect((await chips.findByRole('button', { name: `Open ${name}` })).textContent).toBe('some text');
  });

  it.each([
    ['not text', new Uint8Array([0xff, 0xfe, 0x00])],
    ['binary', new Uint8Array([65, 0, 66])],
  ])('goes back to a plain chip when a text file is %s', async (_, data) => {
    const { chips } = openSent([{ ...sent, name: 'crash.log', mimeType: 'text/plain' }], () => data);

    await waitFor(() => expect(chips.getByRole('listitem').className).toBe('chip'));
    expect(chips.queryByRole('button')).toBeNull();
  });

  it('opens an image over the app, and closes it on Escape, back on its preview', async () => {
    const { chips } = openSent([sent], () => new Uint8Array([1]));
    const open = await chips.findByRole('button', { name: 'Open screenshot.png' });

    fireEvent.click(open);

    const dialog = screen.getByRole('dialog', { name: 'screenshot.png' });
    expect((within(dialog).getByRole('img', { name: 'screenshot.png' }) as HTMLImageElement).src).toMatch(/^blob:/);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(open);
  });

  it('goes through the attachments that have a preview, by the arrows and the arrow keys, and stops at each end', async () => {
    const { chips } = openSent(
      [
        { ...sent, name: 'first.png', hash: 'a'.repeat(64) },
        { ...sent, name: 'archive.zip', mimeType: 'application/zip', hash: 'b'.repeat(64) },
        { ...sent, name: 'crash.log', mimeType: 'text/plain', hash: 'c'.repeat(64) },
        { ...sent, name: 'last.png', hash: 'd'.repeat(64) },
      ],
      () => new TextEncoder().encode('panic'),
    );
    const open = await chips.findByRole('button', { name: 'Open first.png' });
    await chips.findByRole('button', { name: 'Open crash.log' });
    await chips.findByRole('button', { name: 'Open last.png' });
    const press = (key: string, modifiers = {}) => fireEvent.keyDown(document.activeElement!, { key, ...modifiers });
    const shows = (name: string, position: string) => expect(within(screen.getByRole('dialog', { name })).getByText(position)).toBeTruthy();

    fireEvent.click(open);
    shows('first.png', '1 / 3');
    press('ArrowLeft');
    shows('first.png', '1 / 3');
    press('ArrowRight', { altKey: true });
    shows('first.png', '1 / 3');

    press('ArrowRight');
    shows('crash.log', '2 / 3');
    fireEvent.click(screen.getByRole('button', { name: 'Next attachment' }));
    shows('last.png', '3 / 3');
    expect(screen.getByRole('button', { name: 'Next attachment' }).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Next attachment' }));
    shows('last.png', '3 / 3');
    fireEvent.click(screen.getByRole('button', { name: 'Previous attachment' }));
    shows('crash.log', '2 / 3');

    press('Escape');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(open);
  });

  it('has no arrows on an attachment alone in its message', async () => {
    const { chips } = openSent([sent], () => new Uint8Array([1]));

    fireEvent.click(await chips.findByRole('button', { name: 'Open screenshot.png' }));

    expect(screen.queryByRole('button', { name: 'Next attachment' })).toBeNull();
    expect(screen.queryByText('1 / 1')).toBeNull();
  });

  it('opens the whole of a text file, and closes it by its button or a press beside it, not a selection ending there', async () => {
    const text = `${'line\n'.repeat(1000)}the end`;
    const { chips } = openSent([{ ...sent, name: 'crash.log', mimeType: 'text/plain', size: text.length }], () => new TextEncoder().encode(text));
    const open = await chips.findByRole('button', { name: 'Open crash.log' });

    fireEvent.click(open);
    expect(within(screen.getByRole('dialog', { name: 'crash.log' })).getByText(/the end$/).textContent).toBe(text);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(open);
    const beside = document.querySelector('.scrim')!;
    fireEvent.mouseDown(screen.getByText(/the end$/));
    fireEvent.mouseUp(beside);
    fireEvent.click(beside);
    expect(screen.getByRole('dialog', { name: 'crash.log' })).toBeTruthy();
    expect(fireEvent.mouseDown(beside)).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('highlights the code of a text file opened, in the colours of the theme', async () => {
    const { chips } = openSent([{ ...sent, name: 'timeout.ts', mimeType: 'video/mp2t' }], () => new TextEncoder().encode('const timeout = 30;'));

    fireEvent.click(await chips.findByRole('button', { name: 'Open timeout.ts' }));

    const code = screen.getByTestId('highlighted');
    expect(code.dataset).toMatchObject({ name: 'timeout.ts', themeName: 'github-dark' });
    expect(code.textContent).toBe('const timeout = 30;');
  });

  it('shows a text file too long to highlight as plain text', async () => {
    const text = 'x'.repeat(200_001);
    const { chips } = openSent([{ ...sent, name: 'bundle.js', mimeType: 'text/javascript', size: text.length }], () => new TextEncoder().encode(text));

    fireEvent.click(await chips.findByRole('button', { name: 'Open bundle.js' }));

    expect(screen.queryByTestId('highlighted')).toBeNull();
    expect(within(screen.getByRole('dialog', { name: 'bundle.js' })).getByText(text)).toBeTruthy();
  });

  it('opens a file about to be sent', async () => {
    const { composer } = openSession(new FakeMain({ projects: [project], sessions: [finished] }));
    fireEvent.change(composer.getByLabelText('Attach files or images'), { target: { files: [new File(['panic'], 'crash.log', { type: 'text/plain' })] } });

    fireEvent.click(await composer.findByRole('button', { name: 'Open crash.log' }));

    const dialog = screen.getByRole('dialog', { name: 'crash.log' });
    expect(within(dialog).getByText('panic')).toBeTruthy();
    fireEvent.drop(dialog, { dataTransfer: { files: [new File(['b'], 'behind.txt', { type: 'text/plain' })] } });
    expect(composer.queryByText('behind.txt')).toBeNull();
  });

  it('shows an image about to be sent, until it is removed', async () => {
    const { composer } = openSession(new FakeMain({ projects: [project], sessions: [finished] }));

    const shot = new File([new Uint8Array([1])], 'screenshot.png', { type: 'image/png' });
    fireEvent.change(composer.getByLabelText('Attach files or images'), { target: { files: [shot] } });

    expect(((await composer.findByRole('img', { name: 'Preview of screenshot.png' })) as HTMLImageElement).src).toMatch(/^blob:/);
    fireEvent.click(composer.getByRole('button', { name: 'Remove screenshot.png' }));
    expect(composer.queryByRole('img')).toBeNull();
  });
});

describe('attachments when starting a Session', () => {
  it('go with the first prompt', async () => {
    const main = new FakeMain({ projects: [project] }, { 'sessions.start': () => finished });
    renderApp(main);
    fireEvent.click(screen.getByRole('button', { name: 'New' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New Session' }));
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Filter Projects' }), { key: 'Enter' });
    const composer = within(screen.getByRole('form', { name: 'Composer' }));

    fireEvent.change(composer.getByLabelText('Attach files or images'), { target: { files: [new File(['a,b\n'], 'rows.csv', { type: 'text/csv' })] } });
    typeIn(composer.getByRole('textbox', { name: 'Prompt' }), 'Import these');
    fireEvent.click(composer.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(main.invoked.some((i) => i.command === 'sessions.start')).toBe(true));
    const params = main.invoked.find((i) => i.command === 'sessions.start')!.params as { prompt: string; attachments: Array<{ name: string; data: Uint8Array }> };
    expect(params.prompt).toBe('Import these');
    expect(params.attachments.map((a) => [a.name, new TextDecoder().decode(a.data)])).toEqual([['rows.csv', 'a,b\n']]);
  });
});

describe('@-mentions', () => {
  it("suggests, when starting a new worktree, the files of the branch it starts from", async () => {
    const main = new FakeMain({ projects: [project] }, { 'projects.files': () => ['README.md'], 'projects.branches': () => ({ defaultBase: { name: 'trunk', remote: true }, bases: [{ name: 'trunk', remote: true }], existing: [], worktrees: [] }) });
    renderApp(main);
    fireEvent.click(screen.getByRole('button', { name: 'New' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New Session' }));
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Filter Projects' }), { key: 'Enter' });
    const composer = within(screen.getByRole('form', { name: 'Composer' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Branch from' }).textContent).toBe('origin/trunk'));

    type(composer.getByRole('textbox', { name: 'Prompt' }), 'See @READ');

    await composer.findByRole('option', { name: 'README.md' });
    expect(main.invoked.find((i) => i.command === 'projects.files')?.params).toEqual({ id: project.id, ref: 'origin/trunk' });
  });

  const files = ['README.md', 'src/billing/invoice.ts', 'src/billing/refund.ts', 'test/invoice.test.ts'];

  it("suggests the working copy's files as the user types after @, and puts the one picked in the prompt", async () => {
    const main = new FakeMain({ projects: [project], sessions: [finished] }, { 'sessions.files': () => files });
    const { composer, prompt } = openSession(main);

    type(prompt, 'Look at @invo');

    const suggestions = within(await composer.findByRole('listbox', { name: 'Files and Subagents' }));
    await waitFor(() => expect(suggestions.getAllByRole('option').map((o) => o.textContent)).toEqual(['src/billing/invoice.ts', 'test/invoice.test.ts']));
    expect(main.invoked.find((i) => i.command === 'sessions.files')?.params).toEqual({ id: finished.id });
    fireEvent.keyDown(prompt, { key: 'ArrowDown' });
    fireEvent.keyDown(prompt, { key: 'Enter' });

    expect(promptText(prompt)).toBe('Look at @test/invoice.test.ts ');
    expect(composer.queryByRole('listbox', { name: 'Files and Subagents' })).toBeNull();
    expect(main.invoked.some((i) => i.command === 'sessions.send')).toBe(false);
  });

  it('suggests the folders the files are in too, and puts the one picked in the prompt', async () => {
    const main = new FakeMain({ projects: [project], sessions: [finished] }, { 'sessions.files': () => files });
    const { composer, prompt } = openSession(main);

    type(prompt, 'Look in @bill');

    const suggestions = within(await composer.findByRole('listbox', { name: 'Files and Subagents' }));
    await waitFor(() => expect(suggestions.getAllByRole('option').map((o) => o.textContent)).toEqual(['src/billing/', 'src/billing/refund.ts', 'src/billing/invoice.ts']));
    fireEvent.keyDown(prompt, { key: 'Enter' });

    expect(promptText(prompt)).toBe('Look in @src/billing/ ');
    type(prompt, '@');
    await waitFor(() => expect(composer.getAllByRole('option').map((o) => o.textContent)).toEqual([...files, 'src/', 'src/billing/', 'test/']));
  });

  it('closes on Escape, leaving what was typed', async () => {
    const main = new FakeMain({ projects: [project], sessions: [finished] }, { 'sessions.files': () => files });
    const { composer, prompt } = openSession(main);

    type(prompt, '@READ');
    await composer.findByRole('option', { name: 'README.md' });
    fireEvent.keyDown(prompt, { key: 'Escape' });

    expect(composer.queryByRole('listbox', { name: 'Files and Subagents' })).toBeNull();
    expect(promptText(prompt)).toBe('@READ');
  });
});

describe('@ Subagents', () => {
  const types: SubagentType[] = [
    { name: 'Explore', mention: '@"Explore (agent)"', description: 'Explores the code.' },
    { name: 'code-reviewer', mention: '@"code-reviewer (agent)"' },
  ];
  const options = (composer: ReturnType<typeof openSession>['composer']) => composer.queryAllByRole('option').map((o) => o.getAttribute('aria-label'));
  const withSubagents = () => {
    const main = new FakeMain({ projects: [project], sessions: [finished] }, { 'sessions.files': () => ['src/explorer.ts', 'README.md'], 'sessions.subagentTypes': () => types });
    return { main, ...openSession(main) };
  };

  it("lists the agent's Subagents before the files, and puts the mention of the one picked in the prompt", async () => {
    const { main, composer, prompt } = withSubagents();

    type(prompt, 'Ask @');
    await waitFor(() => expect(options(composer)).toEqual(['@"Explore (agent)"', '@"code-reviewer (agent)"', 'src/explorer.ts', 'README.md', 'src/']));
    expect(main.invoked.filter((i) => i.command === 'sessions.subagentTypes').map((i) => i.params)).toEqual([{ id: finished.id, fresh: false }, { id: finished.id, fresh: true }]);

    type(prompt, 'Ask @expl');
    await waitFor(() => expect(options(composer)).toEqual(['@"Explore (agent)"', 'src/explorer.ts']));
    fireEvent.keyDown(prompt, { key: 'Enter' });

    expect(promptText(prompt)).toBe('Ask @"Explore (agent)" ');
  });

  it('finds a Subagent by a word of its name, or by its mention', async () => {
    const { composer, prompt } = withSubagents();

    type(prompt, '@rev');
    await waitFor(() => expect(options(composer)).toEqual(['@"code-reviewer (agent)"']));
    type(prompt, '@"c');
    await waitFor(() => expect(options(composer)).toEqual(['@"code-reviewer (agent)"']));
  });

  it('replaces the whole of a mention the caret is in', async () => {
    const { composer, prompt } = withSubagents();

    const text = 'Ask @"Explore (agent)" now';
    typeIn(prompt, text, 8);
    await waitFor(() => expect(options(composer)).toContain('@"Explore (agent)"'));
    fireEvent.keyDown(prompt, { key: 'Enter' });

    expect(promptText(prompt)).toBe('Ask @"Explore (agent)" now');
  });

  it('keeps the option the user moved to when the Subagents arrive after the files, saying it is listing until then', async () => {
    let arrive!: (list: SubagentType[]) => void;
    const arriving = new Promise<SubagentType[]>((resolve) => (arrive = resolve));
    const main = new FakeMain({ projects: [project], sessions: [finished] }, { 'sessions.files': () => ['a.ts', 'b.ts'], 'sessions.subagentTypes': () => arriving });
    const { composer, prompt } = openSession(main);

    type(prompt, '@expl');
    expect(await composer.findByText('Listing…')).toBeTruthy();
    type(prompt, '@');
    await waitFor(() => expect(options(composer)).toEqual(['a.ts', 'b.ts']));
    fireEvent.keyDown(prompt, { key: 'ArrowDown' });
    arrive(types);
    await waitFor(() => expect(options(composer)).toHaveLength(4));
    fireEvent.keyDown(prompt, { key: 'Enter' });

    expect(promptText(prompt)).toBe('@b.ts ');
  });

  it('still lists the files when the Subagents cannot be listed', async () => {
    const main = new FakeMain(
      { projects: [project], sessions: [finished] },
      {
        'sessions.files': () => ['README.md'],
        'sessions.subagentTypes': () => {
          throw new Error('not ready');
        },
      },
    );
    const { composer, prompt } = openSession(main);

    type(prompt, '@');
    await waitFor(() => expect(options(composer)).toEqual(['README.md']));
  });
});

describe("the composer's placeholder", () => {
  it('tips @ for a file, and / once there are skills or commands, with no help line under the prompt', async () => {
    const { composer, prompt } = openSession(new FakeMain({ projects: [project], sessions: [finished] }));
    expect(prompt.getAttribute('aria-placeholder')).toBe('Reply to OpenCode… @ to mention a file or Subagent, ! to run a command');
    expect(composer.queryByText(/Shift Enter|newline/)).toBeNull();
    cleanup();

    const commands: AgentCommand[] = [{ kind: 'skill', name: 'tdd' }];
    const withCommands = openSession(new FakeMain({ projects: [project], sessions: [finished] }, { 'projects.commands': () => commands }));
    await waitFor(() => expect(withCommands.prompt.getAttribute('aria-placeholder')).toBe('Reply to OpenCode… @ to mention a file or Subagent, / for commands, ! to run a command'));
  });

  it('tips them when starting a Session too', async () => {
    renderApp(new FakeMain({ projects: [project] }, { 'projects.commands': () => [{ kind: 'command', name: 'init' }] }));
    fireEvent.click(screen.getByRole('button', { name: 'New' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New Session' }));
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Filter Projects' }), { key: 'Enter' });
    const prompt = within(screen.getByRole('main', { name: 'New Session' })).getByRole('textbox', { name: 'Prompt' });
    await waitFor(() => expect(prompt.getAttribute('aria-placeholder')).toBe('Tell OpenCode what to do… @ to mention a file or Subagent, / for commands'));
  });
});

describe('/ skills and commands', () => {
  const checkoutCommands: AgentCommand[] = [
    { kind: 'command', name: 'init', description: 'guided AGENTS.md setup' },
    { kind: 'skill', name: 'tdd', description: 'Test-driven development.' },
    { kind: 'skill', name: 'grill-me', description: 'A relentless interview.' },
  ];
  const announced: AgentCommand[] = [
    { kind: 'command', name: 'review', description: 'review changes' },
    { kind: 'command', name: 'compact', description: 'Compact the session' },
  ];
  const options = (composer: ReturnType<typeof within>) => within(composer.getByRole('listbox', { name: 'Skills and commands' })).getAllByRole('option').map((o) => o.getAttribute('aria-label'));

  it("lists the Session agent's commands and the Project's skills after /, not the palette's actions", async () => {
    const main = new FakeMain({ projects: [project], sessions: [finished] }, { 'projects.commands': () => checkoutCommands });
    main.publish('agentCommands', announced, { sessionId: finished.id });
    const { composer, prompt } = openSession(main);

    type(prompt, '/');

    await waitFor(() => expect(options(composer)).toEqual(['/review', '/compact', '/tdd', '/grill-me']));
    expect(main.invoked.find((i) => i.command === 'projects.commands')?.params).toEqual({ id: project.id, agent: 'OpenCode' });
    expect(composer.getByRole('option', { name: '/tdd' }).textContent).toContain('Test-driven development.');
  });

  it("shows a command the Session announces as the skill the Project's checkout lists under its name", async () => {
    const main = new FakeMain({ projects: [project], sessions: [finished] }, { 'projects.commands': () => checkoutCommands });
    main.publish('agentCommands', [{ kind: 'command', name: 'review' }, { kind: 'command', name: 'tdd' }], { sessionId: finished.id });
    const { composer, prompt } = openSession(main);

    type(prompt, '/');

    await waitFor(() => expect(options(composer)).toEqual(['/review', '/tdd', '/grill-me']));
    expect(within(composer.getByRole('option', { name: '/tdd' })).getByLabelText('Skill')).toBeTruthy();
    expect(within(composer.getByRole('option', { name: '/review' })).getByLabelText('Command')).toBeTruthy();
  });

  it('asks for them fresh each time / is typed, listing the skills added since', async () => {
    let listed = checkoutCommands;
    const main = new FakeMain({ projects: [project], sessions: [finished] }, { 'projects.commands': () => listed });
    const { composer, prompt } = openSession(main);
    await waitFor(() => expect(prompt.getAttribute('aria-placeholder')).toContain('/ for commands'));

    listed = [...checkoutCommands, { kind: 'skill', name: 'release' }];
    type(prompt, '/');

    await waitFor(() => expect(options(composer)).toEqual(['/init', '/tdd', '/grill-me', '/release']));
    expect(main.invoked.filter((i) => i.command === 'projects.commands').map((i) => i.params)).toEqual([{ id: project.id, agent: 'OpenCode' }, { id: project.id, agent: 'OpenCode', fresh: true }]);
    type(prompt, '/re');
    type(prompt, '');
    type(prompt, '/');
    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'projects.commands')).toHaveLength(3));
  });

  it('keeps listing what it had when asking for them fresh fails', async () => {
    let fail = false;
    const main = new FakeMain({ projects: [project], sessions: [finished] }, {
      'projects.commands': () => {
        if (fail) throw new Error('OpenCode is not connected');
        return checkoutCommands;
      },
    });
    const { composer, prompt } = openSession(main);
    await waitFor(() => expect(prompt.getAttribute('aria-placeholder')).toContain('/ for commands'));

    fail = true;
    type(prompt, '/');

    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'projects.commands')).toHaveLength(2));
    expect(options(composer)).toEqual(['/init', '/tdd', '/grill-me']);
  });

  it("says where a skill comes from, when the agent says", async () => {
    const listed: AgentCommand[] = [
      { kind: 'command', name: 'init' },
      { kind: 'skill', name: 'release', source: 'project' },
      { kind: 'skill', name: 'tdd', source: 'personal' },
      { kind: 'skill', name: 'OpenCode', source: 'built-in' },
      { kind: 'skill', name: 'mystery' },
    ];
    const main = new FakeMain({ projects: [project], sessions: [finished] }, { 'projects.commands': () => listed });
    const { composer, prompt } = openSession(main);

    type(prompt, '/');

    await composer.findByRole('option', { name: '/release' });
    const source = (name: string) => composer.getByRole('option', { name }).querySelector('.chip')?.textContent;
    expect(['/init', '/release', '/tdd', '/OpenCode', '/mystery'].map(source)).toEqual([undefined, 'Project', 'Personal', 'Built-in', undefined]);
  });

  it('lists the ones matching what follows /, by name first, then by description', async () => {
    const main = new FakeMain({ projects: [project], sessions: [finished] }, { 'projects.commands': () => checkoutCommands });
    const { composer, prompt } = openSession(main);

    type(prompt, '/in');

    await waitFor(() => expect(options(composer)).toEqual(['/init', '/grill-me']));
  });

  it('puts the one picked in the prompt, for the user to add to and send as typed', async () => {
    const main = new FakeMain({ projects: [project], sessions: [finished] }, { 'projects.commands': () => checkoutCommands });
    const { composer, prompt } = openSession(main);

    type(prompt, '/td');
    await composer.findByRole('option', { name: '/tdd' });
    fireEvent.keyDown(prompt, { key: 'Enter' });

    expect(promptText(prompt)).toBe('/tdd ');
    expect(composer.queryByRole('listbox', { name: 'Skills and commands' })).toBeNull();
    expect(main.invoked.some((i) => i.command === 'sessions.send')).toBe(false);

    type(prompt, '/tdd the refund flow');
    fireEvent.keyDown(prompt, { key: 'Enter' });
    await waitFor(() => expect(main.invoked.find((i) => i.command === 'sessions.send')?.params).toEqual({ id: finished.id, prompt: '/tdd the refund flow' }));
  });

  it('lists a name typed in full first, and once, a skill also being a command', async () => {
    const listed: AgentCommand[] = [
      { kind: 'command', name: 'review-pr' },
      { kind: 'command', name: 'review' },
      { kind: 'skill', name: 'review' },
    ];
    const main = new FakeMain({ projects: [project], sessions: [finished] }, { 'projects.commands': () => listed });
    const { composer, prompt } = openSession(main);

    type(prompt, '/review');

    await waitFor(() => expect(options(composer)).toEqual(['/review', '/review-pr']));
    fireEvent.keyDown(prompt, { key: 'Enter' });
    await waitFor(() => expect(main.invoked.find((i) => i.command === 'sessions.send')?.params).toEqual({ id: finished.id, prompt: '/review' }));
  });

  it('sends a / name typed in full on Enter', async () => {
    const main = new FakeMain({ projects: [project], sessions: [finished] }, { 'projects.commands': () => checkoutCommands });
    const { composer, prompt } = openSession(main);

    type(prompt, '/init');
    await composer.findByRole('option', { name: '/init' });
    fireEvent.keyDown(prompt, { key: 'Enter' });

    await waitFor(() => expect(main.invoked.find((i) => i.command === 'sessions.send')?.params).toEqual({ id: finished.id, prompt: '/init' }));
  });

  it('sends a prompt that only starts with /', async () => {
    const main = new FakeMain({ projects: [project], sessions: [finished] }, { 'projects.commands': () => checkoutCommands });
    const { composer, prompt } = openSession(main);

    type(prompt, '/usr');
    await waitFor(() => expect(within(composer.getByRole('listbox', { name: 'Skills and commands' })).getByText('Nothing matches.')).toBeTruthy());
    type(prompt, '/usr/bin is missing');
    expect(composer.queryByRole('listbox', { name: 'Skills and commands' })).toBeNull();
    fireEvent.keyDown(prompt, { key: 'Enter' });

    await waitFor(() => expect(main.invoked.find((i) => i.command === 'sessions.send')?.params).toEqual({ id: finished.id, prompt: '/usr/bin is missing' }));
  });

  it('lists the skills and commands after a / further in the prompt, and puts the one picked there', async () => {
    const main = new FakeMain({ projects: [project], sessions: [finished] }, { 'projects.commands': () => checkoutCommands });
    const { composer, prompt } = openSession(main);

    type(prompt, 'Fix the refund, then /');
    await waitFor(() => expect(options(composer)).toEqual(['/init', '/tdd', '/grill-me']));
    expect(main.invoked.filter((i) => i.command === 'projects.commands').some((i) => (i.params as { fresh?: boolean }).fresh)).toBe(true);

    typeIn(prompt, 'Fix the refund, then /gr and test', 'Fix the refund, then /gr'.length);
    await waitFor(() => expect(options(composer)).toEqual(['/grill-me']));
    fireEvent.keyDown(prompt, { key: 'Enter' });

    expect(promptText(prompt)).toBe('Fix the refund, then /grill-me and test');
    expect(main.invoked.some((i) => i.command === 'sessions.send')).toBe(false);
    expect([...prompt.querySelectorAll<HTMLElement>('.prompt-pill')].map((pill) => [pill.dataset.kind, pill.textContent])).toEqual([['skill', 'grill-me']]);
  });

  it("lists a Claude Code skill further in the prompt, which its agent announces as a command", async () => {
    const main = new FakeMain({ projects: [project], sessions: [finished] }, { 'projects.commands': () => [] });
    main.publish('agentCommands', announced, { sessionId: finished.id });
    const { composer, prompt } = openSession(main);

    type(prompt, 'Check it, then /rev');
    await waitFor(() => expect(options(composer)).toEqual(['/review']));
    fireEvent.keyDown(prompt, { key: 'Enter' });

    expect(promptText(prompt)).toBe('Check it, then /review ');
    expect([...prompt.querySelectorAll<HTMLElement>('.prompt-pill')].map((pill) => [pill.dataset.kind, pill.textContent])).toEqual([['command', 'review']]);
  });

  it('lists nothing after a / further in the prompt that nothing matches, such as a path', async () => {
    const main = new FakeMain({ projects: [project], sessions: [finished] }, { 'projects.commands': () => checkoutCommands });
    const { composer, prompt } = openSession(main);
    type(prompt, 'Look in /');
    await waitFor(() => expect(options(composer)).toEqual(['/init', '/tdd', '/grill-me']));

    type(prompt, 'Look in /tmp');
    expect(composer.queryByRole('listbox', { name: 'Skills and commands' })).toBeNull();
    type(prompt, 'Look in /dev');
    expect(composer.queryByRole('listbox', { name: 'Skills and commands' })).toBeNull();
    type(prompt, 'Look in /td');
    expect(options(composer)).toEqual(['/tdd']);
    type(prompt, 'Look in /tdd/');
    expect(composer.queryByRole('listbox', { name: 'Skills and commands' })).toBeNull();
  });

  it("lists the Project's commands and skills when starting a Session", async () => {
    const main = new FakeMain({ projects: [project] }, { 'projects.commands': () => checkoutCommands });
    renderApp(main);
    fireEvent.click(screen.getByRole('button', { name: 'New' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New Session' }));
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Filter Projects' }), { key: 'Enter' });
    const composer = within(screen.getByRole('form', { name: 'Composer' }));

    type(composer.getByRole('textbox', { name: 'Prompt' }), '/');

    await waitFor(() => expect(options(composer)).toEqual(['/init', '/tdd', '/grill-me']));
  });
});

describe('Markdown in the prompt', () => {
  it('shows it as it reads while it is typed, and sends it as typed', async () => {
    const main = new FakeMain({ projects: [project], sessions: [finished] });
    const { prompt } = openSession(main);

    type(prompt, 'Make it **bold**, *quick* and `safe`');

    expect([...prompt.querySelectorAll('.md-strong')].map((e) => e.textContent).join('')).toBe('**bold**');
    expect([...prompt.querySelectorAll('.md-em')].map((e) => e.textContent).join('')).toBe('*quick*');
    expect([...prompt.querySelectorAll('.md-code')].map((e) => e.textContent).join('')).toBe('safe');
    type(prompt, 'Not ~~that~~');
    expect([...prompt.querySelectorAll('.md-strike')].map((e) => e.textContent).join('')).toBe('~~that~~');
    type(prompt, 'Make it **bold**, *quick* and `safe`');
    fireEvent.keyDown(prompt, { key: 'Enter' });
    await waitFor(() => expect(main.invoked.find((i) => i.command === 'sessions.send')?.params).toMatchObject({ prompt: 'Make it **bold**, *quick* and `safe`' }));
  });

  it("can't bring back what was sent with undo, and leaves Ctrl+I to the app", async () => {
    const main = new FakeMain({ projects: [project], sessions: [finished] });
    const { prompt } = openSession(main);
    type(prompt, 'Ship it');
    fireEvent.keyDown(prompt, { key: 'Enter' });
    await waitFor(() => expect(main.invoked.some((i) => i.command === 'sessions.send')).toBe(true));
    await waitFor(() => expect(promptText(prompt)).toBe(''));

    fireEvent.keyDown(prompt, { key: 'z', ctrlKey: true });
    expect(promptText(prompt)).toBe('');
    fireEvent.keyDown(prompt, { key: 'i', ctrlKey: true });
    expect(screen.getByRole('dialog', { name: 'Session details' })).toBeTruthy();
  });

  it('goes on with a list on Shift+Enter, and ends it on Shift+Enter in an empty item', () => {
    const { prompt } = openSession(new FakeMain({ projects: [project], sessions: [finished] }));

    type(prompt, 'Steps:\n1. Read');
    fireEvent.keyDown(prompt, { key: 'Enter', shiftKey: true });
    expect(promptText(prompt)).toBe('Steps:\n1. Read\n2. ');
    fireEvent.keyDown(prompt, { key: 'Enter', shiftKey: true });
    expect(promptText(prompt)).toBe('Steps:\n1. Read\n');

    type(prompt, '- one');
    fireEvent.keyDown(prompt, { key: 'Enter', shiftKey: true });
    expect(promptText(prompt)).toBe('- one\n- ');
  });
});

describe('pills in the prompt', () => {
  const commands: AgentCommand[] = [
    { kind: 'skill', name: 'tdd', description: 'Test-driven development.' },
    { kind: 'command', name: 'init', description: 'guided AGENTS.md setup' },
  ];
  const subagents: SubagentType[] = [{ name: 'Explore', mention: '@"Explore (agent)"' }];
  const open = () =>
    openSession(new FakeMain({ projects: [project], sessions: [finished] }, { 'projects.commands': () => commands, 'sessions.files': () => ['src/billing/invoice.ts'], 'sessions.subagentTypes': () => subagents }));
  const pills = (prompt: HTMLElement) => [...prompt.querySelectorAll<HTMLElement>('.prompt-pill')].map((pill) => [pill.dataset.kind, pill.textContent]);

  it('shows a skill or command, a Subagent, a file, a folder and an attachment as pills', async () => {
    const { composer, prompt } = open();
    type(prompt, '/');
    await composer.findByRole('option', { name: '/tdd' });
    type(prompt, 'Ask @');
    await composer.findByRole('option', { name: '@"Explore (agent)"' });
    fireEvent.paste(prompt, { clipboardData: { files: [new File([new Uint8Array([1])], 'image.png', { type: 'image/png' })] } });

    type(prompt, '/tdd with @"Explore (agent)" on @src/billing/invoice.ts in @src/billing/ as [image.png] shows, then /init and not /other or [other.png]');

    expect(pills(prompt)).toEqual([
      ['skill', 'tdd'],
      ['subagent', 'Explore'],
      ['file', 'src/billing/invoice.ts'],
      ['folder', 'src/billing/'],
      ['attachment', 'image.png'],
      ['command', 'init'],
    ]);
    type(prompt, '/init the repo');
    expect(pills(prompt)).toEqual([['command', 'init']]);
  });

  it('leaves as text an @-mention of no file, folder or Subagent, and a skill name a path starts with', async () => {
    const { composer, prompt } = open();
    type(prompt, '/');
    await composer.findByRole('option', { name: '/tdd' });
    type(prompt, 'Ask @');
    await composer.findByRole('option', { name: 'src/billing/invoice.ts' });

    type(prompt, 'Ping @bob about @src/billing/invoice.ts, then run /tdd/unit.ts ');

    expect(pills(prompt)).toEqual([]);
  });

  it('leaves what the menu completes as typed until it is picked or the menu closes', async () => {
    const { composer, prompt } = open();

    type(prompt, 'Look at @');
    typeAtCaret(prompt, 'src/billing/invoice.ts');
    await composer.findByRole('option', { name: 'src/billing/invoice.ts' });
    expect(pills(prompt)).toEqual([]);
    fireEvent.keyDown(prompt, { key: 'Escape' });
    expect(pills(prompt)).toEqual([['file', 'src/billing/invoice.ts']]);

    type(prompt, '/');
    typeAtCaret(prompt, 'tdd');
    await composer.findByRole('option', { name: '/tdd' });
    expect(pills(prompt)).toEqual([]);
  });

  it('removes a pill whole on Backspace after it, or Delete before it', async () => {
    const { composer, prompt } = open();
    type(prompt, '/td');
    await composer.findByRole('option', { name: '/tdd' });
    fireEvent.keyDown(prompt, { key: 'Enter' });
    expect(promptText(prompt)).toBe('/tdd ');

    type(prompt, '/tdd on @');
    await composer.findByRole('option', { name: 'src/billing/invoice.ts' });
    typeAtCaret(prompt, 'src/billing/invoice.ts ');
    fireEvent.keyDown(prompt, { key: 'Backspace' });
    fireEvent.keyDown(prompt, { key: 'Backspace' });
    expect(promptText(prompt)).toBe('/tdd on ');

    selectIn(prompt, 0);
    fireEvent.keyDown(prompt, { key: 'Delete' });
    expect(promptText(prompt)).toBe(' on ');
  });
});

describe('focus on the conversation', () => {
  it('rings the conversation when Escape leaves the prompt for it, not once it is clicked', () => {
    const main = new FakeMain({ projects: [project], sessions: [finished] });
    const { prompt } = openSession(main);
    const conversation = screen.getByRole('log', { name: 'Conversation' });

    prompt.focus();
    fireEvent.keyDown(prompt, { key: 'Escape' });

    expect(document.activeElement).toBe(conversation);
    expect(conversation.hasAttribute('data-keyboard-focus')).toBe(true);

    fireEvent.pointerDown(conversation);

    expect(conversation.hasAttribute('data-keyboard-focus')).toBe(false);
  });
});
