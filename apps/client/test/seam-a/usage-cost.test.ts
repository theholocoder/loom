import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/main/storage/database';
import { migrations } from '../../src/main/storage/migrations';
import { startMain, tempDir, waitFor } from './harness';
import { ready, signedIn, models, machineWith, start, session, waiting } from './usage';

describe('reported cost', () => {
  it('counts what a failed turn cost, on the turn it was reported with', async () => {
    const { machine, checkout } = machineWith([{ chunks: ['Trying…'], error: 'Quota exceeded', cost: 0.3 }]);
    const { main, project } = await start(machine, checkout);
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Fix the login bug' });
    await waitFor(main.api, 'sessions', session(id, (s) => s.waitingReason === 'error'));

    const dashboard = await main.api.invoke('usage.dashboard', { days: 7 });

    expect(dashboard.cost.reported).toBeCloseTo(0.3);
    expect(dashboard.tokens).toBe(0);
  });

  it('takes the turn after a failed one, with no cost reported, as of unknown cost', async () => {
    const { machine, checkout } = machineWith([
      { chunks: ['Trying…'], error: 'Quota exceeded', cost: 0.3 },
      { chunks: ['Done.'], tokens: { inputTokens: 1000, outputTokens: 100 } },
    ]);
    const { main, project } = await start(machine, checkout);
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Fix the login bug' });
    await waitFor(main.api, 'sessions', session(id, (s) => s.waitingReason === 'error'));
    await main.api.invoke('sessions.send', { id, prompt: 'Try again' });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting' && s.waitingReason !== 'error'));

    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)!.usage).toMatchObject({ tokens: 1100, reportedCost: expect.closeTo(0.3) as number, costUnknown: true });
  });
});

describe('reported cost after upgrading', () => {
  it('counts a conversation from before Loom kept its cost only from its first report', async () => {
    const { machine, checkout } = machineWith([]);
    machine.installOpencode({
      version: 'opencode v2.1.4',
      integrations: signedIn,
      models,
      acp: {
        turns: [],
        resumedTurns: [
          { chunks: ['Back.'], tokens: { inputTokens: 10, outputTokens: 1 }, cost: 4.3 },
          { chunks: ['Again.'], tokens: { inputTokens: 10, outputTokens: 1 }, cost: 4.5 },
        ],
      },
    });
    const userDataDir = tempDir('loom-usage-');
    await (await openDatabase(userDataDir, { migrations: migrations.slice(0, 11) })).destroy();
    const db = new Database(join(userDataDir, 'loom.db'));
    db.prepare("insert into projects (id, name, branch_prefix, created_at) values (1, 'loom', 'loom', 0)").run();
    db.prepare("insert into checkouts (project_id, environment_id, path) values (1, 'native', ?)").run(checkout);
    db.prepare(
      "insert into sessions (id, project_id, title, working_copy_kind, working_copy_path, agent, agent_session_id, status, waiting_reason, created_at, updated_at) values (1, 1, 'Old work', 'checkout', ?, 'OpenCode', 'ses_old', 'waiting', 'finished', 0, 0)",
    ).run(checkout);
    db.close();

    const main = await startMain({ readUsage: true, machine, userDataDir });
    await waitFor(main.api, 'environments', ready);
    await main.api.invoke('sessions.send', { id: 1, prompt: 'Carry on' });
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Back.'), { sessionId: 1 });
    await waiting(main, 1);
    await main.api.invoke('sessions.send', { id: 1, prompt: 'And again' });
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Again.'), { sessionId: 1 });
    await waiting(main, 1);

    const dashboard = await main.api.invoke('usage.dashboard', { days: 7 });
    expect(dashboard.cost.reported).toBeCloseTo(0.2);
  });
});
