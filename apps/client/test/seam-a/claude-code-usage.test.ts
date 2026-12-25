import { chmodSync, existsSync, readdirSync, utimesSync } from 'node:fs';
import { basename, join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../../src/main/storage/database';
import { migrations } from '../../src/main/storage/migrations';
import type { EnvironmentStatus } from '../../src/shared/api';
import { startMain, tempDir, tempMachine, until, waitFor, type AcpTurn, type MainHarness, type Machine } from './harness';
import type { ClaudeScript } from './machine';
import { claudeProjects } from './stand-ins/claude-transcripts.mjs';

const windows = process.platform === 'win32';
const DAY_MS = 24 * 60 * 60_000;

const ready = (name: string) => (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.find((a) => a.name === name)?.state === 'ready';
const MODELS = [
  { value: 'default', name: 'Default (recommended)', id: 'claude-sonnet-5-5' },
  { value: 'haiku', name: 'Haiku', id: 'claude-haiku-5-5' },
];

function claudeMachine(turns: AcpTurn[] = [], billing?: ClaudeScript['billing']): { machine: Machine; checkout: string } {
  const machine = tempMachine();
  machine.installClaude({ version: '2.1.332', signedIn: true, ...(billing ? { billing } : {}), acp: { models: MODELS, turns } });
  return { machine, checkout: machine.gitRepo('billing-api') };
}

async function start(machine: Machine, checkout: string, options: { userDataDir?: string } = {}) {
  const main = await startMain({ readUsage: true, machine, now: Date.now(), ...options });
  await waitFor(main.api, 'environments', ready('Claude Code'));
  const project = await main.api.invoke('projects.link', { path: checkout });
  return { main, project };
}

async function settled(main: MainHarness, days: 7 | 30 | 90 = 7) {
  await main.api.invoke('usage.read');
  await waitFor(main.api, 'usage', (u) => !u.counting);
  return main.api.invoke('usage.dashboard', { days });
}

function transcriptWritten(machine: Machine, name: string): boolean {
  const projects = claudeProjects(machine.home);
  return existsSync(projects) && readdirSync(projects, { recursive: true }).some((path) => basename(String(path)) === name);
}

const waiting = (main: MainHarness, id: number) => waitFor(main.api, 'sessions', (sessions) => sessions.find((s) => s.id === id)?.status === 'waiting');

describe.skipIf(windows)("usage from Claude Code's transcripts", () => {
  it('counts a Session’s steps and its Subagents’, once, with every token kind, pricing them as Claude Code reports no cost', async () => {
    const { machine, checkout } = claudeMachine([
      {
        chunks: ['Done.'],
        tokens: { inputTokens: 10, outputTokens: 200, thoughtTokens: 50, cachedReadTokens: 3000, cachedWriteTokens: 400 },
        records: [
          { id: 'a83', tokens: { inputTokens: 500, outputTokens: 50 }, model: { providerID: 'anthropic', id: 'claude-haiku-5-5' } },
          { id: '$ROOT', tokens: { inputTokens: 300, outputTokens: 30 } },
        ],
      },
    ]);
    const { main, project } = await start(machine, checkout);
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Fix the login bug' });
    await waiting(main, id);

    const dashboard = await settled(main);
    const again = await settled(main);

    expect(dashboard.tokens).toBe(3660 + 550 + 330);
    expect(dashboard.mix).toEqual({ input: 810, output: 280, reasoning: 50, cacheRead: 3000, cacheWrite: 400 });
    const sonnet = (310 * 2 + 280 * 10 + 3000 * 0.1 + 400 * 2.5) / 1e6;
    const haiku = (500 * 0.1 + 50 * 0.5) / 1e6;
    expect(dashboard.cost).toEqual({ reported: 0, estimated: sonnet + haiku, apiEquivalent: 0, unknownTokens: 0 });
    expect(dashboard.plans).toEqual([]);
    expect(dashboard.perModel).toEqual([
      { model: 'claude-sonnet-5-5', name: 'Sonnet 5.5', tokens: 3990, cost: { reported: 0, estimated: sonnet, apiEquivalent: 0, unknownTokens: 0 } },
      { model: 'claude-haiku-5-5', name: 'Haiku 5.5', tokens: 550, cost: { reported: 0, estimated: haiku, apiEquivalent: 0, unknownTokens: 0 } },
    ]);
    expect(dashboard.topSessions).toMatchObject([{ sessionId: id, tokens: 4540, cost: { estimated: sonnet + haiku } }]);
    expect(dashboard.perPlace.map((p) => p.key)).toEqual([`project:${project.id}`]);
    expect(again).toEqual(dashboard);
    const session = (await main.api.invoke('sessions.list')).find((s) => s.id === id)!;
    expect(session.usage).toMatchObject({ tokens: 4540, reportedCost: 0, costUnknown: true });
  });

  it('keeps what each Subagent used, once, across a restart', async () => {
    const launch = { sessionUpdate: 'session_message', messageId: 'toolu_1', senderSessionId: '$ROOT', recipientSessionId: 'a83', content: [{ type: 'text', text: 'Find where sessions are checked.' }], recipientMessageId: 'toolu_1' };
    const { machine, checkout } = claudeMachine([
      {
        chunks: [
          { session: '$ROOT', update: { sessionUpdate: 'subagent_update', sessionId: 'a83', title: 'Explore auth', description: 'Explore', state: { state: 'running' } } },
          { session: '$ROOT', update: launch },
          { session: 'a83', update: { ...launch, recipientMessageId: undefined, senderMessageId: 'toolu_1' } },
          { session: '$ROOT', update: { sessionUpdate: 'subagent_update', sessionId: 'a83', state: { state: 'idle', stopReason: 'end_turn' } } },
        ],
        tokens: { inputTokens: 10, outputTokens: 200 },
        records: [{ id: 'a83', tokens: { inputTokens: 500, outputTokens: 50, cachedReadTokens: 3000 } }],
      },
    ]);
    const userDataDir = tempDir('loom-claude-usage-');
    const { main, project } = await start(machine, checkout, { userDataDir });
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Fix the login bug' });
    await waitFor(main.api, 'subagents', (list) => list[0]?.status === 'completed', { sessionId: id });
    await until(() => transcriptWritten(machine, 'agent-a83.jsonl'));
    await settled(main);
    const kept = { id: 'a83', prompt: 'Find where sessions are checked.', tokens: 3550 };
    expect(await waitFor(main.api, 'subagents', () => true, { sessionId: id })).toMatchObject([kept]);

    await main.close();
    const later = await startMain({ readUsage: true, machine, userDataDir, now: Date.now() });
    expect(await waitFor(later.api, 'subagents', () => true, { sessionId: id })).toMatchObject([kept]);
  });

  it('counts use outside Loom under the Project it ran in, else its folder, its past too, nothing twice after a restart', async () => {
    const { machine, checkout } = claudeMachine();
    const now = Date.now();
    machine.useClaudeCodeOutsideLoom('mine', { inputTokens: 9000, outputTokens: 900 }, 'claude-sonnet-5-5', { at: now - 40 * DAY_MS, directory: checkout });
    machine.useClaudeCodeOutsideLoom('mine', { inputTokens: 3000, outputTokens: 300 }, 'claude-sonnet-5-5', { at: now - 3 * DAY_MS, directory: checkout });
    machine.useClaudeCodeOutsideLoom('mine', { inputTokens: 40, outputTokens: 4 }, 'claude-haiku-5-5', { at: now - 3 * DAY_MS, directory: checkout, agent: 'b12' });
    machine.useClaudeCodeOutsideLoom('elsewhere', { inputTokens: 70, outputTokens: 7 }, 'claude-sonnet-5-5', { at: now - DAY_MS });
    const userDataDir = tempDir('loom-claude-usage-');
    const { main, project } = await start(machine, checkout, { userDataDir });

    const week = await settled(main, 7);
    const quarter = await settled(main, 90);

    expect(week.tokens).toBe(3300 + 44 + 77);
    expect(week.cost.unknownTokens).toBe(0);
    expect(week.perPlace).toEqual([
      { key: `project:${project.id}`, projectId: project.id, label: 'billing-api', color: project.color, tokens: 3344 },
      { key: 'folder:native:' + machine.home, label: 'home', folder: machine.home, color: expect.any(String) as string, tokens: 77 },
    ]);
    expect(week.outsideConversationsStarted).toBe(1);
    expect(quarter.tokens).toBe(9900 + 3421);

    machine.useClaudeCodeOutsideLoom('mine', { inputTokens: 100, outputTokens: 10 }, 'claude-sonnet-5-5', { directory: checkout });
    await main.close();
    const later = await startMain({ readUsage: true, machine, userDataDir, now: Date.now() });
    await waitFor(later.api, 'environments', ready('Claude Code'));

    expect((await settled(later, 90)).tokens).toBe(9900 + 3421 + 110);
  });

  it('counts a conversation it could not read at first once it can, though a later one was read meanwhile', async () => {
    const { machine, checkout } = claudeMachine();
    const { main } = await start(machine, checkout);
    await settled(main);

    machine.useClaudeCodeOutsideLoom('unreadable', { inputTokens: 100, outputTokens: 10 }, 'claude-sonnet-5-5');
    const transcript = join(claudeProjects(machine.home), machine.home.replace(/[^a-zA-Z0-9]/g, '-'), 'unreadable.jsonl');
    const anHourAgo = (Date.now() - 60 * 60_000) / 1000;
    utimesSync(transcript, anHourAgo, anHourAgo);
    chmodSync(transcript, 0o000);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    machine.useClaudeCodeOutsideLoom('later', { inputTokens: 40, outputTokens: 4 }, 'claude-sonnet-5-5');
    expect((await settled(main)).tokens).toBe(44);
    await settled(main);
    expect(logged.mock.calls.map(([what]) => what as string)).toEqual(["could not read the steps of Claude Code's conversation unreadable:"]);
    logged.mockRestore();

    chmodSync(transcript, 0o600);
    expect((await settled(main)).tokens).toBe(44 + 110);
  });
});

describe.skipIf(windows)('the same model through both agents', () => {
  it('counts as one model', async () => {
    const machine = tempMachine();
    machine.installOpencode({
      version: 'opencode v2.4.2',
      integrations: [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }],
      models: [{ providerID: 'anthropic', id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', context: 200_000 }],
      sessionList: true,
      acp: { turns: [] },
    });
    machine.installClaude({ version: '2.1.332', signedIn: true, acp: { models: MODELS } });
    const checkout = machine.gitRepo('billing-api');
    const now = Date.now();
    machine.useOpencodeOutsideLoom('ses_mine', { inputTokens: 1000, outputTokens: 100 }, { providerID: 'anthropic', id: 'claude-sonnet-5-5' }, { at: now - DAY_MS });
    machine.useClaudeCodeOutsideLoom('mine', { inputTokens: 300, outputTokens: 30 }, 'claude-sonnet-5-5', { at: now - DAY_MS });
    machine.useClaudeCodeOutsideLoom('dated', { inputTokens: 50, outputTokens: 5 }, 'claude-sonnet-5-5-20261101', { at: now - DAY_MS });
    const main = await startMain({ readUsage: true, machine, now });
    await waitFor(main.api, 'environments', (envs) => ready('OpenCode')(envs) && ready('Claude Code')(envs));
    await main.api.invoke('projects.link', { path: checkout });

    const dashboard = await settled(main);

    expect(dashboard.perModel).toMatchObject([{ model: 'anthropic/claude-sonnet-5-5', tokens: 1485 }]);
    expect(dashboard.cost.reported).toBe(0);
    expect(dashboard.cost.estimated).toBeCloseTo((1350 * 2 + 135 * 10) / 1e6, 12);
  });
});

describe('usage kept from before cost could be unknown', () => {
  it('keeps every cost it had, and prices unknown ones', async () => {
    const { machine, checkout } = claudeMachine();
    const userDataDir = tempDir('loom-claude-usage-');
    await (await openDatabase(userDataDir, { migrations: migrations.slice(0, CLAUDE_CODE_MIGRATION - 1) })).destroy();
    const db = new Database(join(userDataDir, 'loom.db'));
    const today = new Date();
    const day = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    db.prepare("insert into usage_buckets (session_id, day, model, model_name, project_id, project_name, input_tokens, output_tokens, cost) values (1, ?, 'anthropic/claude-sonnet-5-5', 'Claude Sonnet 5.5', 1, 'loom', 1000, 100, 0.25)").run(day);
    db.prepare("insert into outside_usage (agent, environment_id, directory, day, model, input_tokens, output_tokens, cost) values ('OpenCode', 'native', '/home/dev', ?, 'anthropic/claude-sonnet-5-5', 50, 5, 0.05)").run(day);
    db.close();
    machine.useClaudeCodeOutsideLoom('mine', { inputTokens: 300, outputTokens: 30 }, 'claude-sonnet-5-5', { at: Date.now() - 60_000, directory: checkout });

    const { main } = await start(machine, checkout, { userDataDir });
    const dashboard = await settled(main);

    expect(dashboard.tokens).toBe(1100 + 55 + 330);
    expect(dashboard.cost.reported).toBeCloseTo(0.3);
    expect(dashboard.cost.estimated).toBeCloseTo((300 * 2 + 30 * 10) / 1e6, 12);
    expect(dashboard.cost.unknownTokens).toBe(0);
  });
});

describe.skipIf(windows)('naming the models used', () => {
  it('names a Claude model no agent lists from its id, on the dashboard and in Model prices', async () => {
    const { machine, checkout } = claudeMachine([{ chunks: ['Done.'], tokens: { inputTokens: 100, outputTokens: 10 } }]);
    const at = Date.now() - 60_000;
    machine.useClaudeCodeOutsideLoom('opus', { inputTokens: 4000, outputTokens: 0 }, 'claude-opus-5-6', { at, directory: checkout });
    machine.useClaudeCodeOutsideLoom('dated', { inputTokens: 3000, outputTokens: 0 }, 'claude-haiku-4-5-20251001', { at, directory: checkout });
    machine.useClaudeCodeOutsideLoom('major', { inputTokens: 2000, outputTokens: 0 }, 'claude-fable-5', { at, directory: checkout });
    machine.useClaudeCodeOutsideLoom('other', { inputTokens: 1000, outputTokens: 0 }, 'glm-5p3', { at, directory: checkout });
    const { main, project } = await start(machine, checkout);
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Fix the login bug' });
    await waiting(main, id);

    const dashboard = await settled(main);

    expect(dashboard.perModel.map(({ model, name }) => [model, name])).toEqual([
      ['claude-opus-5-6', 'Opus 5.6'],
      ['claude-haiku-4-5-20251001', 'Haiku 4.5'],
      ['claude-fable-5', 'Fable 5'],
      ['glm-5p3', undefined],
      ['claude-sonnet-5-5', 'Sonnet 5.5'],
    ]);
    expect(dashboard.topSessions).toMatchObject([{ model: 'claude-sonnet-5-5', modelName: 'Sonnet 5.5' }]);
    expect((await main.api.invoke('usage.models')).map(({ model, name }) => [model, name])).toEqual([
      ['claude-fable-5', 'Fable 5'],
      ['claude-haiku-4-5', 'Haiku 4.5'],
      ['claude-opus-5-6', 'Opus 5.6'],
      ['claude-sonnet-5-5', 'Sonnet 5.5'],
      ['glm-5p3', undefined],
    ]);
  });

  it('doesn’t name an agent’s model after another agent’s with the same id', async () => {
    const { machine, checkout } = claudeMachine([{ chunks: ['Done.'], tokens: { inputTokens: 100, outputTokens: 10 } }]);
    const userDataDir = tempDir('loom-model-names-');
    await (await openDatabase(userDataDir, { migrations })).destroy();
    const db = new Database(join(userDataDir, 'loom.db'));
    const today = new Date();
    const day = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    db.prepare("insert into outside_usage (agent, environment_id, directory, day, model, input_tokens, output_tokens, cost) values ('OpenCode', 'native', '/home/dev', ?, 'default', 5000, 0, 0)").run(day);
    db.close();
    const { main, project } = await start(machine, checkout, { userDataDir });
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Fix the login bug' });
    await waiting(main, id);

    const { perModel } = await settled(main);

    expect(perModel.map(({ model, name }) => [model, name])).toContainEqual(['default', undefined]);
    expect((await main.api.invoke('usage.models')).find(({ model }) => model === 'default')).toEqual({ model: 'default' });
  });
});

describe.skipIf(windows)('pricing what Claude Code reports no cost for', () => {
  it('prices usage on a subscription as API-equivalent, out of the cost', async () => {
    const { machine, checkout } = claudeMachine([{ chunks: ['I left the migration for you to run.'], tokens: { inputTokens: 100, outputTokens: 10 } }], { subscriptionType: 'max' });
    machine.useClaudeCodeOutsideLoom('mine', { inputTokens: 1000, outputTokens: 100 }, 'claude-sonnet-5-5', { at: Date.now() - 60_000, directory: checkout });
    const { main, project } = await start(machine, checkout);
    await settled(main);
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Add the column' });
    await waiting(main, id);

    const dashboard = await settled(main);

    const session = (100 * 2 + 10 * 10) / 1e6;
    const outside = (1000 * 2 + 100 * 10) / 1e6;
    expect(dashboard.cost.reported).toBe(0);
    expect(dashboard.cost.estimated).toBe(0);
    expect(dashboard.cost.apiEquivalent).toBeCloseTo(session + outside, 12);
    expect(dashboard.plans).toEqual(['Max']);
    expect(dashboard.topSessions).toMatchObject([{ sessionId: id, cost: { estimated: 0 } }]);
    expect(dashboard.topSessions[0]!.cost.apiEquivalent).toBeCloseTo(session, 12);
  });

  it('prices each day by how Claude Code was billed then, the days before Loom first asked by the first answer', async () => {
    const { machine, checkout } = claudeMachine();
    const now = Date.now();
    machine.useClaudeCodeOutsideLoom('early', { inputTokens: 1000, outputTokens: 0 }, 'claude-sonnet-5-5', { at: now - 5 * DAY_MS, directory: checkout });
    machine.useClaudeCodeOutsideLoom('before', { inputTokens: 2000, outputTokens: 0 }, 'claude-sonnet-5-5', { at: now - 2 * DAY_MS, directory: checkout });
    const userDataDir = tempDir('loom-claude-billing-');
    const first = await startMain({ readUsage: true, machine, userDataDir, now: now - 3 * DAY_MS });
    await waitFor(first.api, 'environments', ready('Claude Code'));
    await settled(first);
    await first.close();

    machine.installClaude({ version: '2.1.332', signedIn: true, billing: { subscriptionType: 'pro' }, acp: { models: MODELS } });
    machine.useClaudeCodeOutsideLoom('after', { inputTokens: 4000, outputTokens: 0 }, 'claude-sonnet-5-5', { at: now, directory: checkout });
    const later = await startMain({ readUsage: true, machine, userDataDir, now });
    await waitFor(later.api, 'environments', ready('Claude Code'));

    const dashboard = await settled(later);

    expect(dashboard.cost.estimated).toBeCloseTo((1000 + 2000) * 2 / 1e6, 12);
    expect(dashboard.cost.apiEquivalent).toBeCloseTo(4000 * 2 / 1e6, 12);
    expect(dashboard.plans).toEqual(['Pro']);
  });

  it('prices Opus 5.6 and Sonnet 5.6', async () => {
    const { machine, checkout } = claudeMachine();
    machine.useClaudeCodeOutsideLoom('opus', { inputTokens: 2000, outputTokens: 100 }, 'claude-opus-5-6', { at: Date.now() - 60_000, directory: checkout });
    machine.useClaudeCodeOutsideLoom('sonnet', { inputTokens: 1000, outputTokens: 100 }, 'claude-sonnet-5-6', { at: Date.now() - 60_000, directory: checkout });
    const { main } = await start(machine, checkout);

    expect((await settled(main)).cost.unknownTokens).toBe(0);
    const models = await main.api.invoke('usage.models');
    expect(models).toHaveLength(2);
    expect(models).toEqual(expect.arrayContaining([
      { model: 'claude-opus-5-6', name: 'Opus 5.6', builtIn: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 } },
      { model: 'claude-sonnet-5-6', name: 'Sonnet 5.6', builtIn: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 } },
    ]));
  });

  it('prices with the user’s own Model prices over Loom’s, and leaves a model priced by neither unknown', async () => {
    const { machine, checkout } = claudeMachine();
    machine.useClaudeCodeOutsideLoom('mine', { inputTokens: 1000, outputTokens: 100 }, 'claude-sonnet-5-5', { at: Date.now() - 60_000, directory: checkout });
    machine.useClaudeCodeOutsideLoom('new', { inputTokens: 300, outputTokens: 30, thoughtTokens: 70 }, 'claude-unreleased-9-20270101', { at: Date.now() - 60_000, directory: checkout });
    const { main } = await start(machine, checkout);

    const before = await settled(main);
    expect(before.cost).toEqual({ reported: 0, estimated: (1000 * 2 + 100 * 10) / 1e6, apiEquivalent: 0, unknownTokens: 400 });
    expect(await main.api.invoke('usage.models')).toEqual([
      { model: 'claude-sonnet-5-5', name: 'Sonnet 5.5', builtIn: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 } },
      { model: 'claude-unreleased-9', name: 'Unreleased 9' },
    ]);

    const { revision } = await waitFor(main.api, 'usage', (u) => !u.counting);
    await main.api.invoke('settings.set', { modelPrices: { 'anthropic/claude-unreleased-9': { input: 1, output: 3, cacheRead: 0, cacheWrite: 0 } } });
    await main.api.invoke('settings.set', { modelPrices: { 'claude-sonnet-5-5': { input: 10, output: 0, cacheRead: 0, cacheWrite: 0 } } });
    await waitFor(main.api, 'usage', (u) => u.revision > revision);
    const priced = await main.api.invoke('usage.dashboard', { days: 7 });
    expect(priced.cost).toEqual({ reported: 0, estimated: 1000 * 10 / 1e6 + (300 * 1 + 100 * 3) / 1e6, apiEquivalent: 0, unknownTokens: 0 });

    const settings = await main.api.invoke('settings.set', { modelPrices: { 'claude-sonnet-5-5': null } });
    expect(settings.modelPrices).toEqual({ 'claude-unreleased-9': { input: 1, output: 3, cacheRead: 0, cacheWrite: 0 } });
    expect((await main.api.invoke('usage.dashboard', { days: 7 })).cost.estimated).toBeCloseTo((1000 * 2 + 100 * 10) / 1e6 + (300 * 1 + 100 * 3) / 1e6, 12);
  });
});

const CLAUDE_CODE_MIGRATION = 23;
