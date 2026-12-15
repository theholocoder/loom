import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/main/storage/database';
import { migrations } from '../../src/main/storage/migrations';
import { startMain, tempDir, waitFor } from './harness';

const HIGHLIGHTS_REMOVAL_MIGRATION = 34;

async function withSessionHighlights(panels: unknown): Promise<string> {
  const userDataDir = tempDir('loom-highlights-removal-');
  await (await openDatabase(userDataDir, { migrations: migrations.slice(0, HIGHLIGHTS_REMOVAL_MIGRATION - 1) })).destroy();
  const db = new Database(join(userDataDir, 'loom.db'));
  db.prepare("insert into projects (id, name, branch_prefix, created_at) values (1, 'billing-api', 'loom', 1)").run();
  db.prepare("insert into checkouts (project_id, environment_id, path) values (1, 'native', ?)").run(userDataDir);
  db.prepare("insert into sessions (id, project_id, title, working_copy_kind, working_copy_path, agent, status, created_at, updated_at, archived_at) values (7, 1, 'Fix login', 'checkout', ?, 'OpenCode', 'archived', 1, 1, 1)").run(userDataDir);
  db.prepare('insert into session_panels (session_id, state) values (7, ?)').run(JSON.stringify(panels));
  db.prepare("insert into settings (key, value) values ('highlights', ?)").run(JSON.stringify({ on: true, agent: 'OpenCode', model: 'anthropic/claude-haiku-5-5' }));
  db.prepare("insert into highlights (session_id, kind, text, item_id, created_at) values (7, 'risk', 'The cart has no tests.', 3, 1)").run();
  db.prepare('insert into highlight_checks (session_id, checked_through, seen_through) values (7, 3, 0)').run();
  db.prepare(
    "insert into agent_conversations (agent, environment_id, id, owner, session_id, seen_through, counted_through, counted_step, recount, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, cost) values ('OpenCode', 'native', 'ses_check', 'highlights', 7, 0, 0, '', 0, 0, 0, 0, 0, 0, 0)",
  ).run();
  db.close();
  return userDataDir;
}

const tablesOf = (userDataDir: string) => {
  const db = new Database(join(userDataDir, 'loom.db'), { readonly: true });
  const tables = (db.prepare("select name from sqlite_master where type = 'table'").all() as Array<{ name: string }>).map(({ name }) => name);
  const settings = (db.prepare('select key from settings').all() as Array<{ key: string }>).map(({ key }) => key);
  const owners = (db.prepare('select owner from agent_conversations').all() as Array<{ owner: string }>).map(({ owner }) => owner);
  db.close();
  return { tables, settings, owners };
};

describe('Session highlights, removed', () => {
  it('leave no Highlights, checks, usage, setting or conversations behind', async () => {
    const userDataDir = await withSessionHighlights({ side: { panels: ['changes'], shown: 'changes', open: false }, dock: { panels: [], shown: null, open: false } });
    await (await openDatabase(userDataDir)).destroy();

    const { tables, settings, owners } = tablesOf(userDataDir);
    expect(tables).not.toContain('highlights');
    expect(tables).not.toContain('highlight_checks');
    expect(tables).not.toContain('highlight_usage');
    expect(settings).not.toContain('highlights');
    expect(owners).toEqual([]);
  });

  it.each([
    [
      'showing the next one where Highlights was shown',
      { side: { panels: ['highlights', 'changes', 'issue'], shown: 'highlights', open: true }, dock: { panels: [], shown: null, open: false } },
      { side: { panels: ['changes', 'issue'], shown: 'changes', open: true }, dock: { panels: [], shown: null, open: false } },
    ],
    [
      'closing a second stack Highlights was alone in',
      { side: { panels: ['changes'], shown: 'changes', open: true, second: { panels: ['highlights'], shown: 'highlights' } }, dock: { panels: [], shown: null, open: false } },
      { side: { panels: ['changes'], shown: 'changes', open: true }, dock: { panels: [], shown: null, open: false } },
    ],
  ])("leave a Session's other Panels where they were, %s", async (_, panels, expected) => {
    const main = await startMain({ userDataDir: await withSessionHighlights(panels) });

    expect(await waitFor(main.api, 'panels', () => true, { sessionId: 7 })).toEqual(expected);
    await main.close();
  });
});
