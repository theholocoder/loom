import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { ForgeAccount, MergeRequestDetails, MyMergeRequest, MyMergeRequests, Project, Session } from '../../src/shared/api';
import { FakeMain } from './fake-main';

afterEach(cleanup);

const github: ForgeAccount = { kind: 'github', host: 'github.com', user: 'octocat', environmentId: 'native' };
const gitlab: ForgeAccount = { kind: 'gitlab', host: 'gitlab.example.org', user: 'octocat', environmentId: 'native' };

const project: Project = {
  id: 1,
  name: 'loom',
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/loom' },
  forge: { state: 'available', checking: false, kind: 'github', host: 'github.com', repository: 'theholocoder/loom' },
};

const mergeRequest = (over: Partial<MyMergeRequest> & Pick<MyMergeRequest, 'number' | 'title'>): MyMergeRequest => ({
  account: github,
  url: `https://github.com/theholocoder/loom/pull/${over.number}`,
  repository: 'theholocoder/loom',
  author: 'octocat',
  draft: false,
  createdAt: 1_000,
  updatedAt: 1_000,
  roles: ['authored'],
  approved: false,
  conflicts: false,
  ...over,
});

const retries = mergeRequest({ number: 12, title: 'Add retries', updatedAt: 3_000, createdAt: 1_000, checks: 'failed', draft: true });
const header = mergeRequest({ number: 4, title: 'New header', updatedAt: 2_000, createdAt: 2_000, roles: ['review-requested'], author: 'alice', approved: true });
const elsewhere = mergeRequest({ account: gitlab, number: 7, title: 'Fix login', url: 'https://gitlab.example.org/acme/api/-/merge_requests/7', repository: 'acme/api', roles: ['assigned'] });

const listed: MyMergeRequests = { accounts: [github, gitlab], mergeRequests: [header, retries, elsewhere], failures: [] };

const details: MergeRequestDetails = {
  number: 12,
  url: retries.url,
  title: 'Add retries',
  state: 'open',
  draft: true,
  sourceBranch: 'retries',
  targetBranch: 'main',
  author: 'octocat',
  description: 'Retries **three** times.',
  reviewers: [],
  commits: 2,
  files: 1,
  added: 10,
  removed: 2,
  ci: { status: 'failed', checks: [{ name: 'test', state: 'failed' }] },
  branch: 'mergeable',
  approval: { needs: 'nothing' },
  reviews: [],
  comments: [],
};

const session = (id: number, over: Partial<Session> = {}): Session => ({
  id,
  projectId: 1,
  title: `Session ${id}`,
  workingCopy: { kind: 'checkout', path: '/home/dev/loom' },
  agent: 'OpenCode',
  status: 'waiting',
  unread: false,
  createdAt: id,
  updatedAt: id,
  ...over,
});

function openScreen(main: FakeMain) {
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'My merge requests' }));
  return screen.getByRole('dialog', { name: 'My merge requests' });
}

const titles = (view: HTMLElement) => within(view).queryAllByRole('button', { pressed: false }).concat(within(view).queryAllByRole('button', { pressed: true })).map((b) => b.querySelector('.my-row-title')?.textContent).filter(Boolean);

