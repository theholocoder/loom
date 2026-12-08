import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { AgentConfig, Commands, ModelChoice, Project, Session, TranscriptItem } from '../../src/shared/api';
import { FakeMain } from './fake-main';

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
  forge: { state: 'no-remote', checking: false },
};

const probed: ModelChoice[] = [
  { id: 'opencode/pulse-free', name: 'Pulse Free', efforts: [] },
  { id: 'anthropic/claude-sonnet-5-5', name: 'Claude Sonnet 5.5', efforts: ['low', 'high', 'max', 'default'] },
];

const agentConfig: AgentConfig = {
  model: 'anthropic/claude-sonnet-5-5',
  models: [
    { id: 'opencode/pulse-free', name: 'Pulse Free' },
    { id: 'anthropic/claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
  ],
  effort: 'high',
  efforts: ['low', 'high', 'max', 'default'],
};

const finished: Session = {
  id: 7,
  projectId: 1,
  title: 'Say hello',
  workingCopy: { kind: 'checkout', path: '/home/dev/billing-api' },
  agent: 'OpenCode',
  status: 'waiting',
  waitingReason: 'finished',
  agentConfig,
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};

function startNewSession() {
  fireEvent.click(screen.getByRole('button', { name: 'New' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'New Session' }));
  const filter = screen.queryByRole('combobox', { name: 'Filter Projects' });
  if (filter) fireEvent.keyDown(filter, { key: 'Enter' });
  return screen.getByRole('main', { name: 'New Session' });
}

function open(session: Session) {
  if (session.status === 'working') fireEvent.click(screen.getByRole('button', { name: 'Working' }));
  fireEvent.click(within(screen.getByRole('complementary', { name: 'Inbox' })).getByRole('button', { name: session.title }));
  return screen.getByRole('form', { name: 'Composer' });
}

function agentOptions(pane: HTMLElement) {
  return within(pane).getByRole('button', { name: /^Agent options/ });
}

function listed(name: string) {
  return within(screen.getByRole('listbox', { name })).getAllByRole('option').map((o) => o.textContent);
}

describe('the model and Effort before a Session exists', () => {
  it("lists the models OpenCode offers in the Project's checkout by name, provider/model beside, starting on the one picked with its Effort", async () => {
    const created: unknown[] = [];
    const main = renderApp(
      new FakeMain(
        { projects: [project] },
        {
          'projects.models': () => probed,
          'sessions.create': (params) => {
            created.push(params);
            return finished;
          },
        },
      ),
    );
    const pane = startNewSession();
    const model = agentOptions(pane);
    expect(model.textContent).toBe('Default model');
    fireEvent.click(model);
    expect(screen.queryByRole('listbox', { name: 'Effort' })).toBeNull();
    await waitFor(() => expect(listed('Models')).toEqual(['Pulse Freeopencode/pulse-free', 'Claude Sonnet 5.5anthropic/claude-sonnet-5-5']));
    expect(main.invoked.filter((i) => i.command === 'projects.models')).toEqual([{ command: 'projects.models', params: { id: 1, agent: 'OpenCode' } }]);
    fireEvent.click(screen.getByRole('option', { name: /claude-sonnet-5-5/ }));
    expect(model.textContent).toBe('Claude Sonnet 5.5 · Effort: default');
    expect(model.title).toBe('anthropic/claude-sonnet-5-5');

    expect(listed('Effort')).toEqual(['low', 'high', 'max', 'default']);
    fireEvent.click(screen.getByRole('option', { name: 'high' }));

    fireEvent.change(within(pane).getByRole('textbox', { name: 'Prompt' }), { target: { value: 'Hi' } });
    fireEvent.click(within(pane).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).toMatchObject({ model: 'anthropic/claude-sonnet-5-5', effort: 'high', prompt: 'Hi' });
  });

  it("leaves the model to the agent when none is picked, and offers no Effort for a model that takes none", async () => {
    const created: Array<Commands['sessions.create']['params']> = [];
    renderApp(
      new FakeMain(
        { projects: [project] },
        {
          'projects.models': () => probed,
          'sessions.create': (params) => {
            created.push(params);
            return finished;
          },
        },
      ),
    );
    const pane = startNewSession();
    fireEvent.click(agentOptions(pane));
    await waitFor(() => screen.getByRole('option', { name: /pulse-free/ }));
    fireEvent.click(screen.getByRole('option', { name: /pulse-free/ }));
    expect(screen.queryByRole('listbox', { name: 'Effort' })).toBeNull();

    fireEvent.change(within(pane).getByRole('textbox', { name: 'Prompt' }), { target: { value: 'Hi' } });
    fireEvent.click(within(pane).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]!.model).toBe('opencode/pulse-free');
    expect(created[0]).not.toHaveProperty('effort');
  });

  it('says which model the default is, once OpenCode has said', async () => {
    renderApp(new FakeMain({ projects: [project] }, { 'projects.models': () => [{ ...probed[0]!, default: true }, probed[1]!] }));
    const pane = startNewSession();
    const model = agentOptions(pane);

    await waitFor(() => expect(model.textContent).toBe('Pulse Free (default)'));
    expect(model.title).toBe("OpenCode's default model: opencode/pulse-free");
  });

  it('asks again on opening the model list when OpenCode listed none', async () => {
    let asked = 0;
    const main = renderApp(new FakeMain({ projects: [project] }, { 'projects.models': () => (asked++ === 0 ? [] : probed) }));
    const pane = startNewSession();
    await waitFor(() => expect(main.invoked.filter((i) => i.command === 'projects.models')).toHaveLength(1));

    fireEvent.click(agentOptions(pane));
    await waitFor(() => expect(listed('Models')).toEqual(['Pulse Freeopencode/pulse-free', 'Claude Sonnet 5.5anthropic/claude-sonnet-5-5']));
    expect(main.invoked.filter((i) => i.command === 'projects.models')).toHaveLength(2);
  });

  it("says why the models couldn't be listed", async () => {
    renderApp(
      new FakeMain(
        { projects: [project] },
        {
          'projects.models': () => {
            throw new Error('could not ask OpenCode');
          },
        },
      ),
    );
    const pane = startNewSession();
    fireEvent.click(agentOptions(pane));
    expect((await screen.findByRole('alert')).textContent).toContain('could not ask OpenCode');
  });
});

