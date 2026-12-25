import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { git, session, waitFor, withProject } from './harness';
import { machineWithClone, pushedByOthers } from './worktrees';

describe('the branches a worktree Session can start from', () => {
  it("fetches origin, then lists all origin's branches and the local ones as bases, the branches git can still check out, and the other worktrees", async () => {
    const { machine, origin, checkout } = machineWithClone([], 'trunk');
    pushedByOthers(machine, origin, 'release/1.2');
    pushedByOthers(machine, origin, 'shared');
    git(checkout, 'branch', 'mine');
    git(checkout, 'push', '--quiet', 'origin', 'mine');
    git(checkout, 'branch', 'busy');
    git(checkout, 'push', '--quiet', 'origin', 'busy');
    const busyWorktree = machine.folder('busy-wt');
    git(checkout, 'worktree', 'add', '--quiet', busyWorktree, 'busy');
    const elsewhere = machine.folder('elsewhere-wt');
    git(checkout, 'worktree', 'add', '--quiet', '-b', 'elsewhere', elsewhere);
    const detached = machine.folder('detached-wt');
    git(checkout, 'worktree', 'add', '--quiet', '--detach', detached);
    git(checkout, 'worktree', 'add', '--quiet', '--lock', '-b', 'locked', machine.folder('locked-wt'));
    const { main, project } = await withProject(machine, checkout);

    expect(await main.api.invoke('projects.branches', { id: project.id })).toEqual({
      defaultBase: { name: 'trunk', remote: true },
      bases: [
        ...['busy', 'mine', 'release/1.2', 'shared', 'trunk'].map((name) => ({ name, remote: true })),
        ...['busy', 'elsewhere', 'locked', 'mine', 'trunk'].map((name) => ({ name, remote: false })),
      ],
      existing: [
        { name: 'mine', remote: false },
        { name: 'release/1.2', remote: true },
        { name: 'shared', remote: true },
      ],
      worktrees: [{ path: busyWorktree, branch: 'busy' }, { path: detached }, { path: elsewhere, branch: 'elsewhere' }],
      checkoutBranch: 'trunk',
    });
  });

  it("lists the worktrees of Sessions that aren't archived, to share", async () => {
    const { machine, checkout } = machineWithClone();
    const { main, project } = await withProject(machine, checkout);
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix it' });
    await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'waiting'));

    expect((await main.api.invoke('projects.branches', { id: project.id })).worktrees).toEqual([{ path: created.workingCopy.path, branch: 'loom/fix-it' }]);
  });

  it('leaves out the main checkout for a Project linked from one of its worktrees', async () => {
    const { machine, checkout } = machineWithClone();
    const linked = machine.folder('linked-wt');
    git(checkout, 'worktree', 'add', '--quiet', '-b', 'linked', linked);
    const other = machine.folder('other-wt');
    git(checkout, 'worktree', 'add', '--quiet', '-b', 'other', other);
    const { main, project } = await withProject(machine, linked);

    expect((await main.api.invoke('projects.branches', { id: project.id })).worktrees).toEqual([{ path: other, branch: 'other' }]);
  });

  it("names the branch the Project's checkout is on, and none on a detached HEAD", async () => {
    const { machine, checkout } = machineWithClone();
    const linked = machine.folder('linked-wt');
    git(checkout, 'worktree', 'add', '--quiet', '-b', 'linked', linked);
    const { main, project } = await withProject(machine, linked);
    expect((await main.api.invoke('projects.branches', { id: project.id })).checkoutBranch).toBe('linked');

    git(linked, 'switch', '--quiet', '--detach');
    expect((await main.api.invoke('projects.branches', { id: project.id })).checkoutBranch).toBeUndefined();
  });
});

