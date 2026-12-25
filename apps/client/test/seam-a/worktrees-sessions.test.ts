import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { git, ready, session, signedIn, startMain, tempDir, tempMachine, waitFor, withProject } from './harness';
import { machineWithClone, pushedByOthers } from './worktrees';

describe('a worktree Session', () => {
  it("branches from a freshly fetched origin/<default>, whatever the checkout's state, under ~/loom/worktrees", async () => {
    const { machine, origin, checkout } = machineWithClone([], 'trunk');
    const newest = pushedByOthers(machine, origin, 'trunk');
    git(checkout, 'switch', '--quiet', '-c', 'experiment');
    machine.commit(checkout, 'experiment.txt', 'local only\n');
    writeFileSync(join(checkout, 'README.md'), 'dirty\n');
    const { main, project } = await withProject(machine, checkout);

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix the login bug!\nIt 500s.' });

    const path = `${machine.home}/loom/worktrees/billing-api/fix-login-bug`;
    expect(created).toMatchObject({ workingCopy: { kind: 'worktree', path }, branch: 'loom/fix-login-bug', status: 'working' });
    expect(git(path, 'rev-parse', 'HEAD')).toBe(newest);
    expect(git(path, 'symbolic-ref', '--short', 'HEAD')).toBe('loom/fix-login-bug');
    expect(git(path, 'status', '--porcelain')).toBe('');
    expect(() => git(path, 'rev-parse', '--abbrev-ref', '@{upstream}')).toThrow();
    expect(git(checkout, 'symbolic-ref', '--short', 'HEAD')).toBe('experiment');
    expect(readFileSync(join(checkout, 'README.md'), 'utf8')).toBe('dirty\n');

    await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'waiting'));
    expect(machine.acpMessages().filter((m) => m.message.method === 'session/new').map((m) => m.message.params?.cwd)).toEqual([path]);
  });

  it('takes the branch name the user edited, placing its folder by the name', async () => {
    const { machine, checkout } = machineWithClone();
    const { main, project } = await withProject(machine, checkout);

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: ' feature/login ', prompt: 'Fix the login bug' });

    expect(created).toMatchObject({ branch: 'feature/login', workingCopy: { path: `${machine.home}/loom/worktrees/billing-api/feature-login` } });
    expect(git(created.workingCopy.path, 'symbolic-ref', '--short', 'HEAD')).toBe('feature/login');
  });

  it('adds -2, -3, … to a name already taken locally, on origin, or by a folder', async () => {
    const { machine, checkout } = machineWithClone();
    git(checkout, 'branch', 'loom/fix-it');
    git(checkout, 'push', '--quiet', 'origin', 'HEAD:loom/fix-it-2');
    git(checkout, 'fetch', '--quiet', 'origin');
    git(checkout, 'branch', '-r', '-d', 'origin/loom/fix-it-2');
    mkdirSync(`${machine.home}/loom/worktrees/billing-api/fix-it-3`, { recursive: true });
    const { main, project } = await withProject(machine, checkout);

    const first = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix it' });
    const second = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix it' });

    expect([first, second].map((s) => [s.branch, s.workingCopy.path])).toEqual([
      ['loom/fix-it-4', `${machine.home}/loom/worktrees/billing-api/fix-it-4`],
      ['loom/fix-it-5', `${machine.home}/loom/worktrees/billing-api/fix-it-5`],
    ]);
  });

  it("rejects a branch name git wouldn't accept, making nothing", async () => {
    const { machine, checkout } = machineWithClone();
    const { main, project } = await withProject(machine, checkout);

    await expect(main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'bad..name', prompt: 'Go' })).rejects.toThrow(
      '"bad..name" can\'t be a branch name',
    );
    expect(await main.api.invoke('sessions.list')).toEqual([]);
    expect(existsSync(`${machine.home}/loom`)).toBe(false);
  });

  it('rejects in a repository with no commit to start from', async () => {
    const machine = tempMachine();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [] } });
    const checkout = machine.gitRepo('billing-api');
    const { main, project } = await withProject(machine, checkout);

    await expect(main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Go' })).rejects.toThrow("There's no branch to start the worktree from");
    expect(await main.api.invoke('sessions.list')).toEqual([]);
  });

  it('gets copies of the files .worktreeinclude lists that git ignores', async () => {
    const { machine, checkout } = machineWithClone();
    writeFileSync(join(checkout, '.gitignore'), '.env*\nconfig/local/\nnode_modules/\n');
    writeFileSync(join(checkout, '.worktreeinclude'), '.env*\nconfig/local/\nnotes.txt\n');
    machine.commit(checkout, '.gitignore', readFileSync(join(checkout, '.gitignore'), 'utf8'));
    machine.commit(checkout, '.worktreeinclude', readFileSync(join(checkout, '.worktreeinclude'), 'utf8'));
    git(checkout, 'push', '--quiet', 'origin', 'HEAD:main');
    writeFileSync(join(checkout, '.env'), 'SECRET=1\n');
    writeFileSync(join(checkout, '.env.local'), 'LOCAL=1\n');
    mkdirSync(join(checkout, 'config', 'local'), { recursive: true });
    writeFileSync(join(checkout, 'config', 'local', 'db.json'), '{}');
    writeFileSync(join(checkout, 'notes.txt'), 'draft\n');
    mkdirSync(join(checkout, 'node_modules', 'left-pad'), { recursive: true });
    writeFileSync(join(checkout, 'node_modules', 'left-pad', 'index.js'), '');
    const { main, project } = await withProject(machine, checkout);

    const { workingCopy } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Go' });

    expect(readFileSync(join(workingCopy.path, '.env'), 'utf8')).toBe('SECRET=1\n');
    expect(readFileSync(join(workingCopy.path, '.env.local'), 'utf8')).toBe('LOCAL=1\n');
    expect(readFileSync(join(workingCopy.path, 'config', 'local', 'db.json'), 'utf8')).toBe('{}');
    expect(existsSync(join(workingCopy.path, 'notes.txt'))).toBe(false);
    expect(existsSync(join(workingCopy.path, 'node_modules'))).toBe(false);
    expect(git(workingCopy.path, 'status', '--porcelain')).toBe('');
  });

  it.skipIf(process.platform === 'win32')('gets all the files .worktreeinclude lists, more than 6 MiB of their paths', async () => {
    const { machine, checkout } = machineWithClone();
    writeFileSync(join(checkout, '.gitignore'), 'node_modules/\n');
    writeFileSync(join(checkout, '.worktreeinclude'), 'node_modules/\n');
    machine.commit(checkout, '.gitignore', 'node_modules/\n');
    machine.commit(checkout, '.worktreeinclude', 'node_modules/\n');
    git(checkout, 'push', '--quiet', 'origin', 'HEAD:main');
    const packages = 100;
    const filesPerPackage = 100;
    const longFolders = ['a', 'b', 'c'].map((letter) => letter.repeat(200));
    const folderOf = (root: string, p: number) => join(root, 'node_modules', `package-${p}`, ...longFolders);
    const fileName = (n: number) => `module-${n}.js`;
    let pathBytes = 0;
    for (let p = 0; p < packages; p++) {
      const folder = folderOf(checkout, p);
      mkdirSync(folder, { recursive: true });
      for (let f = 0; f < filesPerPackage; f++) {
        const file = join(folder, fileName(f));
        writeFileSync(file, `${p}/${f}`);
        pathBytes += relative(checkout, file).length;
      }
    }
    expect(pathBytes).toBeGreaterThan(6 * 1024 * 1024);
    const { main, project } = await withProject(machine, checkout);

    const { workingCopy } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Go' });

    expect(readdirSync(join(workingCopy.path, 'node_modules'))).toHaveLength(packages);
    expect(readdirSync(folderOf(workingCopy.path, 99))).toHaveLength(filesPerPackage);
    expect(readFileSync(join(folderOf(workingCopy.path, 99), fileName(99)), 'utf8')).toBe('99/99');
  }, 120_000);

  it("removes the worktree and its new branch when .worktreeinclude's files can't be copied, never overwriting a checked-out file", async () => {
    const { machine, origin, checkout } = machineWithClone();
    writeFileSync(join(checkout, '.gitignore'), '.env\n');
    writeFileSync(join(checkout, '.worktreeinclude'), '.env\n');
    machine.commit(checkout, '.gitignore', '.env\n');
    machine.commit(checkout, '.worktreeinclude', '.env\n');
    git(checkout, 'push', '--quiet', 'origin', 'HEAD:main');
    const other = machine.gitClone(origin, 'other');
    writeFileSync(join(other, '.env'), 'COMMITTED=1\n');
    git(other, 'add', '--force', '.env');
    git(other, 'commit', '--quiet', '-m', 'Commit .env');
    git(other, 'push', '--quiet', 'origin', 'HEAD:main');
    writeFileSync(join(checkout, '.env'), 'SECRET=1\n');
    const { main, project } = await withProject(machine, checkout);

    await expect(main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Go' })).rejects.toThrow("Couldn't copy the files .worktreeinclude asks for");

    expect(existsSync(`${machine.home}/loom/worktrees/billing-api/go`)).toBe(false);
    expect(git(checkout, 'branch', '--list', 'loom/go')).toBe('');
    expect(await main.api.invoke('sessions.list')).toEqual([]);
  });

  it('goes under the worktree root setting, which is kept', async () => {
    const { machine, checkout } = machineWithClone();
    const userDataDir = tempDir('loom-worktrees-');
    const { main } = await withProject(machine, checkout, userDataDir);
    expect(await waitFor(main.api, 'settings', () => true)).toMatchObject({ worktreeRoot: '~/loom/worktrees' });
    const root = machine.folder('elsewhere');

    expect(await main.api.invoke('settings.set', { worktreeRoot: `${root}/` })).toMatchObject({ worktreeRoot: `${root}/` });
    await expect(main.api.invoke('settings.set', { worktreeRoot: 'relative/path' })).rejects.toThrow('must be an absolute path or start with ~');
    await main.close();

    const again = await startMain({ machine, userDataDir });
    await waitFor(again.api, 'environments', ready);
    expect(await waitFor(again.api, 'settings', () => true)).toMatchObject({ worktreeRoot: `${root}/` });
    const [project] = await again.api.invoke('projects.list');
    const created = await again.api.invoke('sessions.create', { projectId: project!.id, workingCopy: 'worktree', prompt: 'Go' });
    expect(created.workingCopy.path).toBe(`${root}/billing-api/go`);
  });

});

