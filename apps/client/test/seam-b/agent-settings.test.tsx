import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import { type AgentStatus, type EnvironmentStatus, type Project } from '../../src/shared/api';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import { startNewSession } from './new-session';
import { FakeMain } from './fake-main';
import { settingsPage } from './settings-page';
import { typeIn } from './prompt';

afterEach(cleanup);

const project: Project = {
  id: 1,
  name: 'billing-api',
  color: 'blue',
  defaultAgent: 'Claude Code',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/billing-api' },
  forge: { state: 'no-remote', checking: false },
};

const environment = (agents: AgentStatus[]): EnvironmentStatus => ({ id: 'native', label: 'Native', state: 'connected', shellEnvironment: 'interactive', agents });
const openCode: AgentStatus = { name: 'OpenCode', state: 'signed-out', checking: false, version: '2.4.2', path: '/usr/bin/opencode' };
const claudeCode: AgentStatus = { name: 'Claude Code', state: 'ready', checking: false, version: '2.1.332', path: '/usr/bin/claude' };

function renderApp(main: FakeMain) {
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  return main;
}

function openAgents(main: FakeMain) {
  renderApp(main);
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  settingsPage('Agents');
  return (name: string) => within(screen.getByRole('region', { name }));
}

const sent = (main: FakeMain, command: string) => main.invoked.filter((i) => i.command === command).map((i) => i.params);

describe("Settings' Agents page", () => {
  it("shows each agent's version and whether it is signed in", () => {
    const agent = openAgents(new FakeMain({ environments: [environment([openCode, claudeCode])] }));

    expect(agent('OpenCode').getByText('2.4.2')).toBeTruthy();
    expect(agent('OpenCode').getByText('signed out')).toBeTruthy();
    expect(agent('Claude Code').getByText('2.1.332')).toBeTruthy();
    expect(agent('Claude Code').getByText('signed in')).toBeTruthy();
  });

  it("says an agent that can't run in its Environment can't run there, and why, rather than that it is too old", () => {
    const why = "OpenCode can't lock its database here: SQLite's WAL mode doesn't work on WSL 1.";
    const agent = openAgents(new FakeMain({ environments: [environment([{ ...openCode, state: 'unsupported', version: '2.5.1', error: why }])] }));

    expect(agent('OpenCode').getByText("can't run here")).toBeTruthy();
    expect(agent('OpenCode').queryByText('too old')).toBeNull();
    expect(agent('OpenCode').getByRole('alert').textContent).toBe(why);
  });

  it('turns an agent off and on', async () => {
    const main = new FakeMain({ environments: [environment([openCode, claudeCode])] });
    const toggle = () => openedAgent('Claude Code').getByRole('checkbox', { name: 'Enable Claude Code' }) as HTMLInputElement;
    const openedAgent = openAgents(main);
    expect(toggle().checked).toBe(true);

    fireEvent.click(toggle());
    await waitFor(() => expect(toggle().checked).toBe(false));
    fireEvent.click(toggle());
    await waitFor(() => expect(toggle().checked).toBe(true));

    expect(sent(main, 'settings.setAgentOn')).toEqual([
      { agent: 'Claude Code', on: false },
      { agent: 'Claude Code', on: true },
    ]);
  });

  it('changes the binary path in an Environment, showing the one found until then', async () => {
    const main = new FakeMain({ environments: [environment([openCode, claudeCode])] });
    const agent = openAgents(main);
    const field = agent('OpenCode').getByRole('textbox', { name: 'OpenCode binary path in Native' }) as HTMLInputElement;
    expect(field.value).toBe('');
    expect(field.placeholder).toBe('/usr/bin/opencode');

    fireEvent.change(field, { target: { value: '/opt/opencode' } });
    fireEvent.submit(field);

    await waitFor(() => expect(sent(main, 'settings.setAgentPath')).toEqual([{ agent: 'OpenCode', environmentId: 'native', path: '/opt/opencode' }]));
    expect(await agent('OpenCode').findByText('Saved')).toBeTruthy();
  });

  it('says when nothing is at the binary path', () => {
    const agent = openAgents(new FakeMain({ environments: [environment([{ name: 'OpenCode', state: 'missing', checking: false, binaryPath: '/nowhere/opencode' }])] }));

    expect(agent('OpenCode').getByRole('alert').textContent).toContain('no program to run at /nowhere/opencode');
  });

  it('can be set for an Environment not started yet', () => {
    const ubuntu: EnvironmentStatus = { id: 'wsl:Ubuntu', label: 'Ubuntu', distro: 'Ubuntu', state: 'idle' };
    const agent = openAgents(new FakeMain({ environments: [environment([openCode]), ubuntu] }));

    expect(agent('OpenCode').getByText('not started')).toBeTruthy();
    expect(agent('OpenCode').getByRole('textbox', { name: 'OpenCode binary path in Ubuntu' })).toBeTruthy();
  });
});

describe('an agent turned off', () => {
  const settings = { ...DEFAULT_SETTINGS, agentsOff: ['Claude Code'] };
  const ready = environment([{ ...openCode, state: 'ready' }, claudeCode]);

  it('is not offered to a new Session, even as the default agent', () => {
    renderApp(new FakeMain({ projects: [project], environments: [ready], settings }));
    const pane = within(startNewSession());
    expect(pane.queryByRole('button', { name: 'Agent' })).toBeNull();
    expect(pane.getByRole('textbox', { name: 'Prompt' }).getAttribute('aria-placeholder')).toMatch(/^Tell OpenCode what to do…/);
  });

  it('leaves main to pick the agent while no other is ready yet', async () => {
    const main = renderApp(new FakeMain({ projects: [project], environments: [environment([{ ...openCode, state: 'unknown', checking: true }, claudeCode])], settings }));
    const pane = within(startNewSession());
    typeIn(pane.getByRole('textbox', { name: 'Prompt' }), 'Hi');
    fireEvent.click(pane.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(sent(main, 'sessions.start')).toHaveLength(1));
    expect((sent(main, 'sessions.start')[0] as { agent?: string }).agent).toBeUndefined();
  });

  it('is marked off where it is still the one picked', () => {
    renderApp(new FakeMain({ environments: [ready], settings: { ...settings, defaultAgent: 'Claude Code' } }));
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    settingsPage('Sessions');

    expect(screen.getByRole('button', { name: 'Default agent' }).textContent).toBe('Claude Code (off)');
  });

  it('is not offered as the default agent of new Projects', () => {
    renderApp(new FakeMain({ environments: [ready], settings }));
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    settingsPage('Sessions');
    fireEvent.click(screen.getByRole('button', { name: 'Default agent' }));

    expect(screen.getByRole('option', { name: 'OpenCode' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: 'Claude Code' })).toBeNull();
  });
});
