import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { comparable } from '../../src/main/usage/outside-places';
import { git, startMain, tempDir, waitFor, type Machine } from './harness';
import { ready, DAY_MS, SONNET, recordsMachine, startNow, settled, caughtUpWithRealTime } from './usage';

function worktreesOf(machine: Machine, checkout: string) {
  const worktrees = machine.folder('.t3/worktrees');
  git(checkout, 'worktree', 'add', '--quiet', '-b', 'loom-fix', `${worktrees}/loom/t3-1`);
  mkdirSync(`${worktrees}/loom/t3-1/src`);
  const cask = machine.gitRepo('cask');
  machine.commit(cask, 'README.md', '# cask\n');
  git(cask, 'worktree', 'add', '--quiet', '-b', 'cask-a', `${worktrees}/cask/t3-a`);
  git(cask, 'worktree', 'add', '--quiet', '-b', 'cask-b', `${worktrees}/cask/t3-b`);
  return { worktrees, cask };
}

function useInWorktrees(machine: Machine, worktrees: string, at?: number) {
  const when = at === undefined ? {} : { at };
  machine.useOpencodeOutsideLoom('ses_loom', { inputTokens: 100, outputTokens: 0 }, SONNET, { ...when, directory: `${worktrees}/loom/t3-1/src` });
  machine.useOpencodeOutsideLoom('ses_cask_a', { inputTokens: 30, outputTokens: 0 }, SONNET, { ...when, directory: `${worktrees}/cask/t3-a` });
  machine.useOpencodeOutsideLoom('ses_cask_b', { inputTokens: 20, outputTokens: 0 }, SONNET, { ...when, directory: `${worktrees}/cask/t3-b` });
}

const folderKey = (path: string) => `folder:native:${comparable(path)}`;

const placesOf = (dashboard: { perPlace: Array<{ key: string; label: string; folder?: string; tokens: number }> }) => dashboard.perPlace.map(({ key, label, folder, tokens }) => [key, label, folder, tokens]);

const REPOSITORIES_MIGRATION = 24;

