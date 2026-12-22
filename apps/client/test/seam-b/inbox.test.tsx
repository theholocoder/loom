import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { Project, Session } from '../../src/shared/api';
import { FakeMain } from './fake-main';
import { typeIn } from './prompt';
import { settingsPage } from './settings-page';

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

const inbox = () => screen.getByRole('complementary', { name: 'Inbox' });

const loom: Project = {
  id: 1,
  name: 'loom',
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/loom' },
  forge: { state: 'available', checking: false, kind: 'github', repository: 'theholocoder/loom' },
};
const billing: Project = {
  id: 2,
  name: 'billing-api',
  color: 'orange',
  defaultAgent: 'OpenCode',
  branchPrefix: 'billing',
  checkout: { environmentId: 'native', path: '/home/dev/billing-api' },
  forge: { state: 'available', checking: false, kind: 'gitlab', repository: 'acme/billing-api' },
};

const NOW = new Date(2026, 10, 2, 10, 42).getTime();

const openMergeRequest = { mergeRequest: { number: 38, url: 'https://github.com/theholocoder/loom/pull/38' }, mergeRequestState: 'open' } as const;

let nextId = 1;
function session(change: Partial<Session>): Session {
  const id = nextId++;
  return {
    id,
    projectId: loom.id,
    title: `Session ${id}`,
    workingCopy: { kind: 'checkout', path: '/home/dev/loom' },
    agent: 'OpenCode',
    status: 'waiting',
    waitingReason: 'finished',
    unread: false,
    createdAt: NOW - 3_600_000,
    updatedAt: NOW - 60_000,
    ...change,
  };
}

