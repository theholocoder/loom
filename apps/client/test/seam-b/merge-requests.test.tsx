import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { MergeRequestDetails, Timeline, Project, Session, TranscriptItem } from '../../src/shared/api';
import { Dates, ownLocale } from '../../src/shared/dates';
import { FakeMain } from './fake-main';
import { openFromSidebar } from './sidebar';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function renderApp(main: FakeMain) {
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  return main;
}

const gitlab: Project = {
  id: 1,
  name: 'billing-api',
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/billing-api' },
  forge: { state: 'available', checking: false, kind: 'gitlab', repository: 'acme/billing-api' },
};
const url = 'https://gitlab.com/acme/billing-api/-/merge_requests/12';

function session(fields: Partial<Session> = {}): Session {
  return {
    id: 1,
    projectId: 1,
    title: 'Fix login',
    workingCopy: { kind: 'worktree', path: '/home/dev/loom/worktrees/fix-login' },
    agent: 'OpenCode',
    status: 'waiting',
    waitingReason: 'finished',
    branch: 'loom/fix-login',
    unread: false,
    createdAt: 1,
    updatedAt: 1,
    ...fields,
  };
}

const polled = (lastPollAt: number) => session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open', babysit: { stale: false, lastPollAt } });

const activity: Timeline = {
  entries: [
    { type: 'review', author: 'erin', verdict: 'changes-requested', body: 'Needs work', at: 1000, url: `${url}#note_1`, comments: [{ author: 'erin', body: 'Off by one', path: 'src/a.ts', line: 3, url: `${url}#note_3`, replies: [{ author: 'dave', body: 'Fixed', at: 1200, url: `${url}#note_4` }] }] },
    { type: 'event', kind: 'mention', actor: 'dave', text: 'mentioned in issue', link: { label: '#7', url: 'https://gitlab.example.org/acme/loom/-/issues/7' }, at: 1500 },
    { type: 'comment', author: 'carol', body: '**Ship it**', at: 2000, url: `${url}#note_2`, replies: [] },
    { type: 'review', author: 'frank', verdict: 'approved', body: '', url, comments: [] },
  ],
};

function open(main: FakeMain) {
  renderApp(main);
  openFromSidebar('Fix login');
  return { header: screen.getByRole('region', { name: 'Session header' }), log: screen.getByRole('log', { name: 'Conversation' }) };
}

const glance = () => screen.getByRole('group', { name: 'Session at a glance' });

