import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { startMain, tempDir, tempMachine, waitFor, type AcpTurn, type Machine } from './harness';
import type { EnvironmentStatus, Session, TranscriptItem } from '../../src/shared/api';

const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready') === true;
const signedIn = [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }];

const session = (id: number, check: (s: Session) => boolean) => (sessions: Session[]) => sessions.some((s) => s.id === id && check(s));

function machineWith(turns: AcpTurn[]): { machine: Machine; checkout: string } {
  const machine = tempMachine();
  const checkout = machine.gitClone(machine.gitOrigin('billing-api', 'main'), 'billing-api');
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns } });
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
      .map((m) => ({ lead: m.cwd === checkout.replaceAll('\\', '/'), env: (m.message.params!.mcpServers as Array<{ env: unknown }>)[0]!.env }));
    expect(envs.find((e) => !e.lead)?.env).toEqual([]);
    expect(envs.find((e) => e.lead)?.env).toEqual([
      { name: 'LOOM_BRIDGE_ADDRESS', value: expect.stringMatching(/^127\.0\.0\.1:\d+$/) },
      { name: 'LOOM_LEAD_TOKEN', value: expect.stringMatching(/^[0-9a-f]{32,}$/) },
    ]);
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
