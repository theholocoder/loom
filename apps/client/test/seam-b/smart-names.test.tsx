import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { EnvironmentStatus, ModelChoice, Project, Session, SmartNamesSettings } from '../../src/shared/api';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import { startNewSession } from './new-session';
import { settingsPage } from './settings-page';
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
const branches = { defaultBase: { name: 'main', remote: true }, bases: [{ name: 'main', remote: true }], existing: [], worktrees: [] };
const native: EnvironmentStatus = { id: 'native', label: 'Native', state: 'connected', agents: [{ name: 'OpenCode', state: 'ready', checking: false }] };
const HAIKU = 'anthropic/claude-haiku-5-5';
const MODELS: ModelChoice[] = [{ id: HAIKU, name: 'Claude Haiku 5.5', efforts: [] }];
const ON: SmartNamesSettings = { on: true, agent: 'OpenCode', model: HAIKU };

const naming: Session = {
  id: 9,
  projectId: 1,
  title: 'the login page redirects to itself',
  workingCopy: { kind: 'worktree', path: '' },
  agent: 'OpenCode',
  status: 'working',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
  setup: {
    steps: [
      { kind: 'name', state: 'running' },
      { kind: 'fetch', state: 'waiting' },
      { kind: 'worktree', state: 'waiting' },
      { kind: 'agent', state: 'waiting' },
    ],
  },
};

function renderApp(smartNames: SmartNamesSettings, { leads = false } = {}) {
  const main: FakeMain = new FakeMain(
    { projects: [project], environments: [native], settings: { ...DEFAULT_SETTINGS, smartNames, leads } },
    {
      'projects.branches': () => branches,
      'projects.models': () => MODELS,
      'sessions.start': ({ prompt }) => {
        main.publish('sessions', [naming]);
        main.publish('transcript', [{ kind: 'user', id: 1, text: prompt }], { sessionId: naming.id });
        return naming;
      },
    },
  );
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  return main;
}

const branchInput = (pane: HTMLElement) => within(pane).getByRole('textbox', { name: 'Branch' }) as HTMLInputElement;

describe('the New Session form with smart names on', () => {
  it("leaves a new worktree's branch for the model to name, and shows it naming the Session once sent", async () => {
    const main = renderApp(ON);
    const pane = startNewSession();

    typeIn(within(pane).getByRole('textbox', { name: 'Prompt' }), 'the login page redirects to itself');

    expect(branchInput(pane).value).toBe('');
    expect(branchInput(pane).placeholder).toBe('Named from your prompt');
    await act(async () => fireEvent.click(within(pane).getByRole('button', { name: 'Send' })));
    expect(main.invoked.find((i) => i.command === 'sessions.start')?.params).not.toHaveProperty('branch');
    const card = await screen.findByRole('region', { name: 'Setup' });
    expect(within(card).getAllByRole('listitem').map((li) => [li.getAttribute('data-state'), li.textContent])).toEqual([
      ['running', 'Naming your Session…'],
      ['waiting', 'Fetching origin'],
      ['waiting', 'Creating worktree on a new branch'],
      ['waiting', 'Starting OpenCode'],
    ]);
  });

  it("suggests a Lead's branch from the prompt, as Leads aren't named by the model", () => {
    renderApp(ON, { leads: true });
    const pane = startNewSession();
    fireEvent.click(within(pane).getByRole('switch', { name: 'Lead' }));

    typeIn(within(pane).getByRole('textbox', { name: 'Prompt' }), 'Fix the login bug');

    expect(branchInput(pane).value).toBe('loom/fix-login-bug');
  });

  it('still suggests a branch from the prompt with smart names off', () => {
    renderApp({ on: false });
    const pane = startNewSession();

    typeIn(within(pane).getByRole('textbox', { name: 'Prompt' }), 'Fix the login bug');

    expect(branchInput(pane).value).toBe('loom/fix-login-bug');
  });
});

describe('the smart names setting', () => {
  it('turns on only once its agent and a model are picked', async () => {
    const main = renderApp({ on: false });
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    settingsPage('Sessions');
    const box = screen.getByRole('checkbox', { name: 'Name new Sessions with a model' }) as HTMLInputElement;
    expect(box.disabled).toBe(true);
    expect(screen.getByText('Pick the naming agent first.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Naming agent' }));
    fireEvent.click(screen.getByRole('option', { name: 'OpenCode' }));
    await waitFor(() => expect(main.calls('settings.set')).toEqual([{ smartNames: { on: false, agent: 'OpenCode' } }]));

    act(() => main.publish('settings', { ...DEFAULT_SETTINGS, smartNames: { ...ON, on: false } }));
    await waitFor(() => expect(box.disabled).toBe(false));
    fireEvent.click(box);
    expect(main.calls('settings.set').at(-1)).toEqual({ smartNames: ON });
  });
});
