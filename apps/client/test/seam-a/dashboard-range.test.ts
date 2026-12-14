import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { startMain, tempDir, waitFor } from './harness';

describe('the range the Dashboard shows', () => {
  it('is 7 days until picked, and is kept across a restart', async () => {
    const userDataDir = tempDir('loom-dashboard-range-');
    const main = await startMain({ userDataDir });
    expect((await waitFor(main.api, 'settings', () => true)).dashboardRange).toBe(7);

    expect((await main.api.invoke('settings.setDashboardRange', { days: 90 })).dashboardRange).toBe(90);
    await main.close();

    const again = await startMain({ userDataDir });
    expect((await waitFor(again.api, 'settings', () => true)).dashboardRange).toBe(90);
    await again.close();
  });

  it('refuses a range the Dashboard does not offer', async () => {
    const main = await startMain({ userDataDir: tempDir('loom-dashboard-range-') });
    await expect(main.api.invoke('settings.setDashboardRange', { days: 14 as never })).rejects.toThrow('not a range the Dashboard offers');
    await main.close();
  });

  it('falls back to 7 days for what the database holds that Loom no longer takes', async () => {
    const userDataDir = tempDir('loom-dashboard-range-');
    await (await startMain({ userDataDir })).close();
    const db = new Database(join(userDataDir, 'loom.db'));
    db.prepare('insert into settings (key, value) values (?, ?)').run('dashboardRange', JSON.stringify(14));
    db.close();

    const main = await startMain({ userDataDir });
    expect((await waitFor(main.api, 'settings', () => true)).dashboardRange).toBe(7);
    await main.close();
  });
});
