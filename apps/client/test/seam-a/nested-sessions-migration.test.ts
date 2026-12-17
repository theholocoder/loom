import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/main/storage/database';
import { migrations } from '../../src/main/storage/migrations';
import { startMain, tempDir, waitFor } from './harness';

const NESTED_SESSIONS_MIGRATION = 36;

async function withALead(): Promise<string> {
  const userDataDir = tempDir('loom-nested-sessions-migration-');
  await (await openDatabase(userDataDir, { migrations: migrations.slice(0, NESTED_SESSIONS_MIGRATION - 1) })).destroy();
  const db = new Database(join(userDataDir, 'loom.db'));
  db.prepare("insert into projects (id, name, branch_prefix, created_at, lead_instructions) values (1, 'billing-api', 'loom', 1, 'Review each Session before telling me.')").run();
  db.prepare("insert into checkouts (project_id, environment_id, path) values (1, 'native', ?)").run(userDataDir);
  const insert = db.prepare("insert into sessions (id, project_id, title, working_copy_kind, working_copy_path, agent, status, created_at, updated_at, archived_at, kind, lead_id) values (?, 1, ?, 'checkout', ?, 'OpenCode', 'archived', 1, 1, 1, ?, ?)");
  insert.run(7, 'Checkout redesign', userDataDir, 'lead', null);
  insert.run(8, 'Cart', userDataDir, 'session', 7);
  insert.run(9, 'Fix login', userDataDir, 'session', null);
  db.prepare("insert into events (session_id, seq, kind, data) values (7, 1, 'user', ?)").run(JSON.stringify({ kind: 'user', id: 1, text: 'Lead the checkout redesign' }));
  db.prepare("insert into events (session_id, seq, kind, data) values (7, 2, 'became-lead', ?)").run(JSON.stringify({ kind: 'became-lead', id: 2 }));
  const setting = db.prepare('insert into settings (key, value) values (?, ?)');
  setting.run('leads', 'true');
  setting.run('leadInstructions', JSON.stringify('Spec first, then tasks.'));
  setting.run('leadRunningLimit', '2');
  db.close();
  return userDataDir;
}

describe('Leads, migrated to Nested sessions', () => {
  it("make each Lead the first Session of its tree, and its Sessions its Nested sessions", async () => {
    const main = await startMain({ userDataDir: await withALead() });

    const sessions = await waitFor(main.api, 'sessions', (list) => list.length === 3);
    const relations = sessions.map(({ id, parentId, treeId }) => ({ id, parentId, treeId })).sort((a, b) => a.id - b.id);
    expect(relations).toEqual([
      { id: 7, parentId: undefined, treeId: undefined },
      { id: 8, parentId: 7, treeId: 7 },
      { id: 9, parentId: undefined, treeId: undefined },
    ]);
    await main.close();
  });

  it('keep the Lead instructions as Delegation instructions, and the experiment as it was', async () => {
    const main = await startMain({ userDataDir: await withALead() });

    const [project] = await waitFor(main.api, 'projects', (list) => list.length === 1);
    const settings = await waitFor(main.api, 'settings', () => true);
    expect(project!.delegationInstructions).toBe('Review each Session before telling me.');
    expect(settings).toMatchObject({ nestedSessions: true, delegationInstructions: 'Spec first, then tasks.' });
    expect(settings).not.toHaveProperty('leadRunningLimit');
    await main.close();
  });

  it("drop the Lead's became-a-Lead mark from its conversation", async () => {
    const main = await startMain({ userDataDir: await withALead() });

    const items = await waitFor(main.api, 'transcript', (list) => list.length > 0, { sessionId: 7 });
    expect(items.map((item) => item.kind)).toEqual(['user']);
    await main.close();
  });
});
