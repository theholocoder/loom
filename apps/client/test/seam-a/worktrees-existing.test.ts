import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { git, session, signedIn, waitFor } from './harness';
import { machineWithClone, withProject } from './worktrees';

describe('a worktree Session in an existing worktree', () => {
  it('works in the worktree as it is, on its branch, and archiving removes it like any worktree', async () => {
    const { machine, checkout } = machineWithClone();
    const path = machine.folder('by-hand');
    git(checkout, 'worktree', 'add', '--quiet', '-b', 'feat/49-cards', path);
    const tip = machine.commit(path, 'cards.txt', 'wip\n');
    writeFileSync(join(path, 'scratch.txt'), 'mine\n');
    const { main, project } = await withProject(machine, checkout);

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', existing: { worktree: path }, prompt: 'Carry on' });

    expect(created).toMatchObject({ workingCopy: { kind: 'worktree', path }, branch: 'feat/49-cards' });
    expect(git(path, 'rev-parse', 'HEAD')).toBe(tip);
    expect(readFileSync(join(path, 'scratch.txt'), 'utf8')).toBe('mine\n');
    await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'waiting'));
    expect(machine.acpMessages().filter((m) => m.message.method === 'session/new').map((m) => m.message.params?.cwd)).toEqual([path]);

    expect(await main.api.invoke('sessions.archive', { id: created.id })).toMatchObject({ archived: false, unsavedWork: { uncommitted: true } });
    expect(await main.api.invoke('sessions.archive', { id: created.id, discard: true })).toEqual({ archived: true });
    expect(existsSync(path)).toBe(false);
    expect(git(checkout, 'rev-parse', 'refs/heads/feat/49-cards')).toBe(tip);
  });

  it('starts on the branch of a worktree deleted outside git, which git still counted as checked out there', async () => {
    const { machine, checkout } = machineWithClone();
    const path = machine.folder('by-hand');
    git(checkout, 'worktree', 'add', '--quiet', '-b', 'feat/49-cards', path);
    rmSync(path, { recursive: true, force: true });
    expect(git(checkout, 'worktree', 'list', '--porcelain')).toContain(path);
    const { main, project } = await withProject(machine, checkout);

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', existing: { branch: { name: 'feat/49-cards', remote: false } }, prompt: 'Start over' });

    expect(created).toMatchObject({ workingCopy: { kind: 'worktree' }, branch: 'feat/49-cards' });
    expect(existsSync(created.workingCopy.path)).toBe(true);
  });

  it("brings a local branch up to origin's when it is only behind, and leaves one with commits of its own", async () => {
    const { machine, checkout } = machineWithClone();
    const elsewhere = machine.folder('elsewhere');
    git(checkout, 'worktree', 'add', '--quiet', '--detach', elsewhere);
    git(checkout, 'branch', '--no-track', 'behind');
    git(checkout, 'branch', '--no-track', 'diverged');
    const theirs = machine.commit(elsewhere, 'theirs.txt', 'theirs\n');
    git(elsewhere, 'push', '--quiet', 'origin', 'HEAD:refs/heads/behind', 'HEAD:refs/heads/diverged');
    git(elsewhere, 'switch', '--quiet', 'diverged');
    const ours = machine.commit(elsewhere, 'ours.txt', 'ours\n');
    git(elsewhere, 'switch', '--quiet', '--detach');
    const { main, project } = await withProject(machine, checkout);
    const startOn = async (name: string) => {
      const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', existing: { branch: { name, remote: true } }, prompt: 'Review it' });
      return git(created.workingCopy.path, 'rev-parse', 'HEAD');
    };

    expect(await startOn('behind')).toBe(theirs);
    expect(await startOn('diverged')).toBe(ours);
  });

  it("doesn't move a branch the user is rebasing", async () => {
    const { machine, checkout } = machineWithClone();
    const elsewhere = machine.folder('elsewhere');
    git(checkout, 'worktree', 'add', '--quiet', '--detach', elsewhere);
    git(checkout, 'branch', '--no-track', 'behind');
    machine.commit(elsewhere, 'theirs.txt', 'theirs\n');
    git(elsewhere, 'push', '--quiet', 'origin', 'HEAD:refs/heads/behind');
    git(elsewhere, 'switch', '--quiet', 'behind');
    const before = git(checkout, 'rev-parse', 'refs/heads/behind');
    git(elsewhere, '-c', 'sequence.editor=echo break >', 'rebase', '--quiet', '-i', '--force-rebase', '--root');
    expect(git(checkout, 'worktree', 'list')).toContain('detached');
    const { main, project } = await withProject(machine, checkout);

    await expect(main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', existing: { branch: { name: 'behind', remote: true } }, prompt: 'Review it' })).rejects.toThrow("Couldn't create the worktree");
    expect(git(checkout, 'rev-parse', 'refs/heads/behind')).toBe(before);
  });

  it("rejects a folder that isn't one of the checkout's other worktrees, making nothing", async () => {
    const { machine, checkout } = machineWithClone();
    const { main, project } = await withProject(machine, checkout);
    const create = (worktree: string) => main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', existing: { worktree }, prompt: 'Go' });

    await expect(create(machine.folder('not-a-worktree'))).rejects.toThrow("isn't a worktree of \"billing-api\"");
    await expect(create(checkout)).rejects.toThrow("isn't a worktree of \"billing-api\"");
    const locked = machine.folder('locked-wt');
    git(checkout, 'worktree', 'add', '--quiet', '--lock', '-b', 'locked', locked);
    await expect(create(locked)).rejects.toThrow(`${locked} is locked; unlock it with \`git worktree unlock\` to work in it`);
    await expect(main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', existing: { worktree: checkout }, base: { name: 'main', remote: true }, prompt: 'Go' })).rejects.toThrow(
      "doesn't name or base a new one",
    );
    expect(await main.api.invoke('sessions.list')).toEqual([]);
  });
});