describe('the worktree root setting', () => {
  it('takes a folder that could be made, without making it, and refuses one that could not be', async () => {
    const { machine, checkout } = machineWithClone();
    const { main } = await withProject(machine, checkout);
    const root = `${machine.folder('roots')}/new/worktrees`;
    const taken = join(machine.folder('roots-taken'), 'a-file');
    writeFileSync(taken, 'not a folder\n');

    expect(await main.api.invoke('settings.set', { worktreeRoot: root })).toMatchObject({ worktreeRoot: root });
    expect(existsSync(`${machine.folder('roots')}/new`)).toBe(false);

    await expect(main.api.invoke('settings.set', { worktreeRoot: `${taken}/worktrees` })).rejects.toThrow(`"${taken}/worktrees" can't be the worktree root: there can't be a folder there in Native`);
    expect((await waitFor(main.api, 'settings', () => true)).worktreeRoot).toBe(root);
  });
});

describe("a Session's branch", () => {
  it("follows the working copy's branch after each turn, and when main starts again", async () => {
    const machine = tempMachine();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [{ chunks: ['ok'], hold: 'first' }, { chunks: ['ok'] }] } });
    const checkout = machine.gitRepo('billing-api');
    git(checkout, 'commit', '--quiet', '--allow-empty', '-m', 'init');
    git(checkout, 'switch', '--quiet', '-c', 'start');
    const userDataDir = tempDir('loom-branches-');
    const { main, project } = await withProject(machine, checkout, userDataDir);

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Go' });
    await waitFor(main.api, 'sessions', session(created.id, (s) => s.branch === 'start'));

    git(checkout, 'switch', '--quiet', '-c', 'agent-made');
    machine.release('first');
    await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'waiting' && s.branch === 'agent-made'));
    await main.close();

    git(checkout, 'switch', '--quiet', '--detach');
    git(checkout, 'switch', '--quiet', '-c', 'by-hand');
    const again = await startMain({ machine, userDataDir });
    expect((await again.api.invoke('sessions.list'))[0]?.branch).toBe('agent-made');
    await waitFor(again.api, 'sessions', session(created.id, (s) => s.branch === 'by-hand'));
  });

  it('is read again when its conversation is opened, after a switch by hand', async () => {
    const machine = tempMachine();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [{ chunks: ['ok'] }] } });
    const checkout = machine.gitRepo('billing-api');
    git(checkout, 'commit', '--quiet', '--allow-empty', '-m', 'init');
    git(checkout, 'switch', '--quiet', '-c', 'start');
    const { main, project } = await withProject(machine, checkout);
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Go' });
    await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'waiting'));

    git(checkout, 'switch', '--quiet', '-c', 'by-hand');
    main.api.subscribe('transcript', () => {}, { sessionId: created.id })();

    await waitFor(main.api, 'sessions', session(created.id, (s) => s.branch === 'by-hand'));
  });
});