describe('the Inbox', () => {
  it('lists Waiting Sessions as one list, the blocked ones first, then the most recently Waiting, each wearing its Project’s avatar and no Project name', () => {
    const sessions = [
      session({ title: 'Add Merge request button', projectId: loom.id, updatedAt: NOW - 3 * 60_000 }),
      session({ title: 'Rate-limit webhook retries', projectId: billing.id, waitingReason: 'question', updatedAt: NOW - 2 * 60_000 }),
      session({ title: 'Fix flaky cleanup test', projectId: loom.id, updatedAt: NOW - 60_000 }),
      session({ title: 'Persist Inbox sections', projectId: billing.id, status: 'working', waitingReason: undefined }),
      session({ title: 'Old work', projectId: loom.id, status: 'archived', waitingReason: undefined }),
    ];
    renderApp(new FakeMain({ projects: [billing, loom], sessions }));

    expect(within(inbox()).queryByRole('group')).toBeNull();
    const list = within(inbox()).getByRole('list', { name: 'Inbox' });
    expect(within(list).getAllByRole('listitem').map((row) => row.getAttribute('aria-label'))).toEqual(['Rate-limit webhook retries', 'Fix flaky cleanup test', 'Add Merge request button']);
    const card = within(within(list).getByRole('listitem', { name: 'Rate-limit webhook retries' }));
    const avatar = within(card.getByTitle('billing-api'));
    expect(avatar.getByText('BI')).toBeTruthy();
    expect(avatar.queryByRole('img', { name: 'Asked a question' })).toBeNull();
    expect(card.getByText('Asked a question')).toBeTruthy();
    expect(card.queryByText('billing-api')).toBeNull();
    expect(within(within(list).getByRole('listitem', { name: 'Fix flaky cleanup test' })).getByTitle('loom').textContent).toContain('LO');
  });

  it('animates the logo while a Session is Working, and only then', () => {
    const busy = session({ title: 'Busy', status: 'working', waitingReason: undefined });
    const main = renderApp(new FakeMain({ projects: [loom], sessions: [session({ title: 'Done' }), busy] }));
    const logo = () => inbox().querySelector('.logo')!;
    expect(logo().classList.contains('working')).toBe(true);

    act(() => main.publish('sessions', [{ ...busy, status: 'waiting', waitingReason: 'finished' }]));

    expect(logo().classList.contains('working')).toBe(false);
  });

  it('starts the second line with why each Session is Waiting, in words', () => {
    const reasons = ['finished', 'stopped', 'question', 'approval', 'stuck', 'error', 'interrupted', 'feedback'] as const;
    renderApp(new FakeMain({ projects: [loom], sessions: reasons.map((reason) => session({ title: reason, waitingReason: reason })) }));

    const why = reasons.map((reason) => within(within(inbox()).getByRole('listitem', { name: reason })).getByRole('button', { name: reason }).querySelector('.l2 > :first-child')!.textContent);

    expect(why).toEqual(['Finished', 'Stopped', 'Asked a question', 'Needs approval', 'Stuck', 'Error', 'Interrupted', 'Feedback']);
  });

  const line = (title: string) => within(inbox()).getByRole('listitem', { name: title }).querySelector('.l2')!.textContent;
  const tooltip = (title: string) => within(inbox()).getByRole('listitem', { name: title }).getAttribute('title');

  it('says after the reason what it is about: the command, the question, the error or the changes, whole in the tooltip', () => {
    const changed = { files: 5, added: 130, removed: 1 };
    renderApp(
      new FakeMain({
        projects: [loom],
        sessions: [
          session({ title: 'Clean', waitingReason: 'approval', asks: 'rm -rf ../build', diffStat: changed }),
          session({ title: 'Ask', waitingReason: 'question', asks: 'Which database?' }),
          session({ title: 'Fail', waitingReason: 'error', error: 'Rate limit exceeded\n\nDetails:\n429' }),
          session({ title: 'Quiet', waitingReason: 'stuck', diffStat: changed }),
          session({ title: 'Write', diffStat: changed }),
          session({ title: 'Read', diffStat: { files: 0, added: 0, removed: 0 } }),
          session({ title: 'Halt', waitingReason: 'stopped', diffStat: { files: 1, added: 2, removed: 0 } }),
          session({ title: 'Unknown' }),
        ],
      }),
    );

    expect(['Clean', 'Ask', 'Fail', 'Quiet', 'Write', 'Read', 'Halt', 'Unknown'].map(line)).toEqual([
      'Needs approvalrm -rf ../build',
      'AskedWhich database?',
      'ErrorRate limit exceeded',
      'Stuck',
      'Finished5 files +130 −1',
      'Finishedno changes',
      'Stopped1 file +2 −0',
      'Finished',
    ]);
    expect(['Clean', 'Ask', 'Fail', 'Write'].map(tooltip)).toEqual(['Needs approval: rm -rf ../build', 'Asked a question: Which database?', 'Error: Rate limit exceeded', null]);
  });

  it('shows the branch only where it says more than the title, and in the tooltip otherwise', () => {
    const worktree = { kind: 'worktree', path: '/home/dev/loom/worktrees/x' } as const;
    const long = 'Refactor the computation of taxes on invoices so that rounding happens once per lin…';
    renderApp(
      new FakeMain({
        projects: [loom, { ...billing, branchPrefix: 'team/loic' }],
        sessions: [
          session({ title: 'Fix broken links', workingCopy: worktree, branch: 'loom/fix-broken-links' }),
          session({ title: "Don't fail on the café's page", workingCopy: worktree, branch: 'fix/dont-fail-cafes-page' }),
          session({ title: 'Wrong currency', workingCopy: worktree, branch: 'loom/12-wrong-currency', issue: { number: 12, url: 'https://github.com/theholocoder/loom/issues/12' } }),
          session({ title: long, workingCopy: worktree, branch: 'loom/rounding-happens-once-per-line' }),
          session({ title: 'Second try', workingCopy: worktree, branch: 'loom/second-try-2' }),
          session({ title: 'Named by hand', workingCopy: worktree, branch: 'release/v2' }),
          session({ title: 'Login page', workingCopy: worktree, branch: 'hotfix/login' }),
          session({ title: 'Fix login', projectId: billing.id, workingCopy: worktree, branch: 'team/loic/fix-login' }),
          session({ title: 'main', branch: 'main' }),
        ],
      }),
    );
    const branch = (title: string) => within(within(inbox()).getByRole('listitem', { name: title })).queryByTitle('Branch')?.textContent;

    expect(['Fix broken links', "Don't fail on the café's page", 'Wrong currency', long].map((title) => [branch(title), tooltip(title)])).toEqual([
      [undefined, 'Branch: loom/fix-broken-links'],
      [undefined, 'Branch: fix/dont-fail-cafes-page'],
      [undefined, 'Branch: loom/12-wrong-currency'],
      [undefined, 'Branch: loom/rounding-happens-once-per-line'],
    ]);
    expect([branch('Fix login'), tooltip('Fix login')]).toEqual([undefined, 'Branch: team/loic/fix-login']);
    expect(['Second try', 'Named by hand', 'Login page', 'main'].map(branch)).toEqual(['loom/second-try-2', 'release/v2', 'hotfix/login', 'main']);
  });

  it('puts pinned Sessions first, then the blocked ones, then the rest, each by latest, counts the blocked ones, and steps in that order', () => {
    const at = (minutes: number) => NOW - minutes * 60_000;
    renderApp(
      new FakeMain({
        projects: [loom],
        sessions: [
          session({ title: 'Done', updatedAt: at(1) }),
          session({ title: 'Interrupted', waitingReason: 'interrupted', updatedAt: at(2) }),
          session({ title: 'Stuck', waitingReason: 'stuck', updatedAt: at(6) }),
          session({ title: 'Error', waitingReason: 'error', updatedAt: at(5) }),
          session({ title: 'Approval', waitingReason: 'approval', updatedAt: at(4) }),
          session({ title: 'Question', waitingReason: 'question', updatedAt: at(3) }),
          session({ title: 'Pinned blocked', waitingReason: 'question', pinned: true, updatedAt: at(9) }),
          session({ title: 'Pinned', pinned: true, updatedAt: at(8) }),
          session({ title: 'Snoozed', waitingReason: 'question', snoozedUntil: Date.now() + 3_600_000 }),
        ],
      }),
    );
    const order = ['Pinned', 'Pinned blocked', 'Question', 'Approval', 'Error', 'Stuck', 'Done', 'Interrupted'];
    const current = () => within(inbox()).getByRole('button', { current: true }).getAttribute('aria-label');

    expect(within(within(inbox()).getByRole('list', { name: 'Inbox' })).getAllByRole('listitem').map((row) => row.getAttribute('aria-label'))).toEqual(order);
    expect(inbox().querySelector('.side-list > .section-head')!.textContent).toBe(' Inbox5 blocked8');
    const step = (key: string) => {
      fireEvent.keyDown(document.body, { key });
      return current();
    };
    const jump = (position: number) => {
      fireEvent.keyDown(document.body, { key: String(position), code: `Digit${position}`, ctrlKey: true });
      return current();
    };
    expect([jump(2), step('j'), step('k'), jump(6), step('j')]).toEqual(['Pinned blocked', 'Question', 'Pinned blocked', 'Stuck', 'Done']);
  });

  it('counts no blocked Session when there is none', () => {
    renderApp(new FakeMain({ projects: [loom], sessions: [session({})] }));
    expect(within(inbox()).queryByText(/blocked/)).toBeNull();
  });

  it('shows the title, an unread marker, how long ago it went Waiting and its branch', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    renderApp(
      new FakeMain({
        projects: [loom],
        sessions: [
          session({ title: 'Just now', unread: true, updatedAt: NOW - 10_000, branch: 'loom/31-mr-button' }),
          session({ title: 'Minutes ago', updatedAt: NOW - 4 * 60_000 }),
          session({ title: 'This morning', updatedAt: new Date(2026, 10, 2, 9, 5).getTime() }),
          session({ title: 'Last night', updatedAt: new Date(2026, 10, 1, 7, 30).getTime() }),
          session({ title: 'Last month', updatedAt: new Date(2026, 9, 6, 15, 0).getTime() }),
        ],
      }),
    );
    const row = (title: string) => within(inbox()).getByRole('listitem', { name: title });

    expect(within(row('Just now')).getByText('Just now')).toBeTruthy();
    expect(within(row('Just now')).getByRole('img', { name: 'Unread' })).toBeTruthy();
    expect(within(row('This morning')).queryByRole('img', { name: 'Unread' })).toBeNull();
    expect(within(row('Just now')).getByText('now')).toBeTruthy();
    expect(within(row('Minutes ago')).getByText('4m')).toBeTruthy();
    expect(within(row('This morning')).getByText('1h')).toBeTruthy();
    expect(within(row('Last night')).getByText('1d')).toBeTruthy();
    expect(within(row('Last month')).getByText(/6/)).toBeTruthy();
    expect(within(row('Just now')).getByTitle('Branch').textContent).toBe('loom/31-mr-button');
    expect(within(row('This morning')).queryByTitle('Branch')).toBeNull();
  });

  it('keeps Working and Archived Sessions in collapsed sections', () => {
    renderApp(
      new FakeMain({
        projects: [loom],
        sessions: [session({ title: 'Busy', status: 'working', waitingReason: undefined }), session({ title: 'Done long ago', status: 'archived', waitingReason: undefined })],
      }),
    );

    expect(within(inbox()).getByText('Nothing needs you right now.')).toBeTruthy();
    for (const [section, title] of [
      ['Working', 'Busy'],
      ['Archived', 'Done long ago'],
    ] as const) {
      const head = within(inbox()).getByRole('button', { name: section });
      expect(head.getAttribute('aria-expanded')).toBe('false');
      expect(head.textContent).toContain('1');
      expect(within(inbox()).queryByRole('button', { name: title })).toBeNull();
      fireEvent.click(head);
      expect(within(inbox()).getByRole('button', { name: title })).toBeTruthy();
    }
  });

  it('hides the Pending approval, Snoozed and Working sections while they hold no Session, and keeps Archived', () => {
    renderApp(new FakeMain({ projects: [loom], sessions: [session({ title: 'Needs me' })] }));

    for (const section of ['Pending approval', 'Snoozed', 'Working']) expect(within(inbox()).queryByRole('button', { name: section })).toBeNull();
    expect(within(inbox()).getByRole('button', { name: 'Archived' }).textContent).toContain('0');
  });

  it('keeps a read Session whose open Merge request Babysit watches in a collapsed Pending approval section, out of the Inbox', () => {
        renderApp(
      new FakeMain({
        projects: [loom],
        sessions: [session({ title: 'In review', ...openMergeRequest }), session({ title: 'Needs me' })],
      }),
    );

    const head = within(inbox()).getByRole('button', { name: 'Pending approval' });
    expect(head.getAttribute('aria-expanded')).toBe('false');
    expect(head.textContent).toContain('1');
    expect(within(inbox()).queryByRole('button', { name: 'In review' })).toBeNull();
    expect(within(inbox()).getByRole('list', { name: 'Inbox' }).textContent).not.toContain('In review');
    fireEvent.click(head);
    const card = within(within(inbox()).getByRole('list', { name: 'Pending approval' })).getByRole('listitem', { name: 'In review' });
    expect(within(card).getByTitle('Merge request').textContent).toBe('#38');
    expect(within(card).getByTitle('loom').textContent).toContain('LO');
  });

  it('shows on a Pending approval card’s Merge request whether its CI is running, passed or failed', () => {
    renderApp(
      new FakeMain({
        projects: [loom],
        sessions: [
          session({ title: 'Running', ...openMergeRequest, babysit: { stale: false, ci: { status: 'pending', checks: [] } } }),
          session({ title: 'Green', ...openMergeRequest, babysit: { stale: false, ci: { status: 'passed', checks: [] } } }),
          session({ title: 'Red', ...openMergeRequest, babysit: { stale: false, ci: { status: 'failed', checks: [] } } }),
          session({ title: 'No CI', ...openMergeRequest, babysit: { stale: false, ci: { checks: [] } } }),
          session({ title: 'Unread CI', ...openMergeRequest, babysit: { stale: false, ci: { error: 'gh failed' } } }),
        ],
      }),
    );
    fireEvent.click(within(inbox()).getByRole('button', { name: 'Pending approval' }));
    const ref = (title: string) => within(within(inbox()).getByRole('listitem', { name: title })).getByText('#38').closest('[title]')!;

    expect(['Running', 'Green', 'Red', 'No CI', 'Unread CI'].map((title) => ref(title).getAttribute('title'))).toEqual([
      'Merge request, CI running',
      'Merge request, CI passed',
      'Merge request, CI failed',
      'Merge request',
      'Merge request',
    ]);
    expect(ref('Red').className).toContain('ci-failed');
    expect(ref('No CI').className).not.toContain('ci-');
  });

  it('keeps in the Inbox a Session with a Merge request that still needs the user: with feedback, a question, Babysit stopped, interrupted, or merged', () => {
            renderApp(
      new FakeMain({
        projects: [loom],
        sessions: [
          session({ title: 'Feedback', waitingReason: 'feedback', ...openMergeRequest }),
          session({ title: 'Asks', waitingReason: 'question', ...openMergeRequest }),
          session({ title: 'Not watched', babysitOff: true, ...openMergeRequest }),
          session({ title: 'Cut off', waitingReason: 'interrupted', ...openMergeRequest }),
          session({ title: 'Merged', waitingReason: 'unsaved-work', ...openMergeRequest, mergeRequestState: 'merged' }),
        ],
      }),
    );

    const list = within(inbox()).getByRole('list', { name: 'Inbox' });
    for (const title of ['Feedback', 'Asks', 'Not watched', 'Cut off', 'Merged']) expect(within(list).getByRole('listitem', { name: title })).toBeTruthy();
    expect(within(inbox()).queryByRole('button', { name: 'Pending approval' })).toBeNull();
  });

  it('moves a Session into Pending approval as soon as its agent finishes, unread, and back to the Inbox when Babysit brings feedback', () => {
    const working = session({ title: 'In review', status: 'working', waitingReason: undefined, ...openMergeRequest });
    const main = renderApp(new FakeMain({ projects: [loom], sessions: [working] }));
    const pendingHead = () => within(inbox()).getByRole('button', { name: 'Pending approval' });

    act(() => main.publish('sessions', [{ ...working, status: 'waiting', waitingReason: 'finished', unread: true, updatedAt: working.updatedAt + 1 }]));

    expect(within(inbox()).queryByRole('list', { name: 'Inbox' })).toBeNull();
    expect(pendingHead().textContent).toContain('1');
    fireEvent.click(pendingHead());
    expect(within(within(inbox()).getByRole('list', { name: 'Pending approval' })).getByRole('listitem', { name: 'In review' }).className).toContain('unread');

    act(() => main.publish('sessions', [{ ...main.value('sessions')[0]!, waitingReason: 'feedback', unread: true, updatedAt: working.updatedAt + 2 }]));

    expect(within(within(inbox()).getByRole('list', { name: 'Inbox' })).getByRole('listitem', { name: 'In review' })).toBeTruthy();
    expect(within(inbox()).queryByRole('button', { name: 'Pending approval' })).toBeNull();
  });

  it('steps with j through the Inbox only, skipping a Session Pending approval', () => {
    renderApp(new FakeMain({ projects: [loom], sessions: [session({ title: 'In review', waitingReason: 'stopped', updatedAt: NOW, ...openMergeRequest }), session({ title: 'Needs me' })] }));
    const current = () => within(inbox()).queryAllByRole('button', { current: true }).map((b) => b.getAttribute('aria-label'));

    fireEvent.keyDown(document.body, { key: 'j' });
    expect(current()).toEqual(['Needs me']);
    fireEvent.keyDown(document.body, { key: 'j' });
    expect(current()).toEqual(['Needs me']);
  });

  it('shows Snoozed, Working and Archived cards with their Project’s avatar, issue, Merge request and branch, and when each wakes, how long it has run, or when it was archived', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    const refs = { branch: 'billing/21-pdf-renderer-v4', issue: { number: 21, url: 'https://gitlab.com/acme/billing-api/-/issues/21' }, mergeRequest: { number: 38, url: 'https://gitlab.com/acme/billing-api/-/merge_requests/38' } };
    renderApp(
      new FakeMain({
        projects: [loom, billing],
        sessions: [
          session({ title: 'Later', projectId: billing.id, snoozedUntil: new Date(2026, 10, 2, 16, 0).getTime(), ...refs }),
          session({ title: 'Busy', projectId: billing.id, status: 'working', waitingReason: undefined, updatedAt: NOW - 4 * 60_000, ...refs }),
          session({ title: 'Done long ago', projectId: billing.id, status: 'archived', waitingReason: undefined, updatedAt: new Date(2026, 9, 26, 15, 0).getTime(), ...refs }),
        ],
      }),
    );
    for (const section of ['Snoozed', 'Working', 'Archived']) fireEvent.click(within(inbox()).getByRole('button', { name: section }));
    const card = (title: string) => within(within(inbox()).getByRole('listitem', { name: title }));

    for (const title of ['Later', 'Busy', 'Done long ago']) {
      expect(card(title).getByTitle('billing-api').textContent).toContain('BI');
      expect(card(title).queryByText('billing-api')).toBeNull();
      expect(['Issue', 'Merge request', 'Branch'].map((what) => card(title).getByTitle(what).textContent)).toEqual(['#21', '!38', 'billing/21-pdf-renderer-v4']);
    }
    expect(card('Later').getByRole('time').textContent).toMatch(/^until 0?4:00|^until 16:00/);
    expect(card('Busy').getByRole('time').textContent).toBe('4m');
    expect(card('Done long ago').getByRole('time').textContent).toMatch(/26/);
  });

  it('brings relative times up to date as time passes', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW });
    renderApp(
      new FakeMain({
        projects: [loom],
        sessions: [session({ title: 'Just in', updatedAt: NOW }), session({ title: 'Busy', status: 'working', waitingReason: undefined, updatedAt: NOW - 4 * 60_000 })],
      }),
    );
    fireEvent.click(within(inbox()).getByRole('button', { name: 'Working' }));
    const time = (title: string) => within(within(inbox()).getByRole('listitem', { name: title })).getByRole('time').textContent;
    expect([time('Just in'), time('Busy')]).toEqual(['now', '4m']);

    act(() => vi.advanceTimersByTime(3 * 60_000));

    expect([time('Just in'), time('Busy')]).toEqual(['3m', '7m']);
  });

  it('makes a blocked Session stand out from a Finished one', () => {
    renderApp(
      new FakeMain({
        projects: [loom],
        sessions: [session({ title: 'Asks', waitingReason: 'question' }), session({ title: 'Blocked', waitingReason: 'approval' }), session({ title: 'Done', waitingReason: 'finished' })],
      }),
    );
    const needsYou = (title: string) => within(inbox()).getByRole('listitem', { name: title }).classList.contains('blocked');

    expect([needsYou('Asks'), needsYou('Blocked'), needsYou('Done')]).toEqual([true, true, false]);
  });

  it('opens the section the viewed Session moves into, its card selected', () => {
    const waiting = session({ title: 'Mine' });
    const main = renderApp(new FakeMain({ projects: [loom], sessions: [waiting, session({ title: 'Other', status: 'working', waitingReason: undefined })] }));
    fireEvent.click(within(inbox()).getByRole('button', { name: 'Mine' }));
    expect(within(inbox()).getByRole('button', { name: 'Working' }).getAttribute('aria-expanded')).toBe('false');

    act(() => main.publish('sessions', [{ ...waiting, status: 'working', waitingReason: undefined, updatedAt: waiting.updatedAt + 1 }, main.value('sessions')[1]!]));

    expect(within(inbox()).getByRole('button', { name: 'Working' }).getAttribute('aria-expanded')).toBe('true');
    expect(within(inbox()).getByRole('button', { name: 'Mine' }).getAttribute('aria-current')).toBe('true');
  });

  it('keeps Archived collapsed when the viewed Session is archived, showing only its card under it', () => {
    const viewed = session({ title: 'Mine' });
    const main = renderApp(new FakeMain({ projects: [loom], sessions: [viewed, session({ title: 'Archived before', status: 'archived', waitingReason: undefined })] }));
    fireEvent.click(within(inbox()).getByRole('button', { name: 'Mine' }));

    act(() => main.publish('sessions', [{ ...viewed, status: 'archived', waitingReason: undefined, updatedAt: viewed.updatedAt + 1 }, main.value('sessions')[1]!]));

    const head = within(inbox()).getByRole('button', { name: 'Archived' });
    expect(head.getAttribute('aria-expanded')).toBe('false');
    expect(head.textContent).toContain('2');
    const shown = within(within(inbox()).getByRole('list', { name: 'Archived' })).getAllByRole('listitem');
    expect(shown.map((card) => card.getAttribute('aria-label'))).toEqual(['Mine']);
    expect(within(inbox()).getByRole('button', { name: 'Mine' }).getAttribute('aria-current')).toBe('true');

    fireEvent.click(head);
    expect(within(inbox()).getByRole('button', { name: 'Archived before' })).toBeTruthy();
    fireEvent.click(head);
    expect(within(inbox()).queryByRole('button', { name: 'Archived before' })).toBeNull();
    expect(within(inbox()).getByRole('button', { name: 'Mine' })).toBeTruthy();
  });

  it('keeps Archived collapsed when an archived Session is opened from the palette, showing only its card', () => {
    renderApp(new FakeMain({ projects: [loom], sessions: [session({ title: 'Old one', status: 'archived', waitingReason: undefined }), session({ title: 'Older one', status: 'archived', waitingReason: undefined })] }));

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('option', { name: /Old one/ }));

    expect(within(inbox()).getByRole('button', { name: 'Archived' }).getAttribute('aria-expanded')).toBe('false');
    expect(within(within(inbox()).getByRole('list', { name: 'Archived' })).getAllByRole('listitem').map((card) => card.getAttribute('aria-label'))).toEqual(['Old one']);
  });

  it('marks a Session read when it is opened, and lets Mark unread stick while it is shown', async () => {
    const unread = session({ title: 'News', unread: true });
    const main = renderApp(new FakeMain({ projects: [loom], sessions: [unread] }));
    expect(within(within(inbox()).getByRole('listitem', { name: 'News' })).queryByRole('button', { name: 'Mark unread' })).toBeNull();

    fireEvent.click(within(inbox()).getByRole('button', { name: 'News' }));
    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'sessions.setUnread')).toEqual([{ command: 'sessions.setUnread', params: { id: unread.id, unread: false } }]));
    act(() => main.publish('sessions', [{ ...unread, unread: false }]));

    fireEvent.click(within(within(inbox()).getByRole('listitem', { name: 'News' })).getByRole('button', { name: 'Mark unread' }));
    act(() => main.publish('sessions', [{ ...unread, unread: true }]));

    expect(main.invoked.filter((i) => i.command === 'sessions.setUnread').map((i) => i.params)).toEqual([
      { id: unread.id, unread: false },
      { id: unread.id, unread: true },
    ]);
    expect(within(within(inbox()).getByRole('listitem', { name: 'News' })).getByRole('img', { name: 'Unread' })).toBeTruthy();
  });

  it('archives a Session from its row', async () => {
    const waiting = session({ title: 'Done with this' });
    const main = renderApp(new FakeMain({ projects: [loom], sessions: [waiting] }));

    fireEvent.click(within(within(inbox()).getByRole('listitem', { name: 'Done with this' })).getByRole('button', { name: 'Archive' }));

    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'sessions.archive')).toEqual([{ command: 'sessions.archive', params: { id: waiting.id } }]));
  });

  it('warns before archiving a row with unsaved work: Cancel keeps it, Discard and archive archives it', async () => {
    const dirty = session({ title: 'Half done', workingCopy: { kind: 'worktree', path: '/home/dev/loom/worktrees/loom/half' } });
    const main = renderApp(
      new FakeMain({ projects: [loom], sessions: [dirty] }, { 'sessions.archive': ({ discard }) => (discard ? { archived: true } : { archived: false, unsavedWork: { uncommitted: true, unpushedCommits: 2, detached: false } }) }),
    );
    const archive = () => fireEvent.click(within(within(inbox()).getByRole('listitem', { name: 'Half done' })).getByRole('button', { name: 'Archive' }));

    archive();
    const warning = await screen.findByRole('alertdialog', { name: 'Archive with unsaved work?' });
    expect(warning.textContent).toContain('uncommitted changes and 2 unpushed commits');
    fireEvent.click(within(warning).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();

    archive();
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Discard and archive' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(main.invoked.filter((i) => i.command === 'sessions.archive').map((i) => i.params)).toEqual([{ id: dirty.id }, { id: dirty.id }, { id: dirty.id, discard: true }]);
  });

  it('keeps unsaved work, when told to, as a WIP commit on the branch, and says the archive can be undone', async () => {
    const dirty = session({ title: 'Half done', branch: 'loom/half', workingCopy: { kind: 'worktree', path: '/home/dev/loom/worktrees/loom/half' } });
    const main = renderApp(
      new FakeMain({ projects: [loom], sessions: [dirty] }, { 'sessions.archive': ({ commitWork }) => (commitWork ? { archived: true } : { archived: false, unsavedWork: { uncommitted: true, unpushedCommits: 0, detached: false } }) }),
    );
    fireEvent.click(within(within(inbox()).getByRole('listitem', { name: 'Half done' })).getByRole('button', { name: 'Archive' }));

    const warning = await screen.findByRole('alertdialog', { name: 'Archive with unsaved work?' });
    expect(warning.textContent).toContain('keep them on its branch loom/half as a WIP commit, there when the Session reopens');
    fireEvent.click(within(warning).getByRole('button', { name: 'Commit and archive' }));

    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'sessions.archive').map((i) => i.params)).toEqual([{ id: dirty.id }, { id: dirty.id, commitWork: true }]));
    const toast = await screen.findByRole('group', { name: 'What was done' });
    expect(toast.textContent).toContain('Archived “Half done”');
    expect(within(toast).getByRole('button', { name: /Undo/ })).toBeTruthy();
  });

  it('says, archiving a Session with queued messages, that they are kept for when it reopens', async () => {
    const queued = session({ title: 'Busy', queue: [{ id: 1, text: 'Next' }, { id: 2, text: 'After' }] });
    renderApp(new FakeMain({ projects: [loom], sessions: [queued] }));
    fireEvent.click(within(within(inbox()).getByRole('listitem', { name: 'Busy' })).getByRole('button', { name: 'Archive' }));

    expect((await screen.findByText(/its 2 queued messages are kept for when it reopens/)).textContent).toContain('Archived “Busy”');
  });

  it('flags a Session whose worktree is missing, offering only Archive', () => {
    const missing = session({ title: 'Gone', workingCopy: { kind: 'worktree', path: '/home/dev/loom/worktrees/loom/gone' }, worktreeMissing: true });
    renderApp(new FakeMain({ projects: [loom], sessions: [missing] }));

    const row = within(inbox()).getByRole('listitem', { name: 'Gone' });

    expect(within(row).getByRole('status', { name: 'Worktree missing' })).toBeTruthy();
    expect(within(row.querySelector('.hover-actions') as HTMLElement).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Archive']);
  });

  it('focuses the composer of a Session opened from its row, but not of one stepped to with j', () => {
    renderApp(new FakeMain({ projects: [loom], sessions: [session({ title: 'First', updatedAt: NOW }), session({ title: 'Second', updatedAt: NOW - 1 })] }));
    const prompt = () => within(screen.getByRole('main', { name: 'Session' })).getByRole('textbox', { name: 'Prompt' });

    fireEvent.click(within(inbox()).getByRole('button', { name: 'First' }));
    expect(document.activeElement).toBe(prompt());
    fireEvent.click(within(inbox()).getByRole('button', { name: 'First' }));
    expect(document.activeElement).toBe(prompt());

    prompt().blur();
    fireEvent.keyDown(document.body, { key: 'j' });
    expect(within(inbox()).queryAllByRole('button', { current: true }).map((b) => b.getAttribute('aria-label'))).toEqual(['Second']);
    expect(document.activeElement).not.toBe(prompt());
  });

  it('opens a row with its composer focused, and the Session leaves the Inbox once sent', async () => {
    const waiting = session({ title: 'Asked me something', waitingReason: 'question' });
    const main = renderApp(
      new FakeMain({ projects: [loom], sessions: [waiting] }, {
        'sessions.send': () => {
          main.publish('sessions', [{ ...waiting, status: 'working', waitingReason: undefined, unread: false }]);
          return { sent: true };
        },
      }),
    );
    const row = within(inbox()).getByRole('listitem', { name: 'Asked me something' });
    expect(within(row).queryByRole('button', { name: 'Reply' })).toBeNull();

    fireEvent.click(within(row).getByRole('button', { name: 'Asked me something' }));

    const prompt = within(screen.getByRole('main', { name: 'Session' })).getByRole('textbox', { name: 'Prompt' });
    expect(document.activeElement).toBe(prompt);
    typeIn(prompt, 'Yes, go ahead');
    fireEvent.keyDown(prompt, { key: 'Enter' });

    await waitFor(() => expect(within(inbox()).queryByRole('list', { name: 'Inbox' })).toBeNull());
    expect(within(inbox()).getByRole('button', { name: 'Working' }).textContent).toContain('1');
    expect(within(within(inbox()).getByRole('list', { name: 'Working' })).getByRole('button', { name: 'Asked me something' }).getAttribute('aria-current')).toBe('true');
  });

  it('shows the linked issue and Merge request before the branch, numbered the way each Forge does', () => {
    renderApp(
      new FakeMain({
        projects: [loom, billing],
        sessions: [
          session({
            title: 'On GitHub',
            projectId: loom.id,
            branch: 'loom/28-flaky-cleanup',
            issue: { number: 28, url: 'https://github.com/theholocoder/loom/issues/28' },
            mergeRequest: { number: 40, url: 'https://github.com/theholocoder/loom/pull/40' },
          }),
          session({
            title: 'On GitLab',
            projectId: billing.id,
            branch: 'billing/112-retry-limit',
            issue: { number: 112, url: 'https://gitlab.com/acme/billing-api/-/issues/112' },
            mergeRequest: { number: 87, url: 'https://gitlab.com/acme/billing-api/-/merge_requests/87' },
          }),
          session({ title: 'Unlinked', projectId: loom.id, branch: 'loom/spike' }),
        ],
      }),
    );
    const refs = (title: string) =>
      ['Issue', 'Merge request', 'Branch'].map((what) => within(within(inbox()).getByRole('listitem', { name: title })).queryByTitle(what)?.textContent ?? null);

    expect(refs('On GitHub')).toEqual(['#28', '#40', 'loom/28-flaky-cleanup']);
    expect(refs('On GitLab')).toEqual(['#112', '!87', 'billing/112-retry-limit']);
    expect(refs('Unlinked')).toEqual([null, null, 'loom/spike']);
  });

  it("opens a row's Merge request in the browser", () => {
    const linked = session({ title: 'Linked', mergeRequest: { number: 40, url: 'https://github.com/theholocoder/loom/pull/40' } });
    const main = renderApp(new FakeMain({ projects: [loom], sessions: [linked] }));
    const row = within(within(inbox()).getByRole('listitem', { name: 'Linked' }));
    expect(row.queryByRole('button', { name: 'Create Merge request' })).toBeNull();

    fireEvent.click(row.getByRole('button', { name: 'Open Merge request #40' }));

    expect(main.invoked.filter((i) => i.command === 'links.open')).toEqual([{ command: 'links.open', params: { url: 'https://github.com/theholocoder/loom/pull/40' } }]);
  });

  it('asks the agent to create a Merge request when the Forge is on and none is linked', () => {
    const unlinked = session({ title: 'Unlinked' });
    const offline = { ...billing, forge: { state: 'signed-out', checking: false, kind: 'gitlab', host: 'gitlab.com' } } satisfies Project;
    const main = renderApp(new FakeMain({ projects: [loom, offline], sessions: [unlinked, session({ title: 'Forge off', projectId: offline.id })] }));
    const row = (title: string) => within(within(inbox()).getByRole('listitem', { name: title }));
    expect(row('Forge off').queryByRole('button', { name: /Merge request/ })).toBeNull();

    fireEvent.click(row('Unlinked').getByRole('button', { name: 'Create Merge request' }));

    expect(main.invoked.filter((i) => i.command === 'sessions.requestMergeRequest')).toEqual([{ command: 'sessions.requestMergeRequest', params: { id: unlinked.id } }]);
  });

  it('says why a row action failed, until the Session changes', async () => {
    const waiting = session({ title: 'Stubborn' });
    const main = renderApp(
      new FakeMain({ projects: [loom], sessions: [waiting] }, {
        'sessions.requestMergeRequest': () => {
          throw new Error("This Session's agent has stopped, and Loom can't resume it yet.");
        },
      }),
    );
    const row = within(within(inbox()).getByRole('listitem', { name: 'Stubborn' }));

    fireEvent.click(row.getByRole('button', { name: 'Create Merge request' }));

    expect((await row.findByRole('alert')).textContent).toBe("This Session's agent has stopped, and Loom can't resume it yet.");
    act(() => main.publish('sessions', [{ ...waiting, waitingReason: 'error', updatedAt: waiting.updatedAt + 1_000 }]));
    expect(within(within(inbox()).getByRole('listitem', { name: 'Stubborn' })).queryByRole('alert')).toBeNull();
  });
});

