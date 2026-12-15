import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { git, processEnded, startMain, tempDir, tempMachine, until, waitFor, type AcpMessage, type AcpTurn, type ClaudeAcpMessage, type MainHarness, type Machine, type OpencodeScript } from './harness';
import type { EnvironmentStatus, Session, SessionAskItem, TranscriptItem } from '../../src/shared/api';
import { LEAD_INSTRUCTIONS_MAX } from '../../src/shared/leads';
import { LEAD_INSTRUCTIONS } from '../../src/main/sessions/lead-instructions';
import { SESSION_INSTRUCTIONS } from '../../src/main/sessions/session-instructions';
import { LEAD_CALL_TIMEOUT_MS } from '../../src/main/sessions/lead-tools';

const windows = process.platform === 'win32';

const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready') === true;
const signedIn = [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }];

const mcpEnv = (m: AcpMessage | ClaudeAcpMessage) => (m.message.params!.mcpServers as Array<{ env: Array<{ name: string; value: string }> }>)[0]!.env;

const instructionsOf = (m: AcpMessage | ClaudeAcpMessage) => mcpEnv(m).find((v) => v.name === 'LOOM_MCP_INSTRUCTIONS')?.value;

const asLead = (instructions: string) => `${SESSION_INSTRUCTIONS}\n\n${instructions}`;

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

const models = [
  { providerID: 'anthropic', id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', variants: ['low', 'high'] },
  { providerID: 'anthropic', id: 'claude-fable-5-2', name: 'Claude Fable 5.2', variants: ['high', 'max'] },
];
const loomTool = (name: string, args: Record<string, unknown>) => ({ loomTool: { name, arguments: args } });
const startSession = (args: Record<string, unknown>) => loomTool('start_session', args);
const toolOutputs = (items: TranscriptItem[]) => items.flatMap((i) => (i.kind === 'tool' && i.title.startsWith('loom_') ? [{ status: i.status, output: i.output ?? '' }] : []));
const leadDone = (main: MainHarness, id: number) => waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Done.'), { sessionId: id });

function leadMachine(lead: { prompt: string; chunks: NonNullable<AcpTurn['chunks']>; then?: AcpTurn[] }, others: Record<string, AcpTurn[]> = {}, acp: Omit<NonNullable<OpencodeScript['acp']>, 'turns' | 'promptTurns'> = {}) {
  const machine = tempMachine();
  const checkout = machine.gitClone(machine.gitOrigin('billing-api', 'main'), 'billing-api');
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, models, acp: { turns: [{ chunks: ['Started.'] }], promptTurns: { [lead.prompt]: [{ chunks: lead.chunks }, ...(lead.then ?? [])], ...others }, ...acp } });
  return { machine, checkout };
}

async function withLeads(machine: Machine, checkout: string) {
  const main = await started(machine, tempDir('loom-user-data-'));
  await main.api.invoke('settings.set', { leads: true });
  const project = await main.api.invoke('projects.link', { path: checkout });
  return { main, project };
}

describe("a Lead's Sessions' desktop Notifications", () => {
  it("are left to the Lead's, but for an Approval request", async () => {
    const question = { elicit: { message: 'Which currency?', toolCallId: 'call_q', requestedSchema: { type: 'object', properties: { q0: { type: 'string', title: 'Currency' } }, required: [] } } };
    const elsewhere = { permission: { toolCallId: 'call_w', name: 'write', title: '/etc/hosts', kind: 'edit', locations: [{ path: '/etc/hosts' }], rawInput: { path: '/etc/hosts', content: 'hi\n' } } };
    const { machine, checkout } = leadMachine(
      {
        prompt: 'Lead the checkout redesign',
        chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), startSession({ prompt: 'Write the totals', title: 'Totals' }), startSession({ prompt: 'Write the payment step', title: 'Payment' }), startSession({ prompt: 'Write the address form', title: 'Address' }), { hold: 'lead' }, 'Done.'],
      },
      {
        'Write the cart': [{ chunks: ['Cart written.'] }],
        'Write the totals': [{ chunks: [], error: 'Model overloaded' }],
        'Write the payment step': [{ chunks: [question, 'Payment written.'] }],
        'Write the address form': [{ chunks: [elsewhere, 'Address written.'] }],
      },
    );
    const { main, project } = await withLeads(machine, checkout);
    for (const kind of ['finished', 'question', 'approval', 'feedback', 'stuck'] as const) await main.api.invoke('settings.set', { notifications: { [kind]: true } });

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    for (const [id, reason] of [[2, 'finished'], [3, 'error'], [4, 'question'], [5, 'approval']] as const) await waitFor(main.api, 'sessions', session(id, (s) => s.waitingReason === reason));
    machine.release('lead');
    await leadDone(main, lead.id);
    await waitFor(main.api, 'sessions', session(lead.id, (s) => s.status === 'waiting'));

    expect(main.notifications.map(({ title, body }) => ({ title, body }))).toEqual([
      { title: 'Address', body: 'billing-api: Needs your approval' },
      { title: 'Lead the checkout redesign', body: 'billing-api: Finished' },
    ]);
  });
});

describe("a Lead's Sessions' questions and Approval requests", () => {
  const asksIn = (items: TranscriptItem[]) => items.filter((i): i is SessionAskItem => i.kind === 'session-ask');
  const askOf = (items: TranscriptItem[], sessionId: number) => asksIn(items).find((i) => i.sessionId === sessionId);

  it("show in the Lead's conversation too, naming the Session, answered once from either place, never by the Lead's tools", async () => {
    const question = { elicit: { message: 'Which currency?', toolCallId: 'call_q', requestedSchema: { type: 'object', properties: { q0: { type: 'string', title: 'Currency' } }, required: [] } } };
    const elsewhere = { permission: { toolCallId: 'call_w', name: 'write', title: '/etc/hosts', kind: 'edit', locations: [{ path: '/etc/hosts' }], rawInput: { path: '/etc/hosts', content: 'hi\n' } } };
    const { machine, checkout } = leadMachine(
      {
        prompt: 'Lead the checkout redesign',
        chunks: [
          startSession({ prompt: 'Write the payment step', title: 'Payment' }),
          startSession({ prompt: 'Write the address form', title: 'Address' }),
          { hold: 'asked' },
          loomTool('answer_question', { session: 2, answer: 'euros' }),
          'Done.',
        ],
        then: [{ chunks: ['Noted.'] }],
      },
      {
        'Write the payment step': [{ chunks: [question, 'Payment written.'] }],
        'Write the address form': [{ chunks: [elsewhere, 'Address written.'] }],
      },
    );
    const { main, project } = await withLeads(machine, checkout);

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    await waitFor(main.api, 'sessions', session(2, (s) => s.waitingReason === 'question'));
    await waitFor(main.api, 'sessions', session(3, (s) => s.waitingReason === 'approval'));
    const mirrored = await waitFor(main.api, 'transcript', (items) => asksIn(items).length === 2, { sessionId: lead.id });
    machine.release('asked');
    const [refused] = toolOutputs((await leadDone(main, lead.id)).filter((i) => i.kind !== 'tool' || i.title === 'loom_answer_question'));

    expect(refused!.status).toBe('failed');
    expect(askOf(mirrored, 2)).toMatchObject({ title: 'Payment', ask: { kind: 'question', message: 'Which currency?', state: 'asked' } });
    expect(askOf(mirrored, 3)).toMatchObject({ title: 'Address', ask: { kind: 'approval', detail: '/etc/hosts', state: 'asked' } });
    const own = (id: number, kind: 'question' | 'approval') => waitFor(main.api, 'transcript', () => true, { sessionId: id }).then((list) => list.find((i) => i.kind === kind)!);
    expect(askOf(mirrored, 2)!.ask).toEqual(await own(2, 'question'));
    expect(askOf(mirrored, 3)!.ask).toEqual(await own(3, 'approval'));

    await main.api.invoke('sessions.answer', { id: 2, itemId: askOf(mirrored, 2)!.ask.id, answer: { q0: 'euros' } });
    await expect(main.api.invoke('sessions.answer', { id: 2, itemId: (await own(2, 'question')).id, answer: { q0: 'dollars' } })).rejects.toThrow('no longer asking');
    await main.api.invoke('sessions.approve', { id: 3, itemId: (await own(3, 'approval')).id, decision: 'deny' });
    await expect(main.api.invoke('sessions.approve', { id: 3, itemId: askOf(mirrored, 3)!.ask.id, decision: 'once' })).rejects.toThrow('no longer asking');

    const settled = await waitFor(main.api, 'transcript', (items) => asksIn(items).every((i) => i.ask.state !== 'asked'), { sessionId: lead.id });
    expect(asksIn(settled)).toHaveLength(2);
    expect(askOf(settled, 2)!.ask).toEqual(await own(2, 'question'));
    expect(askOf(settled, 2)!.ask).toMatchObject({ state: 'answered', answer: { q0: 'euros' } });
    expect(askOf(settled, 3)!.ask).toMatchObject({ state: 'denied' });
    expect(askOf(settled, 3)!.ask).toEqual(await own(3, 'approval'));
  });
});

