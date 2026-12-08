import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { AgentState, Commands, EnvironmentStatus, ModelChoice, PrimaryAgent, Project, Session } from '../../src/shared/api';
import { FakeMain } from './fake-main';

afterEach(cleanup);

const project: Project = {
  id: 1,
  name: 'billing-api',
  color: 'blue',
  defaultAgent: 'OpenCode',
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

const started: Session = {
  id: 7,
  projectId: 1,
  title: 'Hi',
  workingCopy: { kind: 'checkout', path: '/home/dev/billing-api' },
  agent: 'Claude Code',
  status: 'working',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};

const MODELS: Record<string, ModelChoice[]> = {
  OpenCode: [{ id: 'anthropic/claude-sonnet-5-5', name: 'Claude Sonnet 5.5', efforts: [] }],
  'Claude Code': [{ id: 'claude-fable-5-2', name: 'Fable 5.2' }],
};

function renderNewSession(environment: EnvironmentStatus, primaryAgents: Record<string, PrimaryAgent[]> = {}) {
  const created: Array<Commands['sessions.create']['params']> = [];
  const main = new FakeMain(
    { projects: [project], environments: [environment] },
    {
      'projects.models': ({ agent }) => MODELS[agent ?? 'OpenCode'] ?? [],
      'projects.primaryAgents': ({ agent }) => primaryAgents[agent ?? 'OpenCode'] ?? [],
      'sessions.create': (params) => {
        created.push(params);
        return started;
      },
    },
  );
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'New' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'New Session' }));
  const filter = screen.queryByRole('combobox', { name: 'Filter Projects' });
  if (filter) fireEvent.keyDown(filter, { key: 'Enter' });
  return { pane: screen.getByRole('main', { name: 'New Session' }), created, main };
}

describe('the agent of a new Session', () => {
  it("drops the primary agent picked when its agent is no longer ready and another takes over", async () => {
    const { pane, created, main } = renderNewSession(native({ OpenCode: 'ready', 'Claude Code': 'ready' }), { OpenCode: [{ id: 'plan', name: 'Plan' }] });
    fireEvent.click(within(pane).getByRole('button', { name: /^Agent options/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Plan' }));

    main.publish('environments', [native({ OpenCode: 'signed-out', 'Claude Code': 'ready' })]);
    fireEvent.change(within(pane).getByRole('textbox', { name: 'Prompt' }), { target: { value: 'Hi' } });
    fireEvent.click(within(pane).getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).toMatchObject({ agent: 'Claude Code' });
    expect(created[0]).not.toHaveProperty('primaryAgent');
  });

  it("lists only the agents ready in the Project's Environment, and starts the Session on the one picked, asking it what it offers", async () => {
    const { pane, created, main } = renderNewSession(native({ OpenCode: 'ready', 'Claude Code': 'ready', Codex: 'signed-out' }));
    const agent = within(pane).getByRole('button', { name: 'Agent' });
    expect(agent.textContent).toBe('OpenCode');
    expect(within(pane).getByRole('textbox', { name: 'Prompt' }).getAttribute('placeholder')).toMatch(/^Tell OpenCode what to do…/);

    fireEvent.click(agent);
    expect(within(screen.getByRole('listbox', { name: 'Agent' })).getAllByRole('option').map((o) => o.textContent)).toEqual(['OpenCode', 'Claude Code']);
    fireEvent.click(screen.getByRole('option', { name: 'Claude Code' }));

    expect(within(pane).getByRole('textbox', { name: 'Prompt' }).getAttribute('placeholder')).toMatch(/^Tell Claude Code what to do…/);
    fireEvent.click(within(pane).getByRole('button', { name: /^Agent options/ }));
    await waitFor(() => screen.getByRole('option', { name: /claude-fable-5-2/ }));
    expect(main.invoked).toContainEqual({ command: 'projects.models', params: { id: 1, agent: 'Claude Code' } });
    fireEvent.click(screen.getByRole('option', { name: /claude-fable-5-2/ }));
    fireEvent.change(within(pane).getByRole('textbox', { name: 'Prompt' }), { target: { value: 'Hi' } });
    fireEvent.click(within(pane).getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).toMatchObject({ agent: 'Claude Code', model: 'claude-fable-5-2', prompt: 'Hi' });
  });

  it('starts on the agent that is ready when OpenCode is not, and offers no choice with only one', () => {
    const { pane } = renderNewSession(native({ OpenCode: 'missing', 'Claude Code': 'ready' }));

    expect(within(pane).queryByRole('button', { name: 'Agent' })).toBeNull();
    expect(within(pane).getByRole('textbox', { name: 'Prompt' }).getAttribute('placeholder')).toMatch(/^Tell Claude Code what to do…/);
  });
});
