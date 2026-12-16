import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { processEnded, startMain, tempDir, tempMachine, waitFor, type AcpMessage, type AcpTurn, type ClaudeAcpMessage, type Machine, type OpencodeScript } from './harness';
import type { TranscriptItem } from '../../src/shared/api';
import { LEAD_INSTRUCTIONS_MAX } from '../../src/shared/leads';
import { LEAD_INSTRUCTIONS } from '../../src/main/sessions/lead-instructions';
import { SESSION_INSTRUCTIONS } from '../../src/main/sessions/session-instructions';
import { LEAD_CALL_TIMEOUT_MS } from '../../src/main/sessions/lead-tools';
import { signedIn, mcpEnv, session, started, startSession, leadDone, leadMachine, withLeads } from './leads';

const windows = process.platform === 'win32';

const instructionsOf = (m: AcpMessage | ClaudeAcpMessage) => mcpEnv(m).find((v) => v.name === 'LOOM_MCP_INSTRUCTIONS')?.value;

const asLead = (instructions: string) => `${SESSION_INSTRUCTIONS}\n\n${instructions}`;

function machineWith(turns: AcpTurn[], acp: Omit<NonNullable<OpencodeScript['acp']>, 'turns'> = {}): { machine: Machine; checkout: string } {
  const machine = tempMachine();
  const checkout = machine.gitClone(machine.gitOrigin('billing-api', 'main'), 'billing-api');
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns, ...acp } });
  return { machine, checkout };
}

describe('the Leads experiment', () => {
  it('is off until turned on in Settings, which a restart keeps', async () => {
    const { machine } = machineWith([]);
    const userDataDir = tempDir('loom-user-data-');
    const main = await started(machine, userDataDir);
    expect(await waitFor(main.api, 'settings', () => true)).toMatchObject({ leads: false, leadRunningLimit: 4 });

    expect((await main.api.invoke('settings.set', { leads: true })).leads).toBe(true);
    await expect(main.api.invoke('settings.set', { leads: 'yes' as never })).rejects.toThrow();
    await main.close();

    expect((await waitFor((await started(machine, userDataDir)).api, 'settings', () => true)).leads).toBe(true);
  });

  it('refuses to start a Lead while off', async () => {
    const { machine, checkout } = machineWith([]);
    const main = await started(machine, tempDir('loom-user-data-'));
    const project = await main.api.invoke('projects.link', { path: checkout });

    await expect(main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Lead the checkout redesign', lead: true })).rejects.toThrow(
      'Leads are turned off in Settings.',
    );
    expect(await main.api.invoke('sessions.list')).toEqual([]);
  });
});

describe('starting a Lead', () => {
  it('stores it as a Lead, in a worktree or in the checkout, which a restart keeps', async () => {
    const { machine, checkout } = machineWith([{ chunks: ['On it.'] }, { chunks: ['On it.'] }, { chunks: ['Done.'] }]);
    const userDataDir = tempDir('loom-user-data-');
    const main = await started(machine, userDataDir);
    await main.api.invoke('settings.set', { leads: true });
    const project = await main.api.invoke('projects.link', { path: checkout });

    const inWorktree = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    const inCheckout = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Follow the billing issues', lead: true });
    const plain = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix the login bug' });

    expect(inWorktree).toMatchObject({ lead: true, workingCopy: { kind: 'worktree' }, branch: 'loom/checkout-redesign' });
    expect(inCheckout).toMatchObject({ lead: true, workingCopy: { kind: 'checkout', path: checkout } });
    expect(plain).not.toHaveProperty('lead');
    await expect(main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Lead', lead: 'yes' as never })).rejects.toThrow('Whether a Session is a Lead must be true or false.');
    for (const { id } of [inWorktree, inCheckout, plain]) await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
    await main.close();

    const listed = await (await started(machine, userDataDir)).api.invoke('sessions.list');
    expect(listed.filter((s) => s.lead).map((s) => s.id)).toEqual([inCheckout.id, inWorktree.id]);
  });

  it('keeps existing Leads working once turned off, and only blocks new ones', async () => {
    const { machine, checkout } = machineWith([{ chunks: ['On it.'] }, { chunks: ['Still on it.'] }]);
    const main = await started(machine, tempDir('loom-user-data-'));
    await main.api.invoke('settings.set', { leads: true });
    const project = await main.api.invoke('projects.link', { path: checkout });
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Lead the checkout redesign', lead: true });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));

    await main.api.invoke('settings.set', { leads: false });

    expect(await main.api.invoke('sessions.send', { id, prompt: 'And the cart too' })).toMatchObject({ sent: true });
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Still on it.'), { sessionId: id });
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)).toMatchObject({ lead: true });
    await expect(main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Another', lead: true })).rejects.toThrow('Leads are turned off in Settings.');
  });
});

