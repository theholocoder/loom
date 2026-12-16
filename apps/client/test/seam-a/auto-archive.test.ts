import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { startMain, tempDir, tempMachine, waitFor, type MainHarness } from './harness';
import type { EnvironmentStatus, Session, TranscriptItem } from '../../src/shared/api';

const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready') === true;
const signedIn = [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }];

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

async function leftWaitingSession(userDataDir?: string) {
  const machine = tempMachine();
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [{ chunks: ['Done.'] }, { chunks: ['Done.'] }] } });
  const checkout = machine.gitClone(machine.gitOrigin('billing-api'), 'billing-api');
  const main = await startMain({ machine, userDataDir, pingIntervalMs: HOUR });
  await waitFor(main.api, 'environments', ready);
  const project = await main.api.invoke('projects.link', { path: checkout });
  const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix the login bug' });
  await waitFor(main.api, 'sessions', (list) => list.some((s) => s.id === created.id && s.status === 'waiting'));
  return { machine, main, id: created.id, path: created.workingCopy.path, projectId: project.id };
}

const sessionOf = (list: Session[], id: number) => list.find((s) => s.id === id)!;
const autoArchived = (items: TranscriptItem[]) => items.filter((i) => i.kind === 'auto-archived');
const notArchiving = (main: MainHarness, id: number) =>
  waitFor(main.api, 'sessions', (list) => {
    const session = sessionOf(list, id);
    return session.archiving === undefined || session.status === 'archived';
  });

describe('Auto-archive Sessions left Waiting', () => {
  it('is off by default: a Session left Waiting stays', async () => {
    const { main, id } = await leftWaitingSession();
    await main.elapse(30 * DAY);
    await notArchiving(main, id);

    expect(sessionOf(await main.api.invoke('sessions.list'), id).status).toBe('waiting');
  });

  it('archives a Session left Waiting for the days set, removing its worktree and saying why in its conversation', async () => {
    const { main, id, path } = await leftWaitingSession();
    await main.api.invoke('settings.set', { autoArchive: { on: true, days: 3 } });

    await main.elapse(2 * DAY);
    await notArchiving(main, id);
    expect(sessionOf(await main.api.invoke('sessions.list'), id).status).toBe('waiting');

    await main.elapse(DAY + 2 * HOUR);
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).status === 'archived');
    expect(existsSync(path)).toBe(false);
    const items = await waitFor(main.api, 'transcript', (all) => autoArchived(all).length > 0, { sessionId: id });
    expect(autoArchived(items)).toEqual([{ kind: 'auto-archived', id: expect.any(Number), days: 3 }]);
    expect(await waitFor(main.api, 'cleanupNotice', (notice) => notice !== null)).toEqual({ kind: 'auto-archived', sessionIds: [id], days: 3 });
  });

  it('counts from the last time the Session changed', async () => {
    const { main, id } = await leftWaitingSession();
    await main.api.invoke('settings.set', { autoArchive: { on: true, days: 3 } });
    await main.elapse(2 * DAY);
    await main.api.invoke('sessions.send', { id, prompt: 'Once more' });
    await waitFor(main.api, 'transcript', (items) => items.filter((i) => i.kind === 'agent').length === 2, { sessionId: id });
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).status === 'waiting');

    await main.elapse(2 * DAY);
    await notArchiving(main, id);
    expect(sessionOf(await main.api.invoke('sessions.list'), id).status).toBe('waiting');
  });

  it('leaves alone a Session whose worktree has unsaved work', async () => {
    const { main, id, path } = await leftWaitingSession();
    writeFileSync(join(path, 'notes.txt'), 'half done\n');
    await main.api.invoke('settings.set', { autoArchive: { on: true, days: 1 } });

    await main.elapse(2 * DAY);
    await notArchiving(main, id);
    expect(sessionOf(await main.api.invoke('sessions.list'), id).status).toBe('waiting');
    expect(existsSync(join(path, 'notes.txt'))).toBe(true);
  });

  it('leaves alone a snoozed Session until it wakes', async () => {
    const { main, id } = await leftWaitingSession();
    await main.api.invoke('sessions.snooze', { id, until: main.clock.now() + 5 * DAY });
    await main.api.invoke('settings.set', { autoArchive: { on: true, days: 1 } });

    await main.elapse(3 * DAY);
    await notArchiving(main, id);
    expect(sessionOf(await main.api.invoke('sessions.list'), id).status).toBe('waiting');
  });

  it('counts a Session woken from its snooze as active then, even after a restart', async () => {
    const userDataDir = tempDir('loom-auto-archive-');
    const { machine, main, id } = await leftWaitingSession(userDataDir);
    await main.api.invoke('sessions.snooze', { id, until: main.clock.now() + 5 * DAY });
    await main.api.invoke('settings.set', { autoArchive: { on: true, days: 3 } });
    await main.elapse(5 * DAY + HOUR);
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).snoozedUntil === undefined);
    await main.close();

    const again = await startMain({ machine, userDataDir, now: main.clock.now(), pingIntervalMs: HOUR });
    await waitFor(again.api, 'environments', ready);
    await again.elapse(2 * HOUR);
    await notArchiving(again, id);
    expect(sessionOf(await again.api.invoke('sessions.list'), id).status).toBe('waiting');
  });

  it('refuses days that are not a whole number, at least 1', async () => {
    const { main } = await leftWaitingSession();

    await expect(main.api.invoke('settings.set', { autoArchive: { days: 0 } })).rejects.toThrow('a whole number of days, at least 1');
    await expect(main.api.invoke('settings.set', { autoArchive: { days: 1.5 } })).rejects.toThrow('a whole number of days, at least 1');
    expect((await main.api.invoke('settings.set', { autoArchive: { on: true } })).autoArchive).toEqual({ on: true, days: 7 });
  });

  it('archives each Session left Waiting once when the setting changes again while it is archiving', async () => {
    const { main, id, projectId } = await leftWaitingSession();
    const other = await main.api.invoke('sessions.create', { projectId, workingCopy: 'worktree', prompt: 'Tidy the README' });
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, other.id).status === 'waiting');
    await main.elapse(10 * DAY);

    await Promise.all([main.api.invoke('settings.set', { autoArchive: { on: true } }), main.api.invoke('settings.set', { autoArchive: { days: 5 } }), main.api.invoke('settings.set', { autoArchive: { days: 6 } })]);
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).status === 'archived' && sessionOf(list, other.id).status === 'archived');
    for (const session of [id, other.id]) await waitFor(main.api, 'transcript', (items) => autoArchived(items).length > 0, { sessionId: session });
    await main.elapse(0);

    for (const session of [id, other.id]) {
      expect(autoArchived(await waitFor(main.api, 'transcript', () => true, { sessionId: session }))).toHaveLength(1);
      expect(sessionOf(await main.api.invoke('sessions.list'), session).status).toBe('archived');
    }
  });

  it('archives at once what was left Waiting longer when turned on', async () => {
    const { main, id } = await leftWaitingSession();
    await main.elapse(10 * DAY);

    await main.api.invoke('settings.set', { autoArchive: { on: true, days: 7 } });
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).status === 'archived');
  });
});
