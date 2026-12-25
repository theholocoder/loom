import { describe, expect, it } from 'vitest';
import { eventually, processEnded, signedIn, startMain, tempDir, tempMachine, waitFor, type AcpMessage, type AcpTurn, type ClaudeAcpMessage, type Machine, type OpencodeScript } from './harness';
import type { TranscriptItem } from '../../src/shared/api';
import { DELEGATION_INSTRUCTIONS_MAX } from '../../src/shared/nested-sessions';
import { DELEGATION_INSTRUCTIONS } from '../../src/main/sessions/delegation-instructions';
import { TOOL_CALL_TIMEOUT_MS } from '../../src/main/sessions/nested-session-tools';
import { DEFAULT_INSTRUCTIONS, mcpEnv, session, started, startSession, turnDone, parentMachine, withNestedSessions } from './nested-sessions';

const windows = process.platform === 'win32';

const instructionsOf = (m: AcpMessage | ClaudeAcpMessage) => mcpEnv(m).find((v) => v.name === 'LOOM_MCP_INSTRUCTIONS')?.value;

const delegating = (instructions: string) => `${DEFAULT_INSTRUCTIONS}\n\n${instructions}`;

function machineWith(turns: AcpTurn[], acp: Omit<NonNullable<OpencodeScript['acp']>, 'turns'> = {}): { machine: Machine; checkout: string } {
  const machine = tempMachine();
  const checkout = machine.gitClone(machine.gitOrigin('billing-api', 'main'), 'billing-api');
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns, ...acp } });
  return { machine, checkout };
}

describe('the Nested sessions experiment', () => {
  it('is off until turned on in Settings, which a restart keeps', async () => {
    const { machine } = machineWith([]);
    const userDataDir = tempDir('loom-user-data-');
    const main = await started(machine, userDataDir);
    const settings = await waitFor(main.api, 'settings', () => true);
    expect(settings).toMatchObject({ nestedSessions: false });
    expect(settings).not.toHaveProperty('leadRunningLimit');

    expect((await main.api.invoke('settings.set', { nestedSessions: true })).nestedSessions).toBe(true);
    await expect(main.api.invoke('settings.set', { nestedSessions: 'yes' as never })).rejects.toThrow();
    await main.close();

    expect((await waitFor((await started(machine, userDataDir)).api, 'settings', () => true)).nestedSessions).toBe(true);
  });

  it("gives every Session's agent the tools and Loom's instructions while on, and none while off: the bridge's address and the Session's token in its MCP server's env either way", async () => {
    const { machine, checkout } = machineWith([{ chunks: ['On it.'] }, { chunks: ['On it.'] }]);
    const main = await started(machine, tempDir('loom-user-data-'));
    const project = await main.api.invoke('projects.link', { path: checkout });

    const off = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix the login bug' });
    await waitFor(main.api, 'sessions', session(off.id, (s) => s.status === 'waiting'));
    await main.api.invoke('settings.set', { nestedSessions: true });
    const on = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Redesign the checkout' });
    await waitFor(main.api, 'sessions', session(on.id, (s) => s.status === 'waiting'));

    const envs = machine
      .acpMessages()
      .filter((m) => m.message.method === 'session/new')
      .map(mcpEnv);
    const calls = [
      { name: 'LOOM_BRIDGE_ADDRESS', value: expect.stringMatching(/^127\.0\.0\.1:\d+$/) },
      { name: 'LOOM_SESSION_TOKEN', value: expect.stringMatching(/^[0-9a-f]{32,}$/) },
      { name: 'LOOM_CALL_TIMEOUT_MS', value: String(TOOL_CALL_TIMEOUT_MS) },
    ];
    expect(envs).toEqual([
      [...calls, { name: 'LOOM_BROWSER', value: '1' }, { name: 'LOOM_MCP_INSTRUCTIONS', value: DEFAULT_INSTRUCTIONS }],
      [...calls, { name: 'LOOM_NESTED_SESSIONS', value: '1' }, { name: 'LOOM_BROWSER', value: '1' }, { name: 'LOOM_MCP_INSTRUCTIONS', value: delegating(DELEGATION_INSTRUCTIONS) }],
    ]);
  });
});