describe('pinned Sessions', () => {
  const titles = (section: string) => within(within(inbox()).getByRole('list', { name: section })).getAllByRole('listitem').map((row) => row.getAttribute('aria-label'));
  const snoozedUntil = NOW + 3_600_000;

  it('come first in the Inbox, Pending approval, Snoozed and Working, each marked pinned, and in that order with j', () => {
    renderApp(
      new FakeMain({
        projects: [loom],
        sessions: [
          session({ title: 'Older pinned', pinned: true, updatedAt: NOW - 5 * 60_000 }),
          session({ title: 'Recent', updatedAt: NOW - 60_000 }),
          session({ title: 'Reviewed', waitingReason: 'stopped', updatedAt: NOW - 60_000, ...openMergeRequest }),
          session({ title: 'Reviewed pinned', waitingReason: 'stopped', pinned: true, updatedAt: NOW - 5 * 60_000, ...openMergeRequest }),
          session({ title: 'Wakes first', snoozedUntil }),
          session({ title: 'Wakes later pinned', pinned: true, snoozedUntil: snoozedUntil + 60_000 }),
          session({ title: 'Busy', status: 'working', waitingReason: undefined }),
          session({ title: 'Busy pinned', status: 'working', waitingReason: undefined, pinned: true }),
        ],
      }),
    );
    for (const section of ['Pending approval', 'Snoozed', 'Working']) fireEvent.click(within(inbox()).getByRole('button', { name: section }));

    expect(titles('Inbox')).toEqual(['Older pinned', 'Recent']);
    expect(titles('Pending approval')).toEqual(['Reviewed pinned', 'Reviewed']);
    expect(titles('Snoozed')).toEqual(['Wakes later pinned', 'Wakes first']);
    expect(titles('Working')).toEqual(['Busy pinned', 'Busy']);
    expect(within(within(inbox()).getByRole('listitem', { name: 'Older pinned' })).getByRole('img', { name: 'Pinned' })).toBeTruthy();
    expect(within(within(inbox()).getByRole('listitem', { name: 'Recent' })).queryByRole('img', { name: 'Pinned' })).toBeNull();

    const current = () => within(inbox()).queryAllByRole('button', { current: true }).map((b) => b.getAttribute('aria-label'));
    fireEvent.keyDown(document.body, { key: 'j' });
    expect(current()).toEqual(['Older pinned']);
    fireEvent.keyDown(document.body, { key: 'j' });
    expect(current()).toEqual(['Recent']);
  });

  it('bring their Session tree first, ahead of more recent Sessions', () => {
    const first = session({ title: 'Plan billing', updatedAt: NOW - 10 * 60_000 });
    renderApp(
      new FakeMain({
        projects: [loom],
        sessions: [first, session({ title: 'Recent', updatedAt: NOW - 60_000 }), session({ title: 'Nested pinned', parentId: first.id, treeId: first.id, pinned: true, updatedAt: NOW - 20 * 60_000 })],
      }),
    );

    expect(titles('Inbox')).toEqual(['Plan billing', 'Nested pinned', 'Plan billing', 'Recent']);
  });
});