describe("a Lead's tools", () => {
  const loomTools = (items: TranscriptItem[]) => items.flatMap((i) => (i.kind === 'tool' && i.title.startsWith('loom_') ? [{ title: i.title, status: i.status, output: i.output }] : []));

  it("are answered by the Client through the bridge, for the Lead's own token only", async () => {
    const { machine, checkout } = machineWith([{ chunks: [{ loomTool: { name: 'list_sessions' } }, { loomTool: { name: 'list_sessions', token: 'not-a-lead' } }, 'Done.'] }]);
    const main = await started(machine, tempDir('loom-user-data-'));
    await main.api.invoke('settings.set', { leads: true });
    const project = await main.api.invoke('projects.link', { path: checkout });

    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'What are you leading?', lead: true });

    const items = await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Done.'), { sessionId: id });
    expect(loomTools(items)).toEqual([
      { title: 'loom_list_sessions', status: 'completed', output: '[]' },
      { title: 'loom_list_sessions', status: 'failed', output: expect.stringContaining('names no Lead') },
    ]);
  });

  it("are given only to a Lead's agent: the bridge's address and the Lead's token in its MCP server's env", async () => {
    const { machine, checkout } = machineWith([{ chunks: ['On it.'] }, { chunks: ['On it.'] }]);
    const main = await started(machine, tempDir('loom-user-data-'));
    await main.api.invoke('settings.set', { leads: true });
    const project = await main.api.invoke('projects.link', { path: checkout });

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Lead the checkout redesign', lead: true });
    const plain = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix the login bug' });
    for (const { id } of [lead, plain]) await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));

    const envs = machine
      .acpMessages()
      .filter((m) => m.message.method === 'session/new')
      .map(mcpEnv)
      .sort((a, b) => a.length - b.length);
    const calls = [
      { name: 'LOOM_BRIDGE_ADDRESS', value: expect.stringMatching(/^127\.0\.0\.1:\d+$/) },
      { name: 'LOOM_SESSION_TOKEN', value: expect.stringMatching(/^[0-9a-f]{32,}$/) },
      { name: 'LOOM_CALL_TIMEOUT_MS', value: String(LEAD_CALL_TIMEOUT_MS) },
    ];
    expect(envs).toEqual([
      [...calls, { name: 'LOOM_MCP_INSTRUCTIONS', value: SESSION_INSTRUCTIONS }],
      [...calls, { name: 'LOOM_LEAD', value: '1' }, { name: 'LOOM_MCP_INSTRUCTIONS', value: asLead(LEAD_INSTRUCTIONS) }],
    ]);
  });
});

