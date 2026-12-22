import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import { shellQuoted } from '../../src/renderer/command-line';
import type { Project, Session, TranscriptItem, UserCommandItem } from '../../src/shared/api';
import { FakeMain } from './fake-main';
import { promptText, typeIn } from './prompt';
import { openFromSidebar } from './sidebar';

afterEach(cleanup);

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

const ran = (id: number, command: string, more: Partial<UserCommandItem> = {}): UserCommandItem => ({
  kind: 'user-command',
  id,
  command,
  output: 'ok\n',
  ended: { outcome: { kind: 'exited', exitCode: 0 }, delivery: 'held' },
  ...more,
});

function open(session: Session = finished, items: TranscriptItem[] = [], handlers: ConstructorParameters<typeof FakeMain>[1] = {}) {
  const main = new FakeMain({ projects: [project], sessions: [session] }, handlers);
  main.publish('transcript', items, { sessionId: session.id });
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  openFromSidebar(session.title);
  const composer = within(screen.getByRole('form', { name: 'Composer' }));
  return { main, composer, prompt: () => composer.getByRole('textbox', { name: 'Prompt' }), line: () => composer.getByRole('textbox', { name: 'Command' }) };
}

const press = (element: HTMLElement, key: string, init: object = {}) => fireEvent.keyDown(element, { key, ...init });
const card = (command: string) => within(screen.getAllByRole('region', { name: 'User command' }).find((c) => within(c).queryByText(command))!);

