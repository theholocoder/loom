import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import { DEFAULT_SETTINGS, type AgentState, type Commands, type EnvironmentStatus, type ModelChoice, type Project, type Session } from '../../src/shared/api';
import { FakeMain } from './fake-main';
import { settingsPage } from './settings-page';

afterEach(cleanup);

const project: Project = {
  id: 1,
  name: 'billing-api',
  color: 'blue',
  defaultAgent: 'Claude Code',
  defaultModel: { model: 'claude-fable-5-2', effort: 'high' },
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/billing-api' },
  forge: { state: 'no-remote', checking: false },
};

const native = (agents: Record<string, AgentState>): EnvironmentStatus => ({
  id: 'native',
  label: 'Native',
  state: 'connected',
  bridge: { protocolVersion: 1, version: '0.0.0', os: 'linux', arch: 'amd64', home: '/home/dev', executable: '/usr/bin/loom-bridge' },
  shellEnvironment: 'interactive',
  agents: Object.entries(agents).map(([name, state]) => ({ name, state, checking: false })),
});

const bothReady = native({ OpenCode: 'ready', 'Claude Code': 'ready' });

const started: Session = {
  id: 7,
  projectId: 1,
  title: 'Hi',
  workingCopy: { kind: 'checkout', path: '/home/dev/billing-api' },
  agent: 'OpenCode',
  status: 'working',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};

const MODELS: Record<string, ModelChoice[]> = {
  OpenCode: [{ id: 'anthropic/claude-sonnet-5-5', name: 'Claude Sonnet 5.5', efforts: [] }],
  'Claude Code': [
    { id: 'default', name: 'Default (recommended)', default: true },
    { id: 'claude-fable-5-2', name: 'Fable 5.2', efforts: ['low', 'high', 'default'] },
  ],
};

function renderApp(main: FakeMain) {
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  return main;
}

function newSession(environment: EnvironmentStatus, projects: Project[] = [project]) {
  const created: Array<Commands['sessions.create']['params']> = [];
  const main = renderApp(
    new FakeMain(
      { projects, environments: [environment] },
      {
        'projects.models': ({ agent }) => MODELS[agent ?? 'OpenCode'] ?? [],
        'sessions.create': (params) => {
          created.push(params);
          return started;
        },
      },
    ),
  );
  fireEvent.click(screen.getByRole('button', { name: 'New' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'New Session' }));
  const filter = screen.queryByRole('combobox', { name: 'Filter Projects' });
  if (filter) fireEvent.keyDown(filter, { key: 'Enter' });
  return { pane: screen.getByRole('main', { name: 'New Session' }), created, main };
}

const send = (pane: HTMLElement) => {
  fireEvent.change(within(pane).getByRole('textbox', { name: 'Prompt' }), { target: { value: 'Hi' } });
  fireEvent.click(within(pane).getByRole('button', { name: 'Send' }));
};

describe('the new-Session form', () => {
  it("starts on the Project's default agent, and its default model and Effort", async () => {
    const { pane, created } = newSession(bothReady);

    expect(within(pane).getByRole('button', { name: 'Agent' }).textContent).toBe('Claude Code');
    await waitFor(() => expect(within(pane).getByRole('button', { name: 'Model' }).textContent).toBe('Fable 5.2'));
    expect(within(pane).getByRole('button', { name: 'Effort' }).textContent).toBe('Effort: high');
    send(pane);

    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).toMatchObject({ agent: 'Claude Code', model: 'claude-fable-5-2', effort: 'high' });
  });

  it("starts a Session on another agent on that agent's own default model", async () => {
    const { pane, created } = newSession(bothReady);

    fireEvent.click(within(pane).getByRole('button', { name: 'Agent' }));
    fireEvent.click(screen.getByRole('option', { name: 'OpenCode' }));
    send(pane);

    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]!.agent).toBe('OpenCode');
    expect(created[0]!.model).toBeUndefined();
    expect(created[0]!.effort).toBeUndefined();
  });

  it('starts on the first agent ready when the Project has no default agent yet', () => {
    const { pane } = newSession(native({ OpenCode: 'missing', 'Claude Code': 'ready' }), [{ ...project, defaultAgent: undefined, defaultModel: undefined }]);

    expect(within(pane).getByRole('textbox', { name: 'Prompt' }).getAttribute('placeholder')).toMatch(/^Tell Claude Code what to do…/);
  });

  it("starts on a ready agent when the Project's default agent isn't ready", () => {
    const { pane } = newSession(native({ OpenCode: 'ready', 'Claude Code': 'signed-out', Codex: 'ready' }));

    expect(within(pane).getByRole('button', { name: 'Agent' }).textContent).toBe('OpenCode');
  });
});