describe("a Lead's instructions", () => {
  const withUsers = (users: string) => asLead(`${LEAD_INSTRUCTIONS}\n\n## The user's Lead instructions\n\nThe user wrote these for every Lead of this Project, on how to steer work in their workflow. Follow them.\n\n${users}`);

  it("follow Loom's own with the user's: the Project's own, or else the default set in Settings", async () => {
    const { machine, checkout } = machineWith([{ chunks: ['On it.'] }, { chunks: ['On it.'] }]);
    const main = await started(machine, tempDir('loom-user-data-'));
    await main.api.invoke('settings.set', { leads: true });
    expect((await main.api.invoke('settings.set', { leadInstructions: '  Write the spec first, then the tasks.\n' })).leadInstructions).toBe('Write the spec first, then the tasks.');
    const project = await main.api.invoke('projects.link', { path: checkout });
    const tooLong = 'x'.repeat(LEAD_INSTRUCTIONS_MAX + 1);
    await expect(main.api.invoke('settings.set', { leadInstructions: tooLong })).rejects.toThrow(`at most ${LEAD_INSTRUCTIONS_MAX.toLocaleString('en')} characters`);
    await expect(main.api.invoke('projects.edit', { id: project.id, leadInstructions: tooLong })).rejects.toThrow(`at most ${LEAD_INSTRUCTIONS_MAX.toLocaleString('en')} characters`);
    expect(await main.api.invoke('projects.edit', { id: project.id, leadInstructions: '  ' })).not.toHaveProperty('leadInstructions');

    const byDefault = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Follow the billing issues', lead: true });
    await waitFor(main.api, 'sessions', session(byDefault.id, (s) => s.status === 'waiting'));
    expect((await main.api.invoke('projects.edit', { id: project.id, leadInstructions: 'Review each Merge request before telling me.' })).leadInstructions).toBe('Review each Merge request before telling me.');
    const own = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Lead the checkout redesign', lead: true });
    await waitFor(main.api, 'sessions', session(own.id, (s) => s.status === 'waiting'));

    const opened = machine.acpMessages().filter((m) => m.message.method === 'session/new');
    expect(opened.map(instructionsOf)).toEqual([withUsers('Write the spec first, then the tasks.'), withUsers('Review each Merge request before telling me.')]);
  });

  it("reach a Lead restarted on its conversation, with the user's as they are at its start", async () => {
    const { machine, checkout } = machineWith([{ chunks: ['On it.'] }], { resumedTurns: [{ chunks: ['Still on it.'] }], refuse: ['session/resume'] });
    const userDataDir = tempDir('loom-user-data-');
    const main = await started(machine, userDataDir);
    await main.api.invoke('settings.set', { leads: true });
    const project = await main.api.invoke('projects.link', { path: checkout });
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Lead the checkout redesign', lead: true });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
    await main.close();

    const again = await started(machine, userDataDir);
    await again.api.invoke('projects.edit', { id: project.id, leadInstructions: 'Merge nothing without asking me.' });
    await again.api.invoke('sessions.send', { id, prompt: 'And the cart too' });
    await waitFor(again.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Still on it.'), { sessionId: id });

    const opened = machine.acpMessages().filter((m) => ['session/new', 'session/resume', 'session/load'].includes(m.message.method!));
    expect(opened.map((m) => [m.message.method, instructionsOf(m)])).toEqual([
      ['session/new', asLead(LEAD_INSTRUCTIONS)],
      ['session/resume', withUsers('Merge nothing without asking me.')],
      ['session/load', withUsers('Merge nothing without asking me.')],
    ]);
  });
});

describe.skipIf(windows)("a Lead on Claude Code", () => {
  it("has Claude Code take its instructions whole, past its cap on an MCP server's, and leaves a plain Session's cap alone", async () => {
    const machine = tempMachine();
    const checkout = machine.gitClone(machine.gitOrigin('billing-api', 'main'), 'billing-api');
    machine.installClaude({ version: '2.1.332', signedIn: true, acp: { turns: [{ chunks: ['On it.'] }, { chunks: ['On it.'] }] } });
    const main = await startMain({ machine, userDataDir: tempDir('loom-user-data-') });
    await waitFor(main.api, 'environments', (envs) => envs.find((e) => e.id === 'native')?.agents?.find((a) => a.name === 'Claude Code')?.state === 'ready');
    await main.api.invoke('settings.set', { leads: true });
    await main.api.invoke('settings.set', { leadInstructions: 'Écris la spécification d’abord.' });
    const project = await main.api.invoke('projects.link', { path: checkout });

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Lead the checkout redesign', lead: true });
    const plain = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', agent: 'Claude Code', prompt: 'Fix the login bug' });
    for (const { id } of [lead, plain]) await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));

    const opened = machine.claudeAcpMessages().filter((m) => m.message.method === 'session/new');
    expect(opened).toHaveLength(2);
    const isLead = (m: ClaudeAcpMessage) => mcpEnv(m).some((v) => v.name === 'LOOM_LEAD');
    const [leads, plains] = [opened.filter(isLead), opened.filter((m) => !isLead(m))];
    expect(leads).toHaveLength(1);
    expect([leads[0]!.maxMcpDescriptionLength, plains[0]!.maxMcpDescriptionLength]).toEqual([String(Buffer.byteLength(instructionsOf(leads[0]!)!)), undefined]);
  });
});

