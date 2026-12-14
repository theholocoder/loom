import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { Project, Session, UsageCost, UsageDashboard } from '../../src/shared/api';
import { emptyDashboard, FakeMain } from './fake-main';

afterEach(cleanup);

const reported = (usd: number): UsageCost => ({ reported: usd, estimated: 0, apiEquivalent: 0, unknownTokens: 0 });

const project: Project = {
  id: 1,
  name: 'loom',
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/loom' },
  forge: { state: 'available', checking: false, kind: 'github', host: 'github.com', repository: 'theholocoder/loom' },
};

const session: Session = {
  id: 7,
  projectId: 1,
  title: 'Fix the login bug',
  workingCopy: { kind: 'checkout', path: '/home/dev/loom' },
  agent: 'OpenCode',
  status: 'archived',
  unread: false,
  createdAt: 1,
  updatedAt: 2,
};

function dashboard(days: UsageDashboard['days'] = 7): UsageDashboard {
  const empty = emptyDashboard(days);
  return {
    ...empty,
    perDay: empty.perDay.map((d, i) => (i === days - 1 ? { ...d, tokens: 1_200_000, byPlace: { 'project:1': 900_000, 'project:2': 300_000 } } : d)),
    tokens: 1_200_000,
    cost: reported(3.4),
    sessionsStarted: 5,
    mergeRequestsMerged: 2,
    medianRunMs: 400_000,
    medianWaitMs: 22 * 60_000,
    perPlace: [
      { key: 'project:1', projectId: 1, label: 'loom', color: 'blue', tokens: 900_000 },
      { key: 'project:2', projectId: 2, label: 'docs', color: 'orange', tokens: 300_000 },
    ],
    perModel: [
      { model: 'anthropic/claude-sonnet-5-5', name: 'Claude Sonnet 5.5', tokens: 1_000_000, cost: reported(3) },
      { model: 'openai/gpt-5.1', tokens: 200_000, cost: reported(0.4) },
    ],
    mix: { input: 300_000, output: 100_000, cacheRead: 700_000, cacheWrite: 50_000, reasoning: 50_000 },
    cacheHitRate: 700_000 / 1_050_000,
    outcomes: { merged: 2, closed: 0, archived: 1, open: 2, stuck: 1 },
    topSessions: [
      {
        sessionId: 7,
        title: 'Fix the login bug',
        projectId: 1,
        project: 'loom',
        issue: { number: 42, url: 'https://github.com/theholocoder/loom/issues/42' },
        mergeRequest: { number: 12, url: 'https://github.com/theholocoder/loom/pull/12' },
        model: 'anthropic/claude-sonnet-5-5',
        modelName: 'Claude Sonnet 5.5',
        tokens: 900_000,
        cost: reported(2.5),
        workingMs: 72 * 60_000,
        outcome: 'merged',
      },
      { sessionId: 99, title: 'Old Session', projectId: 3, project: 'gone', model: 'openai/gpt-5.1', tokens: 300_000, cost: reported(0.4), workingMs: 30_000, outcome: 'archived' },
    ],
  };
}

function openDashboard(main: FakeMain) {
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
  return screen.getByRole('dialog', { name: 'Dashboard' });
}

const tile = (view: HTMLElement, name: string) => within(view).getByRole('group', { name });

