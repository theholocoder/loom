import { afterEach, describe, expect, it } from 'vitest';
import { tempDir } from './harness';
import type { Session } from '../../src/shared/api';
import { systemClock } from '../../src/main/clock';
import { openDatabase, type LoomDatabase } from '../../src/main/storage/database';
import { PerSession } from '../../src/main/sessions/per-session';
import { fromRow, SessionStore, type StoredField } from '../../src/main/sessions/session-store';

const opened: LoomDatabase[] = [];
afterEach(async () => {
  while (opened.length) await opened.pop()!.destroy();
});

async function storeIn(userDataDir: string): Promise<{ db: LoomDatabase; store: SessionStore }> {
  const db = await openDatabase(userDataDir);
  opened.push(db);
  return { db, store: new SessionStore(db, new PerSession(systemClock), () => {}) };
}

async function reloaded(userDataDir: string, id: number): Promise<Session> {
  const { db } = await storeIn(userDataDir);
  return fromRow(await db.selectFrom('sessions').selectAll().where('id', '=', id).executeTakeFirstOrThrow());
}

async function addProject(db: LoomDatabase): Promise<number> {
  const { id } = await db
    .insertInto('projects')
    .values({ name: 'billing-api', branch_prefix: '', avatar: null, avatar_image: null, avatar_image_type: null, avatar_image_at: null, default_agent: null, default_model: null, default_effort: null, default_branch: null, delegation_instructions: null, trusted: null, created_at: 0, removed_at: null, identity: null })
    .returning('id')
    .executeTakeFirstOrThrow();
  return id;
}

const started = {
  title: 'Fix the login',
  workingCopy: { kind: 'worktree' as const, path: '/work/fix-login' },
  agent: 'OpenCode',
  status: 'working' as const,
  unread: false,
  createdAt: 1_000,
  updatedAt: 1_000,
};

describe('the Session store', () => {
  it('keeps every stored field a change sets across a reload, and no live one', async () => {
    const userDataDir = tempDir('loom-session-store-');
    const { db, store } = await storeIn(userDataDir);
    const projectId = await addProject(db);
    const { id: parentId } = await store.insert({ ...started, projectId });
    const session = await store.insert({ ...started, projectId });
    store.put(session.id, session);

    const stored: Required<Pick<Session, StoredField>> = {
      projectId,
      title: 'Fix the login form',
      workingCopy: { kind: 'worktree', path: '/work/fix-login-form' },
      agent: 'Claude Code',
      agentSessionId: 'ses_1',
      branch: 'fix-login-form',
      issue: { number: 12, url: 'https://github.com/acme/billing-api/issues/12' },
      mergeRequest: { number: 34, url: 'https://github.com/acme/billing-api/pull/34' },
      mergeRequestState: 'merged',
      babysitOff: true,
      autoPrompt: true,
      autoMerge: true,
      fullAccess: true,
      parentId,
      treeId: parentId,
      scheduleId: 3,
      status: 'waiting',
      model: 'anthropic/claude-sonnet',
      effort: 'high',
      primaryAgent: 'plan',
      diffStat: { files: 3, added: 21, removed: 8 },
      context: { used: 1_200, size: 200_000 },
      waitingReason: 'error',
      error: 'It broke.',
      unread: true,
      pinned: true,
      snoozedUntil: 9_000,
      continuesAt: 9_500,
      createdAt: 2_000,
      updatedAt: 3_000,
    };
    store.update(session.id, { ...stored, worktreeMissing: true, canSteer: true, runningSubagents: 2 });
    await store.flush();

    expect(await reloaded(userDataDir, session.id)).toEqual({ id: session.id, ...stored });
  });

  it('clears every optional stored field a change unsets across a reload', async () => {
    const userDataDir = tempDir('loom-session-store-');
    const { db, store } = await storeIn(userDataDir);
    const projectId = await addProject(db);
    const { id: parentId } = await store.insert({ ...started, projectId });
    const session = await store.insert({ ...started, projectId, agentSessionId: 'ses_1', branch: 'fix-login', issue: { number: 12, url: 'https://github.com/acme/billing-api/issues/12' }, mergeRequest: { number: 34, url: 'https://github.com/acme/billing-api/pull/34' }, mergeRequestState: 'open', babysitOff: true, autoPrompt: true, autoMerge: true, fullAccess: true, parentId, treeId: parentId, model: 'anthropic/claude-sonnet', effort: 'high', primaryAgent: 'plan', context: { used: 1, size: 2 }, diffStat: { files: 3, added: 21, removed: 8 }, waitingReason: 'error', error: 'It broke.', snoozedUntil: 9_000 });
    store.put(session.id, session);

    store.update(session.id, { agentSessionId: undefined, branch: undefined, issue: undefined, mergeRequest: undefined, mergeRequestState: undefined, babysitOff: undefined, autoPrompt: undefined, autoMerge: undefined, fullAccess: undefined, parentId: undefined, treeId: undefined, model: undefined, effort: undefined, primaryAgent: undefined, context: undefined, diffStat: undefined, waitingReason: undefined, error: undefined, snoozedUntil: undefined });
    await store.flush();

    expect(await reloaded(userDataDir, session.id)).toEqual({ id: session.id, projectId, ...started });
  });
});