describe('a Lead starting Sessions', () => {
  it("starts one belonging to the Lead, on a new branch from a worktree Lead's, with the Project's Agent, model and Effort and the Lead's Approval mode, never a Lead and with no Lead tools", async () => {
    const { machine, checkout } = leadMachine({
      prompt: 'Lead the checkout redesign',
      chunks: [{ hold: 'dirty' }, startSession({ prompt: 'Spec the checkout steps', title: 'Checkout spec' }), { loomTool: { name: 'list_sessions' } }, 'Done.'],
    });
    const { main, project } = await withLeads(machine, checkout);
    await main.api.invoke('projects.edit', { id: project.id, defaultAgent: 'OpenCode', defaultModel: { model: 'anthropic/claude-fable-5-2', effort: 'max' } });

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true, approvalMode: 'full' });
    writeFileSync(join(lead.workingCopy.path, 'notes.md'), 'Not committed yet\n');
    machine.release('dirty');

    const [startedOne, listed] = toolOutputs(await leadDone(main, lead.id));
    const task = (await main.api.invoke('sessions.list')).find((s) => s.leadId === lead.id)!;
    expect(task).toMatchObject({ title: 'Checkout spec', agent: 'OpenCode', model: 'anthropic/claude-fable-5-2', effort: 'max', fullAccess: true, workingCopy: { kind: 'worktree' } });
    expect(task).not.toHaveProperty('lead');
    expect(task.branch).not.toBe('loom/checkout-redesign');
    expect(git(checkout, 'config', '--get', `branch.${task.branch}.loomBase`)).toBe('loom/checkout-redesign');
    expect(startedOne!.status).toBe('completed');
    expect(JSON.parse(startedOne!.output)).toMatchObject({
      id: task.id,
      title: 'Checkout spec',
      branch: task.branch,
      warning: expect.stringContaining("Your working copy has uncommitted changes, which this Session's new branch doesn't have"),
    });
    expect(JSON.parse(listed!.output)).toEqual([expect.objectContaining({ id: task.id, title: 'Checkout spec', status: expect.any(String), branch: task.branch })]);
    await waitFor(main.api, 'sessions', session(task.id, (s) => s.status === 'waiting'));
    const envs = machine
      .acpMessages()
      .filter((m) => m.message.method === 'session/new')
      .map((m) => mcpEnv(m).map((v) => v.name));
    expect(envs.filter((names) => names.includes('LOOM_LEAD'))).toHaveLength(1);
    expect(envs).toHaveLength(2);
  });

  it("starts one in the Lead's own working copy, or from the default branch for a checkout Lead, on the Agent, model and Effort asked, in the Lead's Approval mode whatever was asked", async () => {
    const { machine, checkout } = leadMachine({
      prompt: 'Follow the billing issues',
      chunks: [
        startSession({ prompt: 'Fix the invoice totals', title: 'Invoice totals', branch: 'lead', agent: 'OpenCode', model: 'anthropic/claude-haiku-5-5', effort: 'low', approvalMode: 'full' }),
        startSession({ prompt: 'Fix the refund emails', title: 'Refund emails' }),
        'Done.',
      ],
    });
    const { main, project } = await withLeads(machine, checkout);
    writeFileSync(join(checkout, 'notes.md'), 'Not committed yet\n');

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Follow the billing issues', lead: true });

    const outputs = toolOutputs(await leadDone(main, lead.id));
    const tasks = (await main.api.invoke('sessions.list')).filter((s) => s.leadId === lead.id);
    const inLeads = tasks.find((s) => s.title === 'Invoice totals')!;
    const onNew = tasks.find((s) => s.title === 'Refund emails')!;
    expect(inLeads).toMatchObject({ workingCopy: { kind: 'checkout', path: checkout }, branch: 'main', model: 'anthropic/claude-haiku-5-5', effort: 'low' });
    expect(inLeads).not.toHaveProperty('fullAccess');
    expect(onNew).toMatchObject({ workingCopy: { kind: 'worktree' } });
    expect(onNew).not.toHaveProperty('model');
    expect(git(checkout, 'config', '--get', `branch.${onNew.branch}.loomBase`)).toBe('origin/main');
    expect(outputs.map((o) => o.status)).toEqual(['completed', 'completed']);
    expect(outputs.map((o) => JSON.parse(o.output) as object).filter((o) => 'warning' in o)).toEqual([]);
    for (const { id } of tasks) await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
  });

  it("refuses one on the Lead's branch while another of its Sessions is Working in its working copy, saying why", async () => {
    const { machine, checkout } = leadMachine(
      {
        prompt: 'Lead the checkout redesign',
        chunks: [startSession({ prompt: 'Write the cart', title: 'Cart', branch: 'lead' }), startSession({ prompt: 'Write the payment step', title: 'Payment', branch: 'lead' }), 'Done.'],
      },
      { 'Write the cart': [{ chunks: [{ hold: 'cart' }, 'Cart written.'] }] },
    );
    const { main, project } = await withLeads(machine, checkout);

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });

    const [first, second] = toolOutputs(await leadDone(main, lead.id));
    const cart = (await main.api.invoke('sessions.list')).find((s) => s.leadId === lead.id)!;
    expect(cart).toMatchObject({ title: 'Cart', status: 'working', workingCopy: lead.workingCopy, branch: 'loom/checkout-redesign' });
    expect(first!.status).toBe('completed');
    expect(second).toEqual({ status: 'failed', output: `Loom refused to start this Session: your Session ${cart.id} (“Cart”) is Working in your working copy. Start it on a new branch, or once that one is done.` });
    expect((await main.api.invoke('sessions.list')).filter((s) => s.leadId === lead.id)).toHaveLength(1);
    machine.release('cart');
  });

  it("links one to the issue it names, with the issue's text in its prompt and a branch named after it", async () => {
    const machine = tempMachine();
    machine.installOpencode({
      version: 'opencode v2.1.4',
      integrations: signedIn,
      acp: {
        turns: [{ chunks: ['Started.'] }],
        promptTurns: {
          'Follow the billing issues': [
            { chunks: [startSession({ prompt: 'Fix it, test first.', title: 'Login bug', issue: '#31' }), startSession({ prompt: 'Fix it.', title: 'Elsewhere', issue: 'https://github.com/someone/else/issues/31' }), 'Done.'] },
          ],
        },
      },
    });
    machine.installForgeCli('gh', { signedInHosts: ['github.com'], issues: [{ number: 31, title: 'Fix the login bug', body: 'Signing in with SSO returns a 500.', url: 'https://github.com/theholocoder/loom/issues/31' }] });
    const checkout = machine.gitClone(machine.gitOrigin('loom', 'main'), 'loom');
    git(checkout, 'remote', 'set-url', 'origin', 'https://github.com/theholocoder/loom.git');
    const { main, project } = await withLeads(machine, checkout);
    await waitFor(main.api, 'projects', (projects) => projects.some((p) => p.forge.state === 'available'));

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Follow the billing issues', lead: true });

    const [, elsewhere] = toolOutputs(await leadDone(main, lead.id));
    const task = (await main.api.invoke('sessions.list')).find((s) => s.leadId === lead.id)!;
    expect(task).toMatchObject({ title: 'Login bug', issue: { number: 31, url: 'https://github.com/theholocoder/loom/issues/31' }, branch: 'loom/31-fix-login-bug' });
    const [prompt] = await waitFor(main.api, 'transcript', (items) => items.length > 0, { sessionId: task.id });
    expect(prompt).toMatchObject({ kind: 'user', text: expect.stringMatching(/Fix the login bug[\s\S]*Signing in with SSO returns a 500\.[\s\S]*Fix it, test first\./) });
    expect(elsewhere).toEqual({ status: 'failed', output: "Loom couldn't start this Session: https://github.com/someone/else/issues/31 isn't an issue of this Project's repository." });
    await waitFor(main.api, 'sessions', session(task.id, (s) => s.status === 'waiting'));
  });

  it('refuses one past the running limit set in Settings, saying why', async () => {
    const { machine, checkout } = leadMachine(
      {
        prompt: 'Follow the billing issues',
        chunks: [startSession({ prompt: 'Fix the invoice totals', title: 'Invoice totals' }), startSession({ prompt: 'Fix the refund emails', title: 'Refund emails' }), 'Done.'],
      },
      { 'Fix the invoice totals': [{ chunks: [{ hold: 'invoices' }, 'Fixed.'] }] },
    );
    const { main, project } = await withLeads(machine, checkout);
    await expect(main.api.invoke('settings.set', { leadRunningLimit: 0 })).rejects.toThrow('A Lead runs a whole number of Sessions at once, at least 1.');
    expect((await main.api.invoke('settings.set', { leadRunningLimit: 1 })).leadRunningLimit).toBe(1);

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Follow the billing issues', lead: true });

    const [, second] = toolOutputs(await leadDone(main, lead.id));
    expect(second).toEqual({
      status: 'failed',
      output: 'Loom refused to start this Session: 1 of your Sessions is running, as many as Settings allow at once. Start it once one of them is done.',
    });
    expect((await main.api.invoke('sessions.list')).filter((s) => s.leadId === lead.id).map((s) => s.title)).toEqual(['Invoice totals']);
    machine.release('invoices');
  });
});