describe("a Project's default agent, in its settings", () => {
  const openProjects = (main: FakeMain) => {
    renderApp(main);
    fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
    return within(within(screen.getByRole('dialog', { name: 'Projects' })).getByRole('region', { name: 'New Sessions' }));
  };
  const edits = (main: FakeMain) => main.invoked.filter((i) => i.command === 'projects.edit').map((i) => i.params);

  it("is picked among the agents Loom runs, then the default model among that agent's models", async () => {
    const main = new FakeMain({ projects: [{ ...project, defaultAgent: 'OpenCode', defaultModel: undefined }], environments: [native({ OpenCode: 'ready', 'Claude Code': 'missing' })] }, { 'projects.models': ({ agent }) => MODELS[agent ?? 'OpenCode'] ?? [] });
    const card = openProjects(main);
    const agent = card.getByRole('button', { name: 'Default agent' });
    expect(agent.textContent).toBe('OpenCode');

    fireEvent.click(agent);
    expect(within(screen.getByRole('listbox', { name: 'Default agent' })).getAllByRole('option').map((o) => o.textContent)).toEqual(['OpenCode', 'Claude Code']);
    fireEvent.click(screen.getByRole('option', { name: 'Claude Code' }));
    await waitFor(() => expect(edits(main)).toEqual([{ id: 1, defaultAgent: 'Claude Code' }]));

    fireEvent.click(card.getByRole('button', { name: 'Model' }));
    fireEvent.click(await screen.findByRole('option', { name: /claude-fable-5-2/ }));
    await waitFor(() => expect(edits(main)).toContainEqual({ id: 1, defaultModel: { model: 'claude-fable-5-2' } }));
    expect(main.invoked).toContainEqual({ command: 'projects.models', params: { id: 1, agent: 'Claude Code' } });
    expect(card.getByRole('button', { name: "Use Claude Code's own" })).toBeTruthy();
  });

  it('has no default model to pick until it has a default agent', () => {
    const card = openProjects(new FakeMain({ projects: [{ ...project, defaultAgent: undefined, defaultModel: undefined }], environments: [native({ OpenCode: 'missing', 'Claude Code': 'missing' })] }));

    expect(card.getByRole('button', { name: 'Default agent' }).textContent).toBe('The first agent found ready');
    expect(card.queryByRole('button', { name: 'Model' })).toBeNull();
    expect(card.getByText('Pick the default agent first.')).toBeTruthy();
  });
});

describe('Settings: the default agent of new Projects', () => {
  const openSessions = (main: FakeMain) => {
    renderApp(main);
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    settingsPage('Sessions');
    return screen.getByRole('button', { name: 'Default agent' });
  };

  it('picks the agent new Projects start on, among those Loom runs', async () => {
    const main = new FakeMain({ settings: { ...DEFAULT_SETTINGS, defaultAgent: 'OpenCode' }, environments: [native({ OpenCode: 'ready', 'Claude Code': 'missing' })] });
    const agent = openSessions(main);
    expect(agent.textContent).toBe('OpenCode');

    fireEvent.click(agent);
    fireEvent.click(screen.getByRole('option', { name: 'Claude Code' }));

    await waitFor(() => expect(main.invoked).toContainEqual({ command: 'settings.setDefaultAgent', params: { agent: 'Claude Code' } }));
    expect(screen.getByRole('button', { name: 'Default agent' }).textContent).toBe('Claude Code');
  });

  it('says it will be the first agent found ready, until one is', () => {
    const agent = openSessions(new FakeMain({ environments: [native({ OpenCode: 'missing', 'Claude Code': 'missing' })] }));

    expect(agent.textContent).toBe('The first agent found ready');
  });

  it("lists the Highlights model among the Highlights agent's models, whatever the Project's default agent", async () => {
    const main = new FakeMain({ projects: [project], environments: [bothReady], settings: { ...DEFAULT_SETTINGS, highlights: { on: false, agent: 'OpenCode' } } });
    openSessions(main);

    await waitFor(() => expect(main.invoked).toContainEqual({ command: 'projects.models', params: { id: 1, agent: 'OpenCode' } }));
    expect(main.invoked.filter((i) => i.command === 'projects.models')).toEqual([{ command: 'projects.models', params: { id: 1, agent: 'OpenCode' } }]);
  });
});
