import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/main/storage/database';
import { migrations } from '../../src/main/storage/migrations';
import { ready, startMain, tempDir, waitFor } from './harness';
import { SEAM_A_TEST_TIMEOUT_MS } from '../timeouts';
import { DAY_MS, machineWith, start, waiting, SONNET, HAIKU, recordsMachine, startNow, settled, caughtUpWithRealTime, todayAtNoon } from './usage';

const NO_ZERO_COST_MIGRATION = 26;

describe("usage from OpenCode's own records", () => {
  it('counts the Session’s Subagents and the runs its agent starts on its own, once, as the Session’s', async () => {
    const { machine, checkout } = recordsMachine([
      {
        chunks: ['Done.'],
        tokens: { inputTokens: 1000, outputTokens: 200 },
        cost: 0.1,
        records: [
          { id: 'ses_child', parentId: '$ROOT', tokens: { inputTokens: 500, outputTokens: 50 }, cost: 0.05, model: HAIKU },
          { id: 'ses_grandchild', parentId: 'ses_child', tokens: { inputTokens: 20, outputTokens: 2 }, cost: 0.01 },
          { id: '$ROOT', tokens: { inputTokens: 300, outputTokens: 30 }, cost: 0.15 },
        ],
      },
    ]);
    const { main, project } = await startNow(machine, checkout);
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Fix the login bug' });
    await waiting(main, id);
    await caughtUpWithRealTime(main);

    const dashboard = await settled(main);
    const again = await settled(main);

    expect(dashboard.tokens).toBe(1200 + 550 + 22 + 330);
    expect(dashboard.cost.reported).toBeCloseTo(0.21);
    expect(dashboard.perModel).toMatchObject([
      { model: 'anthropic/claude-sonnet-5-5', name: 'Claude Sonnet 5.5', tokens: 1552 },
      { model: 'anthropic/claude-haiku-5-5', name: 'Claude Haiku 5.5', tokens: 550 },
    ]);
    expect(dashboard.topSessions).toMatchObject([{ sessionId: id, tokens: 2102 }]);
    expect(dashboard.perDay.at(-1)!.tokens).toBe(2102);
    expect(dashboard.perPlace.map((p) => p.key)).toEqual([`project:${project.id}`]);
    expect(again).toEqual(dashboard);
    const session = (await main.api.invoke('sessions.list')).find((s) => s.id === id)!;
    expect(session.usage).toMatchObject({ tokens: 2102, reportedCost: expect.closeTo(0.21) as number });
  });

  it('takes the $0 OpenCode records for a model it has no price for as no cost: priced at the Model price, or unknown', async () => {
    const { machine, checkout } = recordsMachine([]);
    const now = Date.now();
    machine.useOpencodeOutsideLoom('ses_priced', { inputTokens: 1_000_000, outputTokens: 100_000 }, SONNET, { at: now - DAY_MS });
    machine.useOpencodeOutsideLoom('ses_gateway', { inputTokens: 5000, outputTokens: 500 }, { providerID: 'gateway', id: 'generic-large' }, { at: now - DAY_MS });
    const { main } = await startNow(machine, checkout);

    const week = await settled(main, 7);
    expect(week.cost).toEqual({ reported: 0, estimated: 3, apiEquivalent: 0, unknownTokens: 5500 });

    machine.useOpencodeOutsideLoom('ses_priced', { inputTokens: 1_000_000, outputTokens: 0 }, SONNET);
    await caughtUpWithRealTime(main);
    expect((await settled(main, 7)).cost).toEqual({ reported: 0, estimated: 5, apiEquivalent: 0, unknownTokens: 5500 });
  });

  it('takes the $0 a release before recorded for OpenCode as no cost, after an upgrade', async () => {
    const { machine, checkout } = recordsMachine([]);
    const userDataDir = tempDir('loom-usage-');
    await (await openDatabase(userDataDir, { migrations: migrations.slice(0, NO_ZERO_COST_MIGRATION - 1) })).destroy();
    const db = new Database(join(userDataDir, 'loom.db'));
    const now = Date.now();
    const today = new Date(now).toLocaleDateString('sv');
    db.prepare("insert into projects (id, name, branch_prefix, created_at) values (1, 'loom', 'loom', 0)").run();
    db.prepare("insert into checkouts (project_id, environment_id, path) values (1, 'native', ?)").run(checkout);
    db.prepare(
      "insert into sessions (id, project_id, title, working_copy_kind, working_copy_path, agent, agent_session_id, status, waiting_reason, created_at, updated_at) values (1, 1, 'Old work', 'checkout', ?, 'OpenCode', 'ses_old', 'waiting', 'finished', 0, 0)",
    ).run(checkout);
    db.prepare("insert into usage_buckets (session_id, day, model, project_id, project_name, input_tokens, output_tokens, cost) values (1, ?, 'anthropic/claude-sonnet-5-5', 1, 'loom', 1000000, 100000, 0)").run(today);
    db.prepare("insert into outside_usage (agent, environment_id, directory, day, model, input_tokens, output_tokens, cost) values ('OpenCode', 'native', '/home/dev', ?, 'gateway/generic-large', 5000, 500, 0)").run(today);
    db.close();

    const main = await startMain({ readUsage: true, machine, userDataDir, now });
    await waitFor(main.api, 'environments', ready);

    expect((await settled(main)).cost).toEqual({ reported: 0, estimated: 3, apiEquivalent: 0, unknownTokens: 5500 });
  });

  it('counts a conversation whose steps are too big to list from its total, as of its last change', { timeout: 2 * SEAM_A_TEST_TIMEOUT_MS }, async () => {
    const { machine, checkout } = recordsMachine([]);
    const now = Date.now();
    machine.useOpencodeOutsideLoom('ses_huge', { inputTokens: 5000, outputTokens: 500 }, SONNET, { at: now - 2 * DAY_MS, tooBig: true });
    const { main } = await startNow(machine, checkout);
    expect((await settled(main)).tokens).toBe(5500);

    machine.useOpencodeOutsideLoom('ses_huge', { inputTokens: 100, outputTokens: 10 }, SONNET, { tooBig: true });
    await caughtUpWithRealTime(main);
    const dashboard = await settled(main);

    expect(dashboard.tokens).toBe(5610);
  });

  it('counts a conversation too big to list at once step by step, from smaller pages', async () => {
    const { machine, checkout } = recordsMachine([]);
    const now = todayAtNoon();
    const content = 'x'.repeat(580_000);
    for (let i = 0; i < 11; i++) machine.useOpencodeOutsideLoom('ses_long', { inputTokens: 100, outputTokens: 10 }, SONNET, { at: now - (i < 5 ? 2 * DAY_MS : 0) + i, content });
    const { main } = await start(machine, checkout, { now });

    const dashboard = await settled(main);

    expect(dashboard.tokens).toBe(1210);
    expect(dashboard.perDay.slice(-3).map((d) => d.tokens)).toEqual([550, 0, 660]);
  });

  it('counts the steps a forked session copied from its parent once', async () => {
    const { machine, checkout } = recordsMachine([]);
    const now = Date.now();
    machine.useOpencodeOutsideLoom('ses_original', { inputTokens: 1000, outputTokens: 100 }, SONNET, { at: now - 2 * DAY_MS });
    machine.forkOpencodeSession('ses_original', 'ses_early_fork');
    const { main } = await startNow(machine, checkout);
    expect((await settled(main)).tokens).toBe(1100);

    machine.forkOpencodeSession('ses_original', 'ses_fork');
    machine.useOpencodeOutsideLoom('ses_fork', { inputTokens: 40, outputTokens: 4 }, SONNET);
    await caughtUpWithRealTime(main);
    const dashboard = await settled(main);

    expect(dashboard.tokens).toBe(1144);
  });

  it('counts nothing again after a restart', async () => {
    const { machine, checkout } = recordsMachine([{ chunks: ['Done.'], tokens: { inputTokens: 1000, outputTokens: 200 } }]);
    const userDataDir = tempDir('loom-usage-');
    const first = await startNow(machine, checkout, { userDataDir });
    const { id } = await first.main.api.invoke('sessions.create', { projectId: first.project.id, workingCopy: 'checkout', prompt: 'Fix the login bug' });
    await waiting(first.main, id);
    await caughtUpWithRealTime(first.main);
    expect((await settled(first.main)).tokens).toBe(1200);
    await first.main.close();

    const later = await startMain({ readUsage: true, machine, userDataDir, now: Date.now() });
    await waitFor(later.api, 'environments', ready);
    machine.useOpencodeOutsideLoom('ses_mine', { inputTokens: 10, outputTokens: 1 }, SONNET);
    await caughtUpWithRealTime(later);
    const dashboard = await settled(later);

    expect(dashboard.tokens).toBe(1211);
    expect(dashboard.topSessions.map((s) => s.tokens)).toEqual([1200]);
  });

  it('counts what the runs report when OpenCode can’t list its sessions', async () => {
    const { machine, checkout } = machineWith([{ chunks: ['Done.'], tokens: { inputTokens: 1000, outputTokens: 200 } }]);
    const { main, project } = await start(machine, checkout);
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Fix the login bug' });
    await waiting(main, id);

    const dashboard = await main.api.invoke('usage.dashboard', { days: 7 });

    expect(dashboard.tokens).toBe(1200);
    expect((await waitFor(main.api, 'usage', (u) => !u.counting)).counting).toBe(false);
  });
});