function panel(chip?: string): HTMLElement {
  if (!screen.queryByRole('tabpanel', { name: 'Merge request' })) fireEvent.click(within(glance()).getByRole('button', { name: chip ?? /^Merge request [#!]\d+$/ }));
  return screen.getByRole('tabpanel', { name: 'Merge request' });
}

function openAtActivity(): { shown: HTMLElement; answer: (read: Timeline) => void } {
  let answer: ((read: Timeline) => void) | undefined;
  const reviews = { reviews: 1, comments: 2, changesRequested: true };
  open(
    new FakeMain(
      { projects: [gitlab], sessions: [session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open', babysit: { stale: false, reviews } })] },
      { 'sessions.mergeRequest': () => details(), 'sessions.mergeRequestTimeline': () => new Promise<Timeline>((resolve) => (answer = resolve)) },
    ),
  );
  fireEvent.click(within(glance()).getByRole('button', { name: '1 review, changes requested: show them' }));
  return { shown: screen.getByRole('tabpanel', { name: 'Merge request' }), answer: (read) => answer!(read) };
}

function details(fields: Partial<MergeRequestDetails> = {}): MergeRequestDetails {
  return {
    number: 12,
    url,
    title: 'Fix the login bug',
    state: 'open',
    draft: false,
    sourceBranch: 'loom/fix-login',
    targetBranch: 'main',
    head: 'abc123',
    author: 'dave',
    description: '',
    reviewers: [],
    commits: 3,
    files: 3,
    added: 67,
    removed: 1,
    ci: {
      status: 'failed',
      checks: [
        { name: 'test', state: 'failed', url: 'https://ci/1' },
        { name: 'lint', state: 'passed' },
      ],
    },
    branch: 'mergeable',
    approval: { needs: 'nothing' },
    reviews: [
      { author: 'frank', verdict: 'approved', url },
      { author: 'erin', verdict: 'changes-requested', at: 1000, url: `${url}#note_1` },
    ],
    ...fields,
  };
}

function pickMore(shown: HTMLElement, name: string) {
  fireEvent.click(within(shown).getByRole('button', { name: 'More Merge request actions' }));
  fireEvent.click(within(screen.getByRole('menu', { name: 'Merge request actions' })).getByRole('menuitem', { name }));
}

const green: Partial<MergeRequestDetails> = { ci: { status: 'passed', checks: [{ name: 'lint', state: 'passed' }] }, reviews: [] };

const footer = (shown: HTMLElement) => [...shown.querySelectorAll('.mr-foot button')].map((b) => `${b.textContent || b.getAttribute('aria-label')}${b.classList.contains('primary') ? '*' : ''}`);

describe("the Session's Merge request", () => {
  it('shows a timeline card "Merge request !12 opened · Open" that opens it', async () => {
    const main = new FakeMain({ projects: [gitlab], sessions: [session({ mergeRequest: { number: 12, url } })] });
    const items: TranscriptItem[] = [
      { kind: 'user', id: 0, text: 'Open the MR' },
      { kind: 'merge-request', id: 1, number: 12, url },
    ];
    main.publish('transcript', items, { sessionId: 1 });
    const { log } = open(main);

    const card = within(log).getByRole('note');
    expect(card.textContent).toBe('Merge request !12 opened·Open');
    fireEvent.click(within(card).getByRole('button', { name: 'Open' }));
    await waitFor(() => expect(main.calls('links.open')).toEqual([{ url }]));
  });

  it("shows why the agent's tool couldn't link one", () => {
    const main = new FakeMain({ projects: [gitlab], sessions: [session()] });
    main.publish('transcript', [{ kind: 'merge-request-refused', id: 0, mergeRequest: '41', reason: 'That Merge request is closed: only an open one can be linked.' }], { sessionId: 1 });
    const { log } = open(main);
    expect(within(log).getByRole('note').textContent).toBe("Couldn't link Merge request 41: That Merge request is closed: only an open one can be linked.");
  });

  it('shows in the Glance strip once linked, showing its Panel: opening it, asking the agent to update it, or linking another', async () => {
    const main = new FakeMain({ projects: [gitlab], sessions: [session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open' })] }, { 'sessions.mergeRequest': () => details() });
    open(main);
    expect(within(glance()).getByRole('button', { name: 'Merge request !12' }).textContent).toBe('!12');
    const shown = panel();
    expect(within(shown).getByRole('heading', { level: 2 }).textContent).toBe('Merge request !12');
    expect(await within(shown).findByRole('heading', { name: 'Fix the login bug' })).toBeTruthy();
    expect(within(shown).queryByRole('button', { name: 'Create Merge request' })).toBeNull();

    pickMore(shown, 'Open on GitLab');
    await waitFor(() => expect(main.calls('links.open')).toEqual([{ url }]));
    pickMore(shown, 'Link Merge request…');
    expect(within(shown).getByRole('form', { name: 'Link Merge request' })).toBeTruthy();
    pickMore(shown, 'Update Merge request');
    await waitFor(() => expect(main.calls('sessions.requestMergeRequest')).toEqual([{ id: 1 }]));
  });

  it('shows its state, branches, title, author, commits and changes, its checks, and its reviews and comments', async () => {
    const main = new FakeMain({ projects: [gitlab], sessions: [session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open' })] }, { 'sessions.mergeRequest': () => details(), 'sessions.mergeRequestTimeline': () => activity });
    open(main);
    const shown = panel();
    await within(shown).findByRole('heading', { name: 'Fix the login bug' });
    expect(main.calls('sessions.mergeRequest')).toEqual([{ id: 1 }]);

    const head = shown.querySelector('.mr-head')!;
    expect(head.querySelector('.mr-meta')!.textContent).toBe('Open!12loom/fix-login→main');
    expect(head.querySelectorAll('.mr-meta')[1]!.textContent).toBe('by dave3 commitsabc1233 files+67−1');
    const checks = within(shown).getByRole('region', { name: 'Ready to merge?' });
    expect(within(checks).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['testFailedDetails', 'lintPassed']);
    expect(checks.textContent).toContain('1 failed, 1 passed');
    fireEvent.click(within(checks).getByRole('button', { name: 'Details of test' }));
    await waitFor(() => expect(main.calls('links.open')).toEqual([{ url: 'https://ci/1' }]));

    const reviews = within(shown).getByRole('region', { name: 'Activity' });
    await within(reviews).findByRole('listitem', { name: 'Comment by carol' });
    const all = [...reviews.querySelector('ul')!.children] as HTMLElement[];
    expect(all.map((li) => li.getAttribute('aria-label') ?? li.querySelector('.what')!.textContent)).toEqual(['Review by erin: Changes requested', 'dave mentioned in issue #7', 'Comment by carol', 'Review by frank: Approved']);
    const reply = within(within(all[0]!).getByRole('list', { name: 'Replies to erin' })).getByRole('listitem', { name: 'Reply by dave' });
    expect(reply.textContent).toContain('Fixed');
    fireEvent.click(within(all[1]!).getByRole('button', { name: '#7' }));
    await waitFor(() => expect(main.calls('links.open')).toContainEqual({ url: 'https://gitlab.example.org/acme/loom/-/issues/7' }));
    const entries = [all[0]!, all[2]!];
    expect(entries[0]!.textContent).toContain('Needs work');
    expect(within(entries[0]!).getByRole('button', { name: 'src/a.ts:3' })).toBeTruthy();
    expect(entries[0]!.textContent).toContain('Off by one');
    expect(within(entries[1]!).getByText('Ship it').tagName).toBe('STRONG');
    fireEvent.click(within(entries[1]!).getByRole('button', { name: 'Open the comment by carol' }));
    await waitFor(() => expect(main.calls('links.open')).toContainEqual({ url: `${url}#note_2` }));
  });

  it('shows its reviewers, and its description as the Forge renders it: Markdown, its mermaid diagrams drawn, its HTML comments hidden, as in its comments', async () => {
    const description = ['<!-- Say what this changes. -->', '## What', '', 'Invoices use the **billing** currency.', '', '```mermaid', 'flowchart LR', '  showInvoice --> currencyFor', '```'].join('\n');
    const main = new FakeMain({ projects: [gitlab], sessions: [session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open' })] }, { 'sessions.mergeRequest': () => details({ reviewers: ['erin', 'frank'], description }), 'sessions.mergeRequestTimeline': () => ({ entries: [{ type: 'comment', author: 'carol', body: '<!-- coverage-bot -->\nCoverage **91%**', at: 2000, url: `${url}#note_2`, replies: [] }] }) });
    open(main);
    const shown = panel();
    await within(shown).findByRole('heading', { name: 'Fix the login bug' });

    expect(shown.querySelector('.mr-head')!.querySelectorAll('.mr-meta')[1]!.textContent).toBe('by daveReviewersERerinFRfrank3 commitsabc1233 files+67−1');
    const section = within(shown).getByRole('region', { name: 'Description' });
    expect(within(section).getByRole('heading', { name: 'What' })).toBeTruthy();
    expect(within(section).getByText('billing').tagName).toBe('STRONG');
    expect(section.textContent).not.toContain('Say what this changes');
    const diagram = await within(section).findByRole('img', { name: 'Diagram' });
    expect(diagram.querySelector('svg')!.textContent).toContain('currencyFor');
    expect(within(section).queryByRole('button', { name: 'Copy code' })).toBeNull();
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } });
    fireEvent.contextMenu(diagram);
    fireEvent.click(within(screen.getByRole('menu', { name: 'Context menu' })).getByRole('menuitem', { name: 'Copy code' }));
    await waitFor(() => expect(copied).toEqual(['flowchart LR\n  showInvoice --> currencyFor']));
    const reviews = within(shown).getByRole('region', { name: 'Activity' });
    expect((await within(reviews).findByRole('listitem', { name: 'Comment by carol' })).querySelector('.rb')!.textContent).toBe('Coverage 91%');
  });

  it('shows the short hash of its head commit, says in the refresh tooltip when it was read, and spins the refresh icon while reading it again', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const at = new Date(2026, 10, 10, 14, 32, 5).getTime();
    vi.setSystemTime(at);
    const dates = new Dates(ownLocale());
    let reading: ((value: MergeRequestDetails) => void) | undefined;
    const main = new FakeMain({ projects: [gitlab], sessions: [session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open' })] }, {
      'sessions.mergeRequest': () => (main.calls('sessions.mergeRequest').length === 1 ? details({ head: '0123456789abcdef' }) : new Promise<MergeRequestDetails>((resolve) => (reading = resolve))),
    });
    open(main);
    const shown = panel();
    await within(shown).findByRole('heading', { name: 'Fix the login bug' });

    const hash = within(shown).getByText('0123456');
    expect(hash.closest('button')!.getAttribute('title')).toBe('Copy the head commit 0123456789abcdef');
    const refresh = within(shown).getByRole('button', { name: 'Refresh the Merge request' });
    const checked = `Checked ${dates.exactly(at, at)}`;
    expect(checked).toContain('32:05');
    expect(refresh.getAttribute('title')).toBe(checked);
    expect(shown.textContent).not.toContain('Checked');
    expect(refresh.getAttribute('aria-busy')).toBeNull();
    act(() => vi.advanceTimersByTime(2 * 60_000));
    expect(refresh.getAttribute('title')).toBe(checked);

    fireEvent.click(refresh);
    await waitFor(() => expect(refresh.getAttribute('aria-busy')).toBe('true'));
    expect(refresh.getAttribute('title')).toBe('Reading it from GitLab…');
    expect(within(shown).getByText('0123456')).toBeTruthy();

    await act(async () => reading!(details({ head: 'fedcba9876543210' })));
    await waitFor(() => expect(refresh.getAttribute('aria-busy')).toBeNull());
    expect(within(shown).getByText('fedcba9')).toBeTruthy();
    expect(refresh.getAttribute('title')).toBe(`Checked ${dates.exactly(at + 2 * 60_000, at)}`);
  });

  it('copies its branches and its head commit from the header', async () => {
    const clipboard: string[] = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => void clipboard.push(text) } });
    const main = new FakeMain({ projects: [gitlab], sessions: [session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open' })] }, { 'sessions.mergeRequest': () => details({ head: '0123456789abcdef' }) });
    open(main);
    const shown = panel();
    await within(shown).findByRole('heading', { name: 'Fix the login bug' });

    const source = within(shown).getByRole('button', { name: 'Copy the branch loom/fix-login' });
    expect(source.textContent).toBe('loom/fix-login');
    fireEvent.click(source);
    await waitFor(() => expect(source.getAttribute('aria-label')).toBe('Copied loom/fix-login'));
    fireEvent.click(within(shown).getByRole('button', { name: 'Copy the branch main' }));
    const hash = within(shown).getByRole('button', { name: 'Copy the head commit 0123456789abcdef' });
    expect(hash.textContent).toBe('0123456');
    fireEvent.click(hash);
    await waitFor(() => expect(clipboard).toEqual(['loom/fix-login', 'main', '0123456789abcdef']));
  });

  it("shows a diagram it can't draw as its code, saying why, and says when there is no description", async () => {
    let description = '```mermaid\nflowchart LR\n  a -->\n```';
    const main = new FakeMain({ projects: [gitlab], sessions: [session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open' })] }, { 'sessions.mergeRequest': () => details({ description }) });
    open(main);
    const shown = panel();
    const section = within(shown).getByRole('region', { name: 'Description' });
    expect((await within(section).findByRole('note')).textContent).toBe("Couldn't draw this diagram: Parse error on line 2: Expecting 'NODE_STRING', got 'EOF'");
    expect(within(section).getByRole('button', { name: 'Copy code' })).toBeTruthy();
    expect(section.textContent).toContain('a -->');
    expect(within(shown).getByText('by dave').closest('.mr-meta')!.textContent).not.toContain('Reviewer');

    description = '  ';
    fireEvent.click(within(shown).getByRole('button', { name: 'Refresh the Merge request' }));
    await waitFor(() => expect(section.textContent).toBe('DescriptionNo description.'));
  });

  it('takes the checks Babysit last saw over its own read, and reads it again after each poll', async () => {
    const main = new FakeMain({ projects: [gitlab], sessions: [session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open', babysit: { ci: { status: 'passed', checks: [{ name: 'rspec', state: 'passed' }] }, lastPollAt: 5, stale: false } })] }, { 'sessions.mergeRequest': () => details() });
    open(main);
    const shown = panel();
    await within(shown).findByRole('heading', { name: 'Fix the login bug' });
    const checks = within(shown).getByRole('region', { name: 'Ready to merge?' });
    fireEvent.click(within(checks).getByRole('button', { name: /^Checks/ }));
    expect(within(checks).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['rspecPassed']);

    act(() => main.publish('sessions', [session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open', babysit: { ci: { status: 'passed', checks: [] }, lastPollAt: 6, stale: false } })]));
    await waitFor(() => expect(main.calls('sessions.mergeRequest')).toHaveLength(2));
  });

  it('folds the checks into one line once all of them passed, unfolding on a click, and folds them again each time they all pass anew', async () => {
    const passed = { status: 'passed' as const, checks: [{ name: 'rspec', state: 'passed' as const }, { name: 'lint', state: 'passed' as const }] };
    const watching = (ci: NonNullable<Session['babysit']>['ci'], lastPollAt: number) => session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open', babysit: { ci, lastPollAt, stale: false } });
    const main = new FakeMain({ projects: [gitlab], sessions: [watching(passed, 5)] }, { 'sessions.mergeRequest': () => details() });
    open(main);
    const shown = panel();
    await within(shown).findByRole('heading', { name: 'Fix the login bug' });
    const checks = within(shown).getByRole('region', { name: 'Ready to merge?' });
    const fold = within(checks).getByRole('button', { name: /^Checks/ });
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    expect(within(checks).queryAllByRole('listitem')).toEqual([]);

    fireEvent.click(fold);
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    expect(within(checks).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['rspecPassed', 'lintPassed']);

    act(() => main.publish('sessions', [watching({ status: 'pending', checks: [{ name: 'rspec', state: 'pending' }, { name: 'lint', state: 'passed' }] }, 6)]));
    await waitFor(() => expect(within(checks).queryByRole('button', { name: /^Checks/ })).toBeNull());
    expect(within(checks).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['rspecPending', 'lintPassed']);

    act(() => main.publish('sessions', [watching(passed, 7)]));
    const folded = await within(checks).findByRole('button', { name: /^Checks/ });
    expect(folded.getAttribute('aria-expanded')).toBe('false');
    expect(within(checks).queryAllByRole('listitem')).toEqual([]);
  });

  it("says when the checks couldn't be read, showing the rest of it, and warns of it before merging", async () => {
    const main = new FakeMain({ projects: [gitlab], sessions: [session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open' })] }, { 'sessions.mergeRequest': () => details({ ci: { error: "glab api failed: it wasn't found" }, reviews: [] }) });
    open(main);
    const shown = panel();
    await within(shown).findByRole('heading', { name: 'Fix the login bug' });
    const checks = within(shown).getByRole('region', { name: 'Ready to merge?' });
    expect(within(checks).getByRole('alert').textContent).toContain("Couldn't read the checks from GitLab: glab api failed: it wasn't found");
    expect(checks.textContent).not.toContain('No CI checks');

    fireEvent.click(within(shown).getByRole('button', { name: 'Squash and merge' }));
    expect([...screen.getByRole('alertdialog').querySelectorAll('.warnline')].map((line) => line.textContent)).toEqual(["Loom couldn't read the CI checks.", 'Merge anyway?']);
  });

  it("says so too when it was Babysit that couldn't read the checks", async () => {
    const watched = (babysit: Session['babysit']) => session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open', babysit });
    const main = new FakeMain({ projects: [gitlab], sessions: [watched({ ci: { status: 'passed', checks: [{ name: 'rspec', state: 'passed' }] }, lastPollAt: 5, stale: false })] }, { 'sessions.mergeRequest': () => details() });
    open(main);
    const shown = panel();
    await within(shown).findByRole('heading', { name: 'Fix the login bug' });
    const checks = within(shown).getByRole('region', { name: 'Ready to merge?' });
    expect(within(checks).queryByRole('alert')).toBeNull();

    act(() => main.publish('sessions', [watched({ ci: { error: "it wasn't found" }, lastPollAt: 6, stale: false })]));
    expect(within(checks).getByRole('alert').textContent).toContain("Couldn't read the checks from GitLab: it wasn't found");
    expect(within(checks).queryAllByRole('listitem')).toEqual([]);

    const chip = within(glance()).getByRole('button', { name: 'CI unknown' });
    fireEvent.click(chip);
    const popover = screen.getByRole('dialog', { name: 'CI checks' });
    expect(popover.textContent).toContain("Couldn't read the checks");
    expect(popover.textContent).not.toContain('No CI checks');
  });

  it("says why it couldn't be read, keeping what it read before, and reads it again on Try again", async () => {
    let fail = false;
    const main = new FakeMain({ projects: [gitlab], sessions: [session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open' })] }, {
      'sessions.mergeRequest': () => {
        if (fail) throw new Error('glab mr view exited with code 1: 502');
        return details();
      },
    });
    open(main);
    const shown = panel();
    await within(shown).findByRole('heading', { name: 'Fix the login bug' });

    fail = true;
    fireEvent.click(within(shown).getByRole('button', { name: 'Refresh the Merge request' }));
    expect((await within(shown).findByRole('alert')).textContent).toBe("Couldn't read it from GitLab: glab mr view exited with code 1: 502 Try again");
    expect(within(shown).getByRole('heading', { name: 'Fix the login bug' })).toBeTruthy();
    fail = false;
    fireEvent.click(within(shown).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(within(shown).queryByRole('alert')).toBeNull());
  });

  it('reads the activity again when the Merge request was updated, not on every poll of Babysit', async () => {
    let updatedAt = 1000;
    const main = new FakeMain({ projects: [gitlab], sessions: [polled(1)] }, { 'sessions.mergeRequest': () => details({ updatedAt }), 'sessions.mergeRequestTimeline': () => ({ ...activity, updatedAt }) });
    open(main);
    await within(panel()).findByRole('listitem', { name: 'Comment by carol' });

    act(() => main.publish('sessions', [polled(2)]));
    await waitFor(() => expect(main.calls('sessions.mergeRequest')).toHaveLength(2));
    expect(main.calls('sessions.mergeRequestTimeline')).toHaveLength(1);

    updatedAt = 2000;
    act(() => main.publish('sessions', [polled(3)]));
    await waitFor(() => expect(main.calls('sessions.mergeRequestTimeline')).toHaveLength(2));
  });

  it('reads the activity again on the next poll of Babysit when it failed, and only then', async () => {
    let offline = true;
    const main = new FakeMain(
      { projects: [gitlab], sessions: [polled(1)] },
      {
        'sessions.mergeRequest': () => details({ updatedAt: 1000 }),
        'sessions.mergeRequestTimeline': () => {
          if (offline) throw new Error('No network');
          return activity;
        },
      },
    );
    open(main);
    await within(panel()).findByText(/No network/);
    expect(main.calls('sessions.mergeRequestTimeline')).toHaveLength(1);

    offline = false;
    act(() => main.publish('sessions', [polled(2)]));
    await within(panel()).findByRole('listitem', { name: 'Comment by carol' });
    expect(within(panel()).queryByText(/No network/)).toBeNull();

    act(() => main.publish('sessions', [polled(3)]));
    await waitFor(() => expect(main.calls('sessions.mergeRequest')).toHaveLength(3));
    expect(main.calls('sessions.mergeRequestTimeline')).toHaveLength(2);
  });

  it('reads the activity again when the Merge request was updated while the Panel opened, then on the next three polls while it is still behind', async () => {
    const main = new FakeMain({ projects: [gitlab], sessions: [polled(0)] }, { 'sessions.mergeRequest': () => details({ updatedAt: 2000 }), 'sessions.mergeRequestTimeline': () => ({ ...activity, updatedAt: 1000 }) });
    open(main);
    await within(panel()).findByRole('listitem', { name: 'Comment by carol' });
    await waitFor(() => expect(main.calls('sessions.mergeRequestTimeline')).toHaveLength(2));

    for (let poll = 1; poll <= 5; poll++) {
      await act(async () => main.publish('sessions', [polled(poll)]));
      await waitFor(() => expect(main.calls('sessions.mergeRequest')).toHaveLength(1 + poll));
      await waitFor(() => expect(main.calls('sessions.mergeRequestTimeline')).toHaveLength(2 + Math.min(poll, 3)));
    }
  });

  it('reads the activity again when the reviews changed, even if the Merge request says it was not updated', async () => {
    let reviews: MergeRequestDetails['reviews'] = [];
    const main = new FakeMain({ projects: [gitlab], sessions: [polled(1)] }, { 'sessions.mergeRequest': () => details({ updatedAt: 1000, reviews }), 'sessions.mergeRequestTimeline': () => ({ ...activity, updatedAt: 1000 }) });
    open(main);
    await within(panel()).findByRole('listitem', { name: 'Comment by carol' });
    expect(main.calls('sessions.mergeRequestTimeline')).toHaveLength(1);

    reviews = [{ author: 'erin', verdict: 'approved', url }];
    act(() => main.publish('sessions', [polled(2)]));
    await waitFor(() => expect(main.calls('sessions.mergeRequestTimeline')).toHaveLength(2));
  });

  it('reads an activity it has only a part of again on the next three polls, or when asked', async () => {
    const main = new FakeMain({ projects: [gitlab], sessions: [polled(0)] }, { 'sessions.mergeRequest': () => details(), 'sessions.mergeRequestTimeline': () => ({ ...activity, missing: 'unread' }) });
    open(main);
    const tryAgain = await within(panel()).findByRole('button', { name: 'Try again' });

    for (let poll = 1; poll <= 5; poll++) {
      act(() => main.publish('sessions', [polled(poll)]));
      await waitFor(() => expect(main.calls('sessions.mergeRequestTimeline')).toHaveLength(1 + Math.min(poll, 3)));
      await waitFor(() => expect(tryAgain).toHaveProperty('disabled', false));
    }

    fireEvent.click(tryAgain);
    await waitFor(() => expect(main.calls('sessions.mergeRequestTimeline')).toHaveLength(5));
  });

  it("doesn't scroll back to the activity once it is read, when the user scrolled away", async () => {
    const { shown, answer } = openAtActivity();
    const heading = await within(shown).findByRole('heading', { name: 'Activity' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    const scrolled = vi.fn();
    heading.scrollIntoView = scrolled;
    fireEvent.wheel(heading);

    act(() => answer(activity));
    await within(shown).findByRole('listitem', { name: 'Comment by carol' });
    expect(scrolled).not.toHaveBeenCalled();
  });

  it("doesn't take the focus back to the activity once it is read, when the user moved on", async () => {
    const { shown, answer } = openAtActivity();
    await within(shown).findByRole('heading', { name: 'Fix the login bug' });
    const refresh = within(shown).getByRole('button', { name: /Refresh/ });
    refresh.focus();

    act(() => answer(activity));
    await within(shown).findByRole('listitem', { name: 'Comment by carol' });
    expect(document.activeElement).toBe(refresh);
  });

  it("counts others' reviews in the Glance strip and the tab, showing them in the Panel", async () => {
    const reviews = { reviews: 1, comments: 2, changesRequested: true };
    const main = new FakeMain({ projects: [gitlab], sessions: [session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open', babysit: { stale: false, reviews } })] }, { 'sessions.mergeRequest': () => details() });
    open(main);
    const chip = within(glance()).getByRole('button', { name: '1 review, changes requested: show them' });
    expect(chip.textContent).toBe('1 review');
    expect(chip.closest('[data-chip]')).toBe(within(glance()).getByRole('button', { name: 'Merge request !12' }).closest('[data-chip]'));
    expect(chip.querySelector('.tone-pending')).not.toBeNull();

    fireEvent.click(chip);
    const shown = screen.getByRole('tabpanel', { name: 'Merge request' });
    await waitFor(() => expect(document.activeElement).toBe(within(shown).getByRole('heading', { name: 'Activity' })));
    expect(screen.getByRole('tab', { name: 'Merge request' }).getAttribute('aria-description')).toBe('1 review, changes requested');

    act(() => main.publish('sessions', [session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open', babysit: { stale: false, reviews: { reviews: 0, comments: 1, changesRequested: false } } })]));
    expect(within(glance()).getByRole('button', { name: '1 comment: show them' }).textContent).toBe('1 comment');
    act(() => main.publish('sessions', [session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open', babysit: { stale: false, reviews: { reviews: 0, comments: 0, changesRequested: false } } })]));
    expect(within(glance()).queryByRole('button', { name: /show them$/ })).toBeNull();
  });

  it("shows a merged one's state, and just opens it from an archived Session", async () => {
    const main = new FakeMain({ projects: [gitlab], sessions: [session({ status: 'archived', mergeRequest: { number: 12, url }, mergeRequestState: 'merged' })] }, { 'sessions.mergeRequest': () => details({ state: 'merged' }) });
    renderApp(main);
    fireEvent.click(screen.getByRole('button', { name: /Archive/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Fix login' }));
    expect(within(glance()).getByRole('button', { name: 'Merge request !12' }).textContent).toBe('!12Merged');
    const shown = panel();
    await within(shown).findByRole('heading', { name: 'Fix the login bug' });
    expect(shown.querySelector('.mr-meta')!.textContent).toContain('Merged');

    for (const name of ['Update Merge request', 'Link Merge request…']) expect(within(shown).queryByRole('button', { name })).toBeNull();
    expect(within(shown).queryAllByRole('switch')).toEqual([]);
    fireEvent.click(within(shown).getByRole('button', { name: 'Open on GitLab' }));
    await waitFor(() => expect(main.calls('links.open')).toEqual([{ url }]));
  });

  it('asks the agent to create one when none is linked, and offers nothing with the Forge off', () => {
    const main = new FakeMain({ projects: [gitlab], sessions: [session()] });
    open(main);
    expect(within(glance()).getByRole('button', { name: 'No Merge request yet' }).textContent).toBe('Merge request');
    fireEvent.click(within(panel('No Merge request yet')).getByRole('button', { name: 'Create Merge request' }));
    expect(main.calls('sessions.requestMergeRequest')).toEqual([{ id: 1 }]);
    expect(main.calls('sessions.mergeRequest')).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Add a Panel to the Side area' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Changes', 'Skills', 'Terminal', 'Browser']);
    cleanup();

    const off = new FakeMain({ projects: [{ ...gitlab, forge: { state: 'no-remote', checking: false } }], sessions: [session()] });
    open(off);
    expect(within(glance()).queryByRole('button', { name: 'No Merge request yet' })).toBeNull();
  });

  it('links one by hand, showing why the Forge refused it', async () => {
    let refuse = true;
    const main = new FakeMain({ projects: [gitlab], sessions: [session()] }, {
      'sessions.linkMergeRequest': () => {
        if (refuse) throw new Error('That Merge request is closed: only an open one can be linked.');
      },
    });
    open(main);

    fireEvent.click(within(panel('No Merge request yet')).getByRole('button', { name: 'Link Merge request…' }));
    const form = within(panel()).getByRole('form', { name: 'Link Merge request' });
    expect(document.activeElement).toBe(within(form).getByRole('textbox', { name: 'Merge request number or URL' }));
    fireEvent.change(within(form).getByRole('textbox', { name: 'Merge request number or URL' }), { target: { value: ' !41 ' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Link' }));
    expect((await within(form).findByRole('alert')).textContent).toBe('That Merge request is closed: only an open one can be linked.');

    refuse = false;
    fireEvent.change(within(form).getByRole('textbox', { name: 'Merge request number or URL' }), { target: { value: url } });
    fireEvent.click(within(form).getByRole('button', { name: 'Link' }));
    await waitFor(() => expect(within(panel()).queryByRole('form', { name: 'Link Merge request' })).toBeNull());
    expect(main.calls('sessions.linkMergeRequest')).toEqual([
      { id: 1, mergeRequest: '!41' },
      { id: 1, mergeRequest: url },
    ]);
  });

  it('closes the link form on Esc or Cancel', () => {
    open(new FakeMain({ projects: [gitlab], sessions: [session()] }));
    const shown = panel('No Merge request yet');
    fireEvent.click(within(shown).getByRole('button', { name: 'Link Merge request…' }));
    fireEvent.keyDown(within(shown).getByRole('textbox', { name: 'Merge request number or URL' }), { key: 'Escape' });
    expect(within(shown).queryByRole('form', { name: 'Link Merge request' })).toBeNull();
    fireEvent.click(within(shown).getByRole('button', { name: 'Link Merge request…' }));
    fireEvent.click(within(shown).getByRole('button', { name: 'Cancel' }));
    expect(within(shown).queryByRole('form', { name: 'Link Merge request' })).toBeNull();
  });

  it('opens Link Merge request from the palette', () => {
    const main = new FakeMain({ projects: [gitlab], sessions: [session({ mergeRequest: { number: 12, url } })] }, { 'sessions.mergeRequest': () => details() });
    open(main);
    fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true });
    const palette = screen.getByRole('dialog', { name: 'Command palette' });
    expect(within(palette).getByRole('option', { name: 'Update Merge request !12 for this Session' })).toBeTruthy();
    fireEvent.click(within(palette).getByRole('option', { name: 'Link Merge request…' }));

    const shown = screen.getByRole('tabpanel', { name: 'Merge request' });
    expect(within(shown).getByRole('form', { name: 'Link Merge request' })).toBeTruthy();
    expect(document.activeElement).toBe(within(shown).getByRole('textbox', { name: 'Merge request number or URL' }));
  });
});

describe('Whether it is ready to merge', () => {
  const shows = async (fields: Partial<MergeRequestDetails>, main?: FakeMain) => {
    const used = main ?? new FakeMain({ projects: [gitlab], sessions: [session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open' })] }, { 'sessions.mergeRequest': () => details({ ...green, ...fields }) });
    open(used);
    const shown = panel();
    await within(shown).findByRole('heading', { name: 'Fix the login bug' });
    const rows = () => [...shown.querySelectorAll('.ready-row')].map((row) => row.textContent);
    const merge = within(shown).queryByRole('button', { name: /^Squash and merge/ }) as HTMLButtonElement;
    return { main: used, shown, rows, merge };
  };
  const review = (author: string, verdict: 'approved' | 'changes-requested') => ({ author, verdict, url: `${url}#${author}` });

  it.each([
    [{ branch: 'mergeable' }, 'No conflicts with main', ''],
    [{ branch: 'unknown' }, 'Checking for conflicts…', ''],
    [{ branch: 'conflicts' }, 'Conflicts with mainAsk the agent', '!12 has conflicts with main: resolve them first.'],
    [{ branch: 'behind' }, 'Behind main, rebase neededAsk the agent', '!12 is behind main: rebase it first.'],
  ] as const)('says how the branch stands, holding the merge only for a known problem: %j', async (fields, row, blocked) => {
    const { rows, merge } = await shows(fields);
    expect(rows()).toEqual(['Checks1 passed', row, 'ReviewsNo approval yet']);
    expect([merge.disabled, merge.title]).toEqual([!!blocked, blocked]);
  });

  it.each([
    [{ approval: { needs: 'nothing' }, reviews: [review('erin', 'approved'), review('frank', 'approved')] }, 'Approved by 2', ''],
    [{ approval: { needs: 'nothing' }, reviews: [review('erin', 'changes-requested')] }, 'Changes requested', ''],
    [{ approval: { needs: 'changes' }, reviews: [review('erin', 'changes-requested')] }, 'Changes requested', "GitLab won't merge !12 while changes are requested."],
    [{ approval: { needs: 'approval' } }, 'Approval needed', '!12 needs an approval first.'],
    [{ approval: { needs: 'approval', missing: 1 }, reviews: [review('erin', 'approved')] }, '1 more approval needed', '!12 needs an approval first.'],
  ] satisfies [Partial<MergeRequestDetails>, string, string][])('says how the reviews stand, holding the merge only when the Forge does: %j', async (fields, status, blocked) => {
    const { rows, merge } = await shows(fields);
    expect(rows().at(-1)).toBe(`Reviews${status}`);
    expect([merge.disabled, merge.title]).toEqual([!!blocked, blocked]);
  });

  it('asks the agent to rebase once for a commit, and again after a failure', async () => {
    let refuse = true;
    const main: FakeMain = new FakeMain({ projects: [gitlab], sessions: [session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open' })] }, {
      'sessions.mergeRequest': () => details({ ...green, branch: 'conflicts' }),
      'sessions.fixMergeRequest': () => {
        if (refuse) throw new Error('The agent is gone.');
        runs(main);
      },
    });
    const { shown } = await shows({}, main);
    fireEvent.click(within(shown).getByRole('button', { name: 'Ask the agent' }));
    expect(await screen.findByText(/The agent is gone\./)).toBeTruthy();

    refuse = false;
    const clickAsked = () => within(shown).getAllByRole('button', { name: 'Asked the agent' }).forEach((button) => fireEvent.click(button));
    fireEvent.click(await within(shown).findByRole('button', { name: 'Ask the agent' }));
    clickAsked();
    fireEvent.click(within(shown).getByRole('tab', { name: 'Diff' }));
    fireEvent.click(within(shown).getByRole('tab', { name: 'Overview' }));
    clickAsked();
    await waitFor(() => expect(main.calls('sessions.fixMergeRequest')).toEqual(Array(2).fill({ id: 1, problems: ['conflicts'] })));
  });

  it("reads it again a few times while the Forge hasn't worked out the conflicts", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { main } = await shows({ branch: 'unknown' });
    for (let i = 0; i < 6; i++) await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(main.calls('sessions.mergeRequest')).toHaveLength(4);
  });

  it('keeps reading it again after a failed read, and starts over on Refresh', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const main: FakeMain = new FakeMain({ projects: [gitlab], sessions: [session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open' })] }, {
      'sessions.mergeRequest': () => {
        if (main.calls('sessions.mergeRequest').length === 2) throw new Error('offline');
        return details({ branch: 'unknown' });
      },
    });
    const { shown } = await shows({}, main);
    const wait = async () => {
      for (let i = 0; i < 6; i++) await act(() => vi.advanceTimersByTimeAsync(5000));
    };
    await wait();
    expect(main.calls('sessions.mergeRequest')).toHaveLength(4);
    fireEvent.click(within(shown).getByRole('button', { name: 'Refresh the Merge request' }));
    await wait();
    expect(main.calls('sessions.mergeRequest')).toHaveLength(8);
  });

  it("reads it again once the agent's run ends", async () => {
    const at = (status: 'working' | 'waiting') => session({ status, mergeRequest: { number: 12, url }, mergeRequestState: 'open', ...(status === 'working' && { waitingReason: undefined }) });
    const main = new FakeMain({ projects: [gitlab], sessions: [at('working')] }, { 'sessions.mergeRequest': () => details() });
    await shows({}, main);
    expect(main.calls('sessions.mergeRequest')).toHaveLength(1);
    act(() => main.publish('sessions', [at('waiting')]));
    await waitFor(() => expect(main.calls('sessions.mergeRequest')).toHaveLength(2));
  });

  it("doesn't ask whether a merged one is ready while reading it", () => {
    open(new FakeMain({ projects: [gitlab], sessions: [session({ mergeRequest: { number: 12, url }, mergeRequestState: 'merged' })] }, { 'sessions.mergeRequest': () => new Promise<MergeRequestDetails>(() => {}) }));
    expect(within(panel()).queryByRole('heading', { name: 'Ready to merge?' })).toBeNull();
  });

  it('lists a draft as such, and only the checks once merged', async () => {
    const { rows } = await shows({ draft: true });
    expect(rows()[0]).toBe('Still a draft');
    cleanup();
    const merged = await shows({ state: 'merged', branch: 'unknown' });
    expect(merged.rows()).toEqual(['Checks1 passed']);
    expect(within(merged.shown).getByRole('region', { name: 'Checks' })).toBeTruthy();
  });
});

const linked = { mergeRequest: { number: 12, url }, mergeRequestState: 'open' as const };
const runs = (main: FakeMain, fields: Partial<Session> = {}) => main.publish('sessions', [session({ ...linked, status: 'working', waitingReason: undefined, ...fields })]);
const waits = (main: FakeMain, waitingReason: Session['waitingReason'], fields: Partial<Session> = {}) => main.publish('sessions', [session({ ...linked, waitingReason, ...fields })]);
const queue = [{ id: 1, text: 'CI failed', attachments: [] }];

describe("a red Merge request's main action", () => {
  const opened = async (fields: Partial<MergeRequestDetails> = {}, on: Partial<Session> = {}, handlers: ConstructorParameters<typeof FakeMain>[1] = {}, project = gitlab) => {
    const main: FakeMain = new FakeMain({ projects: [project], sessions: [session({ ...linked, ...on })] }, { 'sessions.mergeRequest': () => details(fields), 'sessions.fixMergeRequest': () => runs(main), ...handlers });
    open(main);
    const shown = panel();
    await within(shown).findByRole('heading', { name: 'Fix the login bug' });
    return { main, shown };
  };
  const button = (shown: HTMLElement, name: string) => within(shown).getByRole('button', { name });
  const asks = (shown: HTMLElement) => within(shown).queryAllByRole('button', { name: /^Ask(ed)? the agent$/ }).map((b) => b.textContent);
  const ask = async (element: HTMLElement) => act(async () => void fireEvent.click(element));

  it('is the merge while all is green', async () => {
    const { shown } = await opened(green);
    expect(footer(shown)).toEqual(['Squash and merge*', 'Open on GitLab', 'Update Merge request', 'Link Merge request…']);
    expect(asks(shown)).toEqual([]);
  });

  it('sends every problem to the agent at once, once', async () => {
    const { main, shown } = await opened({ branch: 'conflicts' });
    expect(footer(shown)).toEqual(['Fix 3 problems with the agent*', 'More Merge request actions', 'Squash and merge anyway…']);
    await ask(button(shown, 'Fix 3 problems with the agent'));
    expect(main.calls('sessions.fixMergeRequest')).toEqual([{ id: 1, problems: ['checks', 'conflicts', 'reviews'] }]);
    expect(footer(shown)).toEqual(['Asked the agent', 'More Merge request actions', 'Squash and merge anyway…']);
    for (const asked of within(shown).getAllByRole('button', { name: 'Asked the agent' })) await ask(asked);
    expect(main.calls('sessions.fixMergeRequest')).toHaveLength(1);
  });

  it('sends one row alone, and then only what is left', async () => {
    const { main, shown } = await opened();
    await ask(within(shown).getAllByRole('button', { name: 'Ask the agent' })[0]!);
    expect(asks(shown)).toEqual(['Asked the agent', 'Ask the agent']);
    await ask(button(shown, 'Fix 1 problem with the agent'));
    expect(main.calls('sessions.fixMergeRequest')).toEqual([{ id: 1, problems: ['checks'] }, { id: 1, problems: ['reviews'] }]);
  });

  it('can be asked again after a failure, and once the branch moved', async () => {
    let refuse = true;
    let read = details();
    const { main, shown }: Awaited<ReturnType<typeof opened>> = await opened({}, {}, {
      'sessions.mergeRequest': () => read,
      'sessions.fixMergeRequest': () => {
        if (refuse) throw new Error('The agent is gone.');
        runs(main);
      },
    });
    await ask(button(shown, 'Fix 2 problems with the agent'));
    expect(await screen.findByText(/The agent is gone\./)).toBeTruthy();
    refuse = false;
    await ask(button(shown, 'Fix 2 problems with the agent'));
    expect(asks(shown)).toEqual(['Asked the agent', 'Asked the agent', 'Asked the agent']);
    read = details({ head: 'def456' });
    fireEvent.click(button(shown, 'Refresh the Merge request'));
    expect(await within(shown).findByRole('button', { name: 'Fix 2 problems with the agent' })).toBeTruthy();
    expect(main.calls('sessions.fixMergeRequest')).toHaveLength(2);
  });

  it.each(['stopped', 'error', 'finished'] as const)('is offered again once the run ends without fixing it, however it ends: %s', async (ended) => {
    const { main, shown } = await opened();
    await ask(button(shown, 'Fix 2 problems with the agent'));
    act(() => waits(main, 'approval'));
    expect(footer(shown)[0]).toBe('Asked the agent');
    act(() => waits(main, ended));
    expect(footer(shown)[0]).toBe('Fix 2 problems with the agent*');
  });

  it('is offered again when its run ended while another Panel showed', async () => {
    const { main, shown } = await opened();
    await ask(button(shown, 'Fix 2 problems with the agent'));
    fireEvent.click(screen.getAllByRole('button', { name: 'Hide the Side area' })[0]!);
    expect(screen.queryByRole('tabpanel', { name: 'Merge request' })).toBeNull();
    act(() => waits(main, 'error'));
    expect(await within(panel()).findByRole('button', { name: 'Fix 2 problems with the agent' })).toBeTruthy();
  });

  it('stays asked while its message is queued, and is offered again once that is removed and the run ends', async () => {
    const { main, shown }: Awaited<ReturnType<typeof opened>> = await opened({}, { status: 'working', waitingReason: undefined }, { 'sessions.fixMergeRequest': () => runs(main, { queue }) });
    await ask(button(shown, 'Fix 2 problems with the agent'));
    act(() => waits(main, 'stopped', { queue }));
    expect(footer(shown)[0]).toBe('Asked the agent');
    act(() => runs(main));
    act(() => waits(main, 'finished'));
    expect(footer(shown)[0]).toBe('Fix 2 problems with the agent*');
  });

  it('is still offered with Babysit off, and when the Forge refuses the merge', async () => {
    const { shown } = await opened({ approval: { needs: 'changes' } }, { babysitOff: true });
    expect(footer(shown)[0]).toBe('Fix 2 problems with the agent*');
    const merge = button(shown, 'Squash and merge anyway…') as HTMLButtonElement;
    expect([merge.disabled, merge.title]).toEqual([true, "GitLab won't merge !12 while changes are requested."]);
  });

  it('is not offered on an archived Session', async () => {
    const { shown } = await opened({}, { status: 'archived' });
    expect(footer(shown)).toEqual(['Open on GitLab']);
    expect(asks(shown)).toEqual([]);
  });

  it("offers a review older than Babysit's watch until it is sent", async () => {
    const { main, shown } = await opened({}, { babysit: { stale: false, olderReviewUrls: [`${url}#note_1`] } }, {}, { ...gitlab, forge: { ...gitlab.forge, kind: 'github' } });
    expect(within(shown).getByRole('note').textContent).toBe('1 review is older than this link, so Babysit won’t send it.Send it too');
    await ask(button(shown, 'Send it too'));
    expect(main.calls('sessions.fixMergeRequest')).toEqual([{ id: 1, problems: ['older-reviews'] }]);
    expect(within(shown).queryByRole('note')).toBeNull();
    expect(document.activeElement?.textContent).toBe('Ready to merge?');
    expect(asks(shown)).toEqual(['Ask the agent', 'Asked the agent']);
    expect(footer(shown)[0]).toBe('Fix 1 problem with the agent*');
  });
});

describe('Squash and merge, from the Merge request Panel', () => {
  const github: Project = { ...gitlab, forge: { state: 'available', checking: false, kind: 'github', host: 'github.com', repository: 'acme/billing-api' } };
  const dialog = () => screen.getByRole('alertdialog', { name: 'Squash and merge !12?' });

  it("asks first, naming the squash commit's title, which can be changed, and how many commits it squashes, warning of failed checks and changes asked for", async () => {
    const main = new FakeMain({ projects: [gitlab], sessions: [session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open' })] }, { 'sessions.mergeRequest': () => details(), 'sessions.squashAndMerge': () => ({ state: 'merged' }) });
    open(main);
    const shown = panel();
    await within(shown).findByRole('heading', { name: 'Fix the login bug' });
    fireEvent.click(within(shown).getByRole('button', { name: 'Squash and merge anyway…' }));
    const asked = dialog();
    expect(asked.querySelector('p')!.textContent).toBe('3 commits will be squashed into one commit on main:');
    const title = within(asked).getByRole('textbox', { name: 'Squash commit title' }) as HTMLInputElement;
    expect(title.value).toBe('Fix the login bug');
    expect([...asked.querySelectorAll('.warnline')].map((line) => line.textContent)).toEqual(['CI failed on test.', 'erin asked for changes.', 'Merge anyway?']);
    expect(document.activeElement).toBe(within(asked).getByRole('button', { name: 'Cancel' }));
    expect(main.calls('sessions.squashAndMerge')).toEqual([]);

    const anyway = within(asked).getByRole('button', { name: 'Merge anyway' });
    expect(asked.querySelector('.primary')).toBeNull();
    fireEvent.change(title, { target: { value: 'fix(login): Fix the login bug' } });
    fireEvent.click(anyway);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(main.calls('sessions.squashAndMerge')).toEqual([{ id: 1, title: 'fix(login): Fix the login bug', head: 'abc123' }]);
    await waitFor(() => expect(main.calls('sessions.mergeRequest')).toHaveLength(2));
  });

  it("gives GitHub's title with the number, warns of nothing once checks pass and the reviewer approved since, and closes on Cancel or Esc", async () => {
    const reviews = [
      { author: 'erin', verdict: 'changes-requested' as const, at: 1000, url: `${url}#r1` },
      { author: 'erin', verdict: 'commented' as const, at: 1500, url: `${url}#r2` },
      { author: 'erin', verdict: 'approved' as const, at: 2000, url: `${url}#r3` },
    ];
    const main = new FakeMain({ projects: [github], sessions: [session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open' })] }, { 'sessions.mergeRequest': () => details({ commits: 1, ci: { status: 'passed', checks: [{ name: 'test', state: 'passed' }] }, reviews }) });
    open(main);
    const shown = panel();
    await within(shown).findByRole('heading', { name: 'Fix the login bug' });

    fireEvent.click(within(shown).getByRole('button', { name: 'Squash and merge' }));
    const asked = screen.getByRole('alertdialog', { name: 'Squash and merge #12?' });
    expect(asked.querySelector('p')!.textContent).toBe('1 commit will be squashed into one commit on main:');
    expect((within(asked).getByRole('textbox', { name: 'Squash commit title' }) as HTMLInputElement).value).toBe('Fix the login bug (#12)');
    expect(asked.querySelector('.warnline')).toBeNull();
    expect(asked.querySelector('.primary')!.textContent).toBe('Squash and merge');
    fireEvent.click(within(asked).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();

    fireEvent.click(within(shown).getByRole('button', { name: 'Squash and merge' }));
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('tabpanel', { name: 'Merge request' })).toBeTruthy();
    expect(main.calls('sessions.squashAndMerge')).toEqual([]);
  });

  const toast = () => screen.findByRole('group', { name: /What (was done|went wrong)/ });

  it('merges in the background: the dialog closes at once, another Session can be opened meanwhile, and a toast says it merged', async () => {
    let merged!: (result: { state: 'merged' }) => void;
    const merging = new Promise<{ state: 'merged' }>((resolve) => (merged = resolve));
    const main = new FakeMain(
      { projects: [gitlab], sessions: [session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open' }), session({ id: 2, title: 'Add invoices' })] },
      { 'sessions.mergeRequest': () => details(green), 'sessions.squashAndMerge': () => merging },
    );
    open(main);
    await within(panel()).findByRole('heading', { name: 'Fix the login bug' });
    fireEvent.click(within(panel()).getByRole('button', { name: 'Squash and merge' }));
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Squash and merge' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect((within(panel()).getByRole('button', { name: 'Merging…' }) as HTMLButtonElement).disabled).toBe(true);

    openFromSidebar('Add invoices');
    openFromSidebar('Fix login');
    await within(panel()).findByRole('heading', { name: 'Fix the login bug' });
    expect((within(panel()).getByRole('button', { name: 'Merging…' }) as HTMLButtonElement).disabled).toBe(true);

    openFromSidebar('Add invoices');
    await act(async () => merged({ state: 'merged' }));
    expect((await toast()).textContent).toContain('Merged !12 of “Fix login”.');
    expect(main.calls('sessions.squashAndMerge')).toHaveLength(1);
    fireEvent.click(within(await toast()).getByRole('button', { name: 'Open' }));
    expect(panel()).toBeTruthy();
  });

  it('says in a toast why the Forge refused, keeps the reason in the Panel and the title for the next try, and says when the Forge will merge it later', async () => {
    const refusal = 'gh pr merge exited with code 1: GraphQL: Head branch was modified. Review and try the merge again.';
    let merge: () => { state?: 'open' | 'merged' } = () => {
      throw new Error(refusal);
    };
    const main = new FakeMain({ projects: [gitlab], sessions: [session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open' })] }, { 'sessions.mergeRequest': () => details(green), 'sessions.squashAndMerge': () => merge() });
    open(main);
    const shown = panel();
    await within(shown).findByRole('heading', { name: 'Fix the login bug' });
    fireEvent.click(within(shown).getByRole('button', { name: 'Squash and merge' }));
    fireEvent.change(within(dialog()).getByRole('textbox', { name: 'Squash commit title' }), { target: { value: 'fix(login): Fix it' } });
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Squash and merge' }));
    expect(within(await toast()).getByRole('alert').textContent).toBe(`Couldn’t merge !12 of “Fix login”: ${refusal}`);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() => expect(main.calls('sessions.mergeRequest')).toHaveLength(2));

    merge = () => ({ state: 'open' });
    fireEvent.click(within(shown).getByRole('button', { name: 'Squash and merge' }));
    expect(within(shown).getByRole('alert').textContent).toBe(`Couldn’t merge !12: ${refusal}`);
    expect((within(dialog()).getByRole('textbox', { name: 'Squash commit title' }) as HTMLInputElement).value).toBe('fix(login): Fix it');
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Squash and merge' }));
    expect((await within(shown).findByText('GitLab will merge !12 once it can.')).getAttribute('role')).toBe('status');
  });

  const mergeWith = async (result: { state?: 'open' | 'merged' } | Promise<{ state: 'merged' }> | Error, read: () => MergeRequestDetails) => {
    const answer = () => {
      if (result instanceof Error) throw result;
      return result;
    };
    const main = new FakeMain({ projects: [gitlab], sessions: [session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open' })] }, { 'sessions.mergeRequest': read, 'sessions.squashAndMerge': answer });
    open(main);
    const shown = panel();
    await within(shown).findByRole('heading', { name: 'Fix the login bug' });
    fireEvent.click(within(shown).getByRole('button', { name: 'Squash and merge' }));
    return { main, shown, confirm: () => fireEvent.click(within(dialog()).getByRole('button', { name: 'Squash and merge' })) };
  };

  it('leaves an Undo on screen when it ends, its toast following that one', async () => {
    let merged!: (result: { state: 'merged' }) => void;
    const { confirm } = await mergeWith(new Promise<{ state: 'merged' }>((resolve) => (merged = resolve)), () => details(green));
    confirm();
    fireEvent.keyDown(document.body, { key: 'u' });
    expect((await toast()).textContent).toContain('Marked “Fix login” unread');

    await act(async () => merged({ state: 'merged' }));
    expect((await toast()).textContent).toContain('Marked “Fix login” unread');
    await act(async () => fireEvent.click(within(await toast()).getByRole('button', { name: 'Undo' })));
    expect((await toast()).textContent).toContain('Merged !12 of “Fix login”.');
  });

  it("doesn't say it merged when Loom couldn't read how it stands", async () => {
    const { confirm } = await mergeWith({}, () => details(green));
    confirm();
    expect((await toast()).textContent).toContain('GitLab accepted the merge of !12 of “Fix login”.');
  });

  it('stops saying the Forge will merge it once Babysit finds it no longer will', async () => {
    const { main, shown, confirm } = await mergeWith({ state: 'open' }, () => details(green));
    confirm();
    await within(shown).findByText('GitLab will merge !12 once it can.');
    act(() => main.publish('sessions', [session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open', babysit: { stale: false, lastPollAt: Date.now() + 1000 } })]));
    expect(within(shown).queryByText('GitLab will merge !12 once it can.')).toBeNull();
  });

  it("forgets a refused merge's title once the branch moved, and its reason once dismissed", async () => {
    let read = details(green);
    const { shown, confirm } = await mergeWith(new Error('Head branch was modified.'), () => read);
    fireEvent.change(within(dialog()).getByRole('textbox', { name: 'Squash commit title' }), { target: { value: 'Old title' } });
    read = details({ ...green, head: 'def456', title: 'Fix the login for good' });
    confirm();
    await within(shown).findByRole('heading', { name: 'Fix the login for good' });
    fireEvent.click(within(shown).getByRole('button', { name: 'Squash and merge' }));
    expect((within(dialog()).getByRole('textbox', { name: 'Squash commit title' }) as HTMLInputElement).value).toBe('Fix the login for good');
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    expect(within(shown).getByRole('alert').textContent).toBe('Couldn’t merge !12: Head branch was modified.');
    fireEvent.click(within(shown).getByRole('button', { name: 'Dismiss' }));
    expect(within(shown).queryByRole('alert')).toBeNull();
  });

  it('is offered on an open Merge request only, and waits for a draft to be marked ready', async () => {
    let read = details({ ...green, draft: true });
    const main = new FakeMain({ projects: [gitlab], sessions: [session({ mergeRequest: { number: 12, url }, mergeRequestState: 'open' })] }, { 'sessions.mergeRequest': () => read });
    open(main);
    const shown = panel();
    await within(shown).findByRole('heading', { name: 'Fix the login bug' });
    const button = within(shown).getByRole('button', { name: 'Squash and merge' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toBe('!12 is a draft: mark it ready on GitLab first.');

    read = details({ state: 'merged' });
    fireEvent.click(within(shown).getByRole('button', { name: 'Refresh the Merge request' }));
    await waitFor(() => expect(shown.querySelector('.mr-meta')!.textContent).toContain('Merged'));
    expect(within(shown).queryByRole('button', { name: 'Squash and merge' })).toBeNull();
  });
});