describe("a Project's default model", () => {
  const withDefault: Project = { ...project, defaultModel: { model: 'anthropic/claude-sonnet-5-5', effort: 'max' } };

  it('is what a new Session in it starts on, with its Effort', async () => {
    const created: Array<Commands['sessions.create']['params']> = [];
    renderApp(
      new FakeMain(
        { projects: [withDefault] },
        {
          'projects.models': () => probed,
          'sessions.create': (params) => {
            created.push(params);
            return finished;
          },
        },
      ),
    );
    const pane = startNewSession();

    await waitFor(() => expect(agentOptions(pane).textContent).toBe('Claude Sonnet 5.5 · Effort: max'));
    fireEvent.change(within(pane).getByRole('textbox', { name: 'Prompt' }), { target: { value: 'Hi' } });
    fireEvent.click(within(pane).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).toMatchObject({ model: 'anthropic/claude-sonnet-5-5', effort: 'max' });
  });

  it('gives way to a model picked, which starts on its own default Effort', async () => {
    const created: Array<Commands['sessions.create']['params']> = [];
    renderApp(
      new FakeMain(
        { projects: [withDefault] },
        {
          'projects.models': () => probed,
          'sessions.create': (params) => {
            created.push(params);
            return finished;
          },
        },
      ),
    );
    const pane = startNewSession();
    fireEvent.click(agentOptions(pane));
    await waitFor(() => screen.getByRole('option', { name: /pulse-free/ }));
    fireEvent.click(screen.getByRole('option', { name: /pulse-free/ }));

    fireEvent.change(within(pane).getByRole('textbox', { name: 'Prompt' }), { target: { value: 'Hi' } });
    fireEvent.click(within(pane).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]!.model).toBe('opencode/pulse-free');
    expect(created[0]).not.toHaveProperty('effort');
  });
});