describe("a Project's own default branch", () => {
  it("is the default base of a new worktree Session over origin's, which it branches from fresh and diffs against", async () => {
    const { machine, origin, checkout } = machineWithClone();
    const other = machine.gitClone(origin, 'other');
    machine.commit(other, 'CHANGELOG.md', 'Started\n');
    git(other, 'push', '--quiet', 'origin', 'HEAD:develop');
    git(checkout, 'fetch', '--quiet', 'origin');
    const newest = machine.commit(other, 'CHANGELOG.md', 'Newer\n');
    git(other, 'push', '--quiet', 'origin', 'HEAD:develop');
    const { main, project } = await withProject(machine, checkout);
    await main.api.invoke('projects.edit', { id: project.id, defaultBranch: 'develop' });

    expect((await main.api.invoke('projects.branches', { id: project.id })).defaultBase).toEqual({ name: 'develop', remote: true });
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix it' });

    expect(git(created.workingCopy.path, 'rev-parse', 'HEAD')).toBe(newest);
    await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'waiting'));
    expect(await main.api.invoke('sessions.diff', { id: created.id })).toMatchObject({ available: true, base: 'origin/develop', baseSource: 'recorded' });
  });

  it("is a local branch when origin hasn't one, and gives way to git's once the checkout has neither", async () => {
    const { machine, checkout } = machineWithClone();
    git(checkout, 'branch', 'staging');
    const { main, project } = await withProject(machine, checkout);

    await main.api.invoke('projects.edit', { id: project.id, defaultBranch: 'staging' });
    expect((await main.api.invoke('projects.branches', { id: project.id })).defaultBase).toEqual({ name: 'staging', remote: false });

    git(checkout, 'branch', '--quiet', '-D', 'staging');
    expect((await main.api.invoke('projects.branches', { id: project.id })).defaultBase).toEqual({ name: 'main', remote: true });
  });
});

