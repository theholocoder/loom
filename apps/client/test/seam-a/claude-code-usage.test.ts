// Claude Code's usage, counted from its own transcripts (ADR 0012): the
// stand-in wrapper writes its sessions' steps as claude 2.1.332 does, and the
// harness writes the user's own use of `claude` outside Loom. Claude Code's
// transcripts carry no cost: it is unknown until Loom can price it.
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/main/storage/database';
import { migrations } from '../../src/main/storage/migrations';
import type { EnvironmentStatus, UsageDashboard } from '../../src/shared/api';
import { startMain, tempDir, tempMachine, waitFor, type AcpTurn, type MainHarness, type Machine } from './harness';

const windows = process.platform === 'win32';
const DAY_MS = 24 * 60 * 60_000;

const ready = (name: string) => (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.find((a) => a.name === name)?.state === 'ready';
const MODELS = [
  { value: 'default', name: 'Default (recommended)', id: 'claude-sonnet-5-5' },
  { value: 'haiku', name: 'Haiku', id: 'claude-haiku-5-5' },
];

function claudeMachine(turns: AcpTurn[] = [], highlightTurns: AcpTurn[] = []): { machine: Machine; checkout: string } {
  const machine = tempMachine();
  machine.installClaude({ version: '2.1.332', signedIn: true, acp: { models: MODELS, turns, highlightTurns } });
  return { machine, checkout: machine.gitRepo('billing-api') };
}

async function start(machine: Machine, checkout: string, options: { userDataDir?: string } = {}) {
  const main = await startMain({ machine, now: Date.now(), ...options });
  await waitFor(main.api, 'environments', ready('Claude Code'));
  const project = await main.api.invoke('projects.link', { path: checkout });
  return { main, project };
}

async function settled(main: MainHarness, days: 7 | 30 | 90 = 7) {
  await main.api.invoke('usage.read');
  await waitFor(main.api, 'usage', (u) => !u.counting);
  return main.api.invoke('usage.dashboard', { days });
}

/** The dashboard once it counts `tokens`, as a check's usage is read once the check has ended. */
async function settledAt(main: MainHarness, tokens: number): Promise<UsageDashboard> {
  for (let tries = 0; tries < 50; tries++) {
    const dashboard = await settled(main);
    if (dashboard.tokens === tokens) return dashboard;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return settled(main);
}

const waiting = (main: MainHarness, id: number) => waitFor(main.api, 'sessions', (sessions) => sessions.find((s) => s.id === id)?.status === 'waiting');

describe.skipIf(windows)("usage from Claude Code's transcripts", () => {
  it('counts a Session’s steps and its Subagents’, once, with every token kind and its cost unknown', async () => {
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
    expect(dashboard.reportedCost).toBe(0);
    expect(dashboard.unknownCostTokens).toBe(4540);
    expect(dashboard.perModel).toEqual([
      { model: 'claude-sonnet-5-5', tokens: 3990 },
      { model: 'claude-haiku-5-5', tokens: 550 },
    ]);
    expect(dashboard.topSessions).toMatchObject([{ sessionId: id, tokens: 4540 }]);
    expect(dashboard.perPlace.map((p) => p.key)).toEqual([`project:${project.id}`]);
    expect(again).toEqual(dashboard);
    const session = (await main.api.invoke('sessions.list')).find((s) => s.id === id)!;
    expect(session.usage).toMatchObject({ tokens: 4540, reportedCost: 0, costUnknown: true });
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
    expect(week.unknownCostTokens).toBe(3421);
    expect(week.perPlace).toEqual([
      { key: `project:${project.id}`, projectId: project.id, label: 'billing-api', color: project.color, tokens: 3344 },
      { key: 'folder:native:' + machine.home, label: 'home', folder: machine.home, color: expect.any(String) as string, tokens: 77 },
    ]);
    expect(week.outsideConversationsStarted).toBe(1);
    expect(quarter.tokens).toBe(9900 + 3421);

    machine.useClaudeCodeOutsideLoom('mine', { inputTokens: 100, outputTokens: 10 }, 'claude-sonnet-5-5', { directory: checkout });
    await main.close();
    const later = await startMain({ machine, userDataDir, now: Date.now() });
    await waitFor(later.api, 'environments', ready('Claude Code'));

    expect((await settled(later, 90)).tokens).toBe(9900 + 3421 + 110);
  });

  it("counts Session highlights' checks as theirs, not as use outside Loom", async () => {
    const { machine, checkout } = claudeMachine(
      [{ chunks: ['I left the migration for you to run.'], tokens: { inputTokens: 100, outputTokens: 10 } }],
      [{ chunks: ['{"add":[],"resolve":[]}'], tokens: { inputTokens: 20, outputTokens: 2 } }],
    );
    const { main, project } = await start(machine, checkout);
    await settled(main);
    await main.api.invoke('settings.setHighlights', { on: true, agent: 'Claude Code', model: 'haiku' });
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Add the column' });

    const dashboard = await settledAt(main, 132);

    expect(dashboard.tokens).toBe(132);
    expect(dashboard.perPlace.map((p) => p.key)).toEqual([`project:${project.id}`]);
    expect(dashboard.outsideConversationsStarted).toBe(0);
    expect(dashboard.topSessions).toMatchObject([{ sessionId: id, tokens: 110 }]);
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
    const main = await startMain({ machine, now });
    await waitFor(main.api, 'environments', (envs) => ready('OpenCode')(envs) && ready('Claude Code')(envs));
    await main.api.invoke('projects.link', { path: checkout });

    const dashboard = await settled(main);

    expect(dashboard.perModel).toMatchObject([{ model: 'anthropic/claude-sonnet-5-5', tokens: 1485 }]);
    expect(dashboard.unknownCostTokens).toBe(385);
  });
});

describe('usage kept from before cost could be unknown', () => {
  it('keeps every cost it had, and counts unknown ones apart', async () => {
    const { machine, checkout } = claudeMachine();
    const userDataDir = tempDir('loom-claude-usage-');
    // A database as the release before Claude Code's usage (migration 25) left it.
    await (await openDatabase(userDataDir, { migrations: migrations.slice(0, 24) })).destroy();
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
    expect(dashboard.reportedCost).toBeCloseTo(0.3);
    expect(dashboard.unknownCostTokens).toBe(330);
  });
});