describe('a Lead driving its Sessions', () => {
  const CHEAP = 'anthropic/claude-haiku-5-5';
  const highlightsAnswer = (value: unknown): AcpTurn => ({ chunks: [JSON.stringify(value)] });
  const parsed = (output: { output: string }) => JSON.parse(output.output) as Record<string, unknown>;

  it('reads a summary of one of its Sessions, then its conversation in pages, newest first, and sends it a message at once when it is not running', async () => {
    const cart = `${'A'.repeat(5000)} Cart written.`;
    const totals = `${'B'.repeat(5000)} Totals added.`;
    const { machine, checkout } = leadMachine(
      {
        prompt: 'Lead the checkout redesign',
        chunks: [
          startSession({ prompt: 'Write the cart', title: 'Cart' }),
          { hold: 'written' },
          loomTool('send_message', { session: 2, message: 'Add the totals too.' }),
          { hold: 'totals' },
          loomTool('read_session', { session: 2 }),
          loomTool('read_session', { session: 2, before: 1_000_000 }),
          loomTool('read_session', { session: 2, before: 2 }),
          loomTool('read_session', { session: 2, before: 'the start' }),
          'Done.',
        ],
      },
      { 'Write the cart': [{ chunks: [cart] }, { chunks: [totals] }] },
      {
        highlightTurns: [
          highlightsAnswer({ add: [{ kind: 'not-done', text: 'The cart has no tests.' }, { kind: 'decision', text: 'Kept the old cart API.' }], resolve: [] }),
          highlightsAnswer({ add: [], resolve: [] }),
        ],
      },
    );
    const { main, project } = await withLeads(machine, checkout);
    await main.api.invoke('settings.set', { highlights: { on: true, agent: 'OpenCode', model: CHEAP } });
    const checked = (id: number, count: number) => waitFor(main.api, 'highlights', (h) => !h.checking && !h.pending && h.highlights.length === count, { sessionId: id });

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    const task = (await waitFor(main.api, 'sessions', (list) => list.some((s) => s.leadId === lead.id && s.status === 'waiting'))).find((s) => s.leadId === lead.id)!;
    const [, decided] = (await checked(task.id, 2)).highlights;
    await main.api.invoke('sessions.resolveHighlight', { id: task.id, highlightId: decided!.id, resolved: true });
    writeFileSync(join(task.workingCopy.path, 'cart.ts'), 'export const cart = [];\nexport const total = 0;\nexport const items = 0;\n');
    machine.release('written');
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === totals), { sessionId: task.id });
    await waitFor(main.api, 'sessions', session(task.id, (s) => s.status === 'waiting'));
    await checked(task.id, 2);
    machine.release('totals');

    const [, sent, summary, latest, older, badPage] = toolOutputs(await leadDone(main, lead.id));
    const userItems = (await waitFor(main.api, 'transcript', () => true, { sessionId: task.id })).filter((i) => i.kind === 'user');
    expect(userItems.map((i) => i.kind === 'user' && i.text)).toEqual(['Write the cart', 'Add the totals too.']);
    expect(parsed(sent!)).toMatchObject({ id: task.id, message: 'sent' });
    expect(parsed(summary!)).toEqual({
      id: task.id,
      title: 'Cart',
      status: 'waiting',
      waitingReason: 'finished',
      branch: task.branch,
      lastMessage: totals,
      highlights: [{ kind: 'not-done', text: 'The cart has no tests.' }],
      changes: { base: expect.any(String), files: 1, added: 3, removed: 0, list: ['cart.ts +3 -0 (untracked)'] },
      conversationBefore: expect.any(Number),
    });
    expect(parsed(latest!)).toEqual({ id: task.id, turns: [expect.stringMatching(/^User: Add the totals too\.\nAgent: B+/)], before: userItems[1]!.id });
    expect(userItems[1]!.id).toBe(2);
    expect(parsed(older!)).toEqual({ id: task.id, turns: [expect.stringMatching(/^User: Write the cart\nAgent: A+/)] });
    expect(badPage).toEqual({ status: 'failed', output: 'Loom refused to read this Session: before is a point in its conversation, as conversationBefore or a page gives it.' });
  });

  it('queues a message for one of its Sessions that is running, never interrupting it, sends it once its run settles, and tells the user', async () => {
    const { machine, checkout } = leadMachine(
      {
        prompt: 'Lead the checkout redesign',
        chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), loomTool('send_message', { session: 2, message: 'Add the totals too.' }), loomTool('send_message', { session: 2, message: '  ' }), 'Done.'],
      },
      { 'Write the cart': [{ chunks: [{ hold: 'cart' }, 'Cart written.'] }, { chunks: ['Totals added.'] }] },
    );
    const { main, project } = await withLeads(machine, checkout);

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });

    const [, queued, empty] = toolOutputs(await leadDone(main, lead.id));
    expect(parsed(queued!)).toMatchObject({ id: 2, status: 'working', message: 'queued' });
    expect(empty).toEqual({ status: 'failed', output: 'Loom refused to send this message: give it a message: what to tell the Session.' });
    expect(await waitFor(main.api, 'leadAction', (action) => action !== null)).toEqual({ kind: 'messaged', leadId: lead.id, sessionId: 2 });
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === 2)!.queue).toEqual([expect.objectContaining({ text: 'Add the totals too.' })]);
    machine.release('cart');
    const items = await waitFor(main.api, 'transcript', (list) => list.some((i) => i.kind === 'agent' && i.text === 'Totals added.'), { sessionId: 2 });
    expect(items.flatMap((i) => (i.kind === 'user' || i.kind === 'agent' || i.kind === 'interruption' ? [[i.kind, 'text' in i ? i.text : i.by]] : []))).toEqual([
      ['user', 'Write the cart'],
      ['agent', 'Cart written.'],
      ['user', 'Add the totals too.'],
      ['agent', 'Totals added.'],
    ]);
  });

  it("archives one of its Sessions as the user's Archive does, holding it back while its worktree has unsaved work, and tells the user, then sends it no message", async () => {
    const { machine, checkout } = leadMachine(
      {
        prompt: 'Lead the checkout redesign',
        chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), { hold: 'written' }, loomTool('archive_session', { session: 2 }), { hold: 'cleaned' }, loomTool('archive_session', { session: 2 }), loomTool('send_message', { session: 2, message: 'Add the totals too.' }), 'Done.'],
      },
      { 'Write the cart': [{ chunks: ['Cart written.'] }] },
    );
    const { main, project } = await withLeads(machine, checkout);

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    const task = (await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting'))).find((s) => s.id === 2)!;
    const scratch = join(task.workingCopy.path, 'cart.ts');
    writeFileSync(scratch, 'export const cart = [];\n');
    machine.release('written');
    await waitFor(main.api, 'transcript', (items) => items.filter((i) => i.kind === 'tool' && i.status !== 'running').length === 2, { sessionId: lead.id });
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === 2)).toMatchObject({ status: 'waiting' });
    rmSync(scratch);
    machine.release('cleaned');

    const [, held, archived, toArchived] = toolOutputs(await leadDone(main, lead.id));
    expect(held).toEqual({ status: 'failed', output: 'Loom refused to archive this Session: its worktree has uncommitted changes, which archiving would lose. Commit or push what you need, or ask the user.' });
    expect(parsed(archived!)).toMatchObject({ id: 2, status: 'archived' });
    expect(existsSync(task.workingCopy.path)).toBe(false);
    expect(toArchived).toEqual({ status: 'failed', output: "Loom couldn't send this message: This Session is archived." });
    expect(await waitFor(main.api, 'leadAction', (action) => action !== null)).toEqual({ kind: 'archived', leadId: lead.id, sessionId: 2 });
  });

  it("queues a message behind a question one of its Sessions asked, which only the user answers, and sends it once its run settles", async () => {
    const question = { elicit: { message: 'Which currency?', toolCallId: 'call_q', requestedSchema: { type: 'object', properties: { q0: { type: 'string', title: 'Currency' } }, required: [] } } };
    const { machine, checkout } = leadMachine(
      { prompt: 'Lead the checkout redesign', chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), { hold: 'asked' }, loomTool('send_message', { session: 2, message: 'Add the totals too.' }), 'Done.'] },
      { 'Write the cart': [{ chunks: [question, 'Cart written in euros.'] }, { chunks: ['Totals added.'] }] },
    );
    const { main, project } = await withLeads(machine, checkout);

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting' && s.waitingReason === 'question'));
    machine.release('asked');

    const [, queued] = toolOutputs(await leadDone(main, lead.id));
    expect(parsed(queued!)).toMatchObject({ id: 2, status: 'waiting', waitingReason: 'question', message: 'queued' });
    const card = (await waitFor(main.api, 'transcript', () => true, { sessionId: 2 })).find((i) => i.kind === 'question')!;
    await main.api.invoke('sessions.answer', { id: 2, itemId: card.id, answer: { q0: 'euros' } });
    const items = await waitFor(main.api, 'transcript', (list) => list.some((i) => i.kind === 'agent' && i.text === 'Totals added.'), { sessionId: 2 });
    expect(items.flatMap((i) => (i.kind === 'user' || i.kind === 'agent' ? [i.text] : []))).toEqual(['Write the cart', 'Cart written in euros.', 'Add the totals too.', 'Totals added.']);
  });

  it("stops one of its Sessions' run as the user's Stop does, telling the user, its last turn then saying nothing", async () => {
    const { machine, checkout } = leadMachine(
      {
        prompt: 'Lead the checkout redesign',
        chunks: [
          startSession({ prompt: 'Write the cart', title: 'Cart' }),
          { hold: 'written' },
          loomTool('send_message', { session: 2, message: 'Add the totals too.' }),
          { hold: 'totalling' },
          loomTool('stop_session', { session: 2 }),
          { hold: 'stopped' },
          loomTool('stop_session', { session: 2 }),
          loomTool('read_session', { session: 2 }),
          'Done.',
        ],
      },
      { 'Write the cart': [{ chunks: ['Cart written.'] }, { chunks: [{ hold: 'never' }, 'Totals added.'] }] },
    );
    const { main, project } = await withLeads(machine, checkout);

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting' && s.waitingReason === 'finished'));
    machine.release('written');
    await waitFor(main.api, 'transcript', (items) => items.filter((i) => i.kind === 'user').length === 2, { sessionId: 2 });
    machine.release('totalling');
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting' && s.waitingReason === 'stopped'));
    expect(await waitFor(main.api, 'leadAction', (action) => action?.kind === 'stopped')).toEqual({ kind: 'stopped', leadId: lead.id, sessionId: 2 });
    machine.release('stopped');

    const [, , stopped, again, read] = toolOutputs(await leadDone(main, lead.id));
    expect(parsed(stopped!)).toMatchObject({ id: 2, title: 'Cart' });
    expect(again).toEqual({ status: 'failed', output: "Loom couldn't stop this Session: The agent is not working on this Session." });
    expect(parsed(read!)).toMatchObject({ status: 'waiting', waitingReason: 'stopped', highlights: [] });
    expect(parsed(read!)).not.toHaveProperty('lastMessage');
    expect((await waitFor(main.api, 'transcript', () => true, { sessionId: 2 })).filter((i) => i.kind === 'interruption')).toEqual([expect.objectContaining({ by: 'stop' })]);
  });

  it("refuses every tool for a Session that isn't its own, saying so", async () => {
    const calls = ['read_session', 'send_message', 'stop_session', 'archive_session'].flatMap((name) => [loomTool(name, { session: 1, message: 'Stop that.' }), loomTool(name, { session: 999, message: 'Stop that.' })]);
    const { machine, checkout } = leadMachine({ prompt: 'Lead the checkout redesign', chunks: [{ hold: 'plain' }, ...calls, 'Done.'] }, { 'Fix the login bug': [{ chunks: [{ hold: 'login' }, 'Fixed.'] }] });
    const { main, project } = await withLeads(machine, checkout);
    const plain = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix the login bug' });
    expect(plain.id).toBe(1);

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    machine.release('plain');

    const outputs = toolOutputs(await leadDone(main, lead.id));
    expect(outputs).toEqual(
      [1, 999, 1, 999, 1, 999, 1, 999].map((id) => ({ status: 'failed', output: `Loom refused this call: Session ${id} isn't one of yours. You see and drive only the Sessions you started.` })),
    );
    const untouched = (await main.api.invoke('sessions.list')).find((s) => s.id === plain.id)!;
    expect(untouched).toMatchObject({ status: 'working' });
    expect(untouched).not.toHaveProperty('queue');
    machine.release('login');
    await waitFor(main.api, 'sessions', session(plain.id, (s) => s.status === 'waiting'));
  });
});

