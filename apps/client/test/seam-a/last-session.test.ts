import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { startMain, tempDir, waitFor } from './harness';

const lastSession = async (main: Awaited<ReturnType<typeof startMain>>) => (await waitFor(main.api, 'settings', () => true)).lastSession;

describe('the last Session shown', () => {
  it('is kept across restarts, and a moment with no Session shown keeps it', async () => {
    const userDataDir = tempDir('loom-last-session-');
    const main = await startMain({ userDataDir });
    expect(await lastSession(main)).toBeUndefined();
    await main.api.invoke('window.showing', { sessionId: 7 });
    await main.api.invoke('window.showing', { sessionId: 8 });
    await main.api.invoke('window.showing', { sessionId: null });
    await main.close();

    const again = await startMain({ userDataDir });
    expect(await lastSession(again)).toBe(8);
  });

  it('is forgotten when the database holds something that is not a Session id', async () => {
    const userDataDir = tempDir('loom-last-session-');
    await (await startMain({ userDataDir })).close();
    const db = new Database(join(userDataDir, 'loom.db'));
    db.prepare("insert or replace into settings (key, value) values ('lastSession', ?)").run(JSON.stringify('eight'));
    db.close();

    const main = await startMain({ userDataDir });
    expect(await lastSession(main)).toBeUndefined();
  });

  it("isn't a setting the renderer changes", async () => {
    const main = await startMain({ userDataDir: tempDir('loom-last-session-') });
    await expect(main.api.invoke('settings.set', { lastSession: 3 } as never)).rejects.toThrow('"lastSession"');
  });
});