describe('the dashboard', () => {
  it('shows the headline tiles over the last 7 days, the cost with the Sessions started under it, and no wait tile', async () => {
    const main = new FakeMain({ projects: [project], sessions: [session] }, { 'usage.dashboard': ({ days }) => dashboard(days) });
    const view = openDashboard(main);

    await within(view).findByRole('group', { name: 'Tokens' });
    expect(main.invoked).toContainEqual({ command: 'usage.dashboard', params: { days: 7 } });
    expect(tile(view, 'Tokens').textContent).toContain('1.2MOver the last 7 days');
    expect(tile(view, 'Cost').textContent).toContain('$3.405 sessions');
    expect(within(tile(view, 'Cost')).getByRole('img', { name: /^An estimate: what agents reported, plus what they report no cost for at Model prices\.$/ })).toBeTruthy();
    expect(within(view).queryByRole('group', { name: 'Sessions started' })).toBeNull();
    expect(tile(view, 'Sessions merged').textContent).toContain('2 Sessions still open');
    expect(tile(view, 'Cache hit rate').textContent).toContain('67%');
    expect(tile(view, 'Median agent run').textContent).toContain('6m 40s');
    expect(within(view).queryByRole('group', { name: 'Median wait for you' })).toBeNull();
  });

  it('leaves the tokens of unknown cost out of the Cost, saying how many there are', async () => {
    let counted = { cost: { ...reported(0), unknownTokens: 1_200_000 } };
    const main = new FakeMain({ projects: [project], sessions: [session] }, { 'usage.dashboard': ({ days }) => ({ ...dashboard(days), ...counted }) });
    const view = openDashboard(main);

    await within(view).findByRole('group', { name: 'Tokens' });
    expect(tile(view, 'Cost').textContent).toContain('$0.00');
    expect(within(tile(view, 'Cost')).getByRole('img', { name: /1\.2M tokens of unknown cost left out/ })).toBeTruthy();

    counted = { cost: { ...reported(3.4), unknownTokens: 300_000 } };
    act(() => main.publish('usage', { counting: false, revision: 2 }));
    await waitFor(() => expect(tile(view, 'Cost').textContent).toContain('$3.40'));
    expect(tile(view, 'Cost').textContent).not.toContain('+ unknown');
  });

  it('counts what a subscription included at API prices in the Cost, saying how much the plan covered', async () => {
    let counted: Pick<UsageDashboard, 'cost' | 'plans'> = { cost: { reported: 1, estimated: 2.4, apiEquivalent: 85.2, unknownTokens: 0 }, plans: ['Pro'] };
    const main = new FakeMain({ projects: [project], sessions: [session] }, { 'usage.dashboard': ({ days }) => ({ ...dashboard(days), ...counted }) });
    const view = openDashboard(main);

    await within(view).findByRole('group', { name: 'Tokens' });
    expect(within(tile(view, 'Cost')).getAllByText(/./).map((line) => line.textContent)).toEqual(expect.arrayContaining(['$88.60', '5 sessions', 'Pro covers $85.20']));

    counted = { cost: { reported: 0, estimated: 0, apiEquivalent: 85.2, unknownTokens: 0 }, plans: ['Max'] };
    act(() => main.publish('usage', { counting: false, revision: 2 }));
    await waitFor(() => expect(tile(view, 'Cost').textContent).toContain('$85.205 sessionsMax covers $85.20'));
  });

  it('shows each Top Session’s cost, what a subscription included dimmed apart', async () => {
    const base = dashboard();
    const included: UsageCost = { reported: 0, estimated: 0, apiEquivalent: 12.5, unknownTokens: 0 };
    const withPlan: UsageDashboard = { ...base, topSessions: [{ ...base.topSessions[0]!, cost: included }, base.topSessions[1]!] };
    const main = new FakeMain({ projects: [project], sessions: [session] }, { 'usage.dashboard': () => withPlan });
    const view = openDashboard(main);
    await within(view).findByRole('group', { name: 'Tokens' });

    const table = within(view).getByRole('table', { name: 'Top Sessions by tokens' });
    expect(within(within(table).getAllByRole('row')[1]!).getAllByRole('cell')[5]!.textContent).toBe('≈ $12.50 included');
  });

  it('switches the per-model card from tokens to cost, the dearest model first, saying what has no price, and keeps it across ranges', async () => {
    const perModel: UsageDashboard['perModel'] = [
      { model: 'anthropic/claude-sonnet-5-5', name: 'Claude Sonnet 5.5', tokens: 1_000_000, cost: { ...reported(0.5), unknownTokens: 20_000 } },
      { model: 'openai/gpt-5.1', tokens: 200_000, cost: { reported: 0, estimated: 0.4, apiEquivalent: 12.1, unknownTokens: 0 } },
      { model: 'local/mystery', tokens: 100_000, cost: { reported: 0, estimated: 0, apiEquivalent: 0, unknownTokens: 100_000 } },
    ];
    const main = new FakeMain({ projects: [project] }, { 'usage.dashboard': ({ days }) => ({ ...dashboard(days), perModel }) });
    const view = openDashboard(main);
    await within(view).findByRole('group', { name: 'Tokens' });

    const tokens = within(view).getByRole('list', { name: 'Tokens per model' });
    expect(within(tokens).getAllByRole('listitem').map((i) => i.textContent)).toEqual(['Claude Sonnet 5.5' + '1.0M', 'openai/gpt-5.1' + '200k', 'local/mystery' + '100k']);
    expect(within(view).getByRole('radio', { name: 'Tokens' }).getAttribute('aria-checked')).toBe('true');

    fireEvent.click(within(view).getByRole('radio', { name: 'Cost' }));

    expect(within(view).getByRole('heading', { name: 'Cost per model' })).toBeTruthy();
    const costs = within(view).getByRole('list', { name: 'Cost per model' });
    expect(within(costs).getAllByRole('listitem').map((i) => i.textContent)).toEqual(['openai/gpt-5.1' + '$12.50', 'Claude Sonnet 5.5' + '$0.50 + unknown', 'local/mystery' + 'Unknown']);

    fireEvent.click(within(view).getByRole('radio', { name: '30 days' }));
    await waitFor(() => expect(main.invoked).toContainEqual({ command: 'usage.dashboard', params: { days: 30 } }));
    await waitFor(() => expect(within(view).getByRole('list', { name: 'Cost per model' })).toBeTruthy());
  });

  it('switches between 7, 30 and 90 days', async () => {
    const main = new FakeMain({ projects: [project] }, { 'usage.dashboard': ({ days }) => dashboard(days) });
    const view = openDashboard(main);
    await within(view).findByRole('group', { name: 'Tokens' });

    fireEvent.click(within(view).getByRole('radio', { name: '30 days' }));

    await waitFor(() => expect(main.invoked).toContainEqual({ command: 'usage.dashboard', params: { days: 30 } }));
    expect(within(view).getByRole('radio', { name: '30 days' }).getAttribute('aria-checked')).toBe('true');
    expect(within(view).getByRole('radio', { name: '90 days' })).toBeTruthy();
  });

  it('charts tokens per day, Project and model (by name, provider/model in its tooltip), the token mix with the cache hit rate, and Session outcomes', async () => {
    const main = new FakeMain({ projects: [project] }, { 'usage.dashboard': ({ days }) => dashboard(days) });
    const view = openDashboard(main);
    await within(view).findByRole('group', { name: 'Tokens' });

    expect(within(view).getByRole('img', { name: 'Tokens per day by Project' })).toBeTruthy();
    const perPlace = within(view).getByRole('list', { name: 'Tokens per Project' });
    expect(within(perPlace).getAllByRole('listitem').map((i) => i.textContent)).toEqual(['loom900k', 'docs300k']);
    const perModel = within(view).getByRole('list', { name: 'Tokens per model' });
    expect(within(perModel).getAllByRole('listitem').map((i) => i.textContent)).toEqual(['Claude Sonnet 5.5' + '1.0M', 'openai/gpt-5.1' + '200k']);
    expect(within(perModel).getByText('Claude Sonnet 5.5').title).toBe('anthropic/claude-sonnet-5-5');
    const mix = within(view).getByRole('region', { name: 'Token mix' });
    expect(mix.textContent).toContain('cache read 58%');
    expect(mix.textContent).toContain('Cache hit rate 67%');
    const outcomes = within(view).getByRole('list', { name: 'Session outcomes' });
    expect(within(outcomes).getAllByRole('listitem').map((i) => i.textContent)).toEqual(['Merged2', 'Closed0', 'Archived, no Merge request1', 'Open2', 'Stuck at least once1']);
  });

  it('shows a share of the token mix under 1% as <1%, not as 0%', async () => {
    const tiny = { ...dashboard(), tokens: 1_000_000, mix: { input: 150_000, output: 4_000, cacheRead: 830_000, cacheWrite: 15_000, reasoning: 1_000 } };
    const main = new FakeMain({ projects: [project] }, { 'usage.dashboard': () => tiny });
    const view = openDashboard(main);
    await within(view).findByRole('group', { name: 'Tokens' });

    const mix = within(view).getByRole('region', { name: 'Token mix' });
    expect(mix.textContent).toContain('output <1%');
    expect(mix.textContent).toContain('reasoning <1%');
    expect(within(mix).getByText('output <1%').title).toBe(`${(4000).toLocaleString()} tokens`);
  });

  it('shows use outside any Project with the rest, together as "Other projects", last', async () => {
    const base = dashboard();
    const withFolders: UsageDashboard = {
      ...base,
      perDay: base.perDay.map((d, i) => (i === 6 ? { ...d, tokens: 1_350_000, byPlace: { ...d.byPlace, 'folder:native:/home/me/notes': 100_000, other: 50_000 } } : d)),
      tokens: 1_350_000,
      perPlace: [...base.perPlace, { key: 'folder:native:/home/me/notes', label: 'notes', folder: '/home/me/notes', color: 'aqua', tokens: 100_000 }, { key: 'other', label: 'Other folders', tokens: 50_000 }],
    };
    const main = new FakeMain({ projects: [project] }, { 'usage.dashboard': () => withFolders });
    const view = openDashboard(main);
    await within(view).findByRole('group', { name: 'Tokens' });

    const perPlace = within(view).getByRole('list', { name: 'Tokens per Project' });
    expect(within(perPlace).getAllByRole('listitem').map((i) => i.textContent)).toEqual(['loom900k', 'docs300k', 'Other projects150k']);
    expect(within(perPlace).getByText('Other projects').title).toBe('/home/me/notes: 100k\nOther folders: 50k');
    expect(within(view).queryByRole('region', { name: 'Outside Loom' })).toBeNull();
    const legend = view.querySelector('.legend')!;
    expect([...legend.children].map((i) => i.textContent)).toEqual(['loom', 'docs', 'Other projects']);
    const chart = within(view).getByRole('img', { name: 'Tokens per day by Project' });
    expect(chart.querySelectorAll('rect[fill]')).toHaveLength(3);
    expect([...chart.querySelectorAll('title')].at(-1)!.textContent).toMatch(/\nOther projects: 150k$/);
  });

  it('counts a Project kept off the Dashboard in "Other projects", per Project and per day', async () => {
    const docs: Project = { ...project, id: 2, name: 'docs', color: 'orange', offDashboard: true, checkout: { environmentId: 'native', path: '/home/dev/docs' } };
    const view = openDashboard(new FakeMain({ projects: [project, docs] }, { 'usage.dashboard': () => dashboard() }));
    await within(view).findByRole('group', { name: 'Tokens' });

    const perPlace = within(view).getByRole('list', { name: 'Tokens per Project' });
    expect(within(perPlace).getAllByRole('listitem').map((i) => i.textContent)).toEqual(['loom900k', 'Other projects300k']);
    expect(within(perPlace).getByText('Other projects').title).toBe('docs: 300k');
    const legend = view.querySelector('.legend')!;
    expect([...legend.children].map((i) => i.textContent)).toEqual(['loom', 'Other projects']);
    const chart = within(view).getByRole('img', { name: 'Tokens per day by Project' });
    expect([...chart.querySelectorAll('title')].at(-1)!.textContent).not.toMatch(/docs/);
  });

  it('shows no "Other projects" per Project when all use is in Projects', async () => {
    const view = openDashboard(new FakeMain({ projects: [project] }, { 'usage.dashboard': () => dashboard() }));
    await within(view).findByRole('group', { name: 'Tokens' });

    expect(within(within(view).getByRole('list', { name: 'Tokens per Project' })).queryByText('Other projects')).toBeNull();
  });

  it('shows only "Other projects" per Project when no use is in a Project', async () => {
    const onlyFolders: UsageDashboard = { ...dashboard(), perPlace: [{ key: 'folder:native:/home/me/notes', label: 'notes', folder: '/home/me/notes', color: 'aqua', tokens: 100_000 }] };
    const view = openDashboard(new FakeMain({ projects: [project] }, { 'usage.dashboard': () => onlyFolders }));
    await within(view).findByRole('group', { name: 'Tokens' });

    expect(within(within(view).getByRole('list', { name: 'Tokens per Project' })).getAllByRole('listitem').map((i) => i.textContent)).toEqual(['Other projects100k']);
  });

  it('works the numbers out again as usage is counted from the agents’ records, and says so meanwhile', async () => {
    const main = new FakeMain({ projects: [project], usage: { counting: true, revision: 0 } }, { 'usage.dashboard': ({ days }) => dashboard(days) });
    const view = openDashboard(main);
    await within(view).findByRole('group', { name: 'Tokens' });
    expect(within(view).getByRole('status').textContent).toBe('Counting usage from the agents’ records…');
    const asked = () => main.invoked.filter((i) => i.command === 'usage.dashboard').length;
    const before = asked();

    act(() => main.publish('usage', { counting: false, revision: 1 }));

    await waitFor(() => expect(asked()).toBe(before + 1));
    expect(within(view).getByRole('status').textContent).not.toContain('Counting');
    expect(main.invoked.filter((i) => i.command === 'usage.read')).toHaveLength(1);
  });

  it('lists the Top Sessions, opening one that is still on this machine', async () => {
    const main = new FakeMain({ projects: [project], sessions: [session] }, { 'usage.dashboard': ({ days }) => dashboard(days) });
    const view = openDashboard(main);
    await within(view).findByRole('group', { name: 'Tokens' });

    const table = within(view).getByRole('table', { name: 'Top Sessions by tokens' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => within(r).getAllByRole('cell').map((c) => c.textContent))).toEqual([
      ['Fix the login bug', 'loom', '#42 · #12', 'Claude Sonnet 5.5', '900k', '$2.50', '1h 12m', 'Merged'],
      ['Old Session', 'gone', '—', 'openai/gpt-5.1', '300k', '$0.40', '30s', 'Archived'],
    ]);

    expect(within(rows[0]!).getByText('Claude Sonnet 5.5').title).toBe('anthropic/claude-sonnet-5-5');

    fireEvent.click(rows[0]!);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Dashboard' })).toBeNull());
  });

  it('moves between ranges with the arrow keys', async () => {
    const main = new FakeMain({ projects: [project] }, { 'usage.dashboard': ({ days }) => dashboard(days) });
    const view = openDashboard(main);
    await within(view).findByRole('group', { name: 'Tokens' });

    fireEvent.keyDown(within(view).getByRole('radio', { name: '7 days' }), { key: 'ArrowRight' });

    expect(within(view).getByRole('radio', { name: '30 days' }).getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(within(view).getByRole('radio', { name: '30 days' }));
    await waitFor(() => expect(main.invoked).toContainEqual({ command: 'usage.dashboard', params: { days: 30 } }));
  });

  it('keeps the range picked in the settings, and opens on it next time', async () => {
    const main = new FakeMain({ projects: [project] }, { 'usage.dashboard': ({ days }) => dashboard(days) });
    const view = openDashboard(main);
    await within(view).findByRole('group', { name: 'Tokens' });

    fireEvent.click(within(view).getByRole('radio', { name: '90 days' }));

    expect(main.invoked).toContainEqual({ command: 'settings.setDashboardRange', params: { days: 90 } });
    cleanup();
    const again = openDashboard(main);
    expect(within(again).getByRole('radio', { name: '90 days' }).getAttribute('aria-checked')).toBe('true');
    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'usage.dashboard').at(-1)).toEqual({ command: 'usage.dashboard', params: { days: 90 } }));
  });

  it('opens a Top Session with Enter', async () => {
    const main = new FakeMain({ projects: [project], sessions: [session] }, { 'usage.dashboard': ({ days }) => dashboard(days) });
    const view = openDashboard(main);
    await within(view).findByRole('group', { name: 'Tokens' });

    const row = within(within(view).getByRole('table', { name: 'Top Sessions by tokens' })).getAllByRole('row')[1]!;
    fireEvent.keyDown(row, { key: 'Enter' });

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Dashboard' })).toBeNull());
  });

  it('works the numbers out again when a Session’s status changes', async () => {
    const main = new FakeMain({ projects: [project], sessions: [session] }, { 'usage.dashboard': ({ days }) => dashboard(days) });
    const view = openDashboard(main);
    await within(view).findByRole('group', { name: 'Tokens' });
    const asked = () => main.invoked.filter((i) => i.command === 'usage.dashboard').length;
    const before = asked();

    act(() => main.publish('sessions', [{ ...session, updatedAt: 99 }]));

    await waitFor(() => expect(asked()).toBe(before + 1));
  });

  it('works the numbers out again when a Project is switched off the Dashboard, saying which Sessions it lists', async () => {
    const docs: Project = { ...project, id: 2, name: 'docs', color: 'orange', checkout: { environmentId: 'native', path: '/home/dev/docs' } };
    const main = new FakeMain({ projects: [project, docs] }, { 'usage.dashboard': ({ days }) => ({ ...dashboard(days), topSessions: [] }) });
    const view = openDashboard(main);
    await within(view).findByText('No Sessions used tokens in the last 7 days.');
    const asked = () => main.invoked.filter((i) => i.command === 'usage.dashboard').length;
    const before = asked();

    act(() => main.publish('projects', [project, { ...docs, offDashboard: true }]));

    await waitFor(() => expect(asked()).toBe(before + 1));
    await within(view).findByText('No Sessions of the Projects shown on the Dashboard used tokens in the last 7 days.');
  });

  it('works the numbers out once on opening, with a Project switched off the Dashboard', async () => {
    const docs: Project = { ...project, id: 2, name: 'docs', color: 'orange', offDashboard: true, checkout: { environmentId: 'native', path: '/home/dev/docs' } };
    const main = new FakeMain({ projects: [project, docs] }, { 'usage.dashboard': ({ days }) => dashboard(days) });
    const view = openDashboard(main);
    await within(view).findByRole('group', { name: 'Tokens' });

    expect(main.invoked.filter((i) => i.command === 'usage.dashboard')).toHaveLength(1);
  });

  it('counts the Sessions started outside Loom with the rest, under the cost', async () => {
    const main = new FakeMain({ projects: [project] }, { 'usage.dashboard': ({ days }) => ({ ...dashboard(days), sessionsStarted: 5, outsideConversationsStarted: 4 }) });
    const view = openDashboard(main);

    await waitFor(() => expect(tile(view, 'Cost').textContent).toContain('9 sessions'));
    expect(tile(view, 'Median agent run').textContent).toContain('from the prompt to the reply');
  });

  it('counts one Session still open in the singular', async () => {
    const main = new FakeMain({ projects: [project] }, { 'usage.dashboard': ({ days }) => ({ ...dashboard(days), outcomes: { merged: 0, closed: 0, archived: 0, open: 1, stuck: 0 } }) });
    const view = openDashboard(main);

    await waitFor(() => expect(tile(view, 'Sessions merged').textContent).toContain('1 Session still open'));
  });

  it('shows runs and working time under a second as such, not as none', async () => {
    const main = new FakeMain(
      { projects: [project] },
      {
        'usage.dashboard': ({ days }) => {
          const data = dashboard(days);
          return { ...data, medianRunMs: 300, topSessions: [{ ...data.topSessions[1]!, workingMs: 400 }] };
        },
      },
    );
    const view = openDashboard(main);

    await waitFor(() => expect(tile(view, 'Median agent run').textContent).toContain('<1s'));
    const row = within(within(view).getByRole('table', { name: 'Top Sessions by tokens' })).getAllByRole('row')[1]!;
    expect(within(row).getAllByRole('cell')[6]!.textContent).toBe('<1s');
  });

  it('rounds token counts up into the next unit', async () => {
    const main = new FakeMain({ projects: [project] }, { 'usage.dashboard': ({ days }) => ({ ...emptyDashboard(days), tokens: 999_600 }) });
    const view = openDashboard(main);

    await waitFor(() => expect(tile(view, 'Tokens').textContent).toContain('1.0M'));
  });

  it('says so when nothing has been recorded yet', async () => {
    const main = new FakeMain({ projects: [project] });
    const view = openDashboard(main);

    await within(view).findByText('No usage recorded in the last 7 days.');
    expect(tile(view, 'Median agent run').textContent).toContain('—');
    expect(tile(view, 'Cache hit rate').textContent).toContain('—');
  });
});
