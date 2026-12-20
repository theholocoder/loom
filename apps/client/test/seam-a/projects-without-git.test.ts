import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SESSION_PANELS, panelsIn } from '../../src/shared/panels';
import { git, tempDir, tempMachine, waitFor, type AcpTurn, type Machine } from './harness';
import { session, signedIn, started, startSession, toolOutputs, withNestedSessions } from './nested-sessions';

function machineWith(turns: AcpTurn[] = [{ chunks: ['Done.'] }]): { machine: Machine; path: string } {
  const machine = tempMachine();
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns } });
  return { machine, path: machine.folder('notes') };
}

async function linked(turns?: AcpTurn[]) {
  const { machine, path } = machineWith(turns);
  const userDataDir = tempDir('loom-no-git-');
  const main = await started(machine, userDataDir);
  const project = await main.api.invoke('projects.link', { path });
  return { machine, path, userDataDir, main, project };
}

const finished = (id: number) => session(id, (s) => s.status === 'waiting');

describe('a Project without git', () => {
  it('is added from a plain folder, with no Forge, and stays so when main starts again', async () => {
    const { machine, path, userDataDir, main, project } = await linked();

    expect(project).toMatchObject({ name: 'notes', checkout: { environmentId: 'native', path, noGit: true }, forge: { state: 'no-remote', checking: false } });
    await main.close();
    const again = await started(machine, userDataDir);
    expect((await again.api.invoke('projects.list'))[0]!.checkout).toEqual({ environmentId: 'native', path, noGit: true });
  });

  it('is added once, however its folder is written', async () => {
    const { main, path } = await linked();

    await expect(main.api.invoke('projects.link', { path: `${path}/` })).rejects.toThrow(/already the Project "notes"/);
  });

  it('offers to restore itself when its folder is added again', async () => {
    const { main, path, project } = await linked();
    await main.api.invoke('projects.remove', { id: project.id });

    expect(await main.api.invoke('projects.restorable', { path })).toMatchObject({ id: project.id });
    expect((await main.api.invoke('projects.link', { path, restore: project.id })).checkout.noGit).toBe(true);
  });

  it('still refuses a folder that is not there', async () => {
    const { main, path } = await linked();

    await expect(main.api.invoke('projects.link', { path: `${path}-gone` })).rejects.toThrow(/git can't open/);
  });

  it('runs Sessions in the folder itself, with no branch, diff or Changes Panel, and refuses a worktree', async () => {
    const { main, path, project } = await linked();

    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Sort them' });
    const ended = (await waitFor(main.api, 'sessions', finished(id))).find((s) => s.id === id)!;

    expect(ended.workingCopy).toEqual({ kind: 'checkout', path });
    expect(ended.waitingReason).toBe('finished');
    expect(ended.branch).toBeUndefined();
    expect(ended.diffStat).toBeUndefined();
    expect(await main.api.invoke('sessions.diff', { id })).toMatchObject({ available: false });
    const panels = await waitFor(main.api, 'panels', () => true, { sessionId: id });
    expect([...panelsIn(panels.side), ...panelsIn(panels.dock)]).not.toContain('changes');
    await expect(main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Sort them' })).rejects.toThrow(/notes has no git repository/);
  });

  it("lists the folder's files, without its dependencies", async () => {
    const { main, path, project } = await linked();
    mkdirSync(join(path, 'node_modules/dep'), { recursive: true });
    mkdirSync(join(path, 'ideas'));
    for (const file of ['node_modules/dep/index.js', 'ideas/one.md', 'todo.md']) writeFileSync(join(path, file), 'x');

    expect(await main.api.invoke('projects.files', { id: project.id })).toEqual(['ideas/one.md', 'todo.md']);
  });

  it("refuses a Nested session its own branch, and says how to start it", async () => {
    const { machine, path } = machineWith([{ chunks: [startSession({ prompt: 'Sort the ideas', title: 'Ideas' }), 'Done.'] }]);
    const { main, project } = await withNestedSessions(machine, path);

    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Sort them' });
    await waitFor(main.api, 'sessions', finished(id));

    const outputs = toolOutputs(await waitFor(main.api, 'transcript', (items) => toolOutputs(items).length > 0, { sessionId: id }));
    expect(outputs[0]!.output).toContain('start it with branch');
  });
});

describe('giving a Project git', () => {
  it('initializes it on demand, and shows every file as a change before the first commit', async () => {
    const { main, path, project } = await linked();
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Sort them' });
    await waitFor(main.api, 'sessions', finished(id));
    writeFileSync(join(path, 'todo.md'), 'one\ntwo\n');
    writeFileSync(join(path, 'staged.md'), 'one\n');

    const after = await main.api.invoke('projects.initGit', { id: project.id });
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)!.branch).toBe(git(path, 'symbolic-ref', '--short', 'HEAD').trim());
    git(path, 'config', 'core.autocrlf', 'false');
    git(path, 'add', 'staged.md');

    expect(after.checkout).toEqual({ environmentId: 'native', path });
    expect(after.forge.state).toBe('no-remote');
    expect(await waitFor(main.api, 'panels', (p) => panelsIn(p.side).includes('changes'), { sessionId: id })).toEqual(DEFAULT_SESSION_PANELS);
    const all = await main.api.invoke('sessions.diff', { id });
    expect(all).toMatchObject({
      available: true,
      counts: { all: 2, committed: 0, uncommitted: 2 },
      files: [
        { path: 'staged.md', status: 'modified', added: 1 },
        { path: 'todo.md', status: 'untracked', added: 2 },
      ],
    });
    expect(await main.api.invoke('sessions.diff', { id, scope: 'uncommitted' })).toMatchObject({ available: true, files: [{ path: 'staged.md' }, { path: 'todo.md' }] });
    expect(await main.api.invoke('sessions.diff', { id, scope: 'committed' })).toMatchObject({ available: true, files: [] });
    expect((await main.api.invoke('sessions.diffFile', { id, path: 'staged.md' }))!.text).toContain('+one');
  });

  it('notices a repository made there by other means when its branches are asked for', async () => {
    const { main, machine, path, project } = await linked();
    git(path, 'init', '--quiet', '--initial-branch=main');
    machine.commit(path, 'todo.md', 'one\n');

    expect(await main.api.invoke('projects.branches', { id: project.id })).toMatchObject({ bases: [{ name: 'main', remote: false }], checkoutBranch: 'main' });
    expect((await main.api.invoke('projects.list'))[0]!.checkout.noGit).toBeUndefined();
  });

  it('stays without git when only a folder above it gets a repository', async () => {
    const { main, machine, project } = await linked();
    git(machine.folder(''), 'init', '--quiet');

    await main.api.invoke('projects.check');

    expect((await main.api.invoke('projects.list')).find((p) => p.id === project.id)!.checkout.noGit).toBe(true);
  });
});
