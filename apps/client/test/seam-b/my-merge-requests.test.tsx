import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { Branches, ForgeAccount, MergeRequestDetails, MyMergeRequest, MyMergeRequests, Project, Session, Timeline } from '../../src/shared/api';
import { FakeMain } from './fake-main';
import { newSessionButton, pickedProject } from './new-session';
import { promptText, typeIn } from './prompt';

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
  sourceBranch: `branch-${over.number}`,
  fromFork: false,
  approved: false,
  changesRequested: false,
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
    expect(within(filters).queryByRole('group', { name: 'Role' })).toBeNull();
    fireEvent.click(within(within(filters).getByRole('group', { name: 'Approved' })).getByRole('radio', { name: 'No' }));
    await waitFor(() => expect(titles(view)).toEqual(['Add retries', 'Fix login']));
    expect(main.calls('settings.set')).toContainEqual({ myMergeRequests: { approved: 'no' } });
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

  it('shows each as a title and short date, then a reference, author and its most pressing state, with every state on hover', async () => {
    const now = Date.now();
    const rows = [
      mergeRequest({ number: 1, title: 'Clash', conflicts: true, checks: 'failed', changesRequested: true, approved: true, draft: true, updatedAt: now - 2 * 86_400_000 }),
      mergeRequest({ number: 2, title: 'Red', checks: 'failed', changesRequested: true, approved: true, updatedAt: now - 3 * 86_400_000 }),
      mergeRequest({ number: 8, title: 'Sent back', checks: 'passed', changesRequested: true, updatedAt: now - 3.5 * 86_400_000 }),
      mergeRequest({ number: 9, title: 'Sent back, running', checks: 'pending', changesRequested: true, approved: true, draft: true, updatedAt: now - 3.6 * 86_400_000 }),
      mergeRequest({ number: 3, title: 'Running', checks: 'pending', approved: true, updatedAt: now - 4 * 86_400_000 }),
      mergeRequest({ number: 4, title: 'Reviewed', checks: 'passed', approved: true, draft: true, updatedAt: now - 5 * 86_400_000 }),
      mergeRequest({ number: 5, title: 'Unfinished', checks: 'passed', draft: true, updatedAt: now - 5.1 * 86_400_000 }),
      mergeRequest({ number: 6, title: 'Green', checks: 'passed', updatedAt: now - 5.2 * 86_400_000 }),
      mergeRequest({ number: 7, title: 'Bare', updatedAt: now - 5.3 * 86_400_000 }),
    ];
    const view = openScreen(new FakeMain({ projects: [project] }, { 'forge.myMergeRequests': () => ({ ...listed, mergeRequests: rows }) }));
    await within(view).findByRole('button', { name: /Clash/ });

    const states = [...view.querySelectorAll<HTMLElement>('.my-row-state')];
    expect(states.map((state) => state.textContent)).toEqual(['Conflicts', 'CI failed', 'Changes requested', 'Changes requested', 'CI running', 'Approved', 'Draft', 'Passed', 'Open']);
    expect(states[0]!.title).toBe('Conflicts · CI failed · Changes requested · Approved · Draft');
    expect(states[2]!.title).toBe('Changes requested · Passed');
    expect(states[2]!.className).toContain('tone-pending');
    expect(states[3]!.title).toBe('Changes requested · CI running · Approved · Draft');
    const row = within(view).getByRole('button', { name: /Clash/ });
    expect(row.textContent).toBe('LOClash2dloom#1 · octocatConflicts');
  });

  it('marks one outside every Project with the initials of its owner', async () => {
    const view = openScreen(new FakeMain({ projects: [project] }, { 'forge.myMergeRequests': () => listed }));

    expect((await within(view).findByRole('button', { name: /Fix login/ })).querySelector('.proj-avatar.no-project')?.textContent).toBe('AC');
  });

  it('keeps only those of one role, counting what each role holds after the search, and keeps the choice', async () => {
    const both = mergeRequest({ number: 20, title: 'Both ways', roles: ['authored', 'assigned'] });
    const main = new FakeMain({ projects: [project] }, { 'forge.myMergeRequests': () => ({ ...listed, mergeRequests: [...listed.mergeRequests, both] }) });
    const view = openScreen(main);
    const tabs = within(await within(view).findByRole('radiogroup', { name: 'Which merge requests' }));
    expect(tabs.getAllByRole('radio').map((tab) => tab.textContent)).toEqual(['All 4', 'To review 1', 'Mine 2', 'Assigned 2']);

    fireEvent.click(tabs.getByRole('radio', { name: 'To review 1' }));
    expect(titles(view)).toEqual(['New header']);
    expect(main.calls('settings.set')).toContainEqual({ myMergeRequests: { role: 'review-requested' } });
    fireEvent.click(tabs.getByRole('radio', { name: 'Mine 2' }));
    expect(titles(view)).toEqual(['Add retries', 'Both ways']);
    fireEvent.click(tabs.getByRole('radio', { name: 'Assigned 2' }));
    expect(titles(view)).toEqual(['Fix login', 'Both ways']);

    fireEvent.change(within(view).getByRole('searchbox', { name: 'Search merge requests' }), { target: { value: 'header' } });
    expect(within(view).getByText('No merge request matches.')).toBeTruthy();
    fireEvent.click(tabs.getByRole('radio', { name: 'All 1' }));
    expect(titles(view)).toEqual(['New header']);
  });
});

