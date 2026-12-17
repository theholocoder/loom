import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { git, startMain, tempDir, tempMachine, waitFor } from './harness';
import type { EnvironmentStatus } from '../../src/shared/api';
import { slashed } from '../../src/shared/paths';

const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready') === true;
const leftoverErrors = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.filter(([message]) => String(message).includes('leftover worktrees'));
const signedIn = [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }];

async function withSession(userDataDir?: string, machine = tempMachine()) {
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [{ chunks: ['Done.'] }] } });
  const checkout = machine.gitClone(machine.gitOrigin('billing-api'), 'billing-api');
  const main = await startMain({ machine, userDataDir });
  await waitFor(main.api, 'environments', ready);
  const project = await main.api.invoke('projects.link', { path: checkout });
  const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix the login bug' });
  await waitFor(main.api, 'sessions', (list) => list.some((s) => s.id === created.id && s.status === 'waiting'));
  return { machine, main, checkout, projectId: project.id, sessionPath: created.workingCopy.path, folder: dirname(created.workingCopy.path) };
}

function stray(checkout: string, path: string, branch: string): string {
  mkdirSync(dirname(path), { recursive: true });
  git(checkout, 'worktree', 'add', '--quiet', '-b', branch, path);
  return slashed(path);
}

describe('leftover worktrees', () => {
  it("lists the worktrees under the worktree root that no Session works in, not the Sessions' own nor those elsewhere", async () => {
    const { main, checkout, projectId, folder } = await withSession();
    const leftover = stray(checkout, join(folder, 'old-experiment'), 'loom/old-experiment');
    stray(checkout, join(tempDir('elsewhere-'), 'mine'), 'mine');

    expect(await main.api.invoke('worktrees.findLeftovers')).toEqual([{ projectId, path: leftover, branch: 'loom/old-experiment' }]);
    expect(await waitFor(main.api, 'leftoverWorktrees', (list) => list.length > 0)).toEqual([{ projectId, path: leftover, branch: 'loom/old-experiment' }]);
  });

  it.skipIf(process.platform === 'win32')("looks only in connected Environments, and logs nothing about a Project whose Environment isn't", async () => {
    const userDataDir = tempDir('loom-leftovers-');
    const wsl = tempMachine();
    wsl.installWsl(['Ubuntu']);
    const { machine, main, checkout, folder } = await withSession(userDataDir, wsl);
    const leftover = stray(checkout, join(folder, 'old-experiment'), 'loom/old-experiment');
    await waitFor(main.api, 'environments', (envs) => envs.some((e) => e.id === 'wsl:Ubuntu'));
    await main.api.invoke('projects.link', { path: machine.gitRepo('wsl-api'), environmentId: 'wsl:Ubuntu' });
    await main.close();
    machine.installWsl([]);
    const error = vi.spyOn(console, 'error');

    const again = await startMain({ machine, userDataDir });
    expect(await waitFor(again.api, 'leftoverWorktrees', (list) => list.length > 0)).toMatchObject([{ path: leftover }]);
    expect(await again.api.invoke('worktrees.findLeftovers')).toMatchObject([{ path: leftover }]);
    expect(leftoverErrors(error)).toEqual([]);
  });

  it('keeps listing the leftovers of a Project whose Environment disconnects', async () => {
    const { main, checkout, projectId, folder } = await withSession();
    const leftover = stray(checkout, join(folder, 'old-experiment'), 'loom/old-experiment');
    await main.api.invoke('worktrees.findLeftovers');
    const error = vi.spyOn(console, 'error');

    main.bridge().kill();
    await waitFor(main.api, 'environments', (e) => e.find((env) => env.id === 'native')?.state === 'disconnected');

    expect(await main.api.invoke('worktrees.findLeftovers')).toEqual([{ projectId, path: leftover, branch: 'loom/old-experiment' }]);
    expect(leftoverErrors(error)).toEqual([]);
  });

  it('says what unsaved work a leftover holds', async () => {
    const { main, checkout, folder } = await withSession();
    const leftover = stray(checkout, join(folder, 'old-experiment'), 'loom/old-experiment');
    writeFileSync(join(leftover, 'notes.txt'), 'half done\n');

    expect(await main.api.invoke('worktrees.findLeftovers')).toMatchObject([{ path: leftover, unsavedWork: { uncommitted: true, unpushedCommits: 0, detached: false } }]);
  });

  it('looks for them once the Environment connects, so they are listed without asking', async () => {
    const userDataDir = tempDir('loom-leftovers-');
    const { machine, main, checkout, folder } = await withSession(userDataDir);
    const leftover = stray(checkout, join(folder, 'old-experiment'), 'loom/old-experiment');
    await main.close();

    const again = await startMain({ machine, userDataDir });
    expect(await waitFor(again.api, 'leftoverWorktrees', (list) => list.length > 0)).toMatchObject([{ path: leftover }]);
  });

  it('removes one only when asked, keeping its branch, and lists it no more', async () => {
    const { main, checkout, projectId, folder } = await withSession();
    const leftover = stray(checkout, join(folder, 'old-experiment'), 'loom/old-experiment');
    await main.api.invoke('worktrees.findLeftovers');
    expect(existsSync(leftover)).toBe(true);

    expect(await main.api.invoke('worktrees.removeLeftover', { projectId, path: leftover })).toEqual({ removed: true });
    expect(existsSync(leftover)).toBe(false);
    expect(git(checkout, 'branch', '--list', 'loom/old-experiment')).not.toBe('');
    expect(await waitFor(main.api, 'leftoverWorktrees', (list) => list.length === 0)).toEqual([]);
  });

  it('lists one an earlier removal left half deleted, and removes what is left of it', async () => {
    const { main, checkout, projectId, folder } = await withSession();
    const leftover = stray(checkout, join(folder, 'old-experiment'), 'loom/old-experiment');
    mkdirSync(join(leftover, 'node_modules'));
    rmSync(join(leftover, '.git'));

    expect(await main.api.invoke('worktrees.findLeftovers')).toEqual([{ projectId, path: leftover, branch: 'loom/old-experiment' }]);

    expect(await main.api.invoke('worktrees.removeLeftover', { projectId, path: leftover })).toEqual({ removed: true });
    expect(existsSync(leftover)).toBe(false);
    expect(git(checkout, 'worktree', 'list', '--porcelain')).not.toContain(leftover);
  });

  it('holds back on unsaved work until told to discard it', async () => {
    const { main, checkout, projectId, folder } = await withSession();
    const leftover = stray(checkout, join(folder, 'old-experiment'), 'loom/old-experiment');
    writeFileSync(join(leftover, 'notes.txt'), 'half done\n');

    expect(await main.api.invoke('worktrees.removeLeftover', { projectId, path: leftover })).toEqual({ removed: false, unsavedWork: { uncommitted: true, unpushedCommits: 0, detached: false } });
    expect(existsSync(join(leftover, 'notes.txt'))).toBe(true);

    expect(await main.api.invoke('worktrees.removeLeftover', { projectId, path: leftover, discard: true })).toEqual({ removed: true });
    expect(existsSync(leftover)).toBe(false);
  });

  it('removes one whose only unsaved work is commits on its branch, which keeps them', async () => {
    const { machine, main, checkout, projectId, folder } = await withSession();
    const leftover = stray(checkout, join(folder, 'old-experiment'), 'loom/old-experiment');
    machine.commit(leftover, 'notes.txt', 'kept\n');

    expect(await main.api.invoke('worktrees.removeLeftover', { projectId, path: leftover })).toEqual({ removed: true });
    expect(existsSync(leftover)).toBe(false);
    expect(git(checkout, 'show', 'loom/old-experiment:notes.txt')).toBe('kept');
  });

  it("refuses to remove a Session's worktree", async () => {
    const { main, projectId, sessionPath } = await withSession();

    await expect(main.api.invoke('worktrees.removeLeftover', { projectId, path: sessionPath })).rejects.toThrow("isn't a leftover worktree");
    expect(existsSync(sessionPath)).toBe(true);
  });
});
