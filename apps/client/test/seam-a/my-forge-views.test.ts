import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { startMain, tempDir, waitFor } from './harness';
import { DEFAULT_MY_ISSUES_VIEW, DEFAULT_MY_MERGE_REQUESTS_VIEW } from '../../src/shared/api';

describe("My merge requests' sort and filters", () => {
  it('start on recently updated with nothing filtered out, and are kept across a restart', async () => {
    const userDataDir = tempDir('loom-my-merge-requests-');
    const main = await startMain({ userDataDir });
    expect((await waitFor(main.api, 'settings', () => true)).myMergeRequests).toEqual(DEFAULT_MY_MERGE_REQUESTS_VIEW);

    const changed = await main.api.invoke('settings.set', { myMergeRequests: { sort: 'oldest', role: 'review-requested', draft: 'no', hiddenGroups: ['other'] } });
    expect(changed.myMergeRequests).toEqual({ ...DEFAULT_MY_MERGE_REQUESTS_VIEW, sort: 'oldest', role: 'review-requested', draft: 'no', hiddenGroups: ['other'] });
    await main.close();

    const again = await startMain({ userDataDir });
    expect((await waitFor(again.api, 'settings', () => true)).myMergeRequests).toEqual(changed.myMergeRequests);
    await again.close();
  });

  it('refuses a sort or a role Loom does not offer', async () => {
    const main = await startMain({ userDataDir: tempDir('loom-my-merge-requests-') });
    await expect(main.api.invoke('settings.set', { myMergeRequests: { sort: 'stars' as never } })).rejects.toThrow('not a sort My merge requests offers');
    await expect(main.api.invoke('settings.set', { myMergeRequests: { role: 'owner' as never } })).rejects.toThrow('not a role in a merge request');
    await main.close();
  });

  it('falls back to the default for each part the database holds that Loom no longer takes', async () => {
    const userDataDir = tempDir('loom-my-merge-requests-');
    await (await startMain({ userDataDir })).close();
    const db = new Database(join(userDataDir, 'loom.db'));
    db.prepare('insert into settings (key, value) values (?, ?)').run('myMergeRequests', JSON.stringify({ sort: 'stars', roles: ['authored', 'assigned'], draft: 'yes' }));
    db.close();

    const main = await startMain({ userDataDir });
    expect((await waitFor(main.api, 'settings', () => true)).myMergeRequests).toEqual({ ...DEFAULT_MY_MERGE_REQUESTS_VIEW, draft: 'yes' });
    await main.close();
  });
});

describe("My issues' sort and filters", () => {
  it('start on recently updated with nothing filtered out, and are kept across a restart', async () => {
    const userDataDir = tempDir('loom-my-issues-');
    const main = await startMain({ userDataDir });
    expect((await waitFor(main.api, 'settings', () => true)).myIssues).toEqual(DEFAULT_MY_ISSUES_VIEW);

    const changed = await main.api.invoke('settings.set', { myIssues: { sort: 'repository', labels: ['bug'], milestones: ['', 'v2'] } });
    expect(changed.myIssues).toEqual({ ...DEFAULT_MY_ISSUES_VIEW, sort: 'repository', labels: ['bug'], milestones: ['', 'v2'] });
    await main.close();

    const again = await startMain({ userDataDir });
    expect((await waitFor(again.api, 'settings', () => true)).myIssues).toEqual(changed.myIssues);
    await again.close();
  });

  it('refuses a sort Loom does not offer', async () => {
    const main = await startMain({ userDataDir: tempDir('loom-my-issues-') });
    await expect(main.api.invoke('settings.set', { myIssues: { sort: 'stars' as never } })).rejects.toThrow('not a sort My issues offers');
    await main.close();
  });
});