describe('Start Session on a merge request', () => {
  const branches: Branches = { defaultBase: { name: 'main', remote: true }, bases: [{ name: 'main', remote: true }], existing: [], worktrees: [], checkoutBranch: 'main' };

  async function start(main: FakeMain, title: RegExp) {
    const view = openScreen(main);
    fireEvent.click(await within(view).findByRole('button', { name: title }));
    fireEvent.click(await within(view).findByRole('button', { name: 'Start Session' }));
    return screen.findByRole('main', { name: 'New Session' });
  }

  const listing = (over: Partial<Branches>, projects = [project]) => new FakeMain({ projects }, { 'forge.myMergeRequests': () => listed, 'forge.mergeRequest': () => details, 'projects.branches': () => ({ ...branches, ...over }) });
  const picked = (pane: HTMLElement) => within(pane).getAllByRole('radio', { checked: true })[0]?.textContent;
  const existingBranch = (pane: HTMLElement) => within(pane).getByRole('button', { name: 'Existing branch' });
  const send = (pane: HTMLElement) => fireEvent.click(within(pane).getByRole('button', { name: 'Send' }));
  const sendable = (pane: HTMLElement) => waitFor(() => expect((within(pane).getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(false));

  it.each([
    ['only on origin', { existing: [{ name: 'branch-12', remote: true }] }, 'origin/branch-12', { branch: { name: 'branch-12', remote: true } }],
    ["here and on origin, taking origin's", { bases: [{ name: 'branch-12', remote: true }], existing: [{ name: 'branch-12', remote: false }] }, 'origin/branch-12', { branch: { name: 'branch-12', remote: true } }],
    ['only here', { existing: [{ name: 'branch-12', remote: false }] }, 'branch-12', { branch: { name: 'branch-12', remote: false } }],
    ['checked out in a worktree', { worktrees: [{ path: '/w/12', branch: 'branch-12' }] }, 'branch-12', { worktree: '/w/12' }],
  ])('works on its own branch when it is %s, with a prompt to edit', async (_where, listedBranches, label, existing) => {
    const main = listing(listedBranches);
    const pane = await start(main, /Add retries/);

    expect(pickedProject(pane)).toBe('loom');
    expect(picked(pane)).toBe('Existing branch');
    await sendable(pane);
    expect(existingBranch(pane).textContent).toBe(label);
    const prompt = within(pane).getByRole('textbox', { name: 'Prompt' });
    expect(promptText(prompt)).toContain(`Merge request #12: Add retries\n${retries.url}`);
    typeIn(prompt, 'Only fix the test');
    send(pane);
    await waitFor(() => expect(main.calls('sessions.start')).toEqual([expect.objectContaining({ projectId: 1, workingCopy: 'worktree', existing, prompt: 'Only fix the test' })]));
  });

  it("works in the Project's checkout when its branch is checked out there, and still lets the user pick another branch", async () => {
    const main = listing({ checkoutBranch: 'branch-12', existing: [{ name: 'spike', remote: false }] });
    const pane = await start(main, /Add retries/);

    await waitFor(() => expect(picked(pane)).toBe('Checkout (branch-12)'));
    fireEvent.click(within(pane).getByRole('radio', { name: 'Existing branch' }));
    expect(picked(pane)).toBe('Existing branch');
    expect(existingBranch(pane).textContent).toBe('Pick a branch');
    fireEvent.click(within(pane).getByRole('radio', { name: 'Checkout (branch-12)' }));
    send(pane);
    await waitFor(() => expect(main.calls('sessions.start')).toEqual([expect.objectContaining({ workingCopy: 'checkout' })]));
    expect(main.calls('sessions.start')[0]).not.toHaveProperty('existing');
  });

  it('holds Send until Loom knows where the branch is', async () => {
    let answer: (branches: Branches) => void = () => {};
    const main = new FakeMain({ projects: [project] }, { 'forge.myMergeRequests': () => listed, 'forge.mergeRequest': () => details, 'projects.branches': () => new Promise<Branches>((resolve) => (answer = resolve)) });
    const pane = await start(main, /Add retries/);

    expect((within(pane).getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(pane).getByText('Looking for the branch…')).toBeTruthy();
    answer({ ...branches, worktrees: [{ path: '/w/12', branch: 'branch-12' }] });
    await sendable(pane);
    expect(within(pane).queryByText('Looking for the branch…')).toBeNull();
  });

  it('asks for a review, with no edits, when the user is only asked to review it', async () => {
    const pane = await start(listing({}), /New header/);

    expect(promptText(within(pane).getByRole('textbox', { name: 'Prompt' }))).toMatch(/Merge request #4: New header[^]*Review it[^]*Don't edit, push or post anything/);
  });

  it('replaces the prompt it filled in without asking, until the user edits it', async () => {
    const main = listing({});
    await start(main, /Add retries/);
    const startOnHeader = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'My merge requests' }));
      const view = screen.getByRole('dialog', { name: 'My merge requests' });
      fireEvent.click(await within(view).findByRole('button', { name: /New header/ }));
      fireEvent.click(within(view).getByRole('button', { name: 'Start Session' }));
    };
    await startOnHeader();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    const prompt = await screen.findByRole('textbox', { name: 'Prompt' });
    expect(promptText(prompt)).toContain('Merge request #4');

    typeIn(prompt, 'Mine now');
    await startOnHeader();
    expect(await screen.findByRole('alertdialog', { name: 'Replace your unsent prompt?' })).toBeTruthy();
  });

  it('leaves the prompt it filled in, and its branch, out of a Session started from elsewhere', async () => {
    const other: Project = { ...project, id: 2, name: 'web', forge: { state: 'unsupported', checking: false } };
    const issue = { account: github, number: 15, title: 'Add CSV export', url: 'https://github.com/theholocoder/loom/issues/15', repository: 'theholocoder/loom', author: 'octocat', createdAt: 1, updatedAt: 1, labels: [] };
    const main = new FakeMain({ projects: [project, other] }, { 'forge.myMergeRequests': () => listed, 'forge.myIssues': () => ({ accounts: [github], issues: [issue], failures: [] }), 'projects.branches': () => ({ ...branches, existing: [{ name: 'branch-12', remote: true }] }) });
    await start(main, /Add retries/);

    fireEvent.click(screen.getByRole('button', { name: 'My issues' }));
    fireEvent.click(await screen.findByRole('button', { name: /Add CSV export/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Start Session' }));
    const fromIssue = await screen.findByRole('main', { name: 'New Session' });
    expect(promptText(within(fromIssue).getByRole('textbox', { name: 'Prompt' }))).toBe('');
    expect(picked(fromIssue)).toBe('New worktree');

    fireEvent.click(screen.getByRole('button', { name: 'My merge requests' }));
    fireEvent.click(await screen.findByRole('button', { name: /Add retries/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Start Session' }));
    fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Projects' }));
    fireEvent.click(dialog.getByRole('button', { name: /^(WE)?web/ }));
    fireEvent.click(dialog.getByRole('button', { name: 'Start a Session' }));
    const fromProject = await screen.findByRole('main', { name: 'New Session' });
    expect(pickedProject(fromProject)).toBe('web');
    expect(promptText(within(fromProject).getByRole('textbox', { name: 'Prompt' }))).toBe('');
  });

  it('asks before it replaces an unsent prompt', async () => {
    const main = listing({ existing: [{ name: 'branch-12', remote: true }] });
    const view = openScreen(main);
    fireEvent.click(await within(view).findByRole('button', { name: /Add retries/ }));
    fireEvent.click(within(view).getByRole('button', { name: 'Close My merge requests' }));
    fireEvent.click(newSessionButton());
    typeIn(screen.getByRole('textbox', { name: 'Prompt' }), 'Half a thought');

    fireEvent.click(screen.getByRole('button', { name: 'My merge requests' }));
    const again = screen.getByRole('dialog', { name: 'My merge requests' });
    fireEvent.click(await within(again).findByRole('button', { name: /Add retries/ }));
    fireEvent.click(await within(again).findByRole('button', { name: 'Start Session' }));
    const asked = await screen.findByRole('alertdialog', { name: 'Replace your unsent prompt?' });
    expect(promptText(screen.getByRole('textbox', { name: 'Prompt', hidden: true }))).toBe('Half a thought');

    fireEvent.click(within(asked).getByRole('button', { name: 'Replace' }));
    const pane = await screen.findByRole('main', { name: 'New Session' });
    await waitFor(() => expect(promptText(within(pane).getByRole('textbox', { name: 'Prompt' }))).toContain('Merge request #12'));
    expect(picked(pane)).toBe('Existing branch');
  });

  it("says why it can't, for a repository that isn't a Project or a branch in a fork", async () => {
    const forked = { ...retries, fromFork: true };
    const view = openScreen(new FakeMain({ projects: [project] }, { 'forge.myMergeRequests': () => ({ ...listed, mergeRequests: [forked, elsewhere] }) }));

    fireEvent.click(await within(view).findByRole('button', { name: /Add retries/ }));
    expect(within(view).getByText("Its branch is in a fork, so Loom can't start a Session on it.")).toBeTruthy();
    expect(within(view).queryByRole('button', { name: 'Start Session' })).toBeNull();
    fireEvent.click(within(view).getByRole('button', { name: /Fix login/ }));
    expect(within(view).getByText("acme/api isn't a Project: add it to start a Session on this.")).toBeTruthy();
    expect(within(view).queryByRole('button', { name: 'Start Session' })).toBeNull();
  });

  it.each([
    ['a Session links it', 'waiting', 'Open Session'],
    ['only an archived Session links it', 'archived', 'Start Session'],
    ['no Session links it', undefined, 'Start Session'],
  ] as const)('fills one button when %s', async (_when, status, filled) => {
    const sessions = status ? [session(1, { status, mergeRequest: { number: 12, url: retries.url } })] : [];
    const view = openScreen(new FakeMain({ projects: [project], sessions }, { 'forge.myMergeRequests': () => listed }));
    fireEvent.click(await within(view).findByRole('button', { name: /Add retries/ }));

    expect([...view.querySelectorAll('.mr-foot .primary')].map((button) => button.textContent)).toEqual([filled]);
    expect(within(view).queryAllByRole('button', { name: 'Open Session' })).toHaveLength(status ? 1 : 0);
    expect(within(view).getByRole('button', { name: 'Start Session' })).toBeTruthy();
  });

  it("shows a review that asks for changes without the Changes Panel's class", async () => {
    const entries: Timeline['entries'] = [{ type: 'review', author: 'bob', verdict: 'changes-requested', body: 'A few things', url: `${retries.url}#r1`, comments: [] }];
    const view = openScreen(new FakeMain({ projects: [project] }, { 'forge.myMergeRequests': () => listed, 'forge.mergeRequest': () => details, 'forge.mergeRequestTimeline': () => ({ entries }) }));
    fireEvent.click(await within(view).findByRole('button', { name: /Add retries/ }));

    await within(view).findByText('A few things');
    const verdict = [...view.querySelectorAll('.chip.verdict')].find((chip) => chip.textContent === 'Changes requested');
    expect(verdict?.classList.contains('changes-requested')).toBe(true);
    expect(view.querySelector('.changes')).toBeNull();
  });
});
