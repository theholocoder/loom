import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { BridgeCall, ExecResult } from '../../src/main/environments/exec';
import { saysNoRepository } from '../../src/main/projects/git-repositories';
import { Projects } from '../../src/main/projects/projects';
import { openDatabase } from '../../src/main/storage/database';
import { DEFAULT_SESSION_PANELS, panelsIn } from '../../src/shared/panels';
import { git, ManualClock, session, signedIn, started, tempDir, tempMachine, waitFor, type AcpTurn, type MainHarness, type Machine } from './harness';
import { loomTool, startSession, toolOutputs, withNestedSessions } from './nested-sessions';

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

describe('a second Nested session started here without git', () => {
  it('is told to wait for the first, not to take a branch', async () => {
    const { machine, path } = machineWith([]);
    machine.installOpencode({
      version: 'opencode v2.1.4',
      integrations: signedIn,
      acp: {
        turns: [{ chunks: [{ hold: 'first' }, 'Done.'] }],
        promptTurns: { 'Sort them': [{ chunks: [startSession({ prompt: 'Sort the ideas', title: 'Ideas', branch: 'here' }), startSession({ prompt: 'Sort the todos', title: 'Todos', branch: 'here' }), 'Done.'] }] },
      },
    });
    const { main, project } = await withNestedSessions(machine, path);

    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Sort them' });
    const outputs = toolOutputs(await waitFor(main.api, 'transcript', (items) => toolOutputs(items).filter((o) => o.output).length === 2, { sessionId: id }));
    machine.release('first');

    expect(outputs[1]!.output).toContain('is Working in your working copy');
    expect(outputs[1]!.output).not.toContain('branch');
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
    const branch = git(path, 'symbolic-ref', '--short', 'HEAD').trim();
    await waitFor(main.api, 'sessions', session(id, (s) => s.branch === branch && s.diffStat?.files === 2));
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

  it('gives back the Changes Panel to a Session whose Panels changed meanwhile, leaving its side area open', async () => {
    const { main, project } = await linked();
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Sort them' });
    await waitFor(main.api, 'sessions', finished(id));
    const served = await waitFor(main.api, 'panels', () => true, { sessionId: id });

    await main.api.invoke('sessions.setPanels', { id, panels: { ...served, side: { ...served.side, open: true } } });
    const emptyButOpen = await waitFor(main.api, 'panels', (p) => p.side.open, { sessionId: id });
    await main.api.invoke('sessions.setPanels', { id, panels: { ...emptyButOpen, side: { panels: ['skills'], shown: 'skills', open: true } } });
    const without = await waitFor(main.api, 'panels', (p) => p.side.shown === 'skills', { sessionId: id });
    await main.api.invoke('projects.initGit', { id: project.id });

    expect(emptyButOpen.side.panels).toEqual([]);
    expect(without.side.panels).toEqual(['skills']);
    expect((await waitFor(main.api, 'panels', (p) => p.side.panels.length === 2, { sessionId: id })).side).toEqual({ panels: ['changes', 'skills'], shown: 'skills', open: true });
  });

  it('is seen past a check that looked just before git was initialized', async () => {
    let hasRepository = false;
    let endStaleCheck: (() => void) | undefined;
    const noRepository = { path: 'git', exitCode: 128, stdout: '', stderr: 'fatal: not a git repository (or any of the parent directories): .git' };
    const done = { path: 'git', exitCode: 0, stdout: '', stderr: '' };
    const git = async ({ args }: { args: string[] }): Promise<ExecResult> => {
      if (args.includes('init')) {
        const held = new Promise<void>((release) => (endStaleCheck = release));
        staleCheck = held;
        void projects.checkCheckout(project.id);
        hasRepository = true;
        setImmediate(() => endStaleCheck!());
        return done;
      }
      const seen = hasRepository;
      await staleCheck;
      if (!seen) return noRepository;
      return args.includes('remote') ? { ...done, exitCode: 2 } : done;
    };
    let staleCheck: Promise<void> | undefined;
    const db = await openDatabase(tempDir('loom-no-git-'));
    const projects = await Projects.load({
      db,
      clock: new ManualClock(0),
      environment: () => ({ label: 'Native', connected: () => true, request: ((_method: string, _timeoutMs: number, params: { args: string[] }) => git(params)) as BridgeCall }),
      onChange: () => {},
      onRemovedChange: () => {},
      agents: { get: () => { throw new Error('no agent here'); } },
      defaultAgent: () => undefined,
    });
    const project = await projects.link({ path: '/home/dev/notes' });

    const after = await projects.initGit(project.id).finally(() => db.destroy());

    expect(after.checkout.noGit).toBeUndefined();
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
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Sort them' });
    await waitFor(main.api, 'sessions', finished(id));
    git(machine.folder(''), 'init', '--quiet');

    await main.api.invoke('projects.check');
    await main.api.invoke('sessions.check');

    expect((await main.api.invoke('sessions.list'))[0]!.branch).toBeUndefined();

    expect((await main.api.invoke('projects.list')).find((p) => p.id === project.id)!.checkout.noGit).toBe(true);
  });
});

describe('a Project whose repository goes away', () => {
  it('goes on without git, and has it again once the repository is back', async () => {
    const { machine } = machineWith();
    const path = machine.gitRepo('billing-api', { origin: 'https://github.com/acme/billing-api.git' });
    const main = await started(machine, tempDir('loom-no-git-'));
    const project = await main.api.invoke('projects.link', { path });
    const now = async () => (await main.api.invoke('projects.list')).find((p) => p.id === project.id)!;

    renameSync(join(path, '.git'), join(path, 'git-away'));
    await main.api.invoke('projects.check');
    expect(await now()).toMatchObject({ checkout: { noGit: true }, forge: { state: 'no-remote' } });

    renameSync(join(path, 'git-away'), join(path, '.git'));
    await main.api.invoke('projects.check');
    expect((await now()).checkout).toEqual(project.checkout);
    expect((await now()).forge).toEqual(project.forge);
  });

  it.each([
    ['a turn ends', async (main: MainHarness, id: number) => {
      await main.api.invoke('sessions.send', { id, prompt: 'Go on' });
    }],
    ['the window gets the focus', (main: MainHarness) => main.api.invoke('sessions.check')],
    ['the branches are asked for', (main: MainHarness, _id: number, projectId: number) => main.api.invoke('projects.branches', { id: projectId })],
  ])('is noticed when %s, its Sessions showing no branch until the repository is back', async (_when, happens) => {
    const { machine } = machineWith([{ chunks: ['Done.'] }, { chunks: ['Done.'] }]);
    const path = machine.gitRepo('billing-api');
    const main = await started(machine, tempDir('loom-no-git-'));
    const project = await main.api.invoke('projects.link', { path });
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Fix it' });
    const branch = (await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting' && !!s.branch))).find((s) => s.id === id)!.branch;

    renameSync(join(path, '.git'), join(path, 'git-away'));
    await happens(main, id, project.id);
    await waitFor(main.api, 'projects', (list) => list[0]!.checkout.noGit === true);
    await waitFor(main.api, 'sessions', session(id, (s) => s.branch === undefined));

    renameSync(join(path, 'git-away'), join(path, '.git'));
    await main.api.invoke('sessions.check');
    await waitFor(main.api, 'sessions', session(id, (s) => s.branch === branch));
  });

  it('goes on without git when a folder above it has a repository', async () => {
    const { machine } = machineWith();
    const path = machine.gitRepo('billing-api');
    const main = await started(machine, tempDir('loom-no-git-'));
    await main.api.invoke('projects.link', { path });
    git(machine.folder(''), 'init', '--quiet');

    renameSync(join(path, '.git'), join(path, 'git-away'));
    await main.api.invoke('projects.check');

    expect((await main.api.invoke('projects.list'))[0]!.checkout.noGit).toBe(true);
  });

  it("leaves the git details out of what an agent is told of its Nested sessions", async () => {
    const { machine } = machineWith([]);
    machine.installOpencode({
      version: 'opencode v2.1.4',
      integrations: signedIn,
      acp: {
        turns: [{ chunks: ['Done.'] }],
        promptTurns: {
          'Sort them': [{ chunks: [startSession({ prompt: 'Sort the ideas', title: 'Ideas', branch: 'here' }), 'Done.'] }, { chunks: ['Done.'] }, { chunks: [loomTool('list_sessions', {}), 'Done.'] }],
          'Sort the ideas': [{ chunks: ['Done.'] }],
        },
      },
    });
    const path = machine.gitRepo('billing-api');
    const { main, project } = await withNestedSessions(machine, path);
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Sort them' });
    await waitFor(main.api, 'transcript', (items) => items.filter((i) => i.kind === 'agent' && i.text === 'Done.').length === 2, { sessionId: id });
    await waitFor(main.api, 'sessions', (list) => list.some((s) => s.parentId === id && !!s.branch) && list.every((s) => s.status === 'waiting'));

    renameSync(join(path, '.git'), join(path, 'git-away'));
    await main.api.invoke('projects.check');
    await main.api.invoke('sessions.send', { id, prompt: 'List them' });

    const outputs = toolOutputs(await waitFor(main.api, 'transcript', (items) => toolOutputs(items).filter((o) => o.output).length === 2, { sessionId: id }));
    expect(outputs[1]!.output).toContain('Ideas');
    expect(outputs[1]!.output).not.toContain('"branch"');
  });

  it('stays a git Project while its folder is away', async () => {
    const { machine } = machineWith();
    const path = machine.gitRepo('billing-api');
    const main = await started(machine, tempDir('loom-no-git-'));
    await main.api.invoke('projects.link', { path });

    renameSync(path, `${path}-away`);
    await main.api.invoke('projects.check');

    expect((await main.api.invoke('projects.list'))[0]!.checkout.noGit).toBeUndefined();
  });

  it.each([
    ['fatal: not a git repository (or any of the parent directories): .git', true],
    ['fatal: not a git repository (or any parent up to mount point /)', true],
    ['fatal: not a git repository: /home/dev/billing/.git/worktrees/gone', false],
    ['fatal: gitfile does not point to a valid repository: /home/dev/gone/.git', false],
  ])('tells a folder without git from one whose link to its repository is broken: %s', (stderr, none) => {
    expect(saysNoRepository({ exitCode: 128, path: 'git', stdout: '', stderr })).toBe(none);
  });
});
