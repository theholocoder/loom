import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { ApprovalState, Project, Session, TranscriptItem } from '../../src/shared/api';
import { openFromSidebar } from './sidebar';
import { FakeMain } from './fake-main';

// The library draws in a shadow DOM; these tests stop at the texts Loom hands it.
vi.mock('@pierre/diffs/react', () => ({
  MultiFileDiff: ({ oldFile, newFile }: { oldFile: { name: string; contents: string }; newFile: { name: string; contents: string } }) => (
    <div data-testid="file-diff" data-path={newFile.name}>
      <pre>{oldFile.contents}</pre>
      <pre>{newFile.contents}</pre>
    </div>
  ),
}));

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
const working: Session = {
  id: 7,
  projectId: 1,
  title: 'Fix the tests',
  workingCopy: { kind: 'checkout', path: '/home/dev/billing-api' },
  agent: 'OpenCode',
  status: 'working',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};

function openSession(session: Session = working, handlers: ConstructorParameters<typeof FakeMain>[1] = {}) {
  const main = new FakeMain({ projects: [project], sessions: [session] }, handlers);
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  openFromSidebar(session.title);
  const chat = () => screen.getByRole('log', { name: 'Conversation' });
  const show = (...items: TranscriptItem[]) => act(() => main.publish('transcript', [{ kind: 'user', id: 0, text: 'Fix the tests' }, ...items], { sessionId: 7 }));
  return { chat, show, main };
}

const header = (name: RegExp) => screen.getByRole('button', { name });