describe("the composer's command line", () => {
  it('opens on ! in an empty composer, runs what is typed on Enter, then takes messages again', async () => {
    const { main, composer, prompt, line } = open();

    press(prompt(), '!');
    typeIn(line(), 'git status');
    press(line(), 'Enter');

    await waitFor(() => expect(main.calls('sessions.runUserCommand')).toEqual([{ id: 7, command: 'git status' }]));
    expect(main.calls('sessions.send')).toEqual([]);
    expect(promptText(prompt())).toBe('');
    expect(composer.getByRole('button', { name: 'Send' })).toBeTruthy();
  });

  it('leaves a ! typed after other text alone, and closes on Backspace when empty or on Escape, keeping the text', () => {
    const { prompt, line } = open();
    typeIn(prompt(), 'Wait');
    press(prompt(), '!');
    expect(promptText(prompt())).toBe('Wait');

    typeIn(prompt(), '');
    press(prompt(), '!');
    press(line(), 'Backspace');
    press(prompt(), '!');
    typeIn(line(), 'not a command?');
    press(line(), 'Backspace');
    press(line(), 'Escape');

    expect(promptText(prompt())).toBe('not a command');
  });

  it('gives the command back when Loom refuses it', async () => {
    const { line, prompt } = open(finished, [], {
      'sessions.runUserCommand': () => {
        throw new Error('Loom is quitting.');
      },
    });
    press(prompt(), '!');
    typeIn(line(), 'ls');
    press(line(), 'Enter');

    await screen.findByText('Loom is quitting.');
    expect(promptText(line())).toBe('ls');
  });

  it("recalls the Session's commands with Up and Down, and gives back what was typed", () => {
    const { prompt, line } = open(finished, [ran(0, 'git status'), ran(1, 'pnpm test'), ran(2, 'pnpm test')]);
    press(prompt(), '!');
    typeIn(line(), 'pn');

    press(line(), 'ArrowUp');
    expect(promptText(line())).toBe('pnpm test');
    press(line(), 'ArrowUp');
    expect(promptText(line())).toBe('git status');
    press(line(), 'ArrowUp');
    expect(promptText(line())).toBe('git status');
    press(line(), 'ArrowDown');
    press(line(), 'ArrowDown');
    expect(promptText(line())).toBe('pn');
  });

  it("completes a file's path without the @, quoted when the shell needs it", async () => {
    const { composer, prompt, line } = open(finished, [], { 'sessions.files': () => ['src/app.ts', 'docs/my notes.md'] });
    press(prompt(), '!');
    typeIn(line(), 'cat @app');
    await composer.findByRole('option', { name: 'src/app.ts' });
    press(line(), 'Enter');
    expect(promptText(line())).toBe('cat src/app.ts ');

    typeIn(line(), 'cat @notes');
    await composer.findByRole('option', { name: 'docs/my notes.md' });
    press(line(), 'Enter');
    expect(promptText(line())).toBe("cat 'docs/my notes.md' ");
  });

  it('offers no Subagent, even once a message listed them', async () => {
    const { composer, prompt, line } = open(finished, [], { 'sessions.files': () => ['README.md'], 'sessions.subagentTypes': () => [{ name: 'reviewer', mention: '@reviewer' }] });
    typeIn(prompt(), '@re');
    await composer.findByRole('option', { name: '@reviewer' });
    typeIn(prompt(), '');

    press(prompt(), '!');
    typeIn(line(), 'cat @re');

    await composer.findByRole('option', { name: 'README.md' });
    expect(composer.queryByRole('option', { name: '@reviewer' })).toBeNull();
  });

  it('never turns a message typed since into a command when Loom refuses the last one', async () => {
    let refuse = () => {};
    const { prompt, line, composer } = open(finished, [], {
      'sessions.runUserCommand': () => new Promise<void>((_, reject) => (refuse = () => reject(new Error('Loom is quitting.')))),
    });
    press(prompt(), '!');
    typeIn(line(), 'ls');
    press(line(), 'Enter');
    typeIn(prompt(), 'Remove the old files');

    refuse();

    await screen.findByText('Loom is quitting.');
    expect(promptText(prompt())).toBe('Remove the old files');
    expect(composer.queryByRole('textbox', { name: 'Command' })).toBeNull();
  });

  it('leaves the answer to a question as typed, even one starting with !', () => {
    const { composer } = open({ ...finished, waitingReason: 'question' }, [
      { kind: 'question', id: 0, message: 'Which pattern should be ignored?', state: 'asked', fields: [{ key: 'q0', type: 'text', title: 'Pattern', required: false }] },
    ]);

    press(composer.getByRole('textbox', { name: 'Prompt' }), '!');

    expect(composer.queryByRole('textbox', { name: 'Command' })).toBeNull();
  });

  it('quotes a path for the shell that runs it', () => {
    expect(shellQuoted("it's.md", { powerShell: false })).toBe("'it'\\''s.md'");
    expect(shellQuoted("it's.md", { powerShell: true })).toBe("'it''s.md'");
    expect(shellQuoted('a,b.txt', { powerShell: true })).toBe("'a,b.txt'");
  });

  it("can't run before the worktree is ready, and stays text in an archived Session", () => {
    const { composer, prompt, line } = open({ ...finished, status: 'working', waitingReason: undefined, setup: { steps: [{ kind: 'script', state: 'running' }, { kind: 'agent', state: 'waiting' }] } });
    press(prompt(), '!');
    typeIn(line(), 'ls');
    expect((composer.getByRole('button', { name: 'Run' }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();

    const archived = open({ ...finished, status: 'archived', waitingReason: undefined });
    press(archived.prompt(), '!');
    expect(archived.composer.queryByRole('textbox', { name: 'Command' })).toBeNull();
  });
});

describe("a User command's card", () => {
  it('says its result goes with the next message, and can be excluded, sent alone or run again', async () => {
    const { main } = open(finished, [ran(0, 'pnpm test', { ended: { outcome: { kind: 'exited', exitCode: 1 }, delivery: 'held' } })]);
    const shown = card('pnpm test');
    expect(shown.getByText('exit code 1')).toBeTruthy();
    expect(shown.getByText('Goes with your next message')).toBeTruthy();

    fireEvent.click(shown.getByRole('button', { name: 'Exclude' }));
    fireEvent.click(shown.getByRole('button', { name: 'Send to agent' }));
    fireEvent.click(shown.getByRole('button', { name: 'Run again' }));

    await waitFor(() => expect(main.calls('sessions.runUserCommand')).toEqual([{ id: 7, command: 'pnpm test' }]));
    expect(main.calls('sessions.holdUserCommand')).toEqual([{ id: 7, itemId: 0, held: false }]);
    expect(main.calls('sessions.sendUserCommands')).toEqual([{ id: 7 }]);
  });

  it('shows only the end of a long output until unfolded', () => {
    const output = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n');
    open(finished, [ran(0, 'pnpm build', { output })]);
    const shown = card('pnpm build');
    expect(shown.queryByText(/line 1\n/, { normalizer: (text) => text })).toBeNull();

    fireEvent.click(shown.getByRole('button', { name: 'Show all 40 lines' }));

    expect(shown.getByText(/^line 1\n/, { normalizer: (text) => text })).toBeTruthy();
  });

  it("stops on its own, or with the Session's Stop when the agent isn't running", async () => {
    const { main, composer } = open({ ...finished, status: 'working', waitingReason: undefined, backgroundOnly: true, runningUserCommands: 1 }, [ran(0, 'pnpm dev', { ended: undefined })]);

    fireEvent.click(card('pnpm dev').getByRole('button', { name: 'Stop' }));
    fireEvent.click(composer.getByRole('button', { name: 'Stop the running commands' }));

    await waitFor(() => expect(main.calls('sessions.stop')).toEqual([{ id: 7 }]));
    expect(main.calls('sessions.stopUserCommand')).toEqual([{ id: 7, itemId: 0 }]);
    expect(composer.getByRole('button', { name: 'Send' })).toBeTruthy();
  });

  it("leaves Continue on the stop before it, and marks the message that carried results", () => {
    open({ ...finished, waitingReason: 'stopped' }, [
      { kind: 'user', id: 0, text: 'Fix it', userCommands: [9, 10] },
      { kind: 'interruption', id: 1, by: 'stop' },
      ran(2, 'git diff'),
    ]);

    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
    expect(screen.getByText('With 2 command results')).toBeTruthy();
  });
});