describe('My merge requests', () => {
  it('lists the merge requests as one list unless grouped by Project', async () => {
    const main = new FakeMain({ projects: [project] }, { 'forge.myMergeRequests': () => listed });
    const view = openScreen(main);

    await within(view).findByRole('button', { name: /Add retries/ });
    expect(within(view).queryAllByRole('region')).toEqual([]);
    expect(titles(view)).toHaveLength(3);
  });

  it("lists the merge requests under their Project when grouped, the rest under Other repositories, most recently updated first", async () => {
    const main = new FakeMain({ projects: [project] }, { 'forge.myMergeRequests': () => listed });
    await main.invoke('settings.set', { groupByProject: true });
    const view = openScreen(main);

    const loom = await within(view).findByRole('region', { name: 'loom' });
    expect(within(loom).getAllByRole('button', { pressed: false }).map((b) => b.querySelector('.my-row-title')?.textContent)).toEqual(['Add retries', 'New header']);
    const other = within(view).getByRole('region', { name: 'Other repositories' });
    expect(within(other).getByRole('button', { name: /Fix login/ })).toBeTruthy();
    expect(within(loom).getByRole('button', { name: /Add retries/ }).textContent).toMatch(/Failed/);
    expect(within(loom).getByRole('button', { name: /New header/ }).textContent).toMatch(/Review requested.*Approved/);
  });

  it('searches the listed merge requests by title, reference, repository and author', async () => {
    const main = new FakeMain({ projects: [project] }, { 'forge.myMergeRequests': () => listed });
    const view = openScreen(main);
    await within(view).findByRole('button', { name: /Add retries/ });

    fireEvent.change(within(view).getByRole('searchbox', { name: 'Search merge requests' }), { target: { value: '!7' } });
    expect(titles(view)).toEqual(['Fix login']);
    fireEvent.change(within(view).getByRole('searchbox', { name: 'Search merge requests' }), { target: { value: 'alice' } });
    expect(titles(view)).toEqual(['New header']);
    fireEvent.change(within(view).getByRole('searchbox', { name: 'Search merge requests' }), { target: { value: 'nothing like it' } });
    expect(within(view).getByText('No merge request matches.')).toBeTruthy();
  });

  it('sorts and filters as the user picks, and keeps both', async () => {
    const main = new FakeMain({ projects: [project] }, { 'forge.myMergeRequests': () => listed });
    const view = openScreen(main);
    await within(view).findByRole('button', { name: /Add retries/ });

    fireEvent.click(within(view).getByRole('button', { name: 'Sort' }));
    fireEvent.click(screen.getByRole('option', { name: 'Newest created' }));
    await waitFor(() => expect(titles(view)).toEqual(['New header', 'Add retries', 'Fix login']));
    expect(main.calls('settings.set')).toContainEqual({ myMergeRequests: { sort: 'newest' } });

    fireEvent.click(within(view).getByRole('button', { name: 'Filters' }));
    const filters = screen.getByRole('dialog', { name: 'Filters' });
    fireEvent.click(within(within(filters).getByRole('group', { name: 'Role' })).getByRole('checkbox', { name: 'Review requested' }));
    await waitFor(() => expect(titles(view)).toEqual(['Add retries', 'Fix login']));
    expect(main.calls('settings.set')).toContainEqual({ myMergeRequests: { roles: ['authored', 'assigned'] } });
    expect(within(view).getByRole('button', { name: 'Filters (1)' })).toBeTruthy();

    fireEvent.click(within(within(filters).getByRole('group', { name: 'Project' })).getByRole('checkbox', { name: 'Other repositories' }));
    await waitFor(() => expect(titles(view)).toEqual(['Add retries']));
    expect(main.calls('settings.set')).toContainEqual({ myMergeRequests: { hiddenGroups: ['other'] } });
  });

  it('starts from the sort and filters it kept', async () => {
    const main = new FakeMain({ projects: [project] }, { 'forge.myMergeRequests': () => listed });
    await main.invoke('settings.set', { myMergeRequests: { draft: 'yes' } });
    const view = openScreen(main);

    await waitFor(() => expect(titles(view)).toEqual(['Add retries']));
  });

  it("names an account it couldn't read, shows the others', and reads them all again on Retry", async () => {
    const main = new FakeMain({ projects: [project] }, { 'forge.myMergeRequests': () => ({ ...listed, mergeRequests: [retries], failures: [{ ...gitlab, error: '401 Unauthorized' }] }) });
    const view = openScreen(main);

    const alert = await within(view).findByRole('alert');
    expect(alert.textContent).toContain("Couldn't read the merge requests of octocat on gitlab.example.org: 401 Unauthorized");
    expect(titles(view)).toEqual(['Add retries']);
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(main.calls('forge.myMergeRequests')).toHaveLength(2));
  });

  it('says how to sign in when no Forge account is signed in', async () => {
    const main = new FakeMain({ projects: [project] });
    const view = openScreen(main);

    expect(await within(view).findByText('Loom found no GitHub or GitLab account signed in.')).toBeTruthy();
    expect(within(view).getByText('gh auth login')).toBeTruthy();
  });

  it('shows the selected merge request beside the list, and opens it on the Forge', async () => {
    const main = new FakeMain({ projects: [project] }, { 'forge.myMergeRequests': () => listed, 'forge.mergeRequest': () => details });
    const view = openScreen(main);

    fireEvent.click(await within(view).findByRole('button', { name: /Add retries/ }));

    expect(await within(view).findByText('three')).toBeTruthy();
    expect(main.calls('forge.mergeRequest')).toEqual([{ account: github, repository: 'theholocoder/loom', number: 12 }]);
    expect(within(view).getByRole('heading', { name: 'Ready to merge?' })).toBeTruthy();
    fireEvent.click(within(view).getByRole('button', { name: 'Open on GitHub' }));
    await waitFor(() => expect(main.calls('links.open')).toContainEqual({ url: retries.url }));
    expect(within(view).queryByRole('button', { name: /Open Session/ })).toBeNull();
  });

  it("shows the selected merge request's diff, read from its account without a Session", async () => {
    const text = 'diff --git a/src/retry.ts b/src/retry.ts\n--- a/src/retry.ts\n+++ b/src/retry.ts\n@@ -1,2 +1,2 @@\n context\n-once\n+three times\n';
    const main = new FakeMain(
      { projects: [project] },
      {
        'forge.myMergeRequests': () => listed,
        'forge.mergeRequest': () => details,
        'forge.mergeRequestDiff': () => ({ files: [{ path: 'src/retry.ts', status: 'committed', added: 1, removed: 1, binary: false, text, truncated: false }] }),
      },
    );
    const view = openScreen(main);
    fireEvent.click(await within(view).findByRole('button', { name: /Add retries/ }));
    await within(view).findByText('three');

    fireEvent.click(within(view).getByRole('tab', { name: 'Diff' }));

    expect(await within(view).findByRole('region', { name: 'src/retry.ts' })).toBeTruthy();
    expect(main.calls('forge.mergeRequestDiff')).toEqual([{ account: github, repository: 'theholocoder/loom', number: 12 }]);
  });

  it('opens the Session that links the merge request, or picks one of several, active ones first', async () => {
    const link = { number: 12, url: retries.url };
    const sessions = [session(1, { mergeRequest: link, status: 'archived', updatedAt: 9, title: 'Old try' }), session(2, { mergeRequest: link, updatedAt: 5, title: 'Retries' })];
    const main = new FakeMain({ projects: [project], sessions }, { 'forge.myMergeRequests': () => listed, 'forge.mergeRequest': () => details });
    const view = openScreen(main);

    fireEvent.click(await within(view).findByRole('button', { name: /Add retries/ }));
    fireEvent.click(await within(view).findByRole('button', { name: 'Open Session…' }));
    const menu = screen.getByRole('menu', { name: 'Sessions linking it' });
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Retries', 'Old try · Archived']);

    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Retries' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'My merge requests' })).toBeNull());
  });
});
