import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import { type Project, type Session, type TranscriptItem } from '../../src/shared/api';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import { settingsPage } from './settings-page';
import { openFromSidebar } from './sidebar';
import { FakeMain } from './fake-main';
import { typeIn } from './prompt';

afterEach(cleanup);

const project: Project = {
  id: 1,
  name: 'billing-api',
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/billing-api' },
  forge: { state: 'available', checking: false, kind: 'github', repository: 'acme/billing-api' },
};
const waiting: Session = {
  id: 7,
  projectId: 1,
  title: 'Ship it',
  workingCopy: { kind: 'worktree', path: '/home/dev/loom/worktrees/billing-api/ship-it' },
  agent: 'OpenCode',
  status: 'waiting',
  waitingReason: 'approval',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};
const forcePush: TranscriptItem = {
  kind: 'approval',
  id: 1,
  toolCallId: 'call_sh',
  title: 'git push --force origin HEAD',
  tool: 'shell',
  detail: 'git push --force origin HEAD',
  category: 'otherPush',
  state: 'asked',
};

function openSession(items: TranscriptItem[], handlers: ConstructorParameters<typeof FakeMain>[1] = {}) {
  const main = new FakeMain({ projects: [project], sessions: [waiting] }, handlers);
  main.publish('transcript', [{ kind: 'user', id: 0, text: 'Ship it' }, ...items], { sessionId: 7 });
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  openFromSidebar(waiting.title);
  const card = (index = 0) => screen.getAllByRole('group', { name: 'Approval request' })[index]!;
  const click = (name: string | RegExp, index = 0) => act(async () => fireEvent.click(within(card(index)).getByRole('button', { name })));
  const decisions = () => main.calls('sessions.approve');
  return { main, card, click, decisions };
}

