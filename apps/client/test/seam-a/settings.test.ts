import { afterEach, describe, expect, it } from 'vitest';
import { tempDir } from './harness';
import type { Agents } from '../../src/main/agents/registry';
import { Settings, type SettingsOptions } from '../../src/main/settings';
import { openDatabase, type LoomDatabase } from '../../src/main/storage/database';

const opened: LoomDatabase[] = [];
afterEach(async () => {
  while (opened.length) await opened.pop()!.destroy();
});

const agents = { get: () => ({}) } as unknown as Pick<Agents, 'get'>;

async function settingsWith(options: Partial<SettingsOptions> = {}): Promise<Settings> {
  const db = await openDatabase(tempDir('loom-settings-'));
  opened.push(db);
  return Settings.load(db, () => {}, { agents, ...options });
}

describe("Loom's settings", () => {
  it('group nothing by Project until the user turns it on, and only take on or off', async () => {
    const settings = await settingsWith();
    expect(settings.value.groupByProject).toBe(false);

    await settings.run('settings.set', { groupByProject: true });
    expect(settings.value.groupByProject).toBe(true);

    await expect(settings.run('settings.set', { groupByProject: 'yes' as never })).rejects.toThrow('Whether lists are grouped by Project');
    expect(settings.value.groupByProject).toBe(true);
  });

  it('show Essentials until the user hides it, and only take on or off', async () => {
    const settings = await settingsWith();
    expect(settings.value.showEssentials).toBe(true);

    await settings.run('settings.set', { showEssentials: false });
    expect(settings.value.showEssentials).toBe(false);

    await expect(settings.run('settings.set', { showEssentials: 'no' as never })).rejects.toThrow('Whether Essentials is shown');
    expect(settings.value.showEssentials).toBe(false);
  });

  it('keep the default agent the user picked over the first ready one adopted meanwhile', async () => {
    const settings = await settingsWith();

    const picked = settings.run('settings.set', { defaultAgent: 'OpenCode' });
    const adopted = settings.adoptDefaultAgent('Claude Code');
    await Promise.all([picked, adopted]);

    expect(settings.value.defaultAgent).toBe('OpenCode');
  });

  it('adopt the first ready agent as the default one while none is picked', async () => {
    const settings = await settingsWith();

    await settings.adoptDefaultAgent('Claude Code');

    expect(settings.value.defaultAgent).toBe('Claude Code');
  });

  it("change other settings while a worktree root's folder is still being checked", async () => {
    let checked = (): void => {};
    const settings = await settingsWith({ checkWorktreeRootFolder: () => new Promise<void>((resolve) => (checked = resolve)) });

    const rooted = settings.run('settings.set', { worktreeRoot: '/srv/worktrees' });
    const ranged = await settings.run('settings.set', { dashboardRange: 30 });

    expect(ranged).toMatchObject({ dashboardRange: 30, worktreeRoot: '~/loom/worktrees' });
    checked();
    expect(await rooted).toMatchObject({ dashboardRange: 30, worktreeRoot: '/srv/worktrees' });
  });

  it('keep the machine last used for each Project across a restart, each apart from the others', async () => {
    const userDataDir = tempDir('loom-settings-');
    const db = await openDatabase(userDataDir);
    const first = await Settings.load(db, () => {}, { agents });
    await first.run('settings.set', { lastMachines: { 'github.com/acme/billing': 2 } });
    await first.run('settings.set', { lastMachines: { 'github.com/acme/web': 0 } });
    await expect(first.run('settings.set', { lastMachines: { 'github.com/acme/web': 'desk' as never } })).rejects.toThrow('The machines last used');
    await db.destroy();
    const again = await openDatabase(userDataDir);
    opened.push(again);
    expect((await Settings.load(again, () => {}, { agents })).value.lastMachines).toEqual({ 'github.com/acme/billing': 2, 'github.com/acme/web': 0 });
  });

  it('refuse Model prices that are not an object, saying so', async () => {
    const settings = await settingsWith();

    await expect(settings.run('settings.set', { modelPrices: null as never })).rejects.toThrow('The Model prices to change must be an object.');
    await expect(settings.run('settings.set', { modelPrices: 'x' as never })).rejects.toThrow('The Model prices to change must be an object.');
  });
});