describe('switching the experiment', () => {
  const pids = (machine: Machine) => [...new Set(machine.acpMessages().map((m) => m.pid))];
  const opened = (machine: Machine) => machine.acpMessages().filter((m) => ['session/new', 'session/resume', 'session/load'].includes(m.message.method!));
  const delegates = (m: AcpMessage) => mcpEnv(m).some((v) => v.name === 'LOOM_NESTED_SESSIONS');

  it("restarts an idle agent at once on the same conversation, with the tools and instructions, keeping its working copy, branch and Approval mode", async () => {
    const { machine, checkout } = machineWith([{ chunks: ['On it.'] }], { resumedTurns: [{ chunks: [{ loomTool: { name: 'list_sessions' } }, 'Delegating now.'] }] });
    const main = await started(machine, tempDir('loom-user-data-'));
    const project = await main.api.invoke('projects.link', { path: checkout });
    const plain = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout', prompt: 'Build the checkout', approvalMode: 'full' });
    await waitFor(main.api, 'sessions', session(plain.id, (s) => s.status === 'waiting'));
    const [first] = pids(machine);

    await main.api.invoke('settings.set', { nestedSessions: true });
    await processEnded(first!);
    await main.api.invoke('sessions.send', { id: plain.id, prompt: 'Split it into tasks' });

    const items = await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Delegating now.'), { sessionId: plain.id });
    expect(items.map((i) => i.kind)).toEqual(['user', 'agent', 'user', 'tool', 'agent']);
    expect(items.find((i) => i.kind === 'tool')).toMatchObject({ title: 'loom_list_sessions', status: 'completed', output: '[]' });
    expect(opened(machine).map((m) => [m.message.method, instructionsOf(m), delegates(m)])).toEqual([
      ['session/new', DEFAULT_INSTRUCTIONS, false],
      ['session/resume', delegating(DELEGATION_INSTRUCTIONS), true],
    ]);
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === plain.id)).toMatchObject({ workingCopy: plain.workingCopy, branch: 'loom/checkout', fullAccess: true });
  });

  it("restarts a running agent only once its run ends, before the message queued behind it, and takes the tools away again once turned off", async () => {
    const { machine, checkout } = machineWith([{ chunks: [{ hold: 'busy' }, 'Done.'] }], { promptTurns: { 'Split it into tasks': [{ chunks: ['Delegating now.'] }], 'Do it yourself': [{ chunks: ['Alone again.'] }] } });
    const main = await started(machine, tempDir('loom-user-data-'));
    const project = await main.api.invoke('projects.link', { path: checkout });
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Build the checkout' });
    await eventually(() => machine.acpMessages().find((m) => m.message.method === 'session/prompt'));

    await main.api.invoke('settings.set', { nestedSessions: true });
    await main.api.invoke('sessions.send', { id, prompt: 'Split it into tasks' });
    const [first, ...others] = pids(machine);
    expect(others).toEqual([]);
    machine.release('busy');

    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Delegating now.'), { sessionId: id });
    await processEnded(first!);
    expect(machine.acpMessages().some((m) => m.message.method === 'session/cancel')).toBe(false);
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
    const [, second] = pids(machine);
    await main.api.invoke('settings.set', { nestedSessions: false });
    await processEnded(second!);
    await main.api.invoke('sessions.send', { id, prompt: 'Do it yourself' });
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Alone again.'), { sessionId: id });

    expect(opened(machine).map((m) => [m.message.method, instructionsOf(m)])).toEqual([
      ['session/new', DEFAULT_INSTRUCTIONS],
      ['session/resume', delegating(DELEGATION_INSTRUCTIONS)],
      ['session/resume', DEFAULT_INSTRUCTIONS],
    ]);
  });
});