describe('a worktree Session in a worktree another Session works in', () => {
  async function sharing() {
    const { machine, checkout } = machineWithClone();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [{ chunks: ['ok'] }, { chunks: ['ok'] }, { chunks: ['ok'] }] } });
    const { main, project } = await withProject(machine, checkout);
    const first = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix it' });
    await waitFor(main.api, 'sessions', session(first.id, (s) => s.status === 'waiting'));
    const path = first.workingCopy.path;
    expect((await main.api.invoke('projects.branches', { id: project.id })).worktrees.map((w) => w.path)).toContain(path);
    const second = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', existing: { worktree: path }, prompt: 'Also this' });
    await waitFor(main.api, 'sessions', session(second.id, (s) => s.status === 'waiting'));
    return { machine, checkout, main, first, second, path };
  }

  it('works in it alongside, on its branch', async () => {
    const { first, second, path } = await sharing();
    expect(second).toMatchObject({ workingCopy: { kind: 'worktree', path }, branch: first.branch });
  });

  it('keeps the worktree, unsaved work and all, while another Session works in it; the last one archived removes it', async () => {
    const { main, first, second, path } = await sharing();
    writeFileSync(join(path, 'notes.txt'), 'half done\n');

    expect(await main.api.invoke('sessions.archive', { id: first.id })).toEqual({ archived: true });
    expect(readFileSync(join(path, 'notes.txt'), 'utf8')).toBe('half done\n');

    expect(await main.api.invoke('sessions.archive', { id: second.id })).toMatchObject({ archived: false, unsavedWork: { uncommitted: true } });
    expect(await main.api.invoke('sessions.archive', { id: second.id, discard: true })).toEqual({ archived: true });
    expect(existsSync(path)).toBe(false);
  });

  it('keeps the worktree when one of them is deleted', async () => {
    const { main, first, second, path } = await sharing();

    expect(await main.api.invoke('sessions.delete', { id: second.id })).toEqual({ deleted: true });
    expect(existsSync(path)).toBe(true);
    expect(await main.api.invoke('sessions.list')).toMatchObject([{ id: first.id, status: 'waiting' }]);
  });

  it("won't reopen an archived one once the other has switched the worktree to another branch, naming it", async () => {
    const { main, first, second, path } = await sharing();
    expect(await main.api.invoke('sessions.archive', { id: first.id })).toEqual({ archived: true });
    git(path, 'switch', '--quiet', '-c', 'elsewhere');

    await expect(main.api.invoke('sessions.send', { id: first.id, prompt: 'Back to it' })).rejects.toThrow(
      `The Session "${second.title}" works in ${path}, now on "elsewhere"; switch it back to "${first.branch}", or archive that Session, to reopen this one.`,
    );
    expect(existsSync(path)).toBe(true);
  });

  it('reopens an archived one in the worktree the other still works in', async () => {
    const { main, first, second, path } = await sharing();
    expect(await main.api.invoke('sessions.archive', { id: first.id })).toEqual({ archived: true });

    await main.api.invoke('sessions.send', { id: first.id, prompt: 'Back to it' });

    await waitFor(main.api, 'sessions', session(first.id, (s) => s.status === 'waiting'));
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === second.id)).toMatchObject({ status: 'waiting', workingCopy: { path } });
    expect(existsSync(path)).toBe(true);
  });
});