describe('the Inbox grouped by Project', () => {
  const rows = (list: HTMLElement) => within(list).getAllByRole('listitem').map((row) => row.getAttribute('aria-label'));
  const groups = () => within(inbox()).queryAllByRole('region').map((group) => group.getAttribute('aria-label'));
  const group = (name: string) => within(inbox()).getByRole('region', { name });
  const current = () => within(inbox()).queryAllByRole('button', { current: true }).map((b) => b.getAttribute('aria-label'));

  async function renderGrouped(sessions: Session[], projects = [billing, loom]) {
    const main = new FakeMain({ projects, sessions });
    await main.invoke('settings.set', { groupByProject: true });
    return renderApp(main);
  }

  it('turns on from Settings, Appearance', async () => {
    const main = renderApp(new FakeMain({ projects: [billing, loom], sessions: [session({ title: 'Fix login' })] }));
    expect(groups()).toEqual([]);

    fireEvent.click(within(inbox()).getByRole('button', { name: 'Settings' }));
    settingsPage('Appearance');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Group by Project' }));

    await waitFor(() => expect(groups()).toEqual(['loom']));
    expect(main.calls('settings.set')).toEqual([{ groupByProject: true }]);
  });

  it('lists each Project’s Sessions under its name, Projects by name, pinned Sessions, then blocked ones, then the most recent, and steps in that order', async () => {
    await renderGrouped([
      session({ title: 'Loom recent', updatedAt: NOW - 60_000 }),
      session({ title: 'Billing recent', projectId: billing.id, updatedAt: NOW - 2 * 60_000 }),
      session({ title: 'Loom pinned', pinned: true, updatedAt: NOW - 9 * 60_000 }),
      session({ title: 'Billing older', projectId: billing.id, updatedAt: NOW - 5 * 60_000 }),
      session({ title: 'Billing blocked', projectId: billing.id, waitingReason: 'approval', updatedAt: NOW - 9 * 60_000 }),
    ]);

    expect(groups()).toEqual(['billing-api', 'loom']);
    expect(rows(group('billing-api'))).toEqual(['Billing blocked', 'Billing recent', 'Billing older']);
    expect(rows(group('loom'))).toEqual(['Loom pinned', 'Loom recent']);
    expect(within(within(group('loom')).getByRole('listitem', { name: 'Loom recent' })).getByTitle('loom')).toBeTruthy();
    expect(within(group('loom')).getByRole('button', { name: 'loom' }).textContent).toBe('loom');

    fireEvent.keyDown(document.body, { key: 'j' });
    expect(current()).toEqual(['Billing blocked']);
    fireEvent.keyDown(document.body, { key: '4', code: 'Digit4', ctrlKey: true });
    expect(current()).toEqual(['Loom pinned']);
  });

  it('keeps a Session tree whole in its group, the count as it is, and the other sections ungrouped', async () => {
    const parent = session({ title: 'Plan', updatedAt: NOW - 10 * 60_000 });
    await renderGrouped([
      parent,
      session({ title: 'Nested', parentId: parent.id, treeId: parent.id, updatedAt: NOW - 60_000 }),
      session({ title: 'Billing', projectId: billing.id }),
      session({ title: 'Busy', status: 'working', waitingReason: undefined }),
    ]);

    expect(rows(within(group('loom')).getByRole('list', { name: 'Plan’s Session tree' }))).toEqual(['Nested', 'Plan']);
    expect(inbox().querySelector('.side-list > .section-head')!.textContent).toContain('3');
    fireEvent.click(within(inbox()).getByRole('button', { name: 'Working' }));
    expect(rows(within(inbox()).getByRole('list', { name: 'Working' }))).toEqual(['Busy']);
    expect(groups()).toEqual(['billing-api', 'loom']);
  });

  it('groups the Sessions of a Project removed from Loom under its name', async () => {
    const main = await renderGrouped([session({ title: 'Left over', projectId: 9 }), session({ title: 'Fix login' })]);
    act(() => main.publish('removedProjects', [{ id: 9, name: 'attic', color: 'blue' }]));

    expect(groups()).toEqual(['attic', 'loom']);
    fireEvent.keyDown(document.body, { key: 'j' });
    expect(current()).toEqual(['Left over']);
  });

  it('folds a group to its count and an unread dot, and keeps it folded while the Inbox is collapsed', async () => {
    await renderGrouped([session({ title: 'Unread', unread: true }), session({ title: 'Read' }), session({ title: 'Billing', projectId: billing.id })]);
    const separator = (name: RegExp) => within(inbox()).getByRole('button', { name });
    expect(separator(/^loom/).getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(separator(/^loom/));
    fireEvent.click(separator(/^billing-api/));

    expect(within(group('loom')).queryAllByRole('listitem')).toEqual([]);
    expect(separator(/^loom/).getAttribute('aria-expanded')).toBe('false');
    expect(separator(/^loom/).textContent).toBe('loom2');
    expect(within(separator(/^loom/)).getByRole('img', { name: 'Unread' })).toBeTruthy();
    expect(separator(/^billing-api/).textContent).toBe('billing-api1');
    expect(within(separator(/^billing-api/)).queryByRole('img', { name: 'Unread' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Collapse the Inbox' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show the Inbox' }));
    expect(within(group('loom')).queryAllByRole('listitem')).toEqual([]);

    fireEvent.click(separator(/^loom/));
    expect(rows(group('loom'))).toEqual(['Unread', 'Read']);
  });

  it('reaches a folded group’s Sessions with the shortcuts, unfolding only the group of the one selected', async () => {
    await renderGrouped([
      session({ title: 'Loom one' }),
      session({ title: 'Billing one', projectId: billing.id }),
      session({ title: 'Loom busy', status: 'working', waitingReason: undefined }),
    ]);
    for (const name of ['loom', 'billing-api']) fireEvent.click(within(inbox()).getByRole('button', { name }));
    fireEvent.click(within(inbox()).getByRole('button', { name: 'Working' }));

    fireEvent.click(within(inbox()).getByRole('button', { name: 'Loom busy' }));
    expect(within(group('loom')).queryAllByRole('listitem')).toEqual([]);

    fireEvent.keyDown(document.body, { key: '2', code: 'Digit2', ctrlKey: true });
    expect(rows(group('loom'))).toEqual(['Loom one']);
    expect(current()).toEqual(['Loom one']);
    expect(within(group('billing-api')).queryAllByRole('listitem')).toEqual([]);
  });

  it('unfolds the group of a Session that entered the Inbox after the toast that opens it', async () => {
    const parent = session({ title: 'Plan' });
    const nested = session({ title: 'Nested', parentId: parent.id, treeId: parent.id, status: 'working', waitingReason: undefined });
    const main = await renderGrouped([parent, nested]);
    fireEvent.click(within(inbox()).getByRole('button', { name: 'loom' }));

    act(() => main.publish('nestedSessionAction', { kind: 'messaged', parentId: parent.id, sessionId: nested.id }));
    act(() => main.publish('sessions', [parent, { ...nested, status: 'waiting', waitingReason: 'question' }]));
    fireEvent.click(within(screen.getByRole('group', { name: 'What was done' })).getByRole('button', { name: 'Open' }));

    expect(current()).toEqual(['Nested']);
  });

  it('unfolds the group of a Session selected while it is being archived', async () => {
    const going = session({ title: 'Going', status: 'archived', waitingReason: undefined, archiving: { steps: ['stop-agent'], done: 0, before: { status: 'waiting', waitingReason: 'finished', updatedAt: NOW }, startedAt: NOW } });
    const main = await renderGrouped([going]);
    fireEvent.click(within(inbox()).getByRole('button', { name: 'loom' }));

    act(() => main.publish('openSession', { sessionId: going.id, click: 1 }));

    expect(current()).toEqual(['Going']);
  });
});
