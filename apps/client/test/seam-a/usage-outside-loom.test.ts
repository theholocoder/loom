import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/main/storage/database';
import { migrations } from '../../src/main/storage/migrations';
import { ready, signedIn, startMain, tempDir, waitFor, type AcpTurn } from './harness';
import { models, DAY_MS, waiting, SONNET, HAIKU, recordsMachine, start, startNow, settled, caughtUpWithRealTime, todayAtNoon } from './usage';

const HOUR_MS = 60 * 60_000;

const OUTSIDE_BY_FOLDER_MIGRATION = 22;

describe("usage from OpenCode's own records", () => {
  it('counts use outside Loom with the rest, from before Loom first read the records too, each step on the day it completed', async () => {
    const { machine, checkout } = recordsMachine([]);
    const now = todayAtNoon();
    const titleOfFirstStep = { inputTokens: 400, outputTokens: 5 };
    machine.useOpencodeOutsideLoom('ses_mine', { inputTokens: 9000, outputTokens: 900 }, SONNET, { at: now - 40 * DAY_MS, title: titleOfFirstStep });
    machine.useOpencodeOutsideLoom('ses_mine', { inputTokens: 3000, outputTokens: 300 }, SONNET, { at: now - 3 * DAY_MS, cost: 0.5 });
    const { main } = await start(machine, checkout, { now });

    const week = await settled(main, 7);
    expect(week.tokens).toBe(3300);
    expect(week.cost.reported).toBeCloseTo(0.5);
    expect(week.perModel).toMatchObject([{ model: 'anthropic/claude-sonnet-5-5', tokens: 3300 }]);
    expect(week.mix).toEqual({ input: 3000, output: 300, reasoning: 0, cacheRead: 0, cacheWrite: 0 });
    expect(week.perPlace).toEqual([{ key: 'folder:native:/home/dev', label: 'dev', folder: '/home/dev', color: 'blue', tokens: 3300 }]);
    expect(week.perDay.at(-4)).toMatchObject({ tokens: 3300, byPlace: { 'folder:native:/home/dev': 3300 } });
    expect((await settled(main, 90)).tokens).toBe(9900 + titleOfFirstStep.inputTokens + titleOfFirstStep.outputTokens + 3300);

    machine.useOpencodeOutsideLoom('ses_mine', { inputTokens: 100, outputTokens: 10 }, SONNET, { cost: 0.52 });
    machine.useOpencodeOutsideLoom('ses_other', { inputTokens: 40, outputTokens: 4 }, HAIKU, { title: { inputTokens: 6, outputTokens: 1 } });
    await caughtUpWithRealTime(main);
    const later = await settled(main, 7);

    expect(later.tokens).toBe(3300 + 110 + 51);
    expect(later.cost.reported).toBeCloseTo(0.52);
    expect(later.perModel).toMatchObject([
      { model: 'anthropic/claude-sonnet-5-5', tokens: 3410 },
      { model: 'anthropic/claude-haiku-5-5', tokens: 51 },
    ]);
    expect(later.topSessions).toEqual([]);
  });

  it('names the models used only outside Loom as the agent names them to Loom', async () => {
    const { machine, checkout } = recordsMachine([{ chunks: ['Done.'], tokens: { inputTokens: 1000, outputTokens: 200 } }]);
    const { main, project } = await startNow(machine, checkout);
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Fix the login bug' });
    await waiting(main, id);
    machine.useOpencodeOutsideLoom('ses_mine', { inputTokens: 5000, outputTokens: 500, cachedReadTokens: 2000 }, HAIKU, { at: Date.now() - HOUR_MS });
    await caughtUpWithRealTime(main);

    const dashboard = await settled(main);

    expect(dashboard.perModel).toMatchObject([
      { model: 'anthropic/claude-haiku-5-5', name: 'Claude Haiku 5.5', tokens: 7500 },
      { model: 'anthropic/claude-sonnet-5-5', name: 'Claude Sonnet 5.5', tokens: 1200 },
    ]);
    expect(dashboard.mix).toEqual({ input: 6000, output: 700, reasoning: 0, cacheRead: 2000, cacheWrite: 0 });
    expect(dashboard.cacheHitRate).toBeCloseTo(2000 / 8000);
  });

  it('counts the Sessions the user started outside Loom and their runs, from the prompt to the reply', async () => {
    const { machine, checkout } = recordsMachine([]);
    const now = Date.now();
    machine.useOpencodeOutsideLoom('ses_a', { inputTokens: 11, outputTokens: 1 }, SONNET, { at: now - 2 * HOUR_MS, took: 1000, finish: 'tool-calls', directory: '/home/me/a' });
    machine.useOpencodeOutsideLoom('ses_a', { inputTokens: 12, outputTokens: 1 }, SONNET, { at: now - 2 * HOUR_MS + 5000, took: 2000 });
    machine.useOpencodeOutsideLoom('ses_a', { inputTokens: 13, outputTokens: 1 }, SONNET, { at: now - HOUR_MS, took: 4000 });
    machine.useOpencodeOutsideLoom('ses_b', { inputTokens: 14, outputTokens: 1 }, SONNET, { at: now - HOUR_MS, took: 10_000, directory: '/home/me/b' });
    machine.useOpencodeOutsideLoom('ses_check', { inputTokens: 15, outputTokens: 1 }, SONNET, { at: now - HOUR_MS, took: 50_000, directory: '/tmp/loom-highlights' });
    const { main } = await startNow(machine, checkout);

    const past = await settled(main);
    expect(past).toMatchObject({ sessionsStarted: 0, outsideConversationsStarted: 2, medianRunMs: 6000 });

    machine.useOpencodeOutsideLoom('ses_c', { inputTokens: 16, outputTokens: 1 }, SONNET, { at: now - 30 * 60_000, took: 8000, directory: '/home/me/c' });
    machine.useOpencodeOutsideLoom('ses_d', { inputTokens: 17, outputTokens: 1 }, SONNET, { at: now - 20 * 60_000, took: 1000, finish: 'tool-calls', directory: '/home/me/d' });
    await settled(main);
    machine.useOpencodeOutsideLoom('ses_d', { inputTokens: 18, outputTokens: 1 }, SONNET, { at: now - 10 * 60_000, took: 1000 });
    const later = await settled(main);

    expect(later).toMatchObject({ sessionsStarted: 0, outsideConversationsStarted: 4, medianRunMs: 8000 });
  });

  it("leaves out what ran in Loom's own folders outside its Sessions, Session highlights' long gone too", async () => {
    const { machine, checkout } = recordsMachine([]);
    const { main } = await startNow(machine, checkout);
    machine.useOpencodeOutsideLoom('ses_name', { inputTokens: 40, outputTokens: 4 }, HAIKU, { directory: '/tmp/loom-names' });
    machine.useOpencodeOutsideLoom('ses_check', { inputTokens: 70, outputTokens: 7 }, HAIKU, { directory: '/tmp/loom-highlights' });
    machine.useOpencodeOutsideLoom('ses_mine', { inputTokens: 10, outputTokens: 1 }, HAIKU);
    await caughtUpWithRealTime(main);

    const dashboard = await settled(main);

    expect(dashboard.tokens).toBe(11);
  });

  it("moves what a conversation counted outside Loom to the Session that turns out to be its", async () => {
    const { machine, checkout } = recordsMachine([{ chunks: ['Done.'], tokens: { inputTokens: 1000, outputTokens: 200 } }]);
    const userDataDir = tempDir('loom-usage-');
    const first = await startNow(machine, checkout, { userDataDir });
    const { id } = await first.main.api.invoke('sessions.create', { projectId: first.project.id, workingCopy: 'checkout', prompt: 'Fix the login bug' });
    await waiting(first.main, id);
    await caughtUpWithRealTime(first.main);
    expect((await settled(first.main)).tokens).toBe(1200);
    await first.main.close();
    const db = new Database(join(userDataDir, 'loom.db'));
    db.prepare("update agent_conversations set owner = 'outside', session_id = null, seen_through = 0").run();
    db.prepare(
      "insert into outside_usage (agent, environment_id, directory, day, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, cost) select 'OpenCode', 'native', '/home/dev', day, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, cost from usage_buckets",
    ).run();
    db.prepare('delete from usage_buckets').run();
    db.close();

    const later = await startMain({ readUsage: true, machine, userDataDir, now: Date.now() });
    await waitFor(later.api, 'environments', ready);
    const dashboard = await settled(later);

    expect(dashboard.tokens).toBe(1200);
    expect(dashboard.perPlace.map((p) => [p.key, p.tokens])).toEqual([[`project:${first.project.id}`, 1200]]);
    expect(dashboard.topSessions).toMatchObject([{ sessionId: id, tokens: 1200 }]);
  });

  it('counts use outside Loom again by folder after an upgrade from the release that counted it apart, nothing twice', async () => {
    const { machine, checkout } = recordsMachine([]);
    const now = todayAtNoon();
    const DAY_ONE = now - 2 * DAY_MS;
    const DAY_TWO = now - DAY_MS;
    machine.useOpencodeOutsideLoom('ses_mine', { inputTokens: 1000, outputTokens: 100 }, SONNET, { at: DAY_ONE, title: { inputTokens: 40, outputTokens: 2 }, directory: checkout });
    machine.useOpencodeOutsideLoom('ses_mine', { inputTokens: 500, outputTokens: 50 }, SONNET, { at: DAY_TWO });
    const seen = Date.now();
    const userDataDir = tempDir('loom-usage-');
    await (await openDatabase(userDataDir, { migrations: migrations.slice(0, OUTSIDE_BY_FOLDER_MIGRATION - 1) })).destroy();
    const db = new Database(join(userDataDir, 'loom.db'));
    db.prepare("insert into projects (id, name, branch_prefix, created_at) values (1, 'loom', 'loom', 0)").run();
    db.prepare("insert into checkouts (project_id, environment_id, path) values (1, 'native', ?)").run(checkout);
    db.prepare("insert into usage_syncs (agent, environment_id, synced_through) values ('OpenCode', 'native', ?)").run(seen);
    db.prepare(
      "insert into agent_conversations (agent, environment_id, id, owner, session_id, seen_through, counted_through, counted_step, backfill_through, model, past_total, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, cost) values ('OpenCode', 'native', 'ses_mine', 'outside', null, ?, ?, ?, null, 'anthropic/claude-sonnet-5-5', null, 1540, 152, 0, 0, 0, 0)",
    ).run(seen, DAY_TWO, `msg_${String(DAY_TWO).padStart(15, '0')}_1`);
    const day = (at: number) => new Date(at).toLocaleDateString('sv');
    db.prepare("insert into outside_usage (agent, day, model, input_tokens, output_tokens) values ('OpenCode', ?, 'anthropic/claude-sonnet-5-5', 1040, 102)").run(day(DAY_ONE));
    db.prepare("insert into outside_usage (agent, day, model, input_tokens, output_tokens) values ('OpenCode', ?, 'anthropic/claude-sonnet-5-5', 500, 50)").run(day(DAY_TWO));
    for (const [at, input, output] of [[DAY_ONE, 1000, 100], [DAY_TWO, 500, 50]] as const) db.prepare("insert into usage_steps (agent, environment_id, print) values ('OpenCode', 'native', ?)").run(`${at}:anthropic/claude-sonnet-5-5:${input}:${output}:0:0:0`);
    db.close();
    machine.useOpencodeOutsideLoom('ses_mine', { inputTokens: 10, outputTokens: 1 }, SONNET, { at: now });

    const main = await startMain({ readUsage: true, machine, userDataDir, now });
    await waitFor(main.api, 'environments', ready);
    const dashboard = await settled(main);

    expect(dashboard.tokens).toBe(1142 + 550 + 11);
    expect(dashboard.perPlace).toEqual([{ key: 'project:1', projectId: 1, label: 'loom', color: 'blue', tokens: 1142 + 550 + 11 }]);
    expect(dashboard.perDay.at(-3)!.tokens).toBe(1142);
    expect(dashboard.perDay.at(-2)!.tokens).toBe(550);
    expect(await settled(main)).toEqual(dashboard);
  });

  it('counts the past of Sessions Loom counted from their runs only what the runs missed, and leaves out its own folders', async () => {
    const turns: AcpTurn[] = [
      {
        chunks: ['Done.'],
        tokens: { inputTokens: 1000, outputTokens: 200 },
        records: [
          { id: 'ses_child', parentId: '$ROOT', tokens: { inputTokens: 500, outputTokens: 50 } },
          { id: '$ROOT', tokens: { inputTokens: 300, outputTokens: 30 } },
        ],
      },
    ];
    const { machine, checkout } = recordsMachine(turns, false);
    const userDataDir = tempDir('loom-usage-');
    const first = await startNow(machine, checkout, { userDataDir });
    const { id } = await first.main.api.invoke('sessions.create', { projectId: first.project.id, workingCopy: 'checkout', prompt: 'Fix the login bug' });
    await waiting(first.main, id);
    expect((await first.main.api.invoke('usage.dashboard', { days: 7 })).tokens).toBe(1200);
    await first.main.close();
    machine.useOpencodeOutsideLoom('ses_check', { inputTokens: 70, outputTokens: 7 }, HAIKU, { directory: '/tmp/loom-highlights' });

    machine.installOpencode({ version: 'opencode v2.4.2', integrations: signedIn, models, sessionList: true, acp: { turns } });
    const later = await startMain({ readUsage: true, machine, userDataDir, now: Date.now() });
    await waitFor(later.api, 'environments', ready);
    const dashboard = await settled(later);

    expect(dashboard.tokens).toBe(1200 + 550 + 330);
    expect(dashboard.topSessions).toMatchObject([{ sessionId: id, tokens: 2080 }]);
    const session = (await later.api.invoke('sessions.list')).find((s) => s.id === id)!;
    expect(session.usage?.tokens).toBe(2080);
    expect(await settled(later)).toEqual(dashboard);
  });
});