describe('a worktree Session on an existing branch', () => {
  it("checks out an origin branch as-is, on a new same-named local branch tracking it, with .worktreeinclude's files", async () => {
    const { machine, origin, checkout } = machineWithClone();
    const tip = pushedByOthers(machine, origin, 'feature/login');
    writeFileSync(join(checkout, '.worktreeinclude'), '.env\n');
    writeFileSync(join(checkout, '.gitignore'), '.env\n.worktreeinclude\n.gitignore\n');
    writeFileSync(join(checkout, '.env'), 'SECRET=1\n');
    const { main, project } = await withProject(machine, checkout);

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', existing: { branch: { name: 'feature/login', remote: true } }, prompt: 'Carry on' });

    const path = `${machine.home}/loom/worktrees/billing-api/feature-login`;
    expect(created).toMatchObject({ workingCopy: { kind: 'worktree', path }, branch: 'feature/login', status: 'working' });
    expect(git(path, 'symbolic-ref', '--short', 'HEAD')).toBe('feature/login');
    expect(git(path, 'rev-parse', 'HEAD')).toBe(tip);
    expect(git(path, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/feature/login');
    expect(readFileSync(join(path, '.env'), 'utf8')).toBe('SECRET=1\n');
    await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'waiting'));
  });

  it('reuses the local namesake of an origin branch as it is, ahead of origin', async () => {
    const { machine, origin, checkout } = machineWithClone();
    pushedByOthers(machine, origin, 'feature/login');
    git(checkout, 'fetch', '--quiet', 'origin');
    git(checkout, 'branch', '--quiet', '--track', 'feature/login', 'origin/feature/login');
    git(checkout, 'switch', '--quiet', 'feature/login');
    const local = machine.commit(checkout, 'local.txt', 'mine\n');
    git(checkout, 'switch', '--quiet', 'main');
    const { main, project } = await withProject(machine, checkout);

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', existing: { branch: { name: 'feature/login', remote: true } }, prompt: 'Carry on' });

    expect(created.branch).toBe('feature/login');
    expect(git(created.workingCopy.path, 'rev-parse', 'HEAD')).toBe(local);
  });

  it('checks out a local branch as it is, in a free folder, and archiving keeps it', async () => {
    const { machine, checkout } = machineWithClone();
    git(checkout, 'switch', '--quiet', '-c', 'loom/spike');
    const tip = machine.commit(checkout, 'spike.txt', 'spike\n');
    git(checkout, 'switch', '--quiet', 'main');
    mkdirSync(`${machine.home}/loom/worktrees/billing-api/spike`, { recursive: true });
    const { main, project } = await withProject(machine, checkout);

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', existing: { branch: { name: 'loom/spike', remote: false } }, prompt: 'Carry on' });

    expect(created).toMatchObject({ branch: 'loom/spike', workingCopy: { kind: 'worktree', path: `${machine.home}/loom/worktrees/billing-api/spike-2` } });
    expect(git(created.workingCopy.path, 'rev-parse', 'HEAD')).toBe(tip);
    await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'waiting'));

    expect(await main.api.invoke('sessions.archive', { id: created.id, discard: true })).toEqual({ archived: true });
    expect(existsSync(created.workingCopy.path)).toBe(false);
    expect(git(checkout, 'rev-parse', 'refs/heads/loom/spike')).toBe(tip);
  });

  it('links an issue without renaming the branch', async () => {
    const { machine, origin, checkout } = machineWithClone();
    pushedByOthers(machine, origin, 'feature/login');
    const { main, project } = await withProject(machine, checkout);
    const issue = { number: 31, title: 'Login 500s', url: 'https://github.com/acme/billing-api/issues/31', body: '' };

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', existing: { branch: { name: 'feature/login', remote: true } }, issue, prompt: '' });

    expect(created).toMatchObject({ branch: 'feature/login', issue: { number: 31, url: issue.url } });
  });

  it('rejects a branch that is missing, or checked out elsewhere, making nothing', async () => {
    const { machine, checkout } = machineWithClone();
    const { main, project } = await withProject(machine, checkout);
    const create = (branch: { name: string; remote: boolean }) => main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', existing: { branch }, prompt: 'Go' });

    await expect(create({ name: 'nope', remote: true })).rejects.toThrow('origin has no branch "nope"');
    await expect(create({ name: 'nope', remote: false })).rejects.toThrow('There\'s no local branch "nope"');
    await expect(create({ name: 'main', remote: false })).rejects.toThrow(`"main" is checked out in ${checkout}; work there instead`);
    await expect(create({ name: 'main', remote: true })).rejects.toThrow(`"main" is checked out in ${checkout}; work there instead`);
    await expect(main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', existing: { branch: { name: 'main', remote: true } }, branch: 'x', prompt: 'Go' })).rejects.toThrow(
      "doesn't name or base a new one",
    );
    expect(await main.api.invoke('sessions.list')).toEqual([]);
    expect(existsSync(`${machine.home}/loom/worktrees/billing-api`) ? readdirSync(`${machine.home}/loom/worktrees/billing-api`) : []).toEqual([]);
  });
});

describe('a worktree Session branching from another base', () => {
  it('branches from the freshly fetched origin branch chosen, and diffs against it', async () => {
    const { machine, origin, checkout } = machineWithClone();
    const tip = pushedByOthers(machine, origin, 'release/1.2');
    pushedByOthers(machine, origin, 'main');
    const { main, project } = await withProject(machine, checkout);

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', base: { name: 'release/1.2', remote: true }, prompt: 'Backport the fix' });

    expect(created.branch).toBe('loom/backport-fix');
    expect(git(created.workingCopy.path, 'rev-parse', 'HEAD')).toBe(tip);
    expect(() => git(created.workingCopy.path, 'rev-parse', '--abbrev-ref', '@{upstream}')).toThrow();
    await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'waiting'));
    expect(await main.api.invoke('sessions.diff', { id: created.id })).toMatchObject({ available: true, base: 'origin/release/1.2', files: [] });
  });

  it('rejects a base origin does not have, making nothing', async () => {
    const { machine, checkout } = machineWithClone();
    const { main, project } = await withProject(machine, checkout);

    await expect(main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', base: { name: 'nope', remote: true }, prompt: 'Go' })).rejects.toThrow('origin has no branch "nope"');
    expect(await main.api.invoke('sessions.list')).toEqual([]);
  });
});
