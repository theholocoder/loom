import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { EnvironmentStatus } from '../../src/shared/api';
import { startMain, tempDir, tempMachine, waitFor, type Machine } from './harness';

const connected = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.state === 'connected';

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

async function started(machine: Machine, options: { userDataDir?: string; chooseImage?: (defaultPath?: string) => Promise<string | null> } = {}) {
  const main = await startMain({ machine, ...options });
  await waitFor(main.api, 'environments', connected);
  return main;
}

describe("a Project's avatar image", () => {
  it("is picked from the Project's root, kept as Loom's own copy, and shown until removed", async () => {
    const machine = tempMachine();
    const userDataDir = tempDir('loom-projects-');
    const repo = machine.gitRepo('web');
    const file = join(repo, 'logo.png');
    writeFileSync(file, PNG);
    const opened: (string | undefined)[] = [];
    const first = await started(machine, { userDataDir, chooseImage: async (defaultPath) => (opened.push(defaultPath), file) });
    const { id } = await first.api.invoke('projects.link', { path: repo });
    await first.api.invoke('projects.edit', { id, avatar: 'WB' });

    const project = await first.api.invoke('projects.chooseAvatarImage', { id });

    expect(opened).toEqual([repo]);
    expect(project?.avatarImage).toBeDefined();
    expect(project?.avatar).toBe('WB');
    rmSync(file);
    await first.close();
    const second = await started(machine, { userDataDir });
    expect((await second.api.invoke('projects.list'))[0]?.avatarImage).toBe(project?.avatarImage);
    expect(await second.api.invoke('projects.avatarImage', { id })).toEqual({ type: 'image/png', data: PNG });

    const removed = await second.api.invoke('projects.edit', { id, avatarImage: null });

    expect(removed.avatarImage).toBeUndefined();
    expect(removed.avatar).toBe('WB');
    expect(await second.api.invoke('projects.avatarImage', { id })).toBeNull();
  });

  it('changes nothing when the user cancels the dialog', async () => {
    const machine = tempMachine();
    const main = await started(machine, { chooseImage: async () => null });
    const { id } = await main.api.invoke('projects.link', { path: machine.gitRepo('web') });

    expect(await main.api.invoke('projects.chooseAvatarImage', { id })).toBeNull();
    expect((await main.api.invoke('projects.list'))[0]?.avatarImage).toBeUndefined();
  });

  it.each([
    ['notes.txt', new TextEncoder().encode('hello'), /PNG, JPEG, GIF, WebP or SVG/],
    ['huge.png', new Uint8Array(1024 * 1024 + 1), /at most 1 MB/],
  ])('refuses %s, and keeps the image it had', async (name, data, error) => {
    const machine = tempMachine();
    const repo = machine.gitRepo('web');
    writeFileSync(join(repo, 'logo.png'), PNG);
    writeFileSync(join(repo, name), data);
    let pick = join(repo, 'logo.png');
    const main = await started(machine, { chooseImage: async () => pick });
    const { id } = await main.api.invoke('projects.link', { path: repo });
    const before = (await main.api.invoke('projects.chooseAvatarImage', { id }))?.avatarImage;
    pick = join(repo, name);

    await expect(main.api.invoke('projects.chooseAvatarImage', { id })).rejects.toThrow(error);

    expect((await main.api.invoke('projects.list'))[0]?.avatarImage).toBe(before);
    expect(await main.api.invoke('projects.avatarImage', { id })).toEqual({ type: 'image/png', data: PNG });
  });
});

describe("a Project's default working copy and Dashboard display", () => {
  it('start as a new worktree and shown, and are kept when main starts again', async () => {
    const machine = tempMachine();
    const userDataDir = tempDir('loom-projects-');
    const first = await started(machine, { userDataDir });
    const { id } = await first.api.invoke('projects.link', { path: machine.gitRepo('web') });
    const linked = (await first.api.invoke('projects.list'))[0];
    expect([linked?.defaultWorkingCopy, linked?.offDashboard]).toEqual([undefined, undefined]);

    const edited = await first.api.invoke('projects.edit', { id, defaultWorkingCopy: 'checkout', offDashboard: true });

    expect(edited).toMatchObject({ defaultWorkingCopy: 'checkout', offDashboard: true });
    await first.close();
    const second = await started(machine, { userDataDir });
    expect((await second.api.invoke('projects.list'))[0]).toMatchObject({ defaultWorkingCopy: 'checkout', offDashboard: true });
    const back = await second.api.invoke('projects.edit', { id, defaultWorkingCopy: 'worktree', offDashboard: false });
    expect([back.defaultWorkingCopy, back.offDashboard]).toEqual([undefined, undefined]);
    expect((await second.api.invoke('projects.edit', { id, defaultWorkingCopy: 'existing' })).defaultWorkingCopy).toBe('existing');
  });

  it('refuses a working copy Loom has no choice for', async () => {
    const machine = tempMachine();
    const main = await started(machine);
    const { id } = await main.api.invoke('projects.link', { path: machine.gitRepo('web') });

    await expect(main.api.invoke('projects.edit', { id, defaultWorkingCopy: 'elsewhere' as 'checkout' })).rejects.toThrow(/unknown working copy/);
  });
});