describe('the agent options in a Session', () => {
  it("offer what the Session's agent offers, and change the model and Effort from the next prompt", async () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [finished] }));
    const composer = open(finished);

    const model = agentOptions(composer);
    expect(model.textContent).toBe('Claude Sonnet 5.5 · Effort: high');
    expect(model.title).toBe('anthropic/claude-sonnet-5-5');
    fireEvent.click(model);
    expect(listed('Models')).toEqual(['Pulse Freeopencode/pulse-free', 'Claude Sonnet 5.5anthropic/claude-sonnet-5-5']);
    fireEvent.click(screen.getByRole('option', { name: /pulse-free/ }));
    await waitFor(() => expect(main.invoked).toContainEqual({ command: 'sessions.setModel', params: { id: 7, model: 'opencode/pulse-free' } }));

    fireEvent.click(screen.getByRole('option', { name: 'max' }));
    await waitFor(() => expect(main.invoked).toContainEqual({ command: 'sessions.setModel', params: { id: 7, effort: 'max' } }));
    expect(main.invoked.map((i) => i.command)).not.toContain('projects.models');
  });

  it('shows the model and Effort picked before the agent says what it offers, from the models of the checkout', async () => {
    const picked: Session = { ...finished, agentConfig: undefined, model: 'anthropic/claude-sonnet-5-5', effort: 'low' };
    renderApp(new FakeMain({ projects: [project], sessions: [picked] }, { 'projects.models': () => probed }));
    const composer = open(picked);

    await waitFor(() => expect(agentOptions(composer).textContent).toBe('Claude Sonnet 5.5 · Effort: low'));
  });

  it('are disabled while the agent is Working, or waits on an answer', () => {
    const working: Session = { ...finished, status: 'working', waitingReason: undefined };
    renderApp(new FakeMain({ projects: [project], sessions: [working] }));
    const composer = open(working);

    expect(agentOptions(composer)).toHaveProperty('disabled', true);
  });

  it("stay enabled while the Session's agent isn't running, as after a restart", () => {
    const stopped: Session = { ...finished, agentConfig: undefined, model: 'opencode/pulse-free' };
    renderApp(new FakeMain({ projects: [project], sessions: [stopped] }));
    const composer = open(stopped);

    expect(agentOptions(composer)).toHaveProperty('disabled', false);
  });

  it('shows why a change was refused', async () => {
    renderApp(
      new FakeMain(
        { projects: [project], sessions: [finished] },
        {
          'sessions.setModel': () => {
            throw new Error('OpenCode could not switch to the model opencode/pulse-free');
          },
        },
      ),
    );
    const composer = open(finished);
    fireEvent.click(agentOptions(composer));
    fireEvent.click(screen.getByRole('option', { name: /pulse-free/ }));

    expect((await screen.findByRole('alert')).textContent).toContain('could not switch');
  });

  it('says which model the default is before the agent runs, from the models of the checkout', async () => {
    const unpicked: Session = { ...finished, agentConfig: undefined };
    renderApp(new FakeMain({ projects: [project], sessions: [unpicked] }, { 'projects.models': () => [{ ...probed[0]!, default: true }, probed[1]!] }));
    const composer = open(unpicked);

    await waitFor(() => expect(agentOptions(composer).textContent).toBe('Pulse Free (default)'));
  });

  it('marks each change in the timeline, by name, provider/model in its tooltip', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [finished] }));
    const items: TranscriptItem[] = [
      { kind: 'user', id: 0, text: 'Hi' },
      { kind: 'model', id: 1, model: 'opencode/pulse-free' },
      { kind: 'model', id: 2, effort: 'max' },
      { kind: 'model', id: 3, model: 'anthropic/claude-sonnet-5-5', effort: 'high' },
    ];
    main.publish('transcript', items, { sessionId: 7 });
    open(finished);

    const notes = within(screen.getByRole('log', { name: 'Conversation' })).getAllByRole('note').map((n) => n.textContent);
    expect(notes).toEqual([
      'Model Pulse Free from the next prompt',
      'Effort max from the next prompt',
      'Model Claude Sonnet 5.5, Effort high from the next prompt',
    ]);
    expect(screen.getByText('Pulse Free').title).toBe('opencode/pulse-free');
  });
});

