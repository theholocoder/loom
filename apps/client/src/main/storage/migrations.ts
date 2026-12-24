import { sql, type Kysely } from 'kysely';

// Bundled, forward-only migrations. A migration's version is its position in
// this list (the first is version 1), and the database's `PRAGMA user_version`
// records the last one applied. Never edit or reorder a shipped migration:
// append a new one, then its hash in test/seam-a/migrations.test.ts, which
// fails until every migration here is frozen.

export type Migration = (db: Kysely<any>) => Promise<void>;

export const migrations: Migration[] = [
  async (db) => {
    await db.schema
      .createTable('settings')
      .addColumn('key', 'text', (c) => c.primaryKey())
      .addColumn('value', 'text', (c) => c.notNull())
      .execute();
  },
  async (db) => {
    await db.schema
      .createTable('projects')
      .addColumn('id', 'integer', (c) => c.primaryKey().autoIncrement())
      .addColumn('name', 'text', (c) => c.notNull())
      .addColumn('branch_prefix', 'text', (c) => c.notNull())
      .addColumn('created_at', 'integer', (c) => c.notNull())
      .execute();
    await db.schema
      .createTable('checkouts')
      .addColumn('project_id', 'integer', (c) => c.primaryKey().references('projects.id').onDelete('cascade'))
      .addColumn('environment_id', 'text', (c) => c.notNull())
      .addColumn('path', 'text', (c) => c.notNull())
      .addUniqueConstraint('checkouts_environment_path', ['environment_id', 'path'])
      .execute();
  },
  async (db) => {
    await db.schema
      .createTable('sessions')
      .addColumn('id', 'integer', (c) => c.primaryKey().autoIncrement())
      .addColumn('project_id', 'integer', (c) => c.notNull().references('projects.id').onDelete('cascade'))
      .addColumn('title', 'text', (c) => c.notNull())
      .addColumn('working_copy_kind', 'text', (c) => c.notNull())
      .addColumn('working_copy_path', 'text', (c) => c.notNull())
      .addColumn('agent', 'text', (c) => c.notNull())
      .addColumn('agent_session_id', 'text')
      .addColumn('status', 'text', (c) => c.notNull())
      .addColumn('waiting_reason', 'text')
      .addColumn('error', 'text')
      .addColumn('created_at', 'integer', (c) => c.notNull())
      .addColumn('updated_at', 'integer', (c) => c.notNull())
      .execute();
    await db.schema.createIndex('sessions_project').on('sessions').column('project_id').execute();
  },
  async (db) => {
    await db.schema.alterTable('sessions').addColumn('unread', 'integer', (c) => c.notNull().defaultTo(0)).execute();
    await db.schema.alterTable('sessions').addColumn('branch', 'text').execute();
  },
  async (db) => {
    await db.schema.alterTable('sessions').addColumn('issue_number', 'integer').execute();
    await db.schema.alterTable('sessions').addColumn('issue_url', 'text').execute();
    await db.schema.alterTable('sessions').addColumn('merge_request_number', 'integer').execute();
    await db.schema.alterTable('sessions').addColumn('merge_request_url', 'text').execute();
  },
  async (db) => {
    await db.schema
      .createTable('events')
      .addColumn('session_id', 'integer', (c) => c.notNull().references('sessions.id').onDelete('cascade'))
      .addColumn('seq', 'integer', (c) => c.notNull())
      .addColumn('kind', 'text', (c) => c.notNull())
      .addColumn('data', 'text', (c) => c.notNull())
      .addPrimaryKeyConstraint('events_pk', ['session_id', 'seq'])
      .execute();
  },
  async (db) => {
    await db.schema.alterTable('projects').addColumn('trusted', 'integer').execute();
  },
  async (db) => {
    await db.schema
      .createTable('queued_messages')
      .addColumn('id', 'integer', (c) => c.primaryKey())
      .addColumn('session_id', 'integer', (c) => c.notNull().references('sessions.id').onDelete('cascade'))
      .addColumn('text', 'text', (c) => c.notNull())
      .addColumn('created_at', 'integer', (c) => c.notNull())
      .execute();
    await db.schema.createIndex('queued_messages_session').on('queued_messages').column('session_id').execute();
  },
  async (db) => {
    await db.schema.alterTable('sessions').addColumn('model', 'text').execute();
    await db.schema.alterTable('sessions').addColumn('effort', 'text').execute();
    await db.schema.alterTable('sessions').addColumn('context_used', 'integer').execute();
    await db.schema.alterTable('sessions').addColumn('context_size', 'integer').execute();
  },
  async (db) => {
    await db.schema.alterTable('queued_messages').addColumn('attachments', 'text').execute();
  },
  async (db) => {
    await db.schema.alterTable('sessions').addColumn('merge_request_branch', 'text').execute();
    await db.schema.alterTable('sessions').addColumn('merge_request_by_hand', 'integer', (c) => c.notNull().defaultTo(0)).execute();
    // A link made before keeps to the branch it was last seen on.
    await db.updateTable('sessions').set((eb) => ({ merge_request_branch: eb.ref('branch') })).where('merge_request_number', 'is not', null).execute();
  },
  async (db) => {
    // Usage outlives its Session's Project: no foreign keys, the Project's name copied in.
    await db.schema
      .createTable('usage_buckets')
      .addColumn('session_id', 'integer', (c) => c.notNull())
      .addColumn('day', 'text', (c) => c.notNull())
      .addColumn('model', 'text', (c) => c.notNull())
      .addColumn('project_id', 'integer', (c) => c.notNull())
      .addColumn('project_name', 'text', (c) => c.notNull())
      .addColumn('input_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('output_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('cache_read_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('cache_write_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('reasoning_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('cost', 'real', (c) => c.notNull().defaultTo(0))
      .addPrimaryKeyConstraint('usage_buckets_pk', ['session_id', 'day', 'model'])
      .execute();
    await db.schema.createIndex('usage_buckets_day').on('usage_buckets').column('day').execute();
    await db.schema
      .createTable('session_spans')
      .addColumn('session_id', 'integer', (c) => c.notNull())
      .addColumn('kind', 'text', (c) => c.notNull())
      .addColumn('started_at', 'integer', (c) => c.notNull())
      .addColumn('ended_at', 'integer', (c) => c.notNull())
      .execute();
    await db.schema.createIndex('session_spans_ended').on('session_spans').column('ended_at').execute();
    // Unknown for a conversation from before: its first report is where its cost is counted from.
    await db.schema.alterTable('sessions').addColumn('reported_cost', 'real').execute();
    await db.schema.alterTable('sessions').addColumn('wait_carried_ms', 'integer', (c) => c.notNull().defaultTo(0)).execute();
    await db.schema.alterTable('sessions').addColumn('archived_at', 'integer').execute();
    await db.schema.alterTable('sessions').addColumn('stuck_count', 'integer', (c) => c.notNull().defaultTo(0)).execute();
    await db.schema.alterTable('sessions').addColumn('merge_request_state', 'text').execute();
    // A Session archived before has its last status change as its archive time.
    await db.updateTable('sessions').set((eb) => ({ archived_at: eb.ref('updated_at') })).where('status', '=', 'archived').execute();
    await db.updateTable('sessions').set({ merge_request_state: 'open' }).where('merge_request_number', 'is not', null).execute();
  },
  async (db) => {
    await db.schema
      .createTable('babysit')
      .addColumn('session_id', 'integer', (c) => c.primaryKey().references('sessions.id').onDelete('cascade'))
      .addColumn('state', 'text', (c) => c.notNull())
      .execute();
  },
  async (db) => {
    await db.schema.alterTable('sessions').addColumn('auto_prompt', 'integer', (c) => c.notNull().defaultTo(0)).execute();
    await db.schema.alterTable('sessions').addColumn('auto_prompts_in_a_row', 'integer', (c) => c.notNull().defaultTo(0)).execute();
    await db.schema.alterTable('sessions').addColumn('babysit_off', 'integer', (c) => c.notNull().defaultTo(0)).execute();
  },
  async (db) => {
    await db.schema.alterTable('projects').addColumn('removed_at', 'integer').execute();
    await db.schema.alterTable('projects').addColumn('identity', 'text').execute();
  },
  async (db) => {
    await db.schema.alterTable('sessions').addColumn('snoozed_until', 'integer').execute();
  },
  async (db) => {
    // A Session from before asked the user, as Supervised does.
    await db.schema.alterTable('sessions').addColumn('approval_mode', 'text', (c) => c.notNull().defaultTo('supervised')).execute();
  },
  async (db) => {
    // One Panel model (ADR 0009): each Session's Panels, and the Layout's sizes in settings.
    await db.schema
      .createTable('session_panels')
      .addColumn('session_id', 'integer', (c) => c.primaryKey().references('sessions.id').onDelete('cascade'))
      .addColumn('state', 'text', (c) => c.notNull())
      .execute();
    // The sidebar was app-wide, `{ open, view, width }`, with Session info and Changes as its views.
    // Session info is no Panel (the Glance strip and Session details took its place), so every
    // Session gets Changes in its Side area, open if the sidebar was, at the sidebar's width.
    const row = (await db.selectFrom('settings').select('value').where('key', '=', 'sidebar').executeTakeFirst()) as { value: string } | undefined;
    let sidebar: Record<string, unknown> = {};
    try {
      const parsed: unknown = row ? JSON.parse(row.value) : {};
      if (typeof parsed === 'object' && parsed !== null) sidebar = parsed as Record<string, unknown>;
    } catch {
      // Unreadable: as if never set.
    }
    const open = typeof sidebar.open === 'boolean' ? sidebar.open : false;
    const state = JSON.stringify({ side: { panels: ['changes'], shown: 'changes', open }, dock: { panels: [], shown: null, open: false } });
    const sessions = (await db.selectFrom('sessions').select('id').execute()) as Array<{ id: number }>;
    if (sessions.length) await db.insertInto('session_panels').values(sessions.map(({ id }) => ({ session_id: id, state }))).execute();
    if (typeof sidebar.width === 'number' && Number.isFinite(sidebar.width)) {
      const width = Math.min(1200, Math.max(280, Math.round(sidebar.width)));
      const layout = JSON.stringify({ width: { changes: width }, height: {} });
      await db.insertInto('settings').values({ key: 'layout', value: layout }).onConflict((c) => c.column('key').doUpdateSet({ value: layout })).execute();
    }
    await db.deleteFrom('settings').where('key', '=', 'sidebar').execute();

    // Session highlights (ADR 0010): each Session's Highlights, and how far its turns have been checked.
    await db.schema
      .createTable('highlights')
      .addColumn('id', 'integer', (c) => c.primaryKey().autoIncrement())
      .addColumn('session_id', 'integer', (c) => c.notNull().references('sessions.id').onDelete('cascade'))
      .addColumn('kind', 'text', (c) => c.notNull())
      .addColumn('text', 'text', (c) => c.notNull())
      .addColumn('item_id', 'integer', (c) => c.notNull())
      .addColumn('created_at', 'integer', (c) => c.notNull())
      .addColumn('resolved_by', 'text')
      .addColumn('resolved_reason', 'text')
      .addColumn('resolved_item_id', 'integer')
      .addColumn('resolved_at', 'integer')
      .execute();
    await db.schema.createIndex('highlights_session').on('highlights').column('session_id').execute();
    await db.schema
      .createTable('highlight_checks')
      .addColumn('session_id', 'integer', (c) => c.primaryKey().references('sessions.id').onDelete('cascade'))
      .addColumn('checked_through', 'integer', (c) => c.notNull())
      .addColumn('seen_through', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('error', 'text')
      .execute();
    // Their checks' usage, apart from the Sessions' own: like usage_buckets, it outlives the Session and its Project.
    await db.schema
      .createTable('highlight_usage')
      .addColumn('session_id', 'integer', (c) => c.notNull())
      .addColumn('day', 'text', (c) => c.notNull())
      .addColumn('model', 'text', (c) => c.notNull())
      .addColumn('project_id', 'integer', (c) => c.notNull())
      .addColumn('project_name', 'text', (c) => c.notNull())
      .addColumn('input_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('output_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('cache_read_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('cache_write_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('reasoning_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('cost', 'real', (c) => c.notNull().defaultTo(0))
      .addColumn('model_name', 'text')
      .addPrimaryKeyConstraint('highlight_usage_pk', ['session_id', 'day', 'model'])
      .execute();
    await db.schema.createIndex('highlight_usage_day').on('highlight_usage').column('day').execute();
    // Each model's name as the agent gave it, so the dashboard names models as the rest of the Client does.
    await db.schema.alterTable('usage_buckets').addColumn('model_name', 'text').execute();

    // A Project's colour, avatar and default model, chosen by the user. Every
    // Project keeps the colour it had, picked by id among the first three.
    await db.schema.alterTable('projects').addColumn('color', 'text', (c) => c.notNull().defaultTo('blue')).execute();
    await db.schema.alterTable('projects').addColumn('avatar', 'text').execute();
    await db.schema.alterTable('projects').addColumn('default_model', 'text').execute();
    await db.schema.alterTable('projects').addColumn('default_effort', 'text').execute();
    await sql`update projects set color = case id % 3 when 0 then 'blue' when 1 then 'orange' else 'aqua' end`.execute(db);
  },
  async (db) => {
    // The branch the user set as a Project's default, over git's: null for git's own.
    await db.schema.alterTable('projects').addColumn('default_branch', 'text').execute();
  },
  async (db) => {
    // A Session's Subagents, kept with it, and each one's transcript, as `events` keeps the Session's own.
    await db.schema
      .createTable('subagents')
      .addColumn('session_id', 'integer', (c) => c.notNull().references('sessions.id').onDelete('cascade'))
      .addColumn('id', 'text', (c) => c.notNull())
      .addColumn('parent_id', 'text')
      .addColumn('depth', 'integer', (c) => c.notNull())
      .addColumn('tool_call_id', 'text')
      .addColumn('agent', 'text')
      .addColumn('description', 'text', (c) => c.notNull())
      .addColumn('model', 'text')
      .addColumn('status', 'text', (c) => c.notNull())
      .addColumn('error', 'text')
      .addColumn('started_at', 'integer', (c) => c.notNull())
      .addColumn('ended_at', 'integer')
      .addPrimaryKeyConstraint('subagents_pk', ['session_id', 'id'])
      .execute();
    await db.schema
      .createTable('subagent_events')
      .addColumn('session_id', 'integer', (c) => c.notNull())
      .addColumn('subagent_id', 'text', (c) => c.notNull())
      .addColumn('seq', 'integer', (c) => c.notNull())
      .addColumn('kind', 'text', (c) => c.notNull())
      .addColumn('data', 'text', (c) => c.notNull())
      .addPrimaryKeyConstraint('subagent_events_pk', ['session_id', 'subagent_id', 'seq'])
      .addForeignKeyConstraint('subagent_events_subagent', ['session_id', 'subagent_id'], 'subagents', ['session_id', 'id'], (c) => c.onDelete('cascade'))
      .execute();
  },
  async (db) => {
    // Usage read from each agent's own records (ADR 0012): what Loom has counted of each of its conversations, and whose it is.
    await db.schema
      .createTable('agent_conversations')
      .addColumn('agent', 'text', (c) => c.notNull())
      .addColumn('environment_id', 'text', (c) => c.notNull())
      .addColumn('id', 'text', (c) => c.notNull())
      .addColumn('owner', 'text', (c) => c.notNull())
      .addColumn('session_id', 'integer')
      .addColumn('seen_through', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('counted_through', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('counted_step', 'text', (c) => c.notNull().defaultTo(''))
      .addColumn('backfill_through', 'integer')
      .addColumn('model', 'text')
      .addColumn('past_total', 'text')
      .addColumn('input_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('output_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('cache_read_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('cache_write_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('reasoning_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('cost', 'real', (c) => c.notNull().defaultTo(0))
      .addPrimaryKeyConstraint('agent_conversations_pk', ['agent', 'environment_id', 'id'])
      .execute();
    // How far each agent's records have been read in each Environment.
    await db.schema
      .createTable('usage_syncs')
      .addColumn('agent', 'text', (c) => c.notNull())
      .addColumn('environment_id', 'text', (c) => c.notNull())
      .addColumn('synced_through', 'integer', (c) => c.notNull())
      .addPrimaryKeyConstraint('usage_syncs_pk', ['agent', 'environment_id'])
      .execute();
    // What Loom had recorded of each Session's runs, by day and model, when it first read an agent's records: its past steps count beyond it.
    await db.schema
      .createTable('usage_baseline')
      .addColumn('agent', 'text', (c) => c.notNull())
      .addColumn('environment_id', 'text', (c) => c.notNull())
      .addColumn('session_id', 'integer', (c) => c.notNull())
      .addColumn('day', 'text', (c) => c.notNull())
      .addColumn('model', 'text', (c) => c.notNull())
      .addColumn('input_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('output_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('cache_read_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('cache_write_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('reasoning_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('cost', 'real', (c) => c.notNull().defaultTo(0))
      .addPrimaryKeyConstraint('usage_baseline_pk', ['agent', 'environment_id', 'session_id', 'day', 'model'])
      .execute();
    // Every step counted, by what it used and when: a forked conversation's copies of its parent's steps count once.
    await db.schema
      .createTable('usage_steps')
      .addColumn('agent', 'text', (c) => c.notNull())
      .addColumn('environment_id', 'text', (c) => c.notNull())
      .addColumn('print', 'text', (c) => c.notNull())
      .addPrimaryKeyConstraint('usage_steps_pk', ['agent', 'environment_id', 'print'])
      .execute();
    // What the agents used outside Loom, by agent × day × model.
    await db.schema
      .createTable('outside_usage')
      .addColumn('agent', 'text', (c) => c.notNull())
      .addColumn('day', 'text', (c) => c.notNull())
      .addColumn('model', 'text', (c) => c.notNull())
      .addColumn('input_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('output_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('cache_read_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('cache_write_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('reasoning_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('cost', 'real', (c) => c.notNull().defaultTo(0))
      .addPrimaryKeyConstraint('outside_usage_pk', ['agent', 'day', 'model'])
      .execute();
  },
  async (db) => {
    await db.schema.dropTable('outside_usage').execute();
    await db.schema
      .createTable('outside_usage')
      .addColumn('agent', 'text', (c) => c.notNull())
      .addColumn('environment_id', 'text', (c) => c.notNull())
      .addColumn('directory', 'text', (c) => c.notNull())
      .addColumn('day', 'text', (c) => c.notNull())
      .addColumn('model', 'text', (c) => c.notNull())
      .addColumn('input_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('output_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('cache_read_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('cache_write_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('reasoning_tokens', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('cost', 'real', (c) => c.notNull().defaultTo(0))
      .addPrimaryKeyConstraint('outside_usage_pk', ['agent', 'environment_id', 'directory', 'day', 'model'])
      .execute();
    await db.schema.alterTable('agent_conversations').addColumn('recount', 'integer', (c) => c.notNull().defaultTo(0)).execute();
    await db.schema.alterTable('agent_conversations').addColumn('started_at', 'integer').execute();
    await db.schema.alterTable('agent_conversations').addColumn('run_started_at', 'integer').execute();
    await db.schema
      .createTable('outside_runs')
      .addColumn('agent', 'text', (c) => c.notNull())
      .addColumn('environment_id', 'text', (c) => c.notNull())
      .addColumn('conversation_id', 'text', (c) => c.notNull())
      .addColumn('started_at', 'integer', (c) => c.notNull())
      .addColumn('ended_at', 'integer', (c) => c.notNull())
      .addPrimaryKeyConstraint('outside_runs_pk', ['agent', 'environment_id', 'conversation_id', 'started_at'])
      .execute();
    await db.schema.createIndex('outside_runs_ended').on('outside_runs').column('ended_at').execute();
    await db.schema.alterTable('usage_steps').addColumn('recounted', 'integer', (c) => c.notNull().defaultTo(1)).execute();
    await sql`UPDATE usage_steps SET recounted = 0`.execute(db);
    await sql`UPDATE agent_conversations SET
        backfill_through = counted_through,
        counted_step = ${'￿'},
        recount = 1,
        past_total = json_object('tokens', json_object('input', input_tokens, 'output', output_tokens, 'reasoning', reasoning_tokens, 'cacheRead', cache_read_tokens, 'cacheWrite', cache_write_tokens), 'cost', cost)
      WHERE owner = 'outside'`.execute(db);
  },
  async (db) => {
    await db.schema.alterTable('projects').addColumn('default_agent', 'text').execute();
    await sql`UPDATE projects SET default_model = NULL, default_effort = NULL`.execute(db);
    await sql`UPDATE settings SET value = json_set(value, '$.agent', ${'OpenCode'})
      WHERE key = 'highlights' AND json_valid(value) AND json_type(value) = 'object' AND json_type(value, '$.agent') IS NULL`.execute(db);
    for (const table of ['usage_buckets', 'highlight_usage', 'usage_baseline', 'outside_usage']) {
      const { rows } = await sql<{ type: string; name: string; sql: string | null }>`SELECT type, name, sql FROM sqlite_master WHERE tbl_name = ${table}`.execute(db);
      const create = rows.find((r) => r.type === 'table')!.sql!;
      const nullable = create.replace('"cost" real default 0 not null', '"cost" real');
      if (nullable === create) throw new Error(`${table}'s cost column isn't as Loom made it`);
      const renamed = nullable.replace(`CREATE TABLE "${table}"`, `CREATE TABLE "${table}_nullable_cost"`);
      await sql.raw(renamed).execute(db);
      await sql.raw(`INSERT INTO "${table}_nullable_cost" SELECT * FROM "${table}"`).execute(db);
      await sql.raw(`DROP TABLE "${table}"`).execute(db);
      await sql.raw(`ALTER TABLE "${table}_nullable_cost" RENAME TO "${table}"`).execute(db);
      for (const index of rows.filter((r) => r.type === 'index' && r.sql)) await sql.raw(index.sql!).execute(db);
    }
  },
  async (db) => {
    await db.schema
      .createTable('folder_repositories')
      .addColumn('environment_id', 'text', (c) => c.notNull())
      .addColumn('directory', 'text', (c) => c.notNull())
      .addColumn('repository', 'text', (c) => c.notNull())
      .addPrimaryKeyConstraint('folder_repositories_pk', ['environment_id', 'directory'])
      .execute();
    await db.schema
      .createTable('repository_origins')
      .addColumn('environment_id', 'text', (c) => c.notNull())
      .addColumn('repository', 'text', (c) => c.notNull())
      .addColumn('origin', 'text')
      .addPrimaryKeyConstraint('repository_origins_pk', ['environment_id', 'repository'])
      .execute();
  },
  async (db) => {
    await db.schema
      .createTable('agent_billing')
      .addColumn('agent', 'text', (c) => c.notNull())
      .addColumn('environment_id', 'text', (c) => c.notNull())
      .addColumn('since', 'integer', (c) => c.notNull())
      .addColumn('plan', 'text')
      .addPrimaryKeyConstraint('agent_billing_pk', ['agent', 'environment_id', 'since'])
      .execute();
  },
  async (db) => {
    for (const table of ['usage_buckets', 'highlight_usage', 'usage_baseline', 'outside_usage']) await sql.raw(`UPDATE "${table}" SET cost = NULL WHERE cost = 0`).execute(db);
    await sql`UPDATE agent_conversations SET past_total = json_set(past_total, '$.cost', json('null')) WHERE json_valid(past_total) AND json_extract(past_total, '$.cost') = 0`.execute(db);
  },
  async (db) => {
    await db.schema.alterTable('sessions').addColumn('primary_agent', 'text').execute();
  },
  async (db) => {
    await db.schema.alterTable('subagents').addColumn('prompt', 'text').execute();
    await sql`UPDATE subagents SET prompt = ''`.execute(db);
    await db.schema.alterTable('subagents').addColumn('tokens', 'integer').execute();
    await sql`UPDATE subagents SET tokens = (
        SELECT NULLIF(SUM(c.input_tokens + c.output_tokens + c.cache_read_tokens + c.cache_write_tokens + c.reasoning_tokens), 0)
        FROM agent_conversations c
        WHERE c.owner = 'session' AND c.session_id = subagents.session_id AND c.id IN (subagents.id, 'agent-' || subagents.id))`.execute(db);
  },
  async (db) => {
    await db.schema.alterTable('sessions').addColumn('woke_at', 'integer').execute();
  },
  async (db) => {
    await db.schema.alterTable('sessions').addColumn('kind', 'text', (c) => c.notNull().defaultTo('session')).execute();
    await db.schema.alterTable('sessions').addColumn('lead_id', 'integer').execute();
  },
  async (db) => {
    await db.schema.alterTable('projects').addColumn('lead_instructions', 'text').execute();
  },
  async (db) => {
    await db.schema.alterTable('sessions').addColumn('held_notifications', 'text').execute();
    await db.schema.alterTable('sessions').addColumn('notified_turns_in_a_row', 'integer', (c) => c.notNull().defaultTo(0)).execute();
  },
  async (db) => {
    await db.schema.alterTable('projects').addColumn('avatar_image', 'blob').execute();
    await db.schema.alterTable('projects').addColumn('avatar_image_type', 'text').execute();
    await db.schema.alterTable('projects').addColumn('avatar_image_at', 'integer').execute();
    await db.schema.alterTable('projects').addColumn('default_working_copy', 'text', (c) => c.notNull().defaultTo('worktree')).execute();
    await db.schema.alterTable('projects').addColumn('on_dashboard', 'integer', (c) => c.notNull().defaultTo(1)).execute();
  },
  async (db) => {
    await db.schema.dropTable('highlights').execute();
    await db.schema.dropTable('highlight_checks').execute();
    await db.schema.dropTable('highlight_usage').execute();
    await db.deleteFrom('settings').where('key', '=', 'highlights').execute();
    await db.deleteFrom('agent_conversations').where('owner', '=', 'highlights').execute();
    type Stack = { panels: string[]; shown: string | null };
    const withoutHighlights = ({ panels, shown }: Stack): Stack => {
      const kept = panels.filter((panel) => panel !== 'highlights');
      return { panels: kept, shown: shown !== null && kept.includes(shown) ? shown : (kept[0] ?? null) };
    };
    const rows = (await db.selectFrom('session_panels').select(['session_id', 'state']).where('state', 'like', '%"highlights"%').execute()) as Array<{ session_id: number; state: string }>;
    const withoutHighlightsIn = (text: string): string => {
      const state = JSON.parse(text) as Record<string, Stack & { open: boolean; second?: Stack }>;
      for (const [area, { second, ...first }] of Object.entries(state)) {
        const kept = second && withoutHighlights(second);
        state[area] = { ...first, ...withoutHighlights(first), ...(kept?.panels.length ? { second: kept } : {}) };
      }
      return JSON.stringify(state);
    };
    for (const row of rows) {
      let state: string;
      try {
        state = withoutHighlightsIn(row.state);
      } catch {
        await db.deleteFrom('session_panels').where('session_id', '=', row.session_id).execute();
        continue;
      }
      await db.updateTable('session_panels').set({ state }).where('session_id', '=', row.session_id).execute();
    }
  },
  async (db) => {
    await db.schema.alterTable('sessions').addColumn('continues_at', 'integer').execute();
  },
  async (db) => {
    await sql`ALTER TABLE sessions RENAME COLUMN lead_id TO parent_id`.execute(db);
    await db.schema.alterTable('sessions').addColumn('tree_id', 'integer').execute();
    await sql`UPDATE sessions SET tree_id = parent_id`.execute(db);
    await db.schema.alterTable('sessions').dropColumn('kind').execute();
    await sql`ALTER TABLE projects RENAME COLUMN lead_instructions TO delegation_instructions`.execute(db);
    await db.deleteFrom('events').where('kind', '=', 'became-lead' as never).execute();
    await sql`UPDATE settings SET key = 'nestedSessions' WHERE key = 'leads'`.execute(db);
    await sql`UPDATE settings SET key = 'delegationInstructions' WHERE key = 'leadInstructions'`.execute(db);
    await db.deleteFrom('settings').where('key', '=', 'leadRunningLimit').execute();
  },
  async (db) => {
    await db.schema.alterTable('sessions').addColumn('pinned', 'integer', (c) => c.notNull().defaultTo(0)).execute();
  },
  async (db) => {
    await db.schema.alterTable('queued_messages').addColumn('by_parent', 'integer', (c) => c.notNull().defaultTo(0)).execute();
  },
  async (db) => {
    await db.schema.alterTable('checkouts').addColumn('no_git', 'integer', (c) => c.notNull().defaultTo(0)).execute();
  },
  async (db) => {
    await db.schema.alterTable('projects').addColumn('worktree_script', 'text').execute();
  },
  async (db) => {
    await db.schema.alterTable('sessions').addColumn('auto_merge', 'integer', (c) => c.notNull().defaultTo(0)).execute();
    await db.schema
      .createTable('leftover_auto_merges')
      .addColumn('project_id', 'integer', (c) => c.notNull())
      .addColumn('number', 'integer', (c) => c.notNull())
      .addColumn('session_id', 'integer', (c) => c.notNull())
      .addPrimaryKeyConstraint('leftover_auto_merges_pk', ['project_id', 'number'])
      .execute();
  },
  async (db) => {
    await db.schema
      .createTable('schedules')
      .addColumn('id', 'integer', (c) => c.primaryKey())
      .addColumn('project_id', 'integer', (c) => c.notNull())
      .addColumn('name', 'text', (c) => c.notNull())
      .addColumn('prompt', 'text', (c) => c.notNull())
      .addColumn('working_copy', 'text', (c) => c.notNull())
      .addColumn('agent', 'text', (c) => c.notNull())
      .addColumn('model', 'text')
      .addColumn('effort', 'text')
      .addColumn('primary_agent', 'text')
      .addColumn('approval_mode', 'text', (c) => c.notNull())
      .addColumn('days', 'text', (c) => c.notNull())
      .addColumn('time', 'text', (c) => c.notNull())
      .addColumn('paused', 'integer', (c) => c.notNull())
      .addColumn('handled_through', 'integer', (c) => c.notNull())
      .addColumn('last_result', 'text')
      .execute();
    await db.schema.alterTable('sessions').addColumn('schedule_id', 'integer').execute();
  },
  async (db) => {
    await db.schema.alterTable('queued_messages').addColumn('user_commands', 'text').execute();
  },
  async (db) => {
    for (const column of ['diff_files', 'diff_added', 'diff_removed']) await db.schema.alterTable('sessions').addColumn(column, 'integer').execute();
  },
  async (db) => {
    const row = (await db.selectFrom('settings').select('value').where('key', '=', 'inbox').executeTakeFirst()) as { value: string } | undefined;
    if (!row) return;
    let inbox: unknown;
    try {
      inbox = JSON.parse(row.value);
    } catch {
      return;
    }
    if (typeof inbox !== 'object' || inbox === null) return;
    const { width, open } = inbox as Record<string, unknown>;
    // Changing one part used to store the other's default with it: 360px, and open.
    const value = JSON.stringify({ width: width === 360 ? null : width, open: open === true ? null : open });
    await db.updateTable('settings').set({ value }).where('key', '=', 'inbox').execute();
  },
  async (db) => {
    await db.schema
      .createTable('machine_links')
      .addColumn('number', 'integer', (c) => c.primaryKey().autoIncrement())
      .addColumn('public_key', 'text', (c) => c.notNull().unique())
      .addColumn('name', 'text', (c) => c.notNull())
      .addColumn('given_name', 'text')
      .addColumn('address', 'text')
      .addColumn('reaches_this', 'integer', (c) => c.notNull())
      .addColumn('version', 'text', (c) => c.notNull())
      .execute();
  },
  async (db) => {
    await db.schema.alterTable('machine_links').addColumn('awaited', 'integer', (c) => c.notNull().defaultTo(0)).execute();
  },
];