describe("usage from OpenCode's own records", () => {
  it('puts use outside Loom under the Project it ran in, else under its folder, the smallest folders together', async () => {
    const { machine, checkout } = recordsMachine([]);
    const { main, project } = await startNow(machine, checkout);
    const at = main.clock.now();
    machine.useOpencodeOutsideLoom('ses_in_checkout', { inputTokens: 500, outputTokens: 50 }, SONNET, { at, directory: `${project.checkout.path}/src` });
    const folders = [
      ['/home/me/notes', 220],
      ['/w/a', 100],
      ['/w/b', 90],
      ['/w/c', 80],
      ['/w/d', 70],
      ['/w/e', 5],
      ['/w/f', 4],
    ] as const;
    for (const [directory, tokens] of folders) machine.useOpencodeOutsideLoom(`ses_${directory.replaceAll('/', '_')}`, { inputTokens: tokens, outputTokens: 0 }, SONNET, { at, directory });

    const dashboard = await settled(main);

    expect(dashboard.tokens).toBe(550 + 220 + 100 + 90 + 80 + 70 + 5 + 4);
    expect(dashboard.perPlace.map(({ key, label, tokens }) => [key, label, tokens])).toEqual([
      [`project:${project.id}`, 'loom', 550],
      ['folder:native:/home/me/notes', 'notes', 220],
      ['folder:native:/w/a', 'a', 100],
      ['folder:native:/w/b', 'b', 90],
      ['folder:native:/w/c', 'c', 80],
      ['folder:native:/w/d', 'd', 70],
      ['other', 'Other folders', 9],
    ]);
    expect(dashboard.perPlace[0]).toEqual({ key: `project:${project.id}`, projectId: project.id, label: 'loom', color: project.color, tokens: 550 });
    expect(dashboard.perPlace[1]).toMatchObject({ folder: '/home/me/notes' });
    const colors = dashboard.perPlace.map((p) => p.color).filter(Boolean);
    expect(new Set(colors).size).toBe(colors.length);
    expect(dashboard.perPlace.at(-1)!.color).toBeUndefined();
    expect(dashboard.perDay.at(-1)!.byPlace).toMatchObject({ [`project:${project.id}`]: 550, 'folder:native:/home/me/notes': 220, other: 9 });
  });

  it("puts use outside Loom in a worktree under its repository's Project, else together under its repository", async () => {
    const { machine, checkout } = recordsMachine([]);
    const { main, project } = await startNow(machine, checkout);
    const { worktrees, cask } = worktreesOf(machine, checkout);
    const bare = `${machine.folder('')}/notes.git`;
    const hidden = `${machine.folder('hub')}/.bare`;
    const dotGit = `${machine.folder('plain')}/.git`;
    for (const [repository, worktree] of [[bare, `${worktrees}/notes/t3-n`], [hidden, `${worktrees}/hub/t3-h`], [dotGit, `${worktrees}/plain/t3-p`]] as const) {
      git(cask, 'clone', '--quiet', '--bare', cask, repository);
      git(repository, 'worktree', 'add', '--quiet', '-b', 'draft', worktree);
    }
    useInWorktrees(machine, worktrees);
    machine.useOpencodeOutsideLoom('ses_notes', { inputTokens: 4, outputTokens: 0 }, SONNET, { directory: `${worktrees}/notes/t3-n` });
    machine.useOpencodeOutsideLoom('ses_hub', { inputTokens: 2, outputTokens: 0 }, SONNET, { directory: `${worktrees}/hub/t3-h` });
    machine.useOpencodeOutsideLoom('ses_plain', { inputTokens: 1, outputTokens: 0 }, SONNET, { directory: `${worktrees}/plain/t3-p` });
    await caughtUpWithRealTime(main);

    expect(placesOf(await settled(main))).toEqual([
      [`project:${project.id}`, 'loom', undefined, 100],
      [folderKey(cask), 'cask', cask, 50],
      [folderKey(bare), 'notes', bare, 4],
      [folderKey(hidden), 'hub', hidden, 2],
      [folderKey(dirname(dotGit)), 'plain', dirname(dotGit), 1],
    ]);
  });

  it('puts use outside Loom in a worktree git can no longer place under the repository of the worktrees beside it, else the Project or folder its path names', async () => {
    const { machine, checkout } = recordsMachine([]);
    const { main, project } = await startNow(machine, checkout);
    const { worktrees, cask } = worktreesOf(machine, checkout);
    useInWorktrees(machine, worktrees);
    machine.useOpencodeOutsideLoom('ses_gone_cask', { inputTokens: 11, outputTokens: 0 }, SONNET, { directory: `${worktrees}/cask/t3-gone` });
    machine.useOpencodeOutsideLoom('ses_gone_loom', { inputTokens: 9, outputTokens: 0 }, SONNET, { directory: `${worktrees}/loom/t3-gone` });
    machine.useOpencodeOutsideLoom('ses_gone_axio', { inputTokens: 7, outputTokens: 0 }, SONNET, { directory: `${worktrees}/axio/t3-gone/src` });
    machine.useOpencodeOutsideLoom('ses_gone_claude', { inputTokens: 5, outputTokens: 0 }, SONNET, { directory: '/w/specs/.claude/worktrees/fix-x' });
    machine.useOpencodeOutsideLoom('ses_lookalike', { inputTokens: 3, outputTokens: 0 }, SONNET, { directory: '/w/worktrees/loom/draft' });
    await caughtUpWithRealTime(main);

    expect(placesOf(await settled(main))).toEqual([
      [`project:${project.id}`, 'loom', undefined, 109],
      [folderKey(cask), 'cask', cask, 61],
      [folderKey(`${worktrees}/axio`), 'axio', `${worktrees}/axio`, 7],
      ['folder:native:/w/specs', 'specs', '/w/specs', 5],
      ['folder:native:/w/worktrees/loom/draft', 'draft', '/w/worktrees/loom/draft', 3],
    ]);
  });

  it("puts use outside Loom in another clone of a Project's repository under that Project, by their origin, as origin is now", async () => {
    const { machine, checkout } = recordsMachine([]);
    git(checkout, 'remote', 'add', 'origin', 'git@github.com:me/Loom.git');
    const clone = machine.gitRepo('elsewhere/loom-copy');
    machine.commit(clone, 'README.md', '# loom\n');
    const worktree = `${machine.folder('.t3/worktrees')}/loom-copy/t3-1`;
    git(clone, 'worktree', 'add', '--quiet', '-b', 'fix', worktree);
    const stranger = machine.gitRepo('stranger', { origin: 'https://github.com/someone/else.git' });
    machine.useOpencodeOutsideLoom('ses_clone', { inputTokens: 40, outputTokens: 0 }, SONNET, { directory: worktree });
    machine.useOpencodeOutsideLoom('ses_stranger', { inputTokens: 3, outputTokens: 0 }, SONNET, { directory: stranger });
    const userDataDir = tempDir('loom-usage-');
    const first = await startNow(machine, checkout, { userDataDir });
    expect(placesOf(await settled(first.main))).toEqual([
      [folderKey(clone), 'loom-copy', clone, 40],
      [folderKey(stranger), 'stranger', stranger, 3],
    ]);
    await first.main.close();
    git(clone, 'remote', 'add', 'origin', 'https://github.com/me/loom.git');

    const later = await startMain({ readUsage: true, machine, userDataDir, now: Date.now() });
    await waitFor(later.api, 'environments', ready);

    expect(placesOf(await settled(later))).toEqual([
      [`project:${first.project.id}`, 'loom', undefined, 40],
      [folderKey(stranger), 'stranger', stranger, 3],
    ]);
  });

  it("puts use outside Loom in a worktree under the Project whose checkout is another worktree of its repository", async () => {
    const { machine, checkout } = recordsMachine([]);
    const worktrees = machine.folder('.t3/worktrees');
    const linked = `${worktrees}/loom/t3-project`;
    git(checkout, 'worktree', 'add', '--quiet', '-b', 'project', linked);
    git(checkout, 'worktree', 'add', '--quiet', '-b', 'other', `${worktrees}/loom/t3-other`);
    machine.useOpencodeOutsideLoom('ses_other', { inputTokens: 25, outputTokens: 0 }, SONNET, { directory: `${worktrees}/loom/t3-other` });
    machine.useOpencodeOutsideLoom('ses_main', { inputTokens: 5, outputTokens: 0 }, SONNET, { directory: checkout });
    const { main, project } = await startNow(machine, linked);

    expect(placesOf(await settled(main))).toEqual([[`project:${project.id}`, project.name, undefined, 30]]);
  });

  it('guesses no Project for use outside Loom when several match its origin or the name its path gives', async () => {
    const { machine, checkout } = recordsMachine([]);
    git(checkout, 'remote', 'add', 'origin', 'git@github.com:me/loom.git');
    const twin = machine.gitRepo('twin/loom', { origin: 'git@github.com:me/loom.git' });
    machine.commit(twin, 'README.md', '# loom\n');
    const third = machine.gitRepo('third/loom-copy', { origin: 'git@github.com:me/loom.git' });
    machine.commit(third, 'README.md', '# loom\n');
    const worktrees = machine.folder('.t3/worktrees');
    machine.useOpencodeOutsideLoom('ses_third', { inputTokens: 40, outputTokens: 0 }, SONNET, { directory: third });
    machine.useOpencodeOutsideLoom('ses_gone', { inputTokens: 9, outputTokens: 0 }, SONNET, { directory: `${worktrees}/loom/t3-gone` });
    const { main } = await startNow(machine, checkout);
    await main.api.invoke('projects.link', { path: twin });

    expect(placesOf(await settled(main))).toEqual([
      [folderKey(third), 'loom-copy', third, 40],
      [folderKey(`${worktrees}/loom`), 'loom', `${worktrees}/loom`, 9],
    ]);
  });

  it('places use outside Loom in worktrees from before Loom first read the records', async () => {
    const { machine, checkout } = recordsMachine([]);
    const { worktrees, cask } = worktreesOf(machine, checkout);
    useInWorktrees(machine, worktrees, Date.now() - 2 * DAY_MS);
    const { main, project } = await startNow(machine, checkout);
    await waitFor(main.api, 'usage', (u) => !u.counting && u.revision > 0);

    expect(placesOf(await main.api.invoke('usage.dashboard', { days: 7 }))).toEqual([
      [`project:${project.id}`, 'loom', undefined, 100],
      [folderKey(cask), 'cask', cask, 50],
    ]);
  });

  it('places use outside Loom in worktrees it counted before an upgrade that knew no repositories', async () => {
    const { machine, checkout } = recordsMachine([]);
    const userDataDir = tempDir('loom-usage-');
    const first = await startNow(machine, checkout, { userDataDir });
    const { worktrees, cask } = worktreesOf(machine, checkout);
    useInWorktrees(machine, worktrees);
    await settled(first.main);
    await first.main.close();
    const db = new Database(join(userDataDir, 'loom.db'));
    db.prepare('drop table folder_repositories').run();
    db.prepare('drop table repository_origins').run();
    db.prepare('drop table agent_billing').run();
    db.prepare('alter table sessions drop column primary_agent').run();
    db.prepare('alter table subagents drop column prompt').run();
    db.prepare('alter table subagents drop column tokens').run();
    db.prepare('alter table sessions drop column woke_at').run();
    db.prepare('alter table sessions drop column parent_id').run();
    db.prepare('alter table sessions drop column tree_id').run();
    db.prepare('alter table projects drop column delegation_instructions').run();
    db.prepare('alter table sessions drop column held_notifications').run();
    db.prepare('alter table sessions drop column notified_turns_in_a_row').run();
    for (const column of ['avatar_image', 'avatar_image_type', 'avatar_image_at', 'default_working_copy', 'on_dashboard']) db.prepare(`alter table projects drop column ${column}`).run();
    for (const table of ['highlights', 'highlight_checks', 'highlight_usage']) db.prepare(`create table ${table} (session_id integer, cost real)`).run();
    db.prepare('alter table sessions drop column continues_at').run();
    db.prepare('alter table sessions drop column pinned').run();
    db.prepare('alter table queued_messages drop column by_parent').run();
    db.prepare('alter table checkouts drop column no_git').run();
    db.prepare('alter table projects drop column worktree_script').run();
    db.prepare('alter table sessions drop column auto_merge').run();
    db.prepare('drop table leftover_auto_merges').run();
    db.prepare('drop table machine_links').run();
    db.prepare('alter table sessions drop column schedule_id').run();
    db.prepare('drop table schedules').run();
    db.prepare('alter table queued_messages drop column user_commands').run();
    for (const column of ['diff_files', 'diff_added', 'diff_removed']) db.prepare(`alter table sessions drop column ${column}`).run();
    db.pragma(`user_version = ${REPOSITORIES_MIGRATION - 1}`);
    db.close();

    const later = await startMain({ readUsage: true, machine, userDataDir, now: Date.now() });
    await waitFor(later.api, 'environments', ready);

    expect(placesOf(await settled(later))).toEqual([
      [`project:${first.project.id}`, 'loom', undefined, 100],
      [folderKey(cask), 'cask', cask, 50],
    ]);
  });
});