describe("how a Session's agent worked", () => {
  it('shows thinking apart from the reply, open while it streams and folded once done', () => {
    const { chat, show } = openSession();

    show({ kind: 'thinking', id: 1, text: 'The tests fail on a typo.', streaming: true });
    expect(header(/Thinking…/).getAttribute('aria-expanded')).toBe('true');

    show({ kind: 'thinking', id: 1, text: 'The tests fail on a typo.', streaming: false }, { kind: 'agent', id: 2, text: 'Fixed.', streaming: false });
    expect(header(/Thought/).getAttribute('aria-expanded')).toBe('false');
    expect(within(chat()).queryByText('The tests fail on a typo.')).toBeNull();
    expect(within(chat()).getByText('Fixed.').closest('.msg')?.className).toContain('agent');

    fireEvent.click(header(/Thought/));
    expect(header(/Thought/).getAttribute('aria-expanded')).toBe('true');
    expect(within(chat()).getByText('The tests fail on a typo.')).toBeTruthy();
  });

  it('shows a tool call as a folded card that follows its status, with its input and output inside', () => {
    const { chat, show } = openSession();
    const call = { kind: 'tool', id: 1, toolCallId: 'call_1', title: 'Read src/app.ts', toolKind: 'read', input: '{ "filePath": "src/app.ts" }' } as const;

    show({ ...call, status: 'running' });
    expect(within(header(/Read src\/app\.ts/)).getByRole('img', { name: 'Running' })).toBeTruthy();
    expect(within(header(/Read src\/app\.ts/)).getByText('read')).toBeTruthy();
    expect(header(/Read src\/app\.ts/).getAttribute('aria-expanded')).toBe('false');

    show({ ...call, status: 'completed', output: 'export const app = 1;' });
    expect(within(header(/Read src\/app\.ts/)).getByRole('img', { name: 'Completed' })).toBeTruthy();
    expect(within(chat()).queryByText('export const app = 1;')).toBeNull();

    fireEvent.click(header(/Read src\/app\.ts/));
    expect(within(chat()).getByText('export const app = 1;').tagName).toBe('PRE');
    expect(within(chat()).getByText('{ "filePath": "src/app.ts" }')).toBeTruthy();
    expect(within(chat()).queryByText('truncated')).toBeNull();

    fireEvent.click(header(/Read src\/app\.ts/));
    expect(within(chat()).queryByText('export const app = 1;')).toBeNull();
  });

  it('shows a failed tool call in the same card, failed', () => {
    const { chat, show } = openSession();

    show({ kind: 'tool', id: 1, toolCallId: 'call_2', title: 'bash', toolKind: 'execute', status: 'failed', output: 'command not found: pnpx' });

    const card = header(/bash/);
    expect(within(card).getByRole('img', { name: 'Failed' })).toBeTruthy();
    fireEvent.click(card);
    expect(within(chat()).getByText('command not found: pnpx')).toBeTruthy();
  });

  it('shows each tool call with its tool, named from its kind when it has no name, what it worked on, then its status', () => {
    const { show } = openSession();

    show(
      { kind: 'tool', id: 1, toolCallId: 'call_1', title: 'read', name: 'read', toolKind: 'read', subject: 'src/app.ts', status: 'completed' },
      { kind: 'agent', id: 2, text: 'Now the tests.', streaming: false },
      { kind: 'tool', id: 3, toolCallId: 'call_2', title: 'pnpm test', toolKind: 'execute', command: 'pnpm test', status: 'running' },
      { kind: 'agent', id: 4, text: 'And the docs.', streaming: false },
      { kind: 'tool', id: 5, toolCallId: 'call_3', title: 'Look it up', status: 'completed' },
    );

    const parts = (line: Element) => [...line.querySelectorAll('.tool-name, .tool-title, .tool-status')].map((el) => el.textContent || el.getAttribute('aria-label'));
    expect(parts(header(/read/))).toEqual(['read', 'src/app.ts', 'Completed']);
    expect(parts(header(/pnpm test/)).slice(0, 2)).toEqual(['execute', 'pnpm test']);
    expect(parts(header(/Look it up/)).slice(0, 2)).toEqual(['tool', 'Look it up']);
  });

  it('shows the command of a shell call, not its raw input', () => {
    const { chat, show } = openSession();

    show({ kind: 'tool', id: 1, toolCallId: 'call_1', title: 'pnpm test', name: 'bash', toolKind: 'execute', command: 'pnpm test', input: '{\n  "command": "pnpm test"\n}', status: 'completed', output: '2 passed' });
    fireEvent.click(header(/pnpm test/));

    expect(within(chat()).getByText('$ pnpm test').tagName).toBe('PRE');
    expect(within(chat()).queryByText(/"command"/)).toBeNull();
    expect(within(chat()).getByText('2 passed')).toBeTruthy();
  });

  it("shows an edit's diff of each file it changed, and says when one was too large to keep", () => {
    const { chat, show } = openSession();

    show({
      kind: 'tool',
      id: 1,
      toolCallId: 'call_1',
      title: 'edit',
      name: 'edit',
      toolKind: 'edit',
      subject: 'src/app.ts',
      input: '{ "oldString": "1", "newString": "2" }',
      status: 'completed',
      output: 'Edit applied successfully.',
      diffs: [
        { path: 'src/app.ts', oldText: 'const a = 1;\n', newText: 'const a = 2;\n' },
        { path: 'src/new.ts', newText: 'export {};\n' },
        { path: 'big.json', tooLarge: true },
      ],
      truncated: true,
    });
    fireEvent.click(header(/src\/app\.ts/));

    const diffs = within(chat()).getAllByTestId('file-diff');
    expect(diffs.map((d) => [d.dataset.path, ...[...d.querySelectorAll('pre')].map((p) => p.textContent)])).toEqual([
      ['src/app.ts', 'const a = 1;\n', 'const a = 2;\n'],
      ['src/new.ts', '', 'export {};\n'],
    ]);
    expect(within(chat()).getByText('big.json').closest('.tool-diff-path')?.textContent).toBe('big.json: too large to show');
    expect(within(chat()).queryByText(/oldString/)).toBeNull();
    expect(within(chat()).getByText('Edit applied successfully.')).toBeTruthy();
  });

  it("shows the agent's plan, each step with where it is, kept up to date", () => {
    const { chat, show } = openSession();
    const plan = (statuses: Array<'pending' | 'in_progress' | 'completed' | 'cancelled'>) =>
      ({ kind: 'plan', id: 1, entries: ['Find the typo', 'Fix it', 'Add a test'].map((content, at) => ({ content, status: statuses[at]! })) }) as const;
    const steps = () => within(within(chat()).getByRole('group', { name: 'Plan' })).getAllByRole('listitem').map((li) => [li.textContent, within(li).getByRole('img').getAttribute('aria-label')]);

    show(plan(['in_progress', 'pending', 'pending']));
    expect(within(chat()).getByRole('group', { name: 'Plan' }).textContent).toContain('0 of 3 done');
    expect(steps()).toEqual([
      ['Find the typo', 'In progress'],
      ['Fix it', 'Pending'],
      ['Add a test', 'Pending'],
    ]);

    show(plan(['completed', 'completed', 'cancelled']));
    expect(within(chat()).getByRole('group', { name: 'Plan' }).textContent).toContain('2 of 3 done');
    expect(steps()).toEqual([
      ['Find the typo', 'Done'],
      ['Fix it', 'Done'],
      ['Add a test', 'Cancelled'],
    ]);
  });

  it('shows nothing for a plan emptied', () => {
    const { chat, show } = openSession();

    show({ kind: 'plan', id: 1, entries: [] });
    expect(within(chat()).queryByRole('group', { name: 'Plan' })).toBeNull();
    expect(within(chat()).queryByRole('alert')).toBeNull();
  });

  it('notes a truncated output, showing its marker as it is', () => {
    const { chat, show } = openSession();
    const output = 'HEAD>xxx\n… 2883584 bytes truncated …\nxxx<TAIL';

    show({ kind: 'tool', id: 1, toolCallId: 'call_big', title: 'cat big.log', status: 'completed', output, truncated: true });
    fireEvent.click(header(/cat big\.log/));

    expect(within(chat()).getByText('truncated')).toBeTruthy();
    expect(within(chat()).getByText((_, el) => el?.tagName === 'PRE' && el.textContent === output)).toBeTruthy();
  });
  describe('a run of tool calls in a row', () => {
    type Tool = Extract<TranscriptItem, { kind: 'tool' }>;
    const call = (id: number, fields: Partial<Tool>): Tool => ({ kind: 'tool', id, toolCallId: `call_${id}`, title: fields.name ?? 'tool', status: 'completed', ...fields });
    const read = (id: number, path: string) => call(id, { name: 'read', toolKind: 'read', subject: path, output: `contents of ${path}` });
    const grep = (id: number, pattern: string, status: Tool['status'] = 'completed') => call(id, { name: 'grep', toolKind: 'search', subject: pattern, status });
    const bash = (id: number, command: string, status: Tool['status'] = 'completed') => call(id, { name: 'bash', toolKind: 'execute', command, status, output: `ran ${command}` });
    const edit = (id: number, path: string) => call(id, { name: 'edit', toolKind: 'edit', subject: path, diffs: [{ path, oldText: 'a\n', newText: 'b\n' }] });
    const run = () => screen.getByRole('button', { expanded: false, name: /calls/ });

    it('folds into one line saying what it did, files counted once, opening to a row per call', () => {
      const { chat, show } = openSession();

      show(read(1, 'src/app.ts'), read(2, 'src/app.ts'), read(3, 'src/b.ts'), grep(4, 'TODO'), grep(5, 'FIXME'), bash(6, 'pnpm test'), edit(7, 'src/app.ts'), edit(8, 'src/app.ts'), { kind: 'agent', id: 9, text: 'Done.', streaming: false });

      expect(run().textContent).toContain('Read 2 files, searched 2 times, ran 1 command, edited 1 file');
      expect(within(run()).getByText('8 calls')).toBeTruthy();
      expect(within(run()).getByRole('img', { name: 'Completed' })).toBeTruthy();
      expect(within(chat()).queryByText('src/b.ts')).toBeNull();

      fireEvent.click(run());
      const rows = within(chat()).getAllByRole('button', { name: /^(read|grep|bash|edit)/ });
      expect(rows.map((r) => r.textContent)).toEqual(['readsrc/app.ts', 'readsrc/app.ts', 'readsrc/b.ts', 'grepTODO', 'grepFIXME', 'bashpnpm test', 'editsrc/app.ts', 'editsrc/app.ts']);
      expect(rows.every((r) => !r.closest('.tool-call'))).toBe(true);

      fireEvent.click(rows[5]!);
      expect(within(chat()).getByText('$ pnpm test')).toBeTruthy();
      expect(within(chat()).getByText('ran pnpm test')).toBeTruthy();
    });

    it('shows the screenshots the agent took in the browser, without opening the run', async () => {
      const taken = { name: 'Screenshot.png', mimeType: 'image/png', size: 3, hash: 'c'.repeat(64) };
      const { chat, show, main } = openSession(working, { 'sessions.attachment': () => new Uint8Array([1, 2, 3]) });

      show(call(1, { name: 'Browser', subject: 'Open localhost:3000' }), call(2, { name: 'Browser', subject: 'Read the page and take a screenshot', images: [taken] }), { kind: 'agent', id: 3, text: 'It works.', streaming: false });

      expect(run().textContent).toContain('Used the browser 2 times');
      expect(await within(within(chat()).getByRole('list', { name: 'Screenshots' })).findByRole('button', { name: 'Open Screenshot.png' })).toBeTruthy();
      expect(main.calls('sessions.attachment')).toEqual([{ id: 7, name: taken.name, hash: taken.hash }]);
    });

    it('counts its failed calls, and ends failed only when its last call failed', () => {
      const { show } = openSession();

      show(bash(1, 'pnpm test', 'failed'), read(2, 'src/app.ts'), { kind: 'agent', id: 3, text: 'Hm.', streaming: false }, read(4, 'a.ts'), bash(5, 'pnpm lint', 'failed'), { kind: 'agent', id: 6, text: 'Stuck.', streaming: false });

      const [first, second] = screen.getAllByRole('button', { name: /calls/ });
      expect(within(first!).getByText('1 failed')).toBeTruthy();
      expect(within(first!).getByRole('img', { name: 'Completed' })).toBeTruthy();
      expect(within(second!).getByRole('img', { name: 'Failed' })).toBeTruthy();
    });

    it('stays folded while the agent works in it, saying which call runs now', () => {
      const { show } = openSession();

      show(read(1, 'src/app.ts'), grep(2, 'artifacts:expire', 'running'));

      expect(run().textContent).toContain('· grep artifacts:expire');
      expect(within(run()).getByRole('img', { name: 'Running' })).toBeTruthy();
    });

    it("takes in the thinking between its calls, as a row; thinking before it stays apart", () => {
      const { chat, show } = openSession();

      show(
        { kind: 'thinking', id: 1, text: 'Find the config.', streaming: false },
        read(2, 'ci.yml'),
        { kind: 'thinking', id: 3, text: 'Set in two places.\nCheck the scripts.', streaming: false },
        read(4, 'cleanup.sh'),
        { kind: 'agent', id: 5, text: 'Found it.', streaming: false },
      );

      expect(header(/Thought/).closest('.msg.agent')).toBeTruthy();
      expect(run().textContent).toContain('Read 2 files');
      fireEvent.click(run());
      const thought = within(chat()).getByRole('button', { name: 'Set in two places.' });
      fireEvent.click(thought);
      expect(within(chat()).getByText(/Check the scripts\./)).toBeTruthy();
    });

    it('is no run with a single call, nor across a Subagent, a question or a plan', () => {
      const { chat, show } = openSession();

      show(read(1, 'a.ts'), { kind: 'plan', id: 2, entries: [{ content: 'Fix it', status: 'pending' }] }, read(3, 'b.ts'));

      expect(screen.queryByRole('button', { name: /calls/ })).toBeNull();
      expect(chat().querySelectorAll('.tool-call')).toHaveLength(2);
    });
  });

  describe('a finished turn', () => {
    const finished: Session = { ...working, status: 'waiting', waitingReason: 'finished' };
    const call = (id: number, command: string): TranscriptItem => ({ kind: 'tool', id, toolCallId: `call_${id}`, title: command, name: 'bash', command, status: 'completed' });
    const said = (id: number, text: string): TranscriptItem => ({ kind: 'agent', id, text, streaming: false });
    const fold = () => screen.getByRole('button', { name: /^Worked/ });
    const writeText = vi.fn(() => Promise.resolve());

    it('folds everything before the answer into one line, opening to it in order', () => {
      const { chat, show } = openSession(finished);

      show({ kind: 'thinking', id: 1, text: 'A typo.', streaming: false }, said(2, 'Let me look.'), call(3, 'pnpm test'), said(4, 'One fails.'), call(5, 'pnpm lint'), said(6, 'Fixed.'));

      expect(fold().textContent).toBe('Worked · 2 calls');
      expect(within(chat()).getByText('Fixed.')).toBeTruthy();
      expect(within(chat()).queryByText('Let me look.')).toBeNull();
      expect(within(chat()).queryByText('pnpm test')).toBeNull();

      fireEvent.click(fold());
      const text = chat().textContent!;
      const places = ['Thought', 'Let me look.', 'pnpm test', 'One fails.', 'pnpm lint', 'Fixed.'].map((part) => text.indexOf(part));
      expect(places).toEqual([...places].sort((a, b) => a - b));
      expect(places).not.toContain(-1);
    });

    it('counts the calls that failed and the approvals given and denied, staying closed', () => {
      const { show } = openSession(finished);
      const approval = (id: number, state: ApprovalState, toolCallId?: string): TranscriptItem => ({ kind: 'approval', id, title: 'push', tool: 'bash', detail: 'git push', state, toolCallId });

      show(call(1, 'pnpm test'), { ...call(2, 'pnpm lint'), status: 'failed' } as TranscriptItem, approval(3, 'approved'), approval(4, 'approved-session'), approval(5, 'denied'), said(6, 'Fixed.'));

      expect(fold().textContent).toBe('Worked · 2 calls · 1 failed · 2 approved · 1 denied');
      expect(fold().getAttribute('aria-expanded')).toBe('false');
    });

    it("counts a call that never ran as denied or not at all, never as failed", () => {
      const { show } = openSession(finished);

      show({ ...call(1, 'git push'), status: 'failed' } as TranscriptItem, { kind: 'approval', id: 2, title: 'push', tool: 'bash', detail: 'git push', state: 'denied', toolCallId: 'call_1' }, { ...call(3, 'rm'), status: 'failed' } as TranscriptItem, { kind: 'approval', id: 4, title: 'rm', tool: 'bash', detail: 'rm', state: 'expired', toolCallId: 'call_3' }, said(5, 'Not pushed.'));

      expect(fold().textContent).toBe('Worked · 2 calls · 1 denied');
    });

    it('folds only once the agent is done, earlier turns staying folded', () => {
      const { chat, show } = openSession();

      show(call(1, 'pnpm test'), said(2, 'Fixed.'), { kind: 'user', id: 3, text: 'And the docs?' }, said(4, 'On it.'), call(5, 'pnpm docs'), said(6, 'Nearly.'));

      expect(fold().textContent).toBe('Worked · 1 call');
      expect(within(chat()).getByText('On it.')).toBeTruthy();
      expect(within(chat()).getByText('pnpm docs')).toBeTruthy();
    });

    it('stays unfolded while the agent waits on an answer', () => {
      const { chat, show } = openSession({ ...finished, waitingReason: 'approval' });

      show(call(1, 'pnpm test'), { kind: 'approval', id: 2, title: 'rm', tool: 'bash', detail: 'rm -rf out', state: 'asked' });

      expect(screen.queryByRole('button', { name: /^Worked/ })).toBeNull();
      expect(within(chat()).getByText('pnpm test')).toBeTruthy();
    });

    it('stays unfolded while the run is stuck', () => {
      const { chat, show } = openSession({ ...finished, waitingReason: 'stuck' });

      show(said(1, 'Testing.'), call(2, 'pnpm test'));

      expect(screen.queryByRole('button', { name: /^Worked/ })).toBeNull();
      expect(within(chat()).getByText('pnpm test')).toBeTruthy();
    });

    it('keeps a call still running in view past a steered message', () => {
      const { chat, show } = openSession();

      show(call(1, 'pnpm lint'), { kind: 'tool', id: 2, toolCallId: 'call_2', title: 'pnpm test', name: 'bash', command: 'pnpm test', status: 'running' }, { kind: 'user', id: 3, text: 'Skip the lint' });

      expect(fold().textContent).toBe('Worked · 1 call');
      expect(within(chat()).getByText('pnpm test')).toBeTruthy();
    });

    it("keeps each run's answer when the agent goes on by itself, timing only the first", () => {
      const { chat, show } = openSession(finished);

      show({ kind: 'user', id: 1, text: 'Go', at: 1_000_000 }, call(2, 'pnpm build &'), { kind: 'agent', id: 3, text: 'Building.', streaming: false, at: 1_010_000, endedRun: { at: 1_020_000, lastItem: 3 } }, call(4, 'cat log'), { kind: 'agent', id: 5, text: 'Built.', streaming: false, at: 9_000_000, endedRun: { at: 9_001_000, lastItem: 5 } }, { kind: 'model', id: 6, effort: 'high' });

      expect(screen.getAllByRole('button', { name: /^Worked/ }).map((b) => b.textContent)).toEqual(['Worked for 20s · 1 call', 'Worked · 1 call']);
      expect(within(chat()).getByText('Building.')).toBeTruthy();
      expect(within(chat()).getByText('Built.')).toBeTruthy();
    });

    it('stays folded once its run has ended, while the agent starts another', () => {
      const { show } = openSession();

      show(call(1, 'pnpm build &'), { kind: 'agent', id: 2, text: 'Building.', streaming: false, endedRun: { at: 9, lastItem: 2 } });

      expect(fold().textContent).toBe('Worked · 1 call');
    });

    it('keeps an answer whole around a card Loom added, under the fold whatever came last', () => {
      const { chat, show } = openSession(finished);

      show(said(1, 'Done,'), { kind: 'merge-request', id: 2, number: 4, url: 'https://github.com/acme/billing-api/pull/4' }, { kind: 'agent', id: 3, text: 'and linked.', streaming: false, endedRun: { at: 9, lastItem: 4 } }, call(4, 'git status'));

      const text = chat().textContent!;
      expect(text.indexOf('Worked · 1 call')).toBeLessThan(text.indexOf('Done,'));
      expect(within(chat()).getByText('and linked.')).toBeTruthy();
      expect(within(chat()).getAllByRole('button', { name: 'Copy message' })).toHaveLength(3);
    });

    it('says how long it took, unless something other than its work came in between', () => {
      const { show } = openSession(finished);
      const turn = (...between: TranscriptItem[]) => show({ kind: 'user', id: 1, text: 'Go', at: 1_000_000 }, call(2, 'pnpm test'), ...between, { kind: 'agent', id: 9, text: 'Fixed.', streaming: false, at: 1_048_000 });

      turn();
      expect(fold().textContent).toBe('Worked for 48s · 1 call');

      turn({ kind: 'interruption', id: 3, by: 'quit' });
      expect(fold().textContent).toBe('Worked · 1 call');
    });

    it('keeps what is not work in view', () => {
      const { chat, show } = openSession({ ...finished, waitingReason: 'error' });

      show(call(1, 'pnpm test'), said(2, 'Trying.'), call(3, 'pnpm lint'), { kind: 'error', id: 4, message: 'Rate limited' });

      expect(fold().textContent).toBe('Worked · 2 calls');
      expect(within(chat()).getByText('Trying.')).toBeTruthy();
      expect(within(chat()).getByText('Rate limited')).toBeTruthy();
    });

    it('is not folded with nothing but a thought and an answer', () => {
      const { show } = openSession(finished);

      show({ kind: 'thinking', id: 1, text: 'Easy.', streaming: false }, said(2, 'Four.'));

      expect(screen.queryByRole('button', { name: /^Worked/ })).toBeNull();
      expect(header(/Thought/)).toBeTruthy();
    });

    it("names the model on the answer, and copies each message's text", () => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      const { chat, show } = openSession({ ...finished, agentConfig: { models: [{ id: 'anthropic/claude-sonnet-5-5', name: 'Claude Sonnet 5.5' }], efforts: [] } });

      show(said(1, 'Looking.'), call(2, 'pnpm test'), { kind: 'agent', id: 3, text: '**Fixed** `a.ts`.', streaming: false, model: 'anthropic/claude-sonnet-5-5' });

      expect(chat().querySelector('.msg.agent .name')?.textContent).toBe('OpenCode · Claude Sonnet 5.5');
      const copies = within(chat()).getAllByRole('button', { name: 'Copy message' });
      copies.forEach((copy) => fireEvent.click(copy));
      expect(writeText.mock.calls).toEqual([['Fix the tests'], ['**Fixed** `a.ts`.']]);
    });
  });

  describe('a skill the agent loaded', () => {
    const skillCall = { kind: 'tool', id: 1, toolCallId: 'toolu_tdd', title: 'Load skill: tdd', toolKind: 'other', name: 'Skill', input: '{\n  "skill": "tdd"\n}', output: 'Launching skill: tdd', status: 'completed' } as const;
    const read = { kind: 'tool', id: 3, toolCallId: 'call_r', title: 'Read src/app.ts', toolKind: 'read', name: 'Read', subject: 'src/app.ts', status: 'completed' } as const;

    it('shows on a line of its own with its own icon, apart from the tool calls around it, opening to the skill it loaded', async () => {
      const { chat, show, main } = openSession(working, { 'sessions.skill': () => ({ text: 'Base directory for this skill: /skills/tdd\n\n# Test-Driven Development\n\nRed before green.' }) });

      show({ ...read, id: 1, toolCallId: 'call_a' }, { ...skillCall, id: 2 }, { ...read, id: 3, toolCallId: 'call_b' });

      const head = header(/Skill.*tdd/);
      expect(head.closest('.tool')?.className).toContain('skill');
      expect(head.querySelector('svg')).not.toBeNull();
      expect(within(chat()).queryAllByText(/calls$/)).toEqual([]);

      fireEvent.click(head);

      expect(await within(chat()).findByRole('heading', { name: 'Test-Driven Development' })).toBeTruthy();
      expect(within(chat()).getByText('Red before green.')).toBeTruthy();
      expect(within(chat()).queryByText('Launching skill: tdd')).toBeNull();
      expect(main.calls('sessions.skill')).toEqual([{ id: 7, toolCallId: 'toolu_tdd' }]);
    });

    it("says the skill's text is no longer available, rather than what the call answered, when its agent no longer has it", async () => {
      const { chat, show } = openSession(working, { 'sessions.skill': () => ({ gone: true }) });

      show(skillCall);
      fireEvent.click(header(/Skill.*tdd/));

      expect(await within(chat()).findByText("The skill's text is no longer available.")).toBeTruthy();
      expect(within(chat()).queryByText('Launching skill: tdd')).toBeNull();
    });

    it("shows the skill its call answered with, when the agent keeps it nowhere else, as OpenCode's skill tool does", async () => {
      const { chat, show } = openSession();

      show({ ...skillCall, name: 'skill', title: 'tdd', input: '{ "name": "tdd" }', output: '# Test-Driven Development\n\nRed before green.' });
      fireEvent.click(header(/Skill.*tdd/));

      expect(await within(chat()).findByRole('heading', { name: 'Test-Driven Development' })).toBeTruthy();
    });
  });
});