describe("a Session's tools", () => {
  const loomTools = (items: TranscriptItem[]) => items.flatMap((i) => (i.kind === 'tool' && i.title.startsWith('loom_') ? [{ title: i.title, status: i.status, output: i.output }] : []));

  it("are answered by the Client through the bridge, for a Session's own token only", async () => {
    const { machine, checkout } = machineWith([{ chunks: [{ loomTool: { name: 'list_sessions' } }, { loomTool: { name: 'list_sessions', token: 'no-session' } }, 'Done.'] }]);
    const main = await started(machine, tempDir('loom-user-data-'));
    await main.api.invoke('settings.set', { nestedSessions: true });
    const project = await main.api.invoke('projects.link', { path: checkout });

    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'What did you start?' });

    const items = await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Done.'), { sessionId: id });
    expect(loomTools(items)).toEqual([
      { title: 'loom_list_sessions', status: 'completed', output: '[]' },
      { title: 'loom_list_sessions', status: 'failed', output: expect.stringContaining('names no Session') },
    ]);
  });

  it('are unknown to the agent while the experiment is off', async () => {
    const { machine, checkout } = machineWith([{ chunks: [{ loomTool: { name: 'list_sessions' } }, 'Done.'] }]);
    const main = await started(machine, tempDir('loom-user-data-'));
    const project = await main.api.invoke('projects.link', { path: checkout });

    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'What did you start?' });

    const items = await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Done.'), { sessionId: id });
    expect(loomTools(items)).toEqual([{ title: 'loom_list_sessions', status: 'failed', output: 'unknown tool "list_sessions"' }]);
  });
});