describe('Lead notifications', () => {
  const textOf = (m: AcpMessage) => (m.message.params!.prompt as Array<{ text?: string }>).map((block) => block.text ?? '').join('');
  const promptsTo = (machine: Machine, first: string) => {
    const prompts = machine.acpMessages().filter((m) => m.message.method === 'session/prompt');
    const pid = prompts.find((m) => textOf(m).includes(first))!.pid;
    return prompts.filter((m) => m.pid === pid).map(textOf);
  };
  const said = (main: MainHarness, id: number, text: string) => waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === text), { sessionId: id });
  const prompted = (items: TranscriptItem[]) => items.flatMap((i) => (i.kind === 'user' ? [{ text: i.text, ...(i.notifications && { notifications: i.notifications }) }] : []));
  const HEADING = 'Lead notification from Loom, not a message from the user:';

  it("are held while the Lead works and sent together once its run ends, as Loom's prompt, out of its conversation and queue but for a label", async () => {
    const { machine, checkout } = leadMachine(
      {
        prompt: 'Lead the checkout redesign',
        chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), startSession({ prompt: 'Write the totals', title: 'Totals' }), { hold: 'lead' }, 'Done.'],
        then: [{ chunks: ['Noted.'] }],
      },
      { 'Write the cart': [{ chunks: ['Cart written.'] }], 'Write the totals': [{ chunks: [{ hold: 'totals' }, 'Totals written.'] }] },
    );
    const { main, project } = await withLeads(machine, checkout);

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting'));
    machine.release('totals');
    await waitFor(main.api, 'sessions', session(3, (s) => s.status === 'waiting'));
    expect(promptsTo(machine, 'Lead the checkout redesign')).toHaveLength(1);
    machine.release('lead');

    const items = await said(main, lead.id, 'Noted.');
    await waitFor(main.api, 'sessions', session(lead.id, (s) => s.status === 'waiting'));
    expect(prompted(items)).toEqual([
      { text: 'Lead the checkout redesign' },
      {
        text: '',
        notifications: [
          { sessionId: 2, title: 'Cart', kind: 'finished' },
          { sessionId: 3, title: 'Totals', kind: 'finished' },
        ],
      },
    ]);
    expect(promptsTo(machine, 'Lead the checkout redesign')).toEqual(['Lead the checkout redesign', `${HEADING}\n- Your Session 2 “Cart” finished.\n- Your Session 3 “Totals” finished.`]);
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === lead.id)).not.toHaveProperty('queue');
  });

  it('tell the Lead when one of its Sessions finishes, fails, asks a question, is held on an Approval request or gets a message from the user, with what it said', async () => {
    const question = { elicit: { message: 'Which currency?', toolCallId: 'call_q', requestedSchema: { type: 'object', properties: { q0: { type: 'string', title: 'Currency' } }, required: [] } } };
    const elsewhere = { permission: { toolCallId: 'call_w', name: 'write', title: '/etc/hosts', kind: 'edit', locations: [{ path: '/etc/hosts' }], rawInput: { path: '/etc/hosts', content: 'hi\n' } } };
    const { machine, checkout } = leadMachine(
      {
        prompt: 'Lead the checkout redesign',
        chunks: [
          startSession({ prompt: 'Write the cart', title: 'Cart' }),
          startSession({ prompt: 'Write the totals', title: 'Totals' }),
          startSession({ prompt: 'Write the payment step', title: 'Payment' }),
          startSession({ prompt: 'Write the address form', title: 'Address' }),
          { hold: 'lead' },
          'Done.',
        ],
        then: [{ chunks: ['Noted.'] }],
      },
      {
        'Write the cart': [{ chunks: ['Cart written.'] }, { chunks: ['Euros used.'] }],
        'Write the totals': [{ chunks: [{ hold: 'totals' }], error: 'Model overloaded' }],
        'Write the payment step': [{ chunks: [{ hold: 'payment' }, question, 'Payment written.'] }],
        'Write the address form': [{ chunks: [{ hold: 'address' }, elsewhere, 'Address written.'] }],
      },
    );
    const { main, project } = await withLeads(machine, checkout);

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting'));
    machine.release('totals');
    const failed = (await waitFor(main.api, 'sessions', session(3, (s) => s.waitingReason === 'error'))).find((s) => s.id === 3)!;
    machine.release('payment');
    await waitFor(main.api, 'sessions', session(4, (s) => s.waitingReason === 'question'));
    machine.release('address');
    await waitFor(main.api, 'sessions', session(5, (s) => s.waitingReason === 'approval'));
    await main.api.invoke('sessions.send', { id: 2, prompt: 'Use euros.' });
    await said(main, 2, 'Euros used.');
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting'));
    machine.release('lead');

    const items = await said(main, lead.id, 'Noted.');
    expect(failed.error).toContain('Model overloaded');
    expect(prompted(items)[1]).toEqual({
      text: '',
      notifications: [
        { sessionId: 2, title: 'Cart', kind: 'finished' },
        { sessionId: 3, title: 'Totals', kind: 'failed', detail: failed.error },
        { sessionId: 4, title: 'Payment', kind: 'question', detail: 'Which currency?' },
        { sessionId: 5, title: 'Address', kind: 'approval', detail: '/etc/hosts' },
        { sessionId: 2, title: 'Cart', kind: 'message', detail: 'Use euros.' },
        { sessionId: 2, title: 'Cart', kind: 'finished' },
      ],
    });
    expect(promptsTo(machine, 'Lead the checkout redesign')[1]).toBe(
      [
        HEADING,
        '- Your Session 2 “Cart” finished.',
        `- Your Session 3 “Totals” failed: ${failed.error}`,
        '- Your Session 4 “Payment” asked a question, which only the user answers: Which currency?',
        '- Your Session 5 “Address” is held on an Approval request, which only the user answers: /etc/hosts',
        '- The user wrote to your Session 2 “Cart”: Use euros.',
        '- Your Session 2 “Cart” finished.',
      ].join('\n'),
    );
    const asked = (id: number, kind: 'question' | 'approval') => waitFor(main.api, 'transcript', () => true, { sessionId: id }).then((list) => list.find((i) => i.kind === kind)!);
    await main.api.invoke('sessions.answer', { id: 4, itemId: (await asked(4, 'question')).id, answer: { q0: 'euros' } });
    await main.api.invoke('sessions.approve', { id: 5, itemId: (await asked(5, 'approval')).id, decision: 'deny' });
    for (const id of [4, 5]) await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting' && s.waitingReason !== 'question' && s.waitingReason !== 'approval'));
  });

  it("pause after 10 turns in a row they started without a message from the user, the Lead left Waiting saying so, until the user's next message, which they go with; the Lead's own messages are no news", async () => {
    const again = { chunks: [loomTool('send_message', { session: 2, message: 'Once more.' }), 'Sent.'] };
    const { machine, checkout } = leadMachine(
      { prompt: 'Lead the checkout redesign', chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), 'Done.'], then: [...Array.from({ length: 10 }, () => again), { chunks: ['Resumed.'] }] },
      { 'Write the cart': Array.from({ length: 11 }, () => ({ chunks: ['Written.'] })) },
    );
    const { main, project } = await withLeads(machine, checkout);

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });

    const paused = await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'notifications-paused'), { sessionId: lead.id });
    await waitFor(main.api, 'sessions', session(lead.id, (s) => s.status === 'waiting' && s.unread));
    await waitFor(main.api, 'transcript', (items) => items.filter((i) => i.kind === 'user').length === 11, { sessionId: 2 });
    expect(paused.at(-1)).toMatchObject({ kind: 'notifications-paused', turns: 10 });
    const told = prompted(paused).slice(1);
    expect(told).toHaveLength(10);
    expect(told.every((p) => p.text === '' && p.notifications?.every((n) => n.sessionId === 2 && n.kind === 'finished'))).toBe(true);
    expect(promptsTo(machine, 'Lead the checkout redesign')).toHaveLength(11);

    await main.api.invoke('sessions.send', { id: lead.id, prompt: 'Carry on.' });

    const items = await said(main, lead.id, 'Resumed.');
    expect(prompted(items).at(-1)).toEqual({ text: 'Carry on.', notifications: [{ sessionId: 2, title: 'Cart', kind: 'finished' }] });
    expect(promptsTo(machine, 'Lead the checkout redesign')).toHaveLength(12);
  });

  describe('on news from Babysit', () => {
    const MINUTE = 60_000;
    const PULL = 'https://github.com/theholocoder/loom/pull/12';
    const comment = { comments: [{ id: 2, author: 'bob', body: 'Please add a test', url: `${PULL}#c2` }] };

    async function babysatLeadsSession(leadThen: AcpTurn[], sessionTurns: AcpTurn[]) {
      const machine = tempMachine();
      const issues = [{ number: 31, title: 'Fix the login bug', body: 'Signing in with SSO returns a 500.', url: 'https://github.com/theholocoder/loom/issues/31' }];
      const forge = (activity: Record<string, unknown> = {}) =>
        machine.installForgeCli('gh', { signedInHosts: ['github.com'], issues, mergeRequests: [{ number: 12, url: PULL, branch: 'loom/31-fix-login-bug', ...activity }] });
      forge();
      machine.installOpencode({
        version: 'opencode v2.1.4',
        integrations: signedIn,
        acp: { turns: [], promptTurns: { 'Follow the billing issues': [{ chunks: [startSession({ prompt: 'Fix it.', title: 'Login bug', issue: '#31' }), 'Done.'] }, ...leadThen], 'Fix it.': sessionTurns } },
      });
      const checkout = machine.gitClone(machine.gitOrigin('loom', 'main'), 'loom');
      git(checkout, 'remote', 'set-url', 'origin', 'https://github.com/theholocoder/loom.git');
      const { main, project } = await withLeads(machine, checkout);
      await waitFor(main.api, 'projects', (projects) => projects.some((p) => p.forge.state === 'available'));
      const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Follow the billing issues', lead: true });
      await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting' && s.babysit?.lastPollAt !== undefined));
      await said(main, lead.id, 'Noted.');
      await waitFor(main.api, 'sessions', session(lead.id, (s) => s.status === 'waiting'));
      return { machine, main, lead, forge };
    }

    async function commentArrives(main: MainHarness, forge: (activity: Record<string, unknown>) => void) {
      forge(comment);
      await main.elapse(3 * MINUTE);
      const at = main.clock.now();
      await waitFor(main.api, 'sessions', session(2, (s) => s.babysit?.lastPollAt === at));
      await main.elapse(2 * MINUTE);
    }

    it('tell the Lead what would have made its Session Waiting', async () => {
      const { machine, main, lead, forge } = await babysatLeadsSession([{ chunks: ['Noted.'] }, { chunks: ['Reading the review.'] }], [{ chunks: ['Fixed.'] }]);

      await commentArrives(main, forge);

      const items = await said(main, lead.id, 'Reading the review.');
      expect((await main.api.invoke('sessions.list')).find((s) => s.id === 2)).toMatchObject({ waitingReason: 'feedback' });
      expect(prompted(items).at(-1)).toEqual({ text: '', notifications: [{ sessionId: 2, title: 'Login bug', kind: 'babysit', detail: 'a comment' }] });
      expect(promptsTo(machine, 'Follow the billing issues').at(-1)).toBe(`${HEADING}\n- Your Session 2 “Login bug” has news from Babysit on its Merge request: a comment`);
    });

    it("leave Babysit's auto-prompt to prompt the Session itself, the Lead told only once it finishes", async () => {
      const { machine, main, lead, forge } = await babysatLeadsSession([{ chunks: ['Noted.'] }, { chunks: ['Good.'] }], [{ chunks: ['Fixed.'] }, { chunks: ['Test added.'] }]);
      await main.api.invoke('sessions.setAutoPrompt', { id: 2, on: true });

      await commentArrives(main, forge);

      await said(main, 2, 'Test added.');
      const items = await said(main, lead.id, 'Good.');
      expect(prompted(items).at(-1)).toEqual({ text: '', notifications: [{ sessionId: 2, title: 'Login bug', kind: 'finished' }] });
      expect(promptsTo(machine, 'Fix it.').at(-1)).toContain('Please add a test');
    });
  });

  it("wait for the user's next message once the user stopped the Lead, rather than start it again", async () => {
    const { machine, checkout } = leadMachine(
      { prompt: 'Lead the checkout redesign', chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), { hold: 'lead' }, 'Done.'], then: [{ chunks: ['Going on.'] }] },
      { 'Write the cart': [{ chunks: [{ hold: 'cart' }, 'Cart written.'] }] },
    );
    const { main, project } = await withLeads(machine, checkout);
    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'working'));
    await main.api.invoke('sessions.stop', { id: lead.id });
    await waitFor(main.api, 'sessions', session(lead.id, (s) => s.waitingReason === 'stopped'));

    machine.release('cart');
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting'));
    expect(prompted(await waitFor(main.api, 'transcript', () => true, { sessionId: lead.id }))).toEqual([{ text: 'Lead the checkout redesign' }]);
    await main.api.invoke('sessions.send', { id: lead.id, prompt: 'Go on.' });

    const items = await said(main, lead.id, 'Going on.');
    expect(prompted(items).at(-1)).toEqual({ text: 'Go on.', notifications: [{ sessionId: 2, title: 'Cart', kind: 'finished' }] });
    machine.release('lead');
  });

  it("go with a message the user sends the Lead while they are held, in the one turn", async () => {
    const { machine, checkout } = leadMachine(
      { prompt: 'Lead the checkout redesign', chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), { hold: 'lead' }, 'Done.'], then: [{ chunks: ['Both noted.'] }] },
      { 'Write the cart': [{ chunks: ['Cart written.'] }] },
    );
    const { main, project } = await withLeads(machine, checkout);

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting'));
    await main.api.invoke('sessions.send', { id: lead.id, prompt: 'Then the payment step.' });
    machine.release('lead');

    const items = await said(main, lead.id, 'Both noted.');
    await waitFor(main.api, 'sessions', session(lead.id, (s) => s.status === 'waiting'));
    expect(prompted(items).slice(1)).toEqual([{ text: 'Then the payment step.', notifications: [{ sessionId: 2, title: 'Cart', kind: 'finished' }] }]);
    expect(promptsTo(machine, 'Lead the checkout redesign').slice(1)).toEqual([`${HEADING}\n- Your Session 2 “Cart” finished.\n\nThe user's message to you:\n\nThen the payment step.`]);
  });

  it('wait for the next turn when the user sends the Lead a slash command while they are held, so the agent still reads it as a command', async () => {
    const { machine, checkout } = leadMachine(
      { prompt: 'Lead the checkout redesign', chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), { hold: 'lead' }, 'Done.'], then: [{ chunks: ['Reviewed.'] }, { chunks: ['Cart noted.'] }] },
      { 'Write the cart': [{ chunks: ['Cart written.'] }] },
    );
    const { main, project } = await withLeads(machine, checkout);

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting'));
    await main.api.invoke('sessions.send', { id: lead.id, prompt: '/code-review' });
    machine.release('lead');

    const items = await said(main, lead.id, 'Cart noted.');
    await waitFor(main.api, 'sessions', session(lead.id, (s) => s.status === 'waiting'));
    expect(prompted(items).slice(1)).toEqual([{ text: '/code-review' }, { text: '', notifications: [{ sessionId: 2, title: 'Cart', kind: 'finished' }] }]);
    expect(promptsTo(machine, 'Lead the checkout redesign').slice(1)).toEqual(['/code-review', `${HEADING}\n- Your Session 2 “Cart” finished.`]);
  });

  it('go with a message the user sends the Lead while they are held that starts with a path, not a command, in the one turn', async () => {
    const { machine, checkout } = leadMachine(
      { prompt: 'Lead the checkout redesign', chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), { hold: 'lead' }, 'Done.'], then: [{ chunks: ['Both noted.'] }] },
      { 'Write the cart': [{ chunks: ['Cart written.'] }] },
    );
    const { main, project } = await withLeads(machine, checkout);

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting'));
    await main.api.invoke('sessions.send', { id: lead.id, prompt: '/src/cart.ts throws on checkout' });
    machine.release('lead');

    const items = await said(main, lead.id, 'Both noted.');
    await waitFor(main.api, 'sessions', session(lead.id, (s) => s.status === 'waiting'));
    expect(prompted(items).slice(1)).toEqual([{ text: '/src/cart.ts throws on checkout', notifications: [{ sessionId: 2, title: 'Cart', kind: 'finished' }] }]);
  });
});