describe("a Lead's Session", () => {
  it('records the Lead it belongs to', async () => {
    const { machine, checkout } = machineWith([{ chunks: ['On it.'] }, { chunks: ['Done.'] }]);
    const userDataDir = tempDir('loom-user-data-');
    const main = await started(machine, userDataDir);
    await main.api.invoke('settings.set', { leads: true });
    const project = await main.api.invoke('projects.link', { path: checkout });
    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Lead the checkout redesign', lead: true });
    const task = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Spec the checkout steps' });
    expect(task).not.toHaveProperty('leadId');
    for (const { id } of [lead, task]) await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
    await main.close();
    const db = new Database(join(userDataDir, 'loom.db'));
    db.prepare('update sessions set lead_id = ? where id = ?').run(lead.id, task.id);
    db.close();

    const listed = await (await started(machine, userDataDir)).api.invoke('sessions.list');

    expect(listed.find((s) => s.id === task.id)).toMatchObject({ leadId: lead.id });
    expect(listed.find((s) => s.id === task.id)).not.toHaveProperty('lead');
  });
});

describe('making a Session a Lead', () => {
  const pids = (machine: Machine) => [...new Set(machine.acpMessages().map((m) => m.pid))];
  const opened = (machine: Machine) => machine.acpMessages().filter((m) => ['session/new', 'session/resume', 'session/load'].includes(m.message.method!));

  it("restarts its idle agent at once on the same conversation, with the Lead tools and instructions, keeping its working copy, branch and Approval mode, for good", async () => {
    const { machine, checkout } = machineWith([{ chunks: ['On it.'] }], { resumedTurns: [{ chunks: [{ loomTool: { name: 'list_sessions' } }, 'Leading now.'] }] });
    const userDataDir = tempDir('loom-user-data-');
    const main = await started(machine, userDataDir);
    await main.api.invoke('settings.set', { leads: true });
    const project = await main.api.invoke('projects.link', { path: checkout });
    const plain = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout', prompt: 'Build the checkout', approvalMode: 'full' });
    await waitFor(main.api, 'sessions', session(plain.id, (s) => s.status === 'waiting'));
    const [first] = pids(machine);

    expect(await main.api.invoke('sessions.makeLead', { id: plain.id })).toMatchObject({ id: plain.id, lead: true, workingCopy: plain.workingCopy, branch: 'loom/checkout', fullAccess: true });
    await processEnded(first!);
    await main.api.invoke('sessions.send', { id: plain.id, prompt: 'Split it into tasks' });

    const items = await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Leading now.'), { sessionId: plain.id });
    expect(items.map((i) => i.kind)).toEqual(['user', 'agent', 'became-lead', 'user', 'tool', 'agent']);
    expect(items.find((i) => i.kind === 'tool')).toMatchObject({ title: 'loom_list_sessions', status: 'completed', output: '[]' });
    expect(opened(machine).map((m) => [m.message.method, instructionsOf(m), mcpEnv(m).some((v) => v.name === 'LOOM_LEAD')])).toEqual([
      ['session/new', SESSION_INSTRUCTIONS, false],
      ['session/resume', asLead(LEAD_INSTRUCTIONS), true],
    ]);
    await expect(main.api.invoke('sessions.makeLead', { id: plain.id })).rejects.toThrow('This Session is a Lead already.');
    await main.close();

    expect((await (await started(machine, userDataDir)).api.invoke('sessions.list')).find((s) => s.id === plain.id)).toMatchObject({ lead: true });
  });

  it("stores it at once while its agent runs, and restarts the agent with the Lead tools only once its run ends, before the message queued behind it", async () => {
    const { machine, checkout } = machineWith([{ chunks: [{ hold: 'busy' }, 'Done.'] }], { resumedTurns: [{ chunks: ['Leading now.'] }] });
    const main = await started(machine, tempDir('loom-user-data-'));
    await main.api.invoke('settings.set', { leads: true });
    const project = await main.api.invoke('projects.link', { path: checkout });
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Build the checkout' });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'working'));
    await waitFor(main.api, 'transcript', (items) => items.length > 0, { sessionId: id });

    expect(await main.api.invoke('sessions.makeLead', { id })).toMatchObject({ lead: true, status: 'working' });
    await main.api.invoke('sessions.send', { id, prompt: 'Split it into tasks' });
    const [first, ...others] = pids(machine);
    expect(others).toEqual([]);
    machine.release('busy');

    const items = await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Leading now.'), { sessionId: id });
    await processEnded(first!);
    expect(machine.acpMessages().some((m) => m.message.method === 'session/cancel')).toBe(false);
    expect(items.map((i) => i.kind)).toEqual(['user', 'became-lead', 'agent', 'user', 'agent']);
    expect(opened(machine).map((m) => [m.message.method, instructionsOf(m)])).toEqual([
      ['session/new', SESSION_INSTRUCTIONS],
      ['session/resume', asLead(LEAD_INSTRUCTIONS)],
    ]);
  });

  it("makes one Loom hasn't opened since it started, its divider kept", async () => {
    const { machine, checkout } = machineWith([{ chunks: ['On it.'] }]);
    const userDataDir = tempDir('loom-user-data-');
    const main = await started(machine, userDataDir);
    await main.api.invoke('settings.set', { leads: true });
    const project = await main.api.invoke('projects.link', { path: checkout });
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Build the checkout' });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
    await main.close();

    const again = await started(machine, userDataDir);
    expect(await again.api.invoke('sessions.makeLead', { id })).toMatchObject({ lead: true });

    expect((await waitFor(again.api, 'transcript', (items) => items.length === 3, { sessionId: id })).map((i) => i.kind)).toEqual(['user', 'agent', 'became-lead']);
  });

  it("is refused on an Archived Session, a Lead, a Lead's Session, or while the experiment is off, saying why", async () => {
    const { machine, checkout } = leadMachine({ prompt: 'Lead the checkout redesign', chunks: [startSession({ prompt: 'Spec the checkout steps', title: 'Checkout spec' }), 'Done.'] });
    const { main, project } = await withLeads(machine, checkout);
    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Lead the checkout redesign', lead: true });
    await leadDone(main, lead.id);
    const task = (await main.api.invoke('sessions.list')).find((s) => s.leadId === lead.id)!;
    const archived = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix the login bug' });
    const plain = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix the logout bug' });
    for (const { id } of [task, archived, plain]) await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
    await main.api.invoke('sessions.archive', { id: archived.id });

    await expect(main.api.invoke('sessions.makeLead', { id: archived.id })).rejects.toThrow('This Session is archived.');
    await expect(main.api.invoke('sessions.makeLead', { id: lead.id })).rejects.toThrow('This Session is a Lead already.');
    await expect(main.api.invoke('sessions.makeLead', { id: task.id })).rejects.toThrow("This Session belongs to a Lead, so it can't be made one.");
    await main.api.invoke('settings.set', { leads: false });
    await expect(main.api.invoke('sessions.makeLead', { id: plain.id })).rejects.toThrow('Leads are turned off in Settings.');

    const listed = await main.api.invoke('sessions.list');
    expect(listed.filter((s) => s.lead).map((s) => s.id)).toEqual([lead.id]);
    for (const { id } of [task, plain]) expect((await waitFor(main.api, 'transcript', () => true, { sessionId: id })).some((i) => i.kind === 'became-lead')).toBe(false);
  });
});
