import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { startMain, tempDir, waitFor } from './harness';
import { UPDATE_CHECK_INTERVAL_MS, updatesItself, type RestartOptions, type Updater } from '../../src/main/updates';

class StandInUpdater implements Updater {
  checks: Array<(version: string | null) => void> = [];
  preReleases: boolean[] = [];
  installs: RestartOptions[] = [];

  checkAndDownload(preReleases: boolean): Promise<string | null> {
    this.preReleases.push(preReleases);
    return new Promise((resolve, reject) => this.checks.push((version) => (version === 'fail' ? reject(new Error('offline')) : resolve(version))));
  }

  quitAndInstall(options: RestartOptions): Promise<void> {
    this.installs.push(options);
    return Promise.resolve();
  }

  answer(version: string | null): void {
    const check = this.checks.shift();
    if (!check) throw new Error('no check is going');
    check(version);
  }
}

describe('Loom updates itself', () => {
  it.each([
    ['a Windows build', true, { packaged: true, platform: 'win32', env: {} }],
    ['an AppImage', true, { packaged: true, platform: 'linux', env: { APPIMAGE: '/home/me/loom' } }],
    ['a Linux build outside an AppImage', false, { packaged: true, platform: 'linux', env: {} }],
    ['a macOS build', false, { packaged: true, platform: 'darwin', env: {} }],
    ['development', false, { packaged: false, platform: 'win32', env: {} }],
    ['the self-test', false, { packaged: true, platform: 'win32', env: { LOOM_SELF_TEST: '1' } }],
    ['LOOM_NO_UPDATES', false, { packaged: true, platform: 'win32', env: { LOOM_NO_UPDATES: '1' } }],
  ] as const)('in %s: %s', (_, updates, build) => {
    expect(updatesItself(build)).toBe(updates);
  });
});

describe('updates', () => {
  it('are off without an updater', async () => {
    const main = await startMain();

    expect(await main.api.invoke('update.status')).toEqual({ state: 'off' });
    await expect(main.api.invoke('update.restart')).rejects.toThrow(/no update/);
  });

  it('are looked for at startup, and an update downloaded is offered', async () => {
    const updater = new StandInUpdater();
    const main = await startMain({ updater });

    expect(updater.checks).toHaveLength(1);
    await waitFor(main.api, 'update', (u) => u.state === 'none');
    updater.answer('1.2.0');
    await waitFor(main.api, 'update', (u) => u.state === 'ready' && u.version === '1.2.0');
  });

  it('are looked for again every hour, never twice at once, and a failed check is tried again later', async () => {
    const updater = new StandInUpdater();
    const main = await startMain({ updater });

    main.clock.advance(UPDATE_CHECK_INTERVAL_MS);
    expect(updater.checks).toHaveLength(1);
    updater.answer('fail');
    await Promise.resolve();
    main.clock.advance(UPDATE_CHECK_INTERVAL_MS - 1);
    expect(updater.checks).toHaveLength(0);
    main.clock.advance(1);
    expect(updater.checks).toHaveLength(1);
    updater.answer(null);
    expect((await main.api.invoke('update.status')).state).toBe('none');
  });

  it('are offered once per version downloaded, however often they are found again', async () => {
    const updater = new StandInUpdater();
    const main = await startMain({ updater });
    const offered: string[] = [];
    main.api.subscribe('update', (u) => {
      if (u.state === 'ready') offered.push(u.version);
    });

    for (const version of ['1.2.0', '1.2.0', '1.3.0']) {
      updater.answer(version);
      await Promise.resolve();
      main.clock.advance(UPDATE_CHECK_INTERVAL_MS);
    }
    expect(offered).toEqual(['1.2.0', '1.3.0']);
  });

  it('install only when the user asks to restart, never on their own', async () => {
    const updater = new StandInUpdater();
    const main = await startMain({ updater });

    await expect(main.api.invoke('update.restart')).rejects.toThrow(/no update/);
    updater.answer('1.2.0');
    await waitFor(main.api, 'update', (u) => u.state === 'ready');
    main.clock.advance(UPDATE_CHECK_INTERVAL_MS * 3);
    expect(updater.installs).toEqual([]);

    await main.api.invoke('update.restart');
    expect(updater.installs).toEqual([{ agreed: false }]);
  });

  it('are still looked for while the database is damaged', async () => {
    const userDataDir = tempDir('loom-updates-');
    writeFileSync(join(userDataDir, 'loom.db'), 'not a database, not at all, just text that fills a page');
    const updater = new StandInUpdater();
    const main = await startMain({ userDataDir, updater });

    await waitFor(main.api, 'database', (d) => d.state === 'damaged');
    updater.answer('1.2.0');
    await waitFor(main.api, 'update', (u) => u.state === 'ready');
  });

  describe('with pre-releases', () => {
    it('leave them out by default, and keep the setting across restarts', async () => {
      const userDataDir = tempDir('loom-updates-');
      const updater = new StandInUpdater();
      const main = await startMain({ userDataDir, updater });
      expect((await waitFor(main.api, 'settings', () => true)).preReleases).toBe(false);
      expect(updater.preReleases).toEqual([false]);
      await main.api.invoke('settings.set', { preReleases: true });
      await main.close();

      const updaterAgain = new StandInUpdater();
      const again = await startMain({ userDataDir, updater: updaterAgain });
      expect((await waitFor(again.api, 'settings', () => true)).preReleases).toBe(true);
      expect(updaterAgain.preReleases).toEqual([true]);
    });

    it('are looked for as soon as the setting is turned on, and no longer from the next check once it is off', async () => {
      const updater = new StandInUpdater();
      const main = await startMain({ updater });
      updater.answer(null);
      await Promise.resolve();

      await main.api.invoke('settings.set', { preReleases: true });
      expect(updater.preReleases).toEqual([false, true]);
      updater.answer('1.2.0-beta.1');
      await waitFor(main.api, 'update', (u) => u.state === 'ready' && u.version === '1.2.0-beta.1');

      await main.api.invoke('settings.set', { preReleases: true });
      await main.api.invoke('settings.set', { preReleases: false });
      expect(updater.preReleases).toEqual([false, true]);
      main.clock.advance(UPDATE_CHECK_INTERVAL_MS);
      expect(updater.preReleases).toEqual([false, true, false]);
      updater.answer(null);
      await Promise.resolve();
      expect(await main.api.invoke('update.status')).toEqual({ state: 'ready', version: '1.2.0-beta.1' });
      await main.api.invoke('update.restart');
      expect(updater.installs).toEqual([{ agreed: false }]);
    });

    it.each([null, 'fail'])('are looked for right after a check already going when the setting is turned on (it ends with %s)', async (answer) => {
      const updater = new StandInUpdater();
      const main = await startMain({ updater });

      await main.api.invoke('settings.set', { preReleases: true });
      expect(updater.preReleases).toEqual([false]);
      updater.answer(answer);
      await Promise.resolve();
      expect(updater.preReleases).toEqual([false, true]);
      updater.answer(null);
      await Promise.resolve();
      expect(updater.preReleases).toEqual([false, true]);
    });

    it('are left out while the database is damaged', async () => {
      const userDataDir = tempDir('loom-updates-');
      writeFileSync(join(userDataDir, 'loom.db'), 'not a database, not at all, just text that fills a page');
      const updater = new StandInUpdater();
      const main = await startMain({ userDataDir, updater });
      await waitFor(main.api, 'database', (d) => d.state === 'damaged');
      expect(updater.preReleases).toEqual([false]);
    });
  });
});
