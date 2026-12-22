import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { ForgeAccount, IssueDetails, Timeline, MyIssue, MyIssues, Project, Session } from '../../src/shared/api';
import { pickedProject } from './new-session';
import { FakeMain } from './fake-main';

afterEach(cleanup);

const github: ForgeAccount = { kind: 'github', host: 'github.com', user: 'octocat', environmentId: 'native' };
const gitlab: ForgeAccount = { kind: 'gitlab', host: 'gitlab.example.org', user: 'octocat', environmentId: 'native' };

const project = (id: number, name: string): Project => ({
  id,
  name,
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: `/home/dev/${name}` },
  forge: { state: 'available', checking: false, kind: 'github', host: 'github.com', repository: 'theholocoder/loom' },
});

const loom = project(1, 'loom');
const loomToo = project(2, 'loom-too');

const issue = (over: Partial<MyIssue> & Pick<MyIssue, 'number' | 'title'>): MyIssue => ({
  account: github,
  url: `https://github.com/theholocoder/loom/issues/${over.number}`,
  repository: 'theholocoder/loom',
  author: 'octocat',
  createdAt: 1_000,
  updatedAt: 1_000,
  labels: [],
  ...over,
});

const loginBug = issue({ number: 31, title: 'Fix the login bug', updatedAt: 3_000, labels: ['bug'], milestone: 'v2' });
const darkMode = issue({ number: 7, title: 'Dark mode', updatedAt: 2_000, createdAt: 2_000, labels: ['ui'], author: 'alice' });
const elsewhere = issue({ account: gitlab, number: 150, title: 'Update channels', url: 'https://gitlab.example.org/acme/api/-/work_items/150', repository: 'acme/api', milestone: 'v4' });

const listed: MyIssues = { accounts: [github, gitlab], issues: [darkMode, loginBug, elsewhere], failures: [] };

const details: IssueDetails = { number: 31, url: loginBug.url, title: 'Fix the login bug', state: 'open', labels: ['bug'], author: 'octocat', body: 'Login fails **twice**.', commentCount: 1 };
const timeline: Timeline = { entries: [{ type: 'comment', author: 'bob', body: 'Seen it too.', url: `${loginBug.url}#issuecomment-1`, replies: [] }] };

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
  fireEvent.click(screen.getByRole('button', { name: 'My issues' }));
  return screen.getByRole('dialog', { name: 'My issues' });
}

const titles = (view: HTMLElement) => [...view.querySelectorAll('.my-row-title')].map((t) => t.textContent);