describe('Delegation instructions', () => {
  const withUsers = (users: string) =>
    delegating(`${DELEGATION_INSTRUCTIONS}\n\n## The user's Delegation instructions\n\nThe user wrote these for every Session of this Project, on how to steer delegated work in their workflow. Follow them.\n\n${users}`);

  it("follow Loom's own with the user's: the Project's own, or else the default set in Settings", async () => {
    const { machine, checkout } = machineWith([{ chunks: ['On it.'] }, { chunks: ['On it.'] }]);
    const main = await started(machine, tempDir('loom-user-data-'));
    await main.api.invoke('settings.set', { nestedSessions: true });
    expect((await main.api.invoke('settings.set', { delegationInstructions: '  Write the spec first, then the tasks.\n' })).delegationInstructions).toBe('Write the spec first, then the tasks.');
    const project = await main.api.invoke('projects.link', { path: checkout });
    const tooLong = 'x'.repeat(DELEGATION_INSTRUCTIONS_MAX + 1);
    await expect(main.api.invoke('settings.set', { delegationInstructions: tooLong })).rejects.toThrow(`at most ${DELEGATION_INSTRUCTIONS_MAX.toLocaleString('en')} characters`);
    await expect(main.api.invoke('projects.edit', { id: project.id, delegationInstructions: tooLong })).rejects.toThrow(`at most ${DELEGATION_INSTRUCTIONS_MAX.toLocaleString('en')} characters`);
    expect(await main.api.invoke('projects.edit', { id: project.id, delegationInstructions: '  ' })).not.toHaveProperty('delegationInstructions');

    const byDefault = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Follow the billing issues' });
    await waitFor(main.api, 'sessions', session(byDefault.id, (s) => s.status === 'waiting'));
    expect((await main.api.invoke('projects.edit', { id: project.id, delegationInstructions: 'Review each Merge request before telling me.' })).delegationInstructions).toBe('Review each Merge request before telling me.');
    const own = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Redesign the checkout' });
    await waitFor(main.api, 'sessions', session(own.id, (s) => s.status === 'waiting'));

    const opened = machine.acpMessages().filter((m) => m.message.method === 'session/new');
    expect(opened.map(instructionsOf)).toEqual([withUsers('Write the spec first, then the tasks.'), withUsers('Review each Merge request before telling me.')]);
  });

  it("reach a Session restarted on its conversation, with the user's as they are at its start", async () => {
    const { machine, checkout } = machineWith([{ chunks: ['On it.'] }], { resumedTurns: [{ chunks: ['Still on it.'] }], refuse: ['session/resume'] });
    const userDataDir = tempDir('loom-user-data-');
    const main = await started(machine, userDataDir);
    await main.api.invoke('settings.set', { nestedSessions: true });
    const project = await main.api.invoke('projects.link', { path: checkout });
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Redesign the checkout' });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
    await main.close();

    const again = await started(machine, userDataDir);
    await again.api.invoke('projects.edit', { id: project.id, delegationInstructions: 'Merge nothing without asking me.' });
    await again.api.invoke('sessions.send', { id, prompt: 'And the cart too' });
    await waitFor(again.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Still on it.'), { sessionId: id });

    const opened = machine.acpMessages().filter((m) => ['session/new', 'session/resume', 'session/load'].includes(m.message.method!));
    expect(opened.map((m) => [m.message.method, instructionsOf(m)])).toEqual([
      ['session/new', delegating(DELEGATION_INSTRUCTIONS)],
      ['session/resume', withUsers('Merge nothing without asking me.')],
      ['session/load', withUsers('Merge nothing without asking me.')],
    ]);
  });

  it('say when to start a Nested session and when a Subagent is enough, that a Session acts only on its own, and that only the user answers their questions', () => {
    expect(DELEGATION_INSTRUCTIONS).toContain('## A Nested session or a Subagent');
    expect(DELEGATION_INSTRUCTIONS).toContain('Use a Subagent');
    expect(DELEGATION_INSTRUCTIONS).toContain('You act only on the Nested sessions you started');
    expect(DELEGATION_INSTRUCTIONS).toContain('only the user answers them');
  });
});

describe.skipIf(windows)('Nested sessions on Claude Code', () => {
  it("have Claude Code take a Session's instructions whole while on, past its cap on an MCP server's, and leave its cap alone while off", async () => {
    const machine = tempMachine();
    const checkout = machine.gitClone(machine.gitOrigin('billing-api', 'main'), 'billing-api');
    machine.installClaude({ version: '2.1.332', signedIn: true, acp: { turns: [{ chunks: ['On it.'] }, { chunks: ['On it.'] }] } });
    const main = await startMain({ machine, userDataDir: tempDir('loom-user-data-') });
    await waitFor(main.api, 'environments', (envs) => envs.find((e) => e.id === 'native')?.agents?.find((a) => a.name === 'Claude Code')?.state === 'ready');
    await main.api.invoke('settings.set', { nestedSessions: true });
    await main.api.invoke('settings.set', { browser: false, delegationInstructions: 'Écris la spécification d’abord.' });
    const project = await main.api.invoke('projects.link', { path: checkout });

    const on = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Redesign the checkout' });
    await waitFor(main.api, 'sessions', session(on.id, (s) => s.status === 'waiting'));
    await main.api.invoke('settings.set', { nestedSessions: false });
    const off = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', agent: 'Claude Code', prompt: 'Fix the login bug' });
    await waitFor(main.api, 'sessions', session(off.id, (s) => s.status === 'waiting'));

    const opened = machine.claudeAcpMessages().filter((m) => m.message.method === 'session/new');
    expect(opened).toHaveLength(2);
    const [whileOn, whileOff] = opened;
    expect([whileOn!.maxMcpDescriptionLength, whileOff!.maxMcpDescriptionLength]).toEqual([String(Buffer.byteLength(instructionsOf(whileOn!)!)), undefined]);
  });
});

describe('a Nested session', () => {
  it('records the Session that started it as its Parent session and the first Session of the chain as its tree, which a restart keeps', async () => {
    const { machine, checkout } = parentMachine(
      { prompt: 'Redesign the checkout', chunks: [startSession({ prompt: 'Build the cart', title: 'Cart' }), { hold: 'root' }, 'Done.'] },
      { 'Build the cart': [{ chunks: [startSession({ prompt: 'Total the cart', title: 'Cart totals' }), 'Cart started.'] }], 'Total the cart': [{ chunks: ['Totals built.'] }] },
    );
    const userDataDir = tempDir('loom-user-data-');
    const { main, project } = await withNestedSessions(machine, checkout, userDataDir);

    const root = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout', prompt: 'Redesign the checkout' });
    await waitFor(main.api, 'sessions', (list) => list.some((s) => s.title === 'Cart totals' && s.status === 'waiting'));
    machine.release('root');
    await turnDone(main, root.id);
    const relations = (list: Array<{ title: string; id: number; parentId?: number; treeId?: number }>) => Object.fromEntries(list.map(({ title, id, parentId, treeId }) => [title, { id, parentId, treeId }]));
    const before = relations(await main.api.invoke('sessions.list'));
    await main.close();

    const after = relations(await (await started(machine, userDataDir)).api.invoke('sessions.list'));

    expect(before['Redesign the checkout']).toEqual({ id: root.id, parentId: undefined, treeId: undefined });
    expect(before['Cart']).toEqual({ id: expect.any(Number), parentId: root.id, treeId: root.id });
    expect(before['Cart totals']).toEqual({ id: expect.any(Number), parentId: before['Cart']!.id, treeId: root.id });
    expect(after).toEqual(before);
  });
});
