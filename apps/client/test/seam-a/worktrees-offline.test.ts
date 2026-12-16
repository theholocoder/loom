import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { git, tempMachine, waitFor, type Machine } from './harness';
import { splitDetails } from '../../src/shared/errors';
import { signedIn, machineWithClone, withProject, session, pushedByOthers } from './worktrees';

function offlineClone(): { machine: Machine; checkout: string } {
  const { machine, origin, checkout } = machineWithClone();
  pushedByOthers(machine, origin, 'release/1.2');
  git(checkout, 'fetch', '--quiet', 'origin');
  git(checkout, 'remote', 'set-url', 'origin', join(machine.folder('gone'), 'billing-api.git'));
  return { machine, checkout };
}

describe('a worktree Session without a reachable origin', () => {
  it('starts in a Project with no origin from its local default branch, and lists its local branches', async () => {
    const machine = tempMachine();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [] } });
    const checkout = machine.gitRepo('notes');
    git(checkout, 'switch', '--quiet', '-c', 'main');
    const tip = machine.commit(checkout, 'README.md', '# notes\n');
    git(checkout, 'branch', 'drafts');
    const { main, project } = await withProject(machine, checkout);

    expect(await main.api.invoke('projects.branches', { id: project.id })).toEqual({
      defaultBase: { name: 'main', remote: false },
      bases: [
        { name: 'drafts', remote: false },
        { name: 'main', remote: false },
      ],
      existing: [{ name: 'drafts', remote: false }],
      worktrees: [],
      checkoutBranch: 'main',
    });
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Tidy up' });

    expect(git(created.workingCopy.path, 'rev-parse', 'HEAD')).toBe(tip);
    await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'waiting'));
    expect(await main.api.invoke('sessions.diff', { id: created.id })).toMatchObject({ available: true, base: 'main', baseSource: 'recorded' });
  });

  it('branches from a local branch picked as its base, and diffs against it', async () => {
    const machine = tempMachine();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [] } });
    const checkout = machine.gitRepo('notes');
    git(checkout, 'switch', '--quiet', '-c', 'main');
    machine.commit(checkout, 'README.md', '# notes\n');
    git(checkout, 'switch', '--quiet', '-c', 'drafts');
    const tip = machine.commit(checkout, 'draft.md', 'wip\n');
    git(checkout, 'switch', '--quiet', 'main');
    const { main, project } = await withProject(machine, checkout);

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', base: { name: 'drafts', remote: false }, prompt: 'Finish the draft' });

    expect(git(created.workingCopy.path, 'rev-parse', 'HEAD')).toBe(tip);
    await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'waiting'));
    expect(await main.api.invoke('sessions.diff', { id: created.id })).toMatchObject({ available: true, base: 'drafts', files: [] });
  });

  it("lists what the checkout already has when origin can't be fetched, saying why", async () => {
    const { machine, checkout } = offlineClone();
    const { main, project } = await withProject(machine, checkout);

    const branches = await main.api.invoke('projects.branches', { id: project.id });

    expect(branches).toMatchObject({
      defaultBase: { name: 'main', remote: true },
      bases: [
        { name: 'main', remote: true },
        { name: 'release/1.2', remote: true },
        { name: 'main', remote: false },
      ],
      existing: [{ name: 'release/1.2', remote: true }],
    });
    expect(splitDetails(branches.fetchError!)).toEqual({
      message: "Couldn't fetch origin: the repository wasn't found, or you don't have access to it",
      details: expect.stringContaining('does not appear to be a git repository'),
    });
  });

  it("starts from origin's branches as last fetched, new or existing, when origin can't be fetched", async () => {
    const { machine, checkout } = offlineClone();
    const known = git(checkout, 'rev-parse', 'origin/release/1.2');
    const { main, project } = await withProject(machine, checkout);

    const fresh = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix it' });
    const backport = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', base: { name: 'release/1.2', remote: true }, prompt: 'Backport it' });
    const existing = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', existing: { branch: { name: 'release/1.2', remote: true } }, prompt: 'Carry on' });

    expect(git(fresh.workingCopy.path, 'rev-parse', 'HEAD')).toBe(git(checkout, 'rev-parse', 'origin/main'));
    expect(git(backport.workingCopy.path, 'rev-parse', 'HEAD')).toBe(known);
    expect(existing.branch).toBe('release/1.2');
    expect(git(existing.workingCopy.path, 'rev-parse', 'HEAD')).toBe(known);
  });

  it("rejects an origin branch the checkout hasn't fetched, saying origin couldn't be fetched", async () => {
    const { machine, checkout } = offlineClone();
    const { main, project } = await withProject(machine, checkout);

    await expect(main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', base: { name: 'nope', remote: true }, prompt: 'Go' })).rejects.toThrow(
      /^origin has no branch "nope" here, and couldn't be fetched: /,
    );
    expect(await main.api.invoke('sessions.list')).toEqual([]);
  });
});
