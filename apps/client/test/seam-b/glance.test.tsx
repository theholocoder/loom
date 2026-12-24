import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { Project, Server, Session } from '../../src/shared/api';
import { FakeMain } from './fake-main';
import { openFromSidebar } from './sidebar';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const project: Project = {
  id: 1,
  name: 'billing-api',
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/billing-api' },
  forge: { state: 'available', checking: false, kind: 'github', repository: 'acme/billing-api' },
};
const native = { id: 'native', label: 'Native', state: 'connected' as const, bridge: { protocolVersion: 1, version: '0.1.0', os: 'linux', arch: 'x64', home: '/home/dev' } };
const session: Session = {
  id: 7,
  projectId: 1,
  title: 'Fix login',
  workingCopy: { kind: 'worktree', path: '/home/dev/loom/worktrees/billing-api/fix-login' },
  branch: 'loom/12-invoices-show-the-wrong-currency',
  agent: 'OpenCode',
  status: 'waiting',
  waitingReason: 'finished',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};
const full: Session = {
  ...session,
  agentSessionId: 'ses_abc123',
  issue: { number: 31, url: 'https://github.com/acme/billing-api/issues/31' },
  mergeRequest: { number: 40, url: 'https://github.com/acme/billing-api/pull/40' },
  mergeRequestState: 'open',
  babysit: { ci: { status: 'failed', checks: [] }, stale: false },
  diffStat: { files: 4, added: 1210, removed: 3 },
  model: 'anthropic/claude-sonnet-5-5',
  effort: 'high',
  context: { used: 50_000, size: 200_000 },
  usage: { tokens: 125_000, reportedCost: 1.234, workingMs: 6 * 60_000 + 40_000 },
};

function renderApp(s: Session = full, handlers: ConstructorParameters<typeof FakeMain>[1] = {}) {
  const main = new FakeMain({ projects: [project], sessions: [s], environments: [native] }, handlers);
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  openFromSidebar(s.title);
  return main;
}

const composeContainer = (name: string, service: string, ports: number[] = []): Server => ({ kind: 'container', key: `container:${name}`, id: name, name, service, image: `${name}:latest`, ports });

const header = () => screen.getByRole('region', { name: 'Session header' });
const glance = () => screen.getByRole('group', { name: 'Session at a glance' });
const details = () => screen.getByRole('dialog', { name: 'Session details' });
const row = (name: string) => within(details()).getByRole('listitem', { name });
const rowText = (name: string) => Array.from(row(name).querySelector('.details-text')!.children, (line) => line.textContent);
const openMenu = () => {
  fireEvent.click(within(header()).getByRole('button', { name: 'More actions' }));
  return screen.getByRole('menu', { name: 'Session actions' });
};
const menuItems = () => within(openMenu()).getAllByRole('menuitem').map((item) => `${item.getAttribute('aria-label')}${(item as HTMLButtonElement).disabled ? ' (off)' : ''}`);

