import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { startMain, tempDir, tempMachine, waitFor, type AcpMessage, type AcpTurn, type ClaudeAcpMessage, type Machine, type OpencodeScript } from './harness';
import type { EnvironmentStatus, Session, TranscriptItem } from '../../src/shared/api';
import { LEAD_INSTRUCTIONS_MAX } from '../../src/shared/leads';
import { LEAD_INSTRUCTIONS } from '../../src/main/sessions/lead-instructions';

const windows = process.platform === 'win32';

const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready') === true;
const signedIn = [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }];

const mcpEnv = (m: AcpMessage | ClaudeAcpMessage) => (m.message.params!.mcpServers as Array<{ env: Array<{ name: string; value: string }> }>)[0]!.env;

const instructionsOf = (m: AcpMessage | ClaudeAcpMessage) => mcpEnv(m).find((v) => v.name === 'LOOM_MCP_INSTRUCTIONS')?.value;

const session = (id: number, check: (s: Session) => boolean) => (sessions: Session[]) => sessions.some((s) => s.id === id && check(s));

function machineWith(turns: AcpTurn[], acp: Omit<NonNullable<OpencodeScript['acp']>, 'turns'> = {}): { machine: Machine; checkout: string } {
  const machine = tempMachine();
  const checkout = machine.gitClone(machine.gitOrigin('billing-api', 'main'), 'billing-api');
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns, ...acp } });
  return { machine, checkout };
}

async function started(machine: Machine, userDataDir: string) {
  const main = await startMain({ machine, userDataDir });
  await waitFor(main.api, 'environments', ready);
  return main;
}

describe('the Leads experiment', () => {
  it('is off until turned on in Settings, which a restart keeps', async () => {
    const { machine } = machineWith([]);
    const userDataDir = tempDir('loom-user-data-');
    const main = await started(machine, userDataDir);
    expect((await waitFor(main.api, 'settings', () => true)).leads).toBe(false);

    expect((await main.api.invoke('settings.setLeads', { on: true })).leads).toBe(true);
    await expect(main.api.invoke('settings.setLeads', { on: 'yes' as never })).rejects.toThrow();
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
    await main.api.invoke('settings.setLeads', { on: true });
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
    await main.api.invoke('settings.setLeads', { on: true });
    const project = await main.api.invoke('projects.link', { path: checkout });
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Lead the checkout redesign', lead: true });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));

    await main.api.invoke('settings.setLeads', { on: false });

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
    await main.api.invoke('settings.setLeads', { on: true });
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
    await main.api.invoke('settings.setLeads', { on: true });
    const project = await main.api.invoke('projects.link', { path: checkout });

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Lead the checkout redesign', lead: true });
    const plain = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix the login bug' });
    for (const { id } of [lead, plain]) await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));

    const envs = machine
      .acpMessages()
      .filter((m) => m.message.method === 'session/new')
      .map(mcpEnv)
      .sort((a, b) => a.length - b.length);
    expect(envs).toEqual([
      [],
      [
        { name: 'LOOM_BRIDGE_ADDRESS', value: expect.stringMatching(/^127\.0\.0\.1:\d+$/) },
        { name: 'LOOM_LEAD_TOKEN', value: expect.stringMatching(/^[0-9a-f]{32,}$/) },
        { name: 'LOOM_MCP_INSTRUCTIONS', value: LEAD_INSTRUCTIONS },
      ],
    ]);
  });
});

describe("a Lead's instructions", () => {
  const withUsers = (users: string) => `${LEAD_INSTRUCTIONS}\n\n## The user's Lead instructions\n\nThe user wrote these for every Lead of this Project, on how to steer work in their workflow. Follow them.\n\n${users}`;

  it("follow Loom's own with the user's: the Project's own, or else the default set in Settings", async () => {
    const { machine, checkout } = machineWith([{ chunks: ['On it.'] }, { chunks: ['On it.'] }]);
    const main = await started(machine, tempDir('loom-user-data-'));
    await main.api.invoke('settings.setLeads', { on: true });
    expect((await main.api.invoke('settings.setLeadInstructions', { instructions: '  Write the spec first, then the tasks.\n' })).leadInstructions).toBe('Write the spec first, then the tasks.');
    const project = await main.api.invoke('projects.link', { path: checkout });
    const tooLong = 'x'.repeat(LEAD_INSTRUCTIONS_MAX + 1);
    await expect(main.api.invoke('settings.setLeadInstructions', { instructions: tooLong })).rejects.toThrow(`at most ${LEAD_INSTRUCTIONS_MAX.toLocaleString('en')} characters`);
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
    await main.api.invoke('settings.setLeads', { on: true });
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
      ['session/new', LEAD_INSTRUCTIONS],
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
    await main.api.invoke('settings.setLeads', { on: true });
    await main.api.invoke('settings.setLeadInstructions', { instructions: 'Écris la spécification d’abord.' });
    const project = await main.api.invoke('projects.link', { path: checkout });

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Lead the checkout redesign', lead: true });
    const plain = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', agent: 'Claude Code', prompt: 'Fix the login bug' });
    for (const { id } of [lead, plain]) await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));

    const opened = machine.claudeAcpMessages().filter((m) => m.message.method === 'session/new');
    expect(opened).toHaveLength(2);
    const [leads, plains] = [opened.filter((m) => instructionsOf(m) !== undefined), opened.filter((m) => instructionsOf(m) === undefined)];
    expect(leads).toHaveLength(1);
    expect([leads[0]!.maxMcpDescriptionLength, plains[0]!.maxMcpDescriptionLength]).toEqual([String(Buffer.byteLength(instructionsOf(leads[0]!)!)), undefined]);
  });
});

describe("a Lead's Session", () => {
  it('records the Lead it belongs to', async () => {
    const { machine, checkout } = machineWith([{ chunks: ['On it.'] }, { chunks: ['Done.'] }]);
    const userDataDir = tempDir('loom-user-data-');
    const main = await started(machine, userDataDir);
    await main.api.invoke('settings.setLeads', { on: true });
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
