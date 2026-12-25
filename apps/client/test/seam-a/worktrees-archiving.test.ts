import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { git, processEnded, ready, signedIn, startMain, tempDir, until, waitFor, type Machine } from './harness';
import { machineWithClone, withProject, session } from './worktrees';

function startAgentWhenGitStatusRuns(machine: Machine, worktree: string): () => void {
  const fsmonitorHook = join(tempDir('loom-fsmonitor-'), 'fsmonitor.mjs');
  writeFileSync(fsmonitorHook, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(machine.releaseFile('start'))}, '');\nsetTimeout(() => {}, 1000);\n`);
  git(worktree, 'config', 'core.fsmonitor', `"${process.execPath.replaceAll('\\', '/')}" "${fsmonitorHook.replaceAll('\\', '/')}"`);
  return () => machine.release('start');
}

describe('archiving a worktree Session', () => {
  async function worktreeSession() {
    const { machine, origin, checkout } = machineWithClone();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [{ chunks: ['Done.'] }, { chunks: ['Again.'] }] } });
    const { main, project } = await withProject(machine, checkout);
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix the login bug' });
    await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'waiting'));
    return { machine, origin, checkout, main, id: created.id, path: created.workingCopy.path };
  }

  const branches = (repo: string) => git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n');
  const remoteRefs = (origin: string) => git(origin, 'for-each-ref', '--format=%(refname) %(objectname)');

  it('removes a clean worktree, keeps its local branch, stops its agent and leaves the remote alone', async () => {
    const { machine, origin, checkout, main, id, path } = await worktreeSession();
    const before = remoteRefs(origin);

    expect(await main.api.invoke('sessions.archive', { id })).toEqual({ archived: true });

    expect(existsSync(path)).toBe(false);
    expect(git(checkout, 'worktree', 'list', '--porcelain')).not.toContain(path);
    expect(branches(checkout)).toContain('loom/fix-login-bug');
    expect(remoteRefs(origin)).toBe(before);
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)).toMatchObject({ status: 'archived' });
    await processEnded(machine.acpMessages()[0]!.pid);
  });

  it('holds back on uncommitted changes, touching nothing, until told to discard them', async () => {
    const { machine, checkout, main, id, path } = await worktreeSession();
    writeFileSync(join(path, 'README.md'), 'half done\n');
    writeFileSync(join(path, 'notes.txt'), 'untracked\n');

    expect(await main.api.invoke('sessions.archive', { id })).toEqual({ archived: false, unsavedWork: { uncommitted: true, unpushedCommits: 0, detached: false } });
    expect(readFileSync(join(path, 'README.md'), 'utf8')).toBe('half done\n');
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)).toMatchObject({ status: 'waiting' });
    await main.api.invoke('sessions.send', { id, prompt: 'Keep going' });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));

    expect(await main.api.invoke('sessions.archive', { id, discard: true })).toEqual({ archived: true });
    expect(existsSync(path)).toBe(false);
    expect(branches(checkout)).toContain('loom/fix-login-bug');
    await processEnded(machine.acpMessages()[0]!.pid);
  });

  it('holds back on commits on no remote branch, and keeps them on the local branch once discarded', async () => {
    const { machine, origin, checkout, main, id, path } = await worktreeSession();
    const before = remoteRefs(origin);
    const commit = machine.commit(path, 'fix.txt', 'fixed\n');

    expect(await main.api.invoke('sessions.archive', { id })).toEqual({ archived: false, unsavedWork: { uncommitted: false, unpushedCommits: 1, detached: false } });
    expect(await main.api.invoke('sessions.archive', { id, discard: true })).toEqual({ archived: true });

    expect(existsSync(path)).toBe(false);
    expect(git(checkout, 'rev-parse', 'loom/fix-login-bug')).toBe(commit);
    expect(remoteRefs(origin)).toBe(before);
  });

  it('keeps uncommitted changes, when told to, as a WIP commit on its local branch that reopening brings back', async () => {
    const { machine, origin, checkout, main, id, path } = await worktreeSession();
    writeFileSync(join(machine.home, '.gitconfig'), '[user]\n\tname = Dev\n\temail = dev@example.com\n[commit]\n\tgpgsign = false\n');
    const before = remoteRefs(origin);
    writeFileSync(join(path, 'README.md'), 'half done\n');
    writeFileSync(join(path, 'notes.txt'), 'untracked\n');

    expect(await main.api.invoke('sessions.archive', { id, commitWork: true })).toEqual({ archived: true });

    expect(existsSync(path)).toBe(false);
    expect(git(checkout, 'log', '-1', '--format=%s', 'loom/fix-login-bug')).toBe('WIP: Fix the login bug');
    expect(git(checkout, 'show', 'loom/fix-login-bug:notes.txt')).toBe('untracked');
    expect(remoteRefs(origin)).toBe(before);

    await main.api.invoke('sessions.unarchive', { id });
    // Checked out again, git may give them Windows line endings.
    expect(readFileSync(join(path, 'README.md'), 'utf8').replace(/\r\n/g, '\n')).toBe('half done\n');
    expect(readFileSync(join(path, 'notes.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe('untracked\n');
  });

  it("won't commit the work of a worktree on no branch, where the commit would be lost, and archives nothing", async () => {
    const { main, id, path } = await worktreeSession();
    git(path, 'checkout', '--quiet', '--detach');
    writeFileSync(join(path, 'notes.txt'), 'untracked\n');

    await expect(main.api.invoke('sessions.archive', { id, commitWork: true })).rejects.toThrow("This Session's worktree is on no branch, so its work can't be committed to one.");
    expect(readFileSync(join(path, 'notes.txt'), 'utf8')).toBe('untracked\n');
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)).toMatchObject({ status: 'waiting' });
  });

  it('archives a pushed branch without asking', async () => {
    const { machine, main, id, path } = await worktreeSession();
    machine.commit(path, 'fix.txt', 'fixed\n');
    git(path, 'push', '--quiet', 'origin', 'HEAD');

    expect(await main.api.invoke('sessions.archive', { id })).toEqual({ archived: true });
    expect(existsSync(path)).toBe(false);
  });

  it('flags a worktree deleted outside Loom as missing, which can only be archived', async () => {
    // Windows can't delete a process's cwd, so remove the worktree while no Loom process (and no agent) holds it.
    const { machine, checkout } = machineWithClone();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [{ chunks: ['Done.'] }] } });
    const userDataDir = tempDir('loom-archive-');
    const first = await withProject(machine, checkout, userDataDir);
    const created = await first.main.api.invoke('sessions.create', { projectId: first.project.id, workingCopy: 'worktree', prompt: 'Fix the login bug' });
    await waitFor(first.main.api, 'sessions', session(created.id, (s) => s.status === 'waiting'));
    const { id, path } = { id: created.id, path: created.workingCopy.path };
    await first.main.close();
    rmSync(path, { recursive: true, force: true });
    const main = await startMain({ machine, userDataDir });

    main.api.subscribe('transcript', () => {}, { sessionId: id })();
    await waitFor(main.api, 'sessions', session(id, (s) => s.worktreeMissing === true));
    await expect(main.api.invoke('sessions.send', { id, prompt: 'More' })).rejects.toThrow("This Session's worktree is missing; it can only be archived.");
    await expect(main.api.invoke('sessions.snooze', { id, until: main.clock.now() + 3_600_000 })).rejects.toThrow("This Session's worktree is missing; it can only be archived.");

    expect(await main.api.invoke('sessions.archive', { id })).toEqual({ archived: true });
    const archived = (await main.api.invoke('sessions.list')).find((s) => s.id === id)!;
    expect(archived.status).toBe('archived');
    expect(archived.worktreeMissing).toBeUndefined();
    expect(git(checkout, 'worktree', 'list', '--porcelain')).not.toContain(path);
    expect(branches(checkout)).toContain('loom/fix-login-bug');
  });

  it('flags a worktree deleted outside Loom as missing when asked to check', async () => {
    const { machine, checkout } = machineWithClone();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [{ chunks: ['Done.'] }] } });
    const userDataDir = tempDir('loom-archive-');
    const { main, project } = await withProject(machine, checkout, userDataDir);
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix it' });
    await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'waiting'));
    // Started again so no agent holds the worktree (Windows can't delete a process's cwd).
    await main.close();
    const again = await startMain({ machine, userDataDir });
    await waitFor(again.api, 'environments', ready);
    await again.api.invoke('sessions.check');
    expect((await again.api.invoke('sessions.list')).find((s) => s.id === created.id)?.worktreeMissing).toBeFalsy();
    rmSync(created.workingCopy.path, { recursive: true, force: true });

    await again.api.invoke('sessions.check');

    await waitFor(again.api, 'sessions', session(created.id, (s) => s.worktreeMissing === true));
  });

  it('flags a missing worktree when Loom starts again', async () => {
    const { machine, checkout } = machineWithClone();
    const userDataDir = tempDir('loom-archive-');
    const { main, project } = await withProject(machine, checkout, userDataDir);
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix it' });
    await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'waiting'));
    await main.close();
    rmSync(created.workingCopy.path, { recursive: true, force: true });

    const again = await startMain({ machine, userDataDir });

    await waitFor(again.api, 'sessions', session(created.id, (s) => s.worktreeMissing === true));
  });
});

describe('archiving a worktree Session whose agent is working', () => {
  async function workingSession() {
    const { machine, checkout } = machineWithClone();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [{ chunks: ['On it.'], hold: 'run' }] } });
    const { main, project } = await withProject(machine, checkout);
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix the login bug' });
    await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'working'));
    await until(() => machine.acpMessages().length >= 3);
    return { machine, checkout, main, id: created.id, path: created.workingCopy.path };
  }
  const statusOf = async (main: Awaited<ReturnType<typeof workingSession>>['main'], id: number) =>
    (await main.api.invoke('sessions.list')).find((s) => s.id === id)!.status;

  it('stops the agent and removes the worktree', async () => {
    const { machine, checkout, main, id, path } = await workingSession();

    expect(await main.api.invoke('sessions.archive', { id })).toEqual({ archived: true });

    expect(existsSync(path)).toBe(false);
    expect(await statusOf(main, id)).toBe('archived');
    expect(git(checkout, 'for-each-ref', '--format=%(refname:short)', 'refs/heads')).toContain('loom/fix-login-bug');
    await processEnded(machine.acpMessages()[0]!.pid);
  });

  it('is not archived while its worktree is still on disk, and archiving again retries', async () => {
    const { machine, checkout, main, id, path } = await workingSession();
    git(checkout, 'worktree', 'lock', path);

    await expect(main.api.invoke('sessions.archive', { id })).rejects.toThrow(/still there/);
    expect(existsSync(path)).toBe(true);
    expect(await statusOf(main, id)).not.toBe('archived');
    await processEnded(machine.acpMessages()[0]!.pid);

    git(checkout, 'worktree', 'unlock', path);
    expect(await main.api.invoke('sessions.archive', { id })).toEqual({ archived: true });
    expect(existsSync(path)).toBe(false);
    expect(await statusOf(main, id)).toBe('archived');
  });

  it('archiving an archived Session again resolves and changes nothing', async () => {
    const { main, id } = await workingSession();
    expect(await main.api.invoke('sessions.archive', { id })).toEqual({ archived: true });
    const before = await waitFor(main.api, 'transcript', () => true, { sessionId: id });

    expect(await main.api.invoke('sessions.archive', { id })).toEqual({ archived: true });
    expect(await waitFor(main.api, 'transcript', () => true, { sessionId: id })).toEqual(before);
    expect(await statusOf(main, id)).toBe('archived');
  });

  it('archiving an archived Session again resolves when its Environment is disconnected', async () => {
    const { main, id } = await workingSession();
    expect(await main.api.invoke('sessions.archive', { id })).toEqual({ archived: true });
    main.bridge().kill();
    await waitFor(main.api, 'environments', (e) => e[0]?.state === 'disconnected');

    expect(await main.api.invoke('sessions.archive', { id })).toEqual({ archived: true });
    expect(await statusOf(main, id)).toBe('archived');
  });

  it('holds back on work the stopped agent left, without archiving', async () => {
    const { main, id, path } = await workingSession();
    writeFileSync(join(path, 'README.md'), 'half done\n');

    expect(await main.api.invoke('sessions.archive', { id })).toEqual({ archived: false, unsavedWork: { uncommitted: true, unpushedCommits: 0, detached: false } });
    expect(existsSync(path)).toBe(true);
    expect(await statusOf(main, id)).toBe('working');
    await main.api.invoke('sessions.send', { id, prompt: 'more' });
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)?.queue?.map((m) => m.text)).toEqual(['more']);
    expect(await main.api.invoke('sessions.archive', { id, discard: true })).toEqual({ archived: true });
    expect(existsSync(path)).toBe(false);
  });

  it('leaves an agent that is still starting alone when the archive is held back', async () => {
    const { machine, checkout } = machineWithClone();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [{ chunks: ['On it.'], hold: 'run' }], holdNew: 'start' } });
    const { main, project } = await withProject(machine, checkout);
    const { id, workingCopy } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix the login bug' });
    await until(() => machine.acpMessages().some((m) => m.message.method === 'session/new'));
    writeFileSync(join(workingCopy.path, 'README.md'), 'half done\n');
    const startAgentIfGitDidNot = startAgentWhenGitStatusRuns(machine, workingCopy.path);

    const archiving = main.api.invoke('sessions.archive', { id });
    expect(await archiving).toMatchObject({ archived: false, unsavedWork: { uncommitted: true } });
    startAgentIfGitDidNot();
    await until(() => machine.acpMessages().some((m) => m.message.method === 'session/prompt'));
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)).toMatchObject({ status: 'working' });
    machine.release('run');
    await waitFor(main.api, 'sessions', (list) => list.some((s) => s.id === id && s.status === 'waiting' && s.waitingReason === 'finished'));
  });

  it('flags commits on a detached HEAD as lost with the worktree', async () => {
    const { machine, main, id, path } = await workingSession();
    git(path, 'checkout', '--detach');
    machine.commit(path, 'fix.txt', 'fixed\n');

    expect(await main.api.invoke('sessions.archive', { id })).toEqual({ archived: false, unsavedWork: { uncommitted: false, unpushedCommits: 1, detached: true } });
  });
});
