import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import { DEFAULT_SETTINGS, type Project, type Session } from '../../src/shared/api';
import { startNewSession } from './new-session';
import { FakeMain } from './fake-main';
import { settingsPage } from './settings-page';
import { openFromSidebar } from './sidebar';

afterEach(cleanup);

function renderApp(main: FakeMain) {
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  return main;
}

const project: Project = {
  id: 1,
  name: 'billing-api',
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/billing-api' },
  forge: { state: 'available', checking: false, kind: 'github', repository: 'acme/billing-api' },
};

const lead: Session = {
  id: 7,
  projectId: 1,
  title: 'Checkout redesign',
  workingCopy: { kind: 'worktree', path: '/home/dev/loom/worktrees/billing-api/checkout-redesign' },
  branch: 'loom/checkout-redesign',
  agent: 'OpenCode',
  status: 'waiting',
  waitingReason: 'finished',
  lead: true,
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};

function openSession(session: Session) {
  openFromSidebar(session.title);
  return screen.getByRole('region', { name: 'Session header' });
}

describe('Settings: Experimental', () => {
  it('has Leads off until ticked', () => {
    const main = renderApp(new FakeMain());
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    settingsPage('Experimental');
    const box = screen.getByRole('checkbox', { name: 'Leads' }) as HTMLInputElement;
    expect(box.checked).toBe(false);

    fireEvent.click(box);

    expect(main.calls('settings.setLeads')).toEqual([{ on: true }]);
  });
});

describe('starting a Lead', () => {
  it('offers no Lead switch while Leads are off', () => {
    renderApp(new FakeMain({ projects: [project] }));

    expect(within(startNewSession()).queryByRole('switch', { name: 'Lead' })).toBeNull();
  });

  it('starts a Lead when the Lead switch is on', async () => {
    const main = renderApp(new FakeMain({ projects: [project], settings: { ...DEFAULT_SETTINGS, leads: true } }, { 'sessions.create': () => lead }));
    const pane = startNewSession();
    const toggle = within(pane).getByRole('switch', { name: 'Lead' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(pane).getByRole('radio', { name: 'Stay on current branch' }));
    fireEvent.change(within(pane).getByRole('textbox', { name: 'Prompt' }), { target: { value: 'Follow the billing issues' } });
    fireEvent.click(within(pane).getByRole('button', { name: 'Send' }));

    await waitFor(() =>
      expect(main.calls('sessions.create')).toEqual([{ projectId: 1, workingCopy: 'checkout', agent: 'OpenCode', approvalMode: 'supervised', lead: true, prompt: 'Follow the billing issues' }]),
    );
  });
});

describe("a Lead's header", () => {
  it('says it is a Lead, whether Leads are on or not', () => {
    const plain: Session = { ...lead, id: 8, title: 'Fix the login bug', lead: undefined };
    renderApp(new FakeMain({ projects: [project], sessions: [lead, plain] }));

    expect(within(openSession(lead)).getByText('Lead')).toBeTruthy();
    expect(within(openSession(plain)).queryByText('Lead')).toBeNull();
  });
});