describe('the agent options before a Session exists', () => {
  const primaryAgents = [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan', description: 'Plans first.' }];

  it('picks the model, Effort and primary agent in one opening, and starts the Session on them', async () => {
    const created: unknown[] = [];
    renderApp(new FakeMain({ projects: [project] }, { 'projects.models': () => probed, 'projects.primaryAgents': () => primaryAgents, 'sessions.create': (params) => (created.push(params), finished) }));
    const pane = startNewSession();
    const options = agentOptions(pane);

    fireEvent.click(options);
    await waitFor(() => expect(listed('Primary agents')).toEqual(['Default', 'Build', 'Plan']));
    fireEvent.click(screen.getByRole('option', { name: /claude-sonnet-5-5/ }));
    fireEvent.click(within(screen.getByRole('listbox', { name: 'Effort' })).getByRole('option', { name: 'high' }));
    fireEvent.click(screen.getByRole('option', { name: 'Plan' }));
    expect(options.textContent).toBe('Plan · Claude Sonnet 5.5 · Effort: high');

    fireEvent.change(within(pane).getByRole('textbox', { name: 'Prompt' }), { target: { value: 'Hi' } });
    fireEvent.click(within(pane).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).toMatchObject({ model: 'anthropic/claude-sonnet-5-5', effort: 'high', primaryAgent: 'plan' });
  });

  it('leaves the primary agent to the agent by default, and offers none when it has none', async () => {
    const created: unknown[] = [];
    renderApp(new FakeMain({ projects: [project] }, { 'projects.models': () => probed, 'sessions.create': (params) => (created.push(params), finished) }));
    const pane = startNewSession();
    fireEvent.click(agentOptions(pane));
    await waitFor(() => screen.getByRole('option', { name: /pulse-free/ }));
    expect(screen.queryByRole('group', { name: 'Primary agent' })).toBeNull();

    fireEvent.change(within(pane).getByRole('textbox', { name: 'Prompt' }), { target: { value: 'Hi' } });
    fireEvent.click(within(pane).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).not.toHaveProperty('primaryAgent');
  });

  it('works with the keyboard alone', async () => {
    renderApp(new FakeMain({ projects: [project] }, { 'projects.models': () => probed, 'projects.primaryAgents': () => primaryAgents }));
    const pane = startNewSession();
    const options = agentOptions(pane);
    fireEvent.click(options);
    await waitFor(() => screen.getByRole('option', { name: 'Plan' }));
    const search = screen.getByRole('textbox', { name: 'Search models' });
    expect(document.activeElement).toBe(search);

    fireEvent.change(search, { target: { value: 'sonnet' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(options.textContent).toBe('Claude Sonnet 5.5 · Effort: default');
    expect(search).toHaveProperty('value', '');

    const tabStops = (list: string) => within(screen.getByRole('listbox', { name: list })).getAllByRole('option').filter((o) => o.tabIndex === 0).map((o) => o.textContent);
    expect(tabStops('Effort')).toEqual(['default']);
    expect(tabStops('Primary agents')).toEqual(['Default']);
    const first = screen.getByRole('option', { name: 'Default' });
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'End' });
    expect(document.activeElement?.textContent).toBe('Plan');
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    expect(options.textContent).toBe('Plan · Claude Sonnet 5.5 · Effort: default');

    search.focus();
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(options);
  });
});

describe("a started Session's primary agent", () => {
  const primaryAgents = [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }];
  const onPlan: Session = { ...finished, primaryAgent: 'plan', agentConfig: { ...agentConfig, primaryAgent: 'plan', primaryAgents } };

  it("stands in the agent's place, and switches", async () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [onPlan] }));
    const composer = open(onPlan);
    expect(agentOptions(composer).textContent).toBe('Plan · Claude Sonnet 5.5 · Effort: high');
    expect(within(composer).queryByTitle('Agent')).toBeNull();

    fireEvent.click(agentOptions(composer));
    expect(listed('Primary agents')).toEqual(['Build', 'Plan']);
    fireEvent.click(screen.getByRole('option', { name: 'Build' }));
    await waitFor(() => expect(main.invoked).toContainEqual({ command: 'sessions.setModel', params: { id: 7, primaryAgent: 'build' } }));
  });

  it('is read-only where the agent fixes it at the start, the model still to pick', () => {
    const fixed: Session = { ...onPlan, agent: 'Claude Code', primaryAgentFixed: true };
    renderApp(new FakeMain({ projects: [project], sessions: [fixed] }));
    fireEvent.click(agentOptions(open(fixed)));

    expect(screen.getByRole('group', { name: 'Primary agent' }).textContent).toContain('Plan');
    expect(screen.queryByRole('listbox', { name: 'Primary agents' })).toBeNull();
    expect(listed('Models')).toHaveLength(2);
  });

  it("shows the agent's name while none is known", () => {
    renderApp(new FakeMain({ projects: [project], sessions: [finished] }));
    expect(within(open(finished)).getByTitle('Agent').textContent).toBe('OpenCode');
  });

  it('names what was said by the one that said it', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [onPlan] }));
    main.publish('transcript', [{ kind: 'user', id: 0, text: 'Hi' }, { kind: 'agent', id: 1, text: 'Built.', streaming: false, primaryAgent: 'Build' }, { kind: 'user', id: 2, text: 'Hi' }, { kind: 'agent', id: 3, text: 'Old.', streaming: false }, { kind: 'model', id: 4, primaryAgent: 'Plan' }], { sessionId: 7 });
    open(onPlan);
    const log = screen.getByRole('log', { name: 'Conversation' });
    expect([...log.querySelectorAll('.msg.agent .name')].map((n) => n.textContent)).toEqual(['Build', 'OpenCode']);
    expect(within(log).getByRole('note').textContent).toBe('Primary agent Plan from the next prompt');
  });
});

describe('the context gauge', () => {
  it("shows how full the agent's context is, in the composer", () => {
    const filling: Session = { ...finished, context: { used: 50_000, size: 200_000 } };
    renderApp(new FakeMain({ projects: [project], sessions: [filling] }));
    const composer = open(filling);

    const gauge = within(composer).getByRole('meter', { name: 'Context' });
    expect(gauge.textContent).toBe('25%');
    expect(gauge.getAttribute('aria-valuenow')).toBe('25');
    expect(gauge.getAttribute('title')).toBe('50,000 of 200,000 tokens of context used');
  });

  it('is left out until the agent has said', () => {
    renderApp(new FakeMain({ projects: [project], sessions: [finished] }));
    const composer = open(finished);

    expect(within(composer).queryByRole('meter', { name: 'Context' })).toBeNull();
  });
});