describe("a Lead's reports", () => {
  const reports = (items: TranscriptItem[]) => items.flatMap((i) => (i.kind === 'tool' && i.title === 'loom_report' ? [{ status: i.status, output: i.output ?? '' }] : []));
  const turns = (items: TranscriptItem[]) => items.flatMap((i) => (i.kind === 'user' ? [{ text: i.text, ...(i.report && { report: i.report }) }] : []));

  it("tag the turn Lead notifications started with how much it needs the user and a note, which a restart keeps, and are refused on a turn answering the user, saying why", async () => {
    const { machine, checkout } = leadMachine(
      {
        prompt: 'Lead the checkout redesign',
        chunks: [loomTool('report', { attention: 'update', note: 'Started the cart.' }), startSession({ prompt: 'Write the cart', title: 'Cart' }), 'Done.'],
        then: [
          {
            chunks: [
              loomTool('report', { attention: 'loud', note: 'Cart written.' }),
              loomTool('report', { attention: 'needs', note: ' ' }),
              loomTool('report', { attention: 'update', note: 'Cart written.' }),
              loomTool('report', { attention: 'needs', note: 'Pick the cart API.' }),
              'Which cart API?',
            ],
          },
        ],
      },
      { 'Write the cart': [{ chunks: ['Cart written.'] }] },
    );
    const userDataDir = tempDir('loom-user-data-');
    const main = await started(machine, userDataDir);
    await main.api.invoke('settings.set', { leads: true });
    const project = await main.api.invoke('projects.link', { path: checkout });

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    const items = await waitFor(main.api, 'transcript', (list) => list.some((i) => i.kind === 'agent' && i.text === 'Which cart API?'), { sessionId: lead.id });

    expect(reports(items)).toEqual([
      { status: 'failed', output: "Loom refused to report on this turn: it answers the user's message, which they always see in full. Just write your answer." },
      { status: 'failed', output: 'Loom refused to report on this turn: attention is none, update or needs, not "loud".' },
      { status: 'failed', output: 'Loom refused to report on this turn: give it a note, the turn in one short line.' },
      { status: 'completed', output: JSON.stringify({ attention: 'update', note: 'Cart written.' }) },
      { status: 'completed', output: JSON.stringify({ attention: 'needs', note: 'Pick the cart API.' }) },
    ]);
    const reported = [{ text: 'Lead the checkout redesign' }, { text: '', report: { attention: 'needs', note: 'Pick the cart API.' } }];
    expect(turns(items)).toEqual(reported);
    await waitFor(main.api, 'sessions', session(lead.id, (s) => s.status === 'waiting'));
    await main.close();

    expect(turns(await waitFor((await started(machine, userDataDir)).api, 'transcript', (list) => list.length > 0, { sessionId: lead.id }))).toEqual(reported);
  });
});