describe('My issues', () => {
  it('lists the issues as one list in the sort picked, each with its Project’s avatar, if it has one', async () => {
    const recent = { ...elsewhere, updatedAt: 2_500 };
    const main = new FakeMain({ projects: [loom] }, { 'forge.myIssues': () => ({ ...listed, issues: [darkMode, loginBug, recent] }) });
    const view = openScreen(main);

    await waitFor(() => expect(titles(view)).toEqual(['Fix the login bug', 'Update channels', 'Dark mode']));
    expect(within(view).queryAllByRole('region')).toEqual([]);
    expect(within(within(view).getByRole('button', { name: /Dark mode/ })).getByTitle('loom').textContent).toBe('LO');
    expect([...view.querySelectorAll('.proj-avatar')].map((avatar) => avatar.textContent)).toEqual(['LO', 'AC', 'LO']);
  });

  it('folds a Project’s group to its count, and keeps it folded when the screen is opened again', async () => {
    const main = new FakeMain({ projects: [loom] }, { 'forge.myIssues': () => listed });
    await main.invoke('settings.set', { groupByProject: true });
    const view = openScreen(main);
    const separator = await within(view).findByRole('button', { name: 'loom' });
    expect(separator.textContent).toBe('loom');

    fireEvent.click(separator);
    expect(separator.textContent).toBe('loom2');
    expect(titles(view)).toEqual(['Update channels']);

    fireEvent.click(screen.getByRole('button', { name: 'My merge requests' }));
    fireEvent.click(screen.getByRole('button', { name: 'My issues' }));
    const again = screen.getByRole('dialog', { name: 'My issues' });
    await waitFor(() => expect(titles(again)).toEqual(['Update channels']));
    fireEvent.click(within(again).getByRole('button', { name: /^loom/ }));
    expect(titles(again)).toEqual(['Fix the login bug', 'Dark mode', 'Update channels']);
  });

  it('lists the issues under their Project when grouped, the rest under Other repositories, their labels and milestone on hover', async () => {
    const main = new FakeMain({ projects: [loom] }, { 'forge.myIssues': () => listed });
    await main.invoke('settings.set', { groupByProject: true });
    const view = openScreen(main);

    const group = await within(view).findByRole('region', { name: 'loom' });
    expect(titles(group)).toEqual(['Fix the login bug', 'Dark mode']);
    expect(within(group).getByRole('button', { name: /Fix the login bug/ }).textContent).toMatch(/loom#31 · octocatOpen$/);
    expect(within(group).getByRole('button', { name: /Fix the login bug/ }).querySelector<HTMLElement>('.my-row-state')?.title).toBe('Open · Milestone v2 · bug');
    expect(within(within(view).getByRole('region', { name: 'Other repositories' })).getByRole('button', { name: /Update channels/ })).toBeTruthy();
  });

  it('searches by title, number, repository and author', async () => {
    const main = new FakeMain({ projects: [loom] }, { 'forge.myIssues': () => listed });
    const view = openScreen(main);
    await within(view).findByRole('button', { name: /Dark mode/ });

    fireEvent.change(within(view).getByRole('searchbox', { name: 'Search issues' }), { target: { value: '#150' } });
    expect(titles(view)).toEqual(['Update channels']);
    fireEvent.change(within(view).getByRole('searchbox', { name: 'Search issues' }), { target: { value: 'alice' } });
    expect(titles(view)).toEqual(['Dark mode']);
    fireEvent.change(within(view).getByRole('searchbox', { name: 'Search issues' }), { target: { value: 'nothing like it' } });
    expect(within(view).getByText('No issue matches.')).toBeTruthy();
  });

  it('filters by label and milestone, and keeps the filters', async () => {
    const main = new FakeMain({ projects: [loom] }, { 'forge.myIssues': () => listed });
    const view = openScreen(main);
    await within(view).findByRole('button', { name: /Dark mode/ });

    fireEvent.click(within(view).getByRole('button', { name: 'Filters' }));
    const filters = screen.getByRole('dialog', { name: 'Filters' });
    fireEvent.click(within(within(filters).getByRole('group', { name: 'Labels' })).getByRole('checkbox', { name: 'ui' }));
    await waitFor(() => expect(titles(view)).toEqual(['Dark mode']));
    expect(main.calls('settings.set')).toContainEqual({ myIssues: { labels: ['ui'] } });

    fireEvent.click(within(filters).getByRole('button', { name: 'Clear filters' }));
    fireEvent.click(within(within(filters).getByRole('group', { name: 'Milestone' })).getByRole('checkbox', { name: 'No milestone' }));
    await waitFor(() => expect(titles(view)).toEqual(['Dark mode']));
    fireEvent.click(within(within(filters).getByRole('group', { name: 'Milestone' })).getByRole('checkbox', { name: 'v4' }));
    await waitFor(() => expect(titles(view)).toEqual(['Dark mode', 'Update channels']));
    expect(main.calls('settings.set')).toContainEqual({ myIssues: { milestones: ['', 'v4'] } });
  });

  it('starts from the sort and filters it kept', async () => {
    const main = new FakeMain({ projects: [loom] }, { 'forge.myIssues': () => listed });
    await main.invoke('settings.set', { myIssues: { sort: 'newest', milestones: ['v2', 'v4'] } });
    const view = openScreen(main);

    await waitFor(() => expect(titles(view)).toEqual(['Fix the login bug', 'Update channels']));
  });

  it("names an account it couldn't read, and shows the others'", async () => {
    const main = new FakeMain({ projects: [loom] }, { 'forge.myIssues': () => ({ ...listed, issues: [loginBug], failures: [{ ...gitlab, error: '401 Unauthorized' }] }) });
    const view = openScreen(main);

    expect((await within(view).findByRole('alert')).textContent).toContain("Couldn't read the issues of octocat on gitlab.example.org: 401 Unauthorized");
    expect(titles(view)).toEqual(['Fix the login bug']);
  });

  it('shows the selected issue beside the list, read from its account, and opens it on the Forge', async () => {
    const main = new FakeMain({ projects: [loom] }, { 'forge.myIssues': () => listed, 'forge.issue': () => details, 'forge.issueTimeline': () => timeline });
    const view = openScreen(main);

    fireEvent.click(await within(view).findByRole('button', { name: /Fix the login bug/ }));

    expect(await within(view).findByText('twice')).toBeTruthy();
    expect(within(view).getByText('Seen it too.')).toBeTruthy();
    expect(main.calls('forge.issue')).toEqual([{ account: github, repository: 'theholocoder/loom', number: 31 }]);
    fireEvent.click(within(view).getByRole('button', { name: 'Open on GitHub' }));
    await waitFor(() => expect(main.calls('links.open')).toContainEqual({ url: loginBug.url }));
  });

  it('starts a Session from the issue, in the first Project of its repository', async () => {
    const main = new FakeMain({ projects: [loom, loomToo] }, { 'forge.myIssues': () => listed, 'forge.issue': () => details });
    const view = openScreen(main);
    fireEvent.click(await within(view).findByRole('button', { name: /Fix the login bug/ }));
    await within(view).findByText('twice');

    fireEvent.click(within(view).getByRole('button', { name: 'Start Session' }));

    const pane = await screen.findByRole('main', { name: 'New Session' });
    expect(pickedProject(pane)).toBe('loom');
    expect(within(pane).getByTitle(loginBug.url).textContent).toContain('#31 Fix the login bug');
    fireEvent.click(within(pane).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(main.calls('sessions.start')).toEqual([expect.objectContaining({ projectId: 1, issue: { number: 31, title: 'Fix the login bug', body: 'Login fails **twice**.', url: loginBug.url } })]));
  });

  it("says why it offers no Start Session for an issue outside every Project's repository", async () => {
    const main = new FakeMain({ projects: [loom] }, { 'forge.myIssues': () => listed, 'forge.issue': () => ({ ...details, number: 150, url: elsewhere.url, title: 'Update channels' }) });
    const view = openScreen(main);

    fireEvent.click(await within(view).findByRole('button', { name: /Update channels/ }));

    await within(view).findByRole('button', { name: 'Open on GitLab' });
    expect(within(view).queryByRole('button', { name: 'Start Session' })).toBeNull();
    expect(within(view).getByText("acme/api isn't a Project: add it to start a Session on this.")).toBeTruthy();
  });

  it('opens the Session that links the issue, or picks one of several, active ones first', async () => {
    const link = { number: 31, url: loginBug.url };
    const sessions = [session(1, { issue: link, status: 'archived', updatedAt: 9, title: 'Old try' }), session(2, { issue: link, updatedAt: 5, title: 'Login fix' })];
    const main = new FakeMain({ projects: [loom], sessions }, { 'forge.myIssues': () => listed, 'forge.issue': () => details });
    const view = openScreen(main);

    fireEvent.click(await within(view).findByRole('button', { name: /Fix the login bug/ }));
    fireEvent.click(await within(view).findByRole('button', { name: 'Open Session…' }));
    const menu = screen.getByRole('menu', { name: 'Sessions linking it' });
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Login fix', 'Old try · Archived']);

    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Login fix' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'My issues' })).toBeNull());
  });

  it('matches a Session linked through the older GitLab issue address', async () => {
    const main = new FakeMain({ projects: [loom], sessions: [session(1, { issue: { number: 150, url: 'https://gitlab.example.org/acme/api/-/issues/150' } })] }, { 'forge.myIssues': () => listed });
    const view = openScreen(main);

    fireEvent.click(await within(view).findByRole('button', { name: /Update channels/ }));
    expect(within(view).getByRole('button', { name: 'Open Session' })).toBeTruthy();
  });
});