describe('the Session header', () => {
  it('keeps the worktree-missing warning in the line', () => {
    renderApp({ ...session, worktreeMissing: true });
    expect(within(header()).getByRole('status', { name: 'Worktree missing' })).toBeTruthy();
  });

  it('opens Session details from the title, and closes them again', () => {
    renderApp();
    const title = within(header()).getByRole('button', { name: 'Fix login' });
    expect(title.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(title);
    expect(details()).toBeTruthy();
    expect(title.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(title);
    expect(screen.queryByRole('dialog', { name: 'Session details' })).toBeNull();
  });
});

describe('the Glance strip', () => {
  it('shows the branch, the issue, the Merge request and its CI, the changes and the context used, in that order', () => {
    renderApp();
    expect(within(glance()).getAllByRole('button').map((b) => b.textContent)).toEqual(['loom/12-invoices-show-the-wrong-currency', '#31', '#40', 'CI failed', '4 files+1210−3', '25%']);
  });

  it('ends with the chips that come and go, steadiest first: Subagents, servers, then Background commands', () => {
    const main = renderApp({ ...full, runningSubagents: 1, backgroundCommands: 2 });
    act(() => main.publish('servers', [{ kind: 'local', key: 'vite', name: 'vite', pid: 42, command: 'npm run dev', ports: [5173] }], { sessionId: 7 }));
    expect(Array.from(glance().querySelectorAll('[data-chip]'), (chip) => chip.textContent).slice(-3)).toEqual(['1 Subagent', '1 server', '2 Background commands']);
  });

  it('lists each server by its compose service, with its full name in the tooltip, its ports and its own Stop', () => {
    const main = renderApp();
    act(() => main.publish('servers', [composeContainer('app-web-1', 'web', [8077, 8117]), composeContainer('app-db-1', 'db')], { sessionId: 7 }));
    fireEvent.click(within(glance()).getByRole('button', { name: '2 servers running' }));
    const [web, db] = within(screen.getByRole('dialog', { name: 'Servers' })).getAllByRole('listitem');
    expect(within(web!).getByText('web').title).toBe('app-web-1\napp-web-1:latest');
    expect(within(web!).getAllByRole('button').map((b) => b.title)).toEqual(['Open localhost:8077', 'Open localhost:8117', 'Open in your own browser', 'Stop web']);
    fireEvent.click(within(db!).getByRole('button', { name: 'Stop db' }));
    expect(main.calls('sessions.stopServers')).toEqual([{ id: 7, keys: ['container:app-db-1'] }]);
  });

  it('keeps the full names of containers that share a compose service', () => {
    const main = renderApp();
    act(() => main.publish('servers', [composeContainer('app-worker-1', 'worker'), composeContainer('app-worker-2', 'worker')], { sessionId: 7 }));
    fireEvent.click(within(glance()).getByRole('button', { name: '2 servers running' }));
    const list = within(screen.getByRole('dialog', { name: 'Servers' }));
    expect(list.getByRole('button', { name: 'Stop app-worker-1' })).toBeTruthy();
    expect(list.getByRole('button', { name: 'Stop app-worker-2' })).toBeTruthy();
  });

  it('shows the whole branch in its tooltip, opening Session details, and offers to copy it on a right-click', () => {
    renderApp();
    const branch = within(glance()).getByRole('button', { name: 'loom/12-invoices-show-the-wrong-currency' });
    expect(branch.title).toBe('loom/12-invoices-show-the-wrong-currency · Session details');
    expect(branch.getAttribute('data-copy')).toBe('loom/12-invoices-show-the-wrong-currency');
    fireEvent.click(branch);
    expect(rowText('Branch')).toEqual(['loom/12-invoices-show-the-wrong-currency', 'Branch']);
  });

  it('opens Changes from the diff stat', () => {
    renderApp({ ...full }, {});
    fireEvent.click(within(screen.getByRole('complementary', { name: 'Side area' })).getByRole('button', { name: 'Close Changes' }));
    expect(screen.queryByRole('complementary', { name: 'Side area' })).toBeNull();
    fireEvent.click(within(glance()).getByRole('button', { name: 'Show changes: 4 files, 1210 added, 3 removed' }));
    expect(within(screen.getByRole('complementary', { name: 'Side area' })).getByRole('tab', { name: 'Changes' }).getAttribute('aria-selected')).toBe('true');
  });

  it('says No changes, not 0 files +0 −0, for a Session that has changed nothing, and still opens Changes', () => {
    renderApp({ ...full, diffStat: { files: 0, added: 0, removed: 0 } });
    fireEvent.click(within(screen.getByRole('complementary', { name: 'Side area' })).getByRole('button', { name: 'Close Changes' }));
    const chip = within(glance()).getByRole('button', { name: 'Show changes: no changes' });
    expect(chip.textContent).toBe('No changes');
    fireEvent.click(chip);
    expect(within(screen.getByRole('complementary', { name: 'Side area' })).getByRole('tab', { name: 'Changes' }).getAttribute('aria-selected')).toBe('true');
  });

  it('says Changes before there is a diff stat, and has no branch yet before the agent starts', () => {
    renderApp({ ...session, branch: undefined, mergeRequest: undefined });
    expect(within(glance()).getByRole('button', { name: 'Show changes' }).textContent).toBe('Changes');
    expect(within(glance()).getByRole('button', { name: 'No branch yet' })).toBeTruthy();
    expect(within(glance()).getByRole('button', { name: 'Context not reported yet' }).textContent).toBe('–');
  });

  it('puts the tokens, Reported cost and Working time in the context meter’s tooltip, opening Usage', () => {
    renderApp();
    const meter = within(glance()).getByRole('button', { name: 'Context 25% used' });
    expect(meter.title).toBe('Context 25%: 50k of 200k tokens\n125k tokens · $1.23 so far · 6m 40s working');
    fireEvent.click(meter);
    const usage = screen.getByRole('dialog', { name: 'Usage' });
    expect(within(usage).getByRole('meter', { name: 'Context used' }).getAttribute('aria-valuenow')).toBe('25');
    expect(within(usage).getByRole('listitem', { name: 'Tokens' }).textContent).toBe('125k tokens$1.23 so far · 6m 40s working');
  });
});

describe('Session details', () => {
  it('shows where the Session works, copying the path and the branch, opening the editor and the terminal', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.assign(navigator, { clipboard: { writeText } });
    const main = renderApp();
    fireEvent.keyDown(document.body, { key: 'i', ctrlKey: true });
    expect(within(details()).getAllByRole('listitem').map((r) => r.getAttribute('aria-label'))).toEqual(['Project', 'Branch', 'Working copy', 'Agent', 'Agent session']);
    expect(rowText('Project')).toEqual(['billing-api', 'Native (Linux) · acme/billing-api']);
    expect(rowText('Working copy')).toEqual(['/home/dev/loom/worktrees/billing-api/fix-login', 'Worktree']);
    fireEvent.click(within(details()).getByRole('button', { name: 'Copy path' }));
    expect(writeText).toHaveBeenCalledWith('/home/dev/loom/worktrees/billing-api/fix-login');
    expect((await within(details()).findByRole('button', { name: 'Copied' })).textContent).toBe('Path');
    fireEvent.click(within(row('Branch')).getByRole('button', { name: 'Copy branch name' }));
    expect(writeText).toHaveBeenCalledWith('loom/12-invoices-show-the-wrong-currency');

    fireEvent.click(within(details()).getByRole('button', { name: 'Open in editor' }));
    fireEvent.click(within(details()).getByRole('button', { name: 'Open in terminal' }));
    expect(main.invoked.filter((c) => c.command.startsWith('sessions.openIn'))).toEqual([
      { command: 'sessions.openInEditor', params: { id: 7 } },
      { command: 'sessions.openInTerminal', params: { id: 7 } },
    ]);
  });

  it('shows the agent, model and Effort, and its session id to copy', () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.assign(navigator, { clipboard: { writeText } });
    renderApp();
    fireEvent.keyDown(document.body, { key: 'i', ctrlKey: true });
    expect(rowText('Agent')).toEqual(['anthropic/claude-sonnet-5-5', 'OpenCode · high effort · Supervised']);
    expect(rowText('Agent session')).toEqual(['ses_abc123', 'Agent session']);
    fireEvent.click(within(details()).getByRole('button', { name: 'Copy agent session id' }));
    expect(writeText).toHaveBeenCalledWith('ses_abc123');
  });

  it("shows the model by name, provider/model in its tooltip, and which the agent's default is", async () => {
    const models = { 'projects.models': () => [{ id: 'opencode/pulse-free', name: 'Pulse Free', default: true as const }, { id: 'anthropic/claude-sonnet-5-5', name: 'Claude Sonnet 5.5' }] };
    renderApp(full, models);
    fireEvent.keyDown(document.body, { key: 'i', ctrlKey: true });
    await waitFor(() => expect(rowText('Agent')[0]).toBe('Claude Sonnet 5.5'));
    expect(within(row('Agent')).getByText('Claude Sonnet 5.5').title).toBe('anthropic/claude-sonnet-5-5');
    cleanup();

    renderApp({ ...full, model: undefined }, models);
    fireEvent.keyDown(document.body, { key: 'i', ctrlKey: true });
    await waitFor(() => expect(rowText('Agent')[0]).toBe("Pulse Freethe agent's default"));
    cleanup();

    renderApp({ ...full, model: undefined, agentConfig: { model: 'anthropic/claude-sonnet-5-5', models: [{ id: 'anthropic/claude-sonnet-5-5', name: 'Claude Sonnet 5.5' }], efforts: [] } });
    fireEvent.keyDown(document.body, { key: 'i', ctrlKey: true });
    expect(rowText('Agent')[0]).toBe("Claude Sonnet 5.5the agent's default");
  });

  it('shows a Full access Session as such', () => {
    renderApp({ ...full, fullAccess: true });
    fireEvent.keyDown(document.body, { key: 'i', ctrlKey: true });
    expect(rowText('Agent')[1]).toContain('Full access');
  });

  it('has no session id to copy before the agent starts', () => {
    renderApp({ ...full, agentSessionId: undefined });
    fireEvent.keyDown(document.body, { key: 'i', ctrlKey: true });
    expect(rowText('Agent session')[0]).toBe('Not started yet');
    expect(within(details()).queryByRole('button', { name: 'Copy agent session id' })).toBeNull();
  });

  it('follows the branch live', () => {
    const main = renderApp();
    fireEvent.keyDown(document.body, { key: 'i', ctrlKey: true });
    act(() => main.publish('sessions', [{ ...full, branch: 'loom/other' }]));
    expect(rowText('Branch')[0]).toBe('loom/other');
  });

  it('offers no editor nor terminal for an archived Session, or one whose worktree is missing', () => {
    renderApp({ ...full, worktreeMissing: true });
    fireEvent.keyDown(document.body, { key: 'i', ctrlKey: true });
    expect(within(details()).queryByRole('button', { name: 'Open in editor' })).toBeNull();
    expect(within(details()).queryByRole('button', { name: 'Open in terminal' })).toBeNull();
    cleanup();

    renderApp({ ...full, status: 'archived', waitingReason: undefined });
    fireEvent.keyDown(document.body, { key: 'i', ctrlKey: true });
    expect(within(details()).queryByRole('button', { name: 'Open in editor' })).toBeNull();
    expect(within(details()).getByRole('button', { name: 'Copy path' })).toBeTruthy();
  });

  it('closes on Esc, the focus going back to what opened it', () => {
    renderApp();
    const branch = within(glance()).getByRole('button', { name: 'loom/12-invoices-show-the-wrong-currency' });
    branch.focus();
    fireEvent.click(branch);
    fireEvent.keyDown(details(), { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Session details' })).toBeNull();
    expect(document.activeElement).toBe(branch);
  });
});

describe('the ⋯ menu', () => {
  it("has Session details, the working copy's actions and the right-click menu's", () => {
    renderApp();
    expect(menuItems()).toEqual([
      'Session details…',
      'Open in editor',
      'Open in terminal',
      'Copy branch name',
      'New Session in this worktree',
      'Pin',
      'Snooze…',
      'Rename…',
      'Mark unread',
      'Archive',
      'Delete…',
    ]);
  });

  it('opens Session details beside it', () => {
    renderApp();
    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: 'Session details…' }));
    expect(screen.queryByRole('menu', { name: 'Session actions' })).toBeNull();
    expect(details()).toBeTruthy();
  });

  it('opens the working copy in the editor and the terminal, and copies the branch', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.assign(navigator, { clipboard: { writeText } });
    const main = renderApp();
    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: 'Open in editor' }));
    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: 'Open in terminal' }));
    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: 'Copy branch name' }));
    expect(main.invoked.filter((c) => c.command.startsWith('sessions.openIn'))).toEqual([
      { command: 'sessions.openInEditor', params: { id: 7 } },
      { command: 'sessions.openInTerminal', params: { id: 7 } },
    ]);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('loom/12-invoices-show-the-wrong-currency'));
  });

  it('snoozes the Session from its Snooze… submenu', async () => {
    const main = renderApp();
    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: 'Snooze…' }));
    const snooze = screen.getByRole('menu', { name: 'Snooze' });
    fireEvent.click(within(snooze).getAllByRole('menuitem')[0]!);
    await waitFor(() => expect(main.invoked.map((c) => c.command)).toContain('sessions.snooze'));
  });

  it("turns off what a Session whose worktree is missing can't do", () => {
    renderApp({ ...full, worktreeMissing: true, branch: undefined });
    const items = menuItems();
    expect(items.slice(0, 4)).toEqual(['Session details…', 'Open in editor (off)', 'Open in terminal (off)', 'Copy branch name (off)']);
    expect(items).toContain('Archive');
  });
});