describe('archiving or deleting a Lead', () => {
  const twoSessions = () =>
    leadMachine(
      {
        prompt: 'Lead the checkout redesign',
        chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), startSession({ prompt: 'Write the totals', title: 'Totals' }), 'Done.'],
        then: [{ chunks: ['Noted.'] }],
      },
      { 'Write the cart': [{ chunks: [{ hold: 'cart' }, 'Cart written.'] }], 'Write the totals': [{ chunks: ['Totals written.'] }] },
    );

  async function leading(machine: Machine, checkout: string) {
    const { main, project } = await withLeads(machine, checkout);
    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    await leadDone(main, lead.id);
    await waitFor(main.api, 'sessions', session(lead.id, (s) => s.status === 'waiting'));
    const tasks = await waitFor(main.api, 'sessions', (list) => list.filter((s) => s.leadId === lead.id).length === 2);
    const cart = tasks.find((s) => s.title === 'Cart')!;
    const totals = tasks.find((s) => s.title === 'Totals')!;
    await waitFor(main.api, 'sessions', session(cart.id, (s) => s.status === 'working'));
    await waitFor(main.api, 'sessions', session(totals.id, (s) => s.status === 'waiting'));
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Noted.'), { sessionId: lead.id });
    await waitFor(main.api, 'sessions', session(lead.id, (s) => s.status === 'waiting'));
    return { main, lead, cart, totals };
  }

  const statuses = async (main: MainHarness) => Object.fromEntries((await main.api.invoke('sessions.list')).map((s) => [s.title, s.status]));

  it("archives its Sessions with it, stopping the running ones, closing none while a worktree has unsaved work until the user says what to do with it; reopening it leaves them archived", async () => {
    const { machine, checkout } = twoSessions();
    const { main, lead, cart, totals } = await leading(machine, checkout);
    writeFileSync(join(machine.home, '.gitconfig'), '[user]\n\tname = Dev\n\temail = dev@example.com\n[commit]\n\tgpgsign = false\n');
    writeFileSync(join(totals.workingCopy.path, 'totals.ts'), 'export const total = 0;\n');

    const held = await main.api.invoke('sessions.archive', { id: lead.id });

    expect(held).toEqual({ archived: false, unsavedWork: { uncommitted: true, unpushedCommits: 0, detached: false }, heldBack: [{ sessionId: totals.id, title: 'Totals', unsavedWork: { uncommitted: true, unpushedCommits: 0, detached: false } }] });
    expect(await statuses(main)).toEqual({ 'Lead the checkout redesign': 'waiting', Cart: 'working', Totals: 'waiting' });

    expect(await main.api.invoke('sessions.archive', { id: lead.id, commitWork: true })).toEqual({ archived: true });
    expect(await statuses(main)).toEqual({ 'Lead the checkout redesign': 'archived', Cart: 'archived', Totals: 'archived' });
    expect(git(checkout, 'log', '-1', '--format=%s', totals.branch!)).toBe('WIP: Totals');
    for (const path of [lead.workingCopy.path, cart.workingCopy.path, totals.workingCopy.path]) expect(existsSync(path)).toBe(false);

    expect(await main.api.invoke('sessions.unarchive', { id: lead.id })).toEqual({ reopened: true });
    expect(await statuses(main)).toEqual({ 'Lead the checkout redesign': 'waiting', Cart: 'archived', Totals: 'archived' });
  });

  it("holds the Lead and its Sessions back on the Lead's own worktree's unsaved work", async () => {
    const { machine, checkout } = twoSessions();
    const { main, lead } = await leading(machine, checkout);
    writeFileSync(join(lead.workingCopy.path, 'notes.md'), 'Not committed yet\n');

    expect(await main.api.invoke('sessions.archive', { id: lead.id })).toMatchObject({ archived: false, heldBack: [{ sessionId: lead.id, title: 'Lead the checkout redesign' }] });
    expect(await statuses(main)).toEqual({ 'Lead the checkout redesign': 'waiting', Cart: 'working', Totals: 'waiting' });

    expect(await main.api.invoke('sessions.archive', { id: lead.id, discard: true })).toEqual({ archived: true });
    expect(await statuses(main)).toEqual({ 'Lead the checkout redesign': 'archived', Cart: 'archived', Totals: 'archived' });
  });

  it("holds the Lead and the Session working in its worktree with it back on that worktree's unsaved work, archiving neither", async () => {
    const { machine, checkout } = leadMachine(
      { prompt: 'Lead the checkout redesign', chunks: [startSession({ prompt: 'Write the cart', title: 'Cart', branch: 'lead' }), 'Done.'] },
      { 'Write the cart': [{ chunks: ['Cart written.'] }] },
    );
    const { main, project } = await withLeads(machine, checkout);
    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    await leadDone(main, lead.id);
    await waitFor(main.api, 'sessions', (list) => list.some((s) => s.leadId === lead.id && s.status === 'waiting') && list.some((s) => s.id === lead.id && s.status === 'waiting'));
    writeFileSync(join(lead.workingCopy.path, 'notes.md'), 'Not committed yet\n');

    expect(await main.api.invoke('sessions.archive', { id: lead.id })).toMatchObject({ archived: false, unsavedWork: { uncommitted: true } });
    expect(await statuses(main)).toEqual({ 'Lead the checkout redesign': 'waiting', Cart: 'waiting' });

    expect(await main.api.invoke('sessions.archive', { id: lead.id, discard: true })).toEqual({ archived: true });
    expect(await statuses(main)).toEqual({ 'Lead the checkout redesign': 'archived', Cart: 'archived' });
    expect(existsSync(lead.workingCopy.path)).toBe(false);
  });

  it('deletes its Sessions with it, archived ones too, stopping the running ones and holding back unsaved work as archiving does', async () => {
    const { machine, checkout } = twoSessions();
    const { main, lead, cart, totals } = await leading(machine, checkout);
    expect(await main.api.invoke('sessions.archive', { id: totals.id })).toEqual({ archived: true });
    writeFileSync(join(cart.workingCopy.path, 'cart.ts'), 'export const cart = [];\n');

    expect(await main.api.invoke('sessions.delete', { id: lead.id })).toEqual({
      deleted: false,
      unsavedWork: { uncommitted: true, unpushedCommits: 0, detached: false },
      heldBack: [{ sessionId: cart.id, title: 'Cart', unsavedWork: { uncommitted: true, unpushedCommits: 0, detached: false } }],
    });
    expect(await statuses(main)).toEqual({ 'Lead the checkout redesign': 'waiting', Cart: 'working', Totals: 'archived' });

    expect(await main.api.invoke('sessions.delete', { id: lead.id, discard: true })).toEqual({ deleted: true });
    expect(await main.api.invoke('sessions.list')).toEqual([]);
    for (const path of [lead.workingCopy.path, cart.workingCopy.path]) expect(existsSync(path)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('archives it while one of its Sessions is being deleted, once that one is gone', async () => {
    const { machine, checkout } = twoSessions();
    const { main, lead, totals } = await leading(machine, checkout);
    const { held, release } = machine.holdCommand('git', `-C ${totals.workingCopy.path} status --porcelain --ignore-submodules=none`);
    const deleting = main.api.invoke('sessions.delete', { id: totals.id });
    await until(held);

    const archiving = main.api.invoke('sessions.archive', { id: lead.id, discard: true });
    await waitFor(main.api, 'sessions', session(lead.id, (s) => s.archiving?.steps[s.archiving.done] === 'lead-sessions'));
    release();

    expect(await deleting).toEqual({ deleted: true });
    expect(await archiving).toEqual({ archived: true });
    expect(await statuses(main)).toEqual({ 'Lead the checkout redesign': 'archived', Cart: 'archived' });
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
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(machine.acpMessages().some((m) => m.message.method === 'session/cancel')).toBe(false);
    const [first, ...others] = pids(machine);
    expect(others).toEqual([]);
    machine.release('busy');

    const items = await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Leading now.'), { sessionId: id });
    await processEnded(first!);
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