describe('Approval requests', () => {
  it('shows the exact command and its category, and Approve once decides it', async () => {
    const { card, click, decisions } = openSession([forcePush]);
    expect(within(card()).getByText('git push --force origin HEAD', { selector: 'pre' })).toBeTruthy();
    expect(within(card()).getByText('Run this command?')).toBeTruthy();
    expect(within(card()).getByText('Force push, push another branch')).toBeTruthy();
    expect(within(card()).queryByText('shell')).toBeNull();
    const composer = within(screen.getByRole('form', { name: 'Composer' }));
    expect(composer.getByRole('textbox', { name: 'Prompt' }).getAttribute('aria-placeholder')).toBe('Approve or deny the request above to go on.');
    typeIn(composer.getByRole('textbox', { name: 'Prompt' }), 'Go on');
    expect((composer.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);

    await click('Approve once');
    expect(decisions()).toEqual([{ id: 7, itemId: 1, decision: 'once' }]);
  });

  it('Approve for this Session names the whole category', async () => {
    const { card, click, decisions } = openSession([forcePush]);
    expect(within(card()).getByRole('button', { name: 'Approve for this Session: Force push, push another branch' })).toBeTruthy();
    expect(within(card()).getByText('“For this Session” approves every request on force pushes and pushes to other branches, the default branch aside.')).toBeTruthy();
    await click(/^Approve for this Session/);
    expect(decisions()).toEqual([{ id: 7, itemId: 1, decision: 'session' }]);
  });

  it('shows the folder a command runs in, when it was kept', () => {
    const { card } = openSession([{ ...forcePush, actionKind: 'command', folder: '/tmp' }, { ...forcePush, id: 2 }]);
    expect(within(card(0)).getByText('in /tmp')).toBeTruthy();
    expect(within(card(1)).queryByText(/^in /)).toBeNull();
    expect(within(card(1)).getByText('Run this command?')).toBeTruthy();
  });

  it('asks a question that fits what the agent is about to do', () => {
    const { card } = openSession([
      { ...forcePush, actionKind: 'change', tool: 'write', detail: '/etc/hosts' },
      { ...forcePush, id: 2, actionKind: 'change', tool: 'edit', detail: '/etc/hosts\n/etc/fstab' },
      { ...forcePush, id: 3, actionKind: 'read', tool: 'read', detail: '.env' },
      { ...forcePush, id: 4, actionKind: 'tool', tool: 'github_create_issue', detail: 'github_create_issue' },
      { ...forcePush, id: 5, actionKind: 'delete', tool: 'delete', detail: '/etc/hosts' },
      { ...forcePush, id: 6, actionKind: 'move', tool: 'move', detail: '/etc/hosts\n/tmp/hosts' },
      { ...forcePush, id: 7, tool: 'write', detail: '/etc/hosts' },
    ]);
    const titles = ['Change this file?', 'Change these files?', 'Read this file?', 'Use github_create_issue?', 'Delete this file?', 'Move files?', 'Allow this action?'];
    titles.forEach((title, index) => expect(within(card(index)).getByText(title)).toBeTruthy());
  });

  it('Deny sends the optional message to the agent', async () => {
    const { card, click, decisions } = openSession([forcePush, { ...forcePush, id: 2 }]);
    fireEvent.change(within(card()).getByRole('textbox', { name: 'Message to the agent if you deny it' }), { target: { value: '  Rebase instead.  ' } });
    await click('Deny');
    await click('Deny', 1);
    expect(decisions()).toEqual([
      { id: 7, itemId: 1, decision: 'deny', message: 'Rebase instead.' },
      { id: 7, itemId: 2, decision: 'deny' },
    ]);
  });

  it("offers only Approve once and Deny for a push to the default branch, or what Loom can't place", () => {
    const { card } = openSession([
      { ...forcePush, detail: 'git push', title: 'git push', defaultBranch: 'main' },
      { ...forcePush, id: 2, category: undefined, detail: 'rm -rf build' },
    ]);
    expect(within(card(0)).getByText('A push to main, the default branch, always asks.')).toBeTruthy();
    for (const index of [0, 1]) expect(within(card(index)).getAllByRole('button').map((b) => b.textContent)).toEqual(['Approve once', 'Deny']);
  });

  it("offers Approve always, the agent's own, on what Loom can't place when the agent does", async () => {
    const { card, click, decisions } = openSession([{ ...forcePush, category: undefined, detail: 'npm test', always: true }]);
    expect(within(card()).getAllByRole('button').map((b) => b.textContent)).toEqual(['Approve once', 'Approve always', 'Deny']);
    expect(within(card()).getByRole('button', { name: 'Approve always' }).title).toBe('Let the agent stop asking for this; how long it remembers is up to the agent');
    await click('Approve always');
    expect(decisions()).toEqual([{ id: 7, itemId: 1, decision: 'always' }]);
  });

  it('shows why a decision was refused, and settled cards read-only', async () => {
    const { card, click } = openSession(
      [
        forcePush,
        { ...forcePush, id: 2, state: 'denied', message: 'Rebase instead.' },
        { ...forcePush, id: 3, state: 'approved-session' },
        { ...forcePush, id: 4, state: 'expired' },
        { ...forcePush, id: 5, category: undefined, always: true, state: 'approved-always' },
      ],
      {
        'sessions.approve': () => {
          throw new Error('The agent is no longer asking for this approval.');
        },
      },
    );
    await click('Approve once');
    expect(within(card()).getByRole('alert').textContent).toBe('The agent is no longer asking for this approval.');
    expect(within(card(1)).getByText('Denied')).toBeTruthy();
    expect(within(card(1)).getByText('Told the agent: Rebase instead.')).toBeTruthy();
    expect(within(card(2)).getByText('Approved for this Session')).toBeTruthy();
    expect(within(card(3)).getByText('No longer asked')).toBeTruthy();
    expect(within(card(4)).getByText('Approved always')).toBeTruthy();
    for (const index of [1, 2, 3, 4]) expect(within(card(index)).queryAllByRole('button')).toEqual([]);
  });

  it('Settings has an Allow/Ask toggle per category', async () => {
    const main = new FakeMain({ settings: DEFAULT_SETTINGS });
    render(
      <ApiProvider api={main}>
        <App />
      </ApiProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    settingsPage('Approvals');
    const toggle = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
    expect(toggle('sudo and global installs').textContent).toContain('Ask');
    expect(toggle('MCP and extension tools').textContent).toContain('Allow');
    expect(toggle("Push the Session's own branch").textContent).toContain('Allow');

    await act(async () => fireEvent.click(toggle('MCP and extension tools')));
    await act(async () => fireEvent.click(within(screen.getByRole('listbox', { name: 'MCP and extension tools' })).getByRole('option', { name: 'Ask' })));
    expect(main.calls('settings.set')).toEqual([{ approvals: { mcp: 'ask' } }]);
    expect(toggle('MCP and extension tools').textContent).toContain('Ask');
  });

  it('asks for a site by its name, for once, the Session or always', async () => {
    const site: TranscriptItem = { kind: 'approval', id: 1, title: 'Use shop.tail1234.ts.net in the browser', tool: 'Browser', actionKind: 'site', detail: 'shop.tail1234.ts.net', always: true, state: 'asked' };
    const { card, click, decisions } = openSession([site]);

    expect(card().textContent).toContain('Let the agent use this site?');
    expect(card().textContent).toContain('shop.tail1234.ts.net');
    expect(within(card()).getByRole('button', { name: 'Approve once' })).toBeTruthy();
    expect(within(card()).getByRole('button', { name: 'Approve always' })).toBeTruthy();
    await click(/Approve for this Session/);

    expect(decisions()).toEqual([{ id: 7, itemId: 1, decision: 'session' }]);
  });

  it('Settings lists the sites always allowed, and removes one', async () => {
    const main = new FakeMain({ settings: { ...DEFAULT_SETTINGS, browser: true, browserSites: ['shop.tail1234.ts.net', 'example.com'] } });
    render(
      <ApiProvider api={main}>
        <App />
      </ApiProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    settingsPage('Experimental');
    const sites = () => within(screen.getByRole('list', { name: 'Sites always allowed' })).getAllByRole('listitem').map((site) => site.textContent);
    expect(sites()).toEqual(['shop.tail1234.ts.net', 'example.com']);

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Remove example.com' })));

    expect(main.calls('settings.setBrowserSite')).toEqual([{ site: 'example.com', allowed: false }]);
    expect(sites()).toEqual(['shop.tail1234.ts.net']);
  });

  it('Settings picks the Approval mode new Sessions start in', async () => {
    const main = new FakeMain({ settings: DEFAULT_SETTINGS });
    render(
      <ApiProvider api={main}>
        <App />
      </ApiProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    settingsPage('Approvals');
    const picker = () => screen.getByRole('button', { name: 'Default Approval mode' });
    expect(picker().textContent).toContain('Supervised');
    await act(async () => fireEvent.click(picker()));
    await act(async () => fireEvent.click(within(screen.getByRole('listbox', { name: 'Default Approval mode' })).getByRole('option', { name: 'Full access' })));
    expect(main.calls('settings.set')).toEqual([{ approvalModeDefault: 'full' }]);
    expect(picker().textContent).toContain('Full access');
  });
});
