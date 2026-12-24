import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { Branches, EnvironmentStatus, ModelChoice } from '../../src/shared/api';
import { idOnMachine, machineOf, nameOnMachine } from '../../src/shared/machine-ids';
import type { LinkState } from '../../src/shared/machines';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import { FakeMain } from './fake-main';
import { addExport, desk, DESK, deskId, environment, fixLogin, here, laptop, LAPTOP, linkedMachine, linkedTo, onMachine, project, session, there } from './linked-looms';
import { pickProject, startNewSession } from './new-session';
import { promptText, typeIn } from './prompt';
import { openFromSidebar } from './sidebar';

afterEach(cleanup);

const LOOM = 'github.com/theholocoder/loom';
const usedLast = (machine: number) => ({ settings: { ...DEFAULT_SETTINGS, lastMachines: { [LOOM]: machine } } });
const agents = (...names: string[]) => names.map((name) => ({ name, state: 'ready' as const, checking: false, path: name }));
const onDesk = { environments: [environment('native'), environment(nameOnMachine(DESK, 'native'))] };

function start(topics: ConstructorParameters<typeof FakeMain>[0] = {}, handlers: ConstructorParameters<typeof FakeMain>[1] = {}): FakeMain {
  const main = new FakeMain(
    { projects: [here, there], sessions: [fixLogin, addExport], machines: linkedTo(linkedMachine(desk)), machinesInView: [desk], ...onDesk, ...topics },
    { 'sessions.start': ({ projectId }) => session(idOnMachine(machineOf(projectId), 90), 'New one', { projectId }), ...handlers },
  );
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  return main;
}

const form = () => within(screen.getByRole('main', { name: 'New Session' }));
const machine = () => form().queryByRole('button', { name: 'Machine' });
const picked = () => machine()?.textContent;
const openMachines = () => fireEvent.click(machine()!);
const options = () => screen.getAllByRole('option').map((option) => option.textContent);
const pickMachine = (name: string) => {
  openMachines();
  fireEvent.click(screen.getByRole('option', { name }));
};
const composer = () => form().getByRole('textbox', { name: /message|prompt|reply/i });
const sendButton = () => form().getByRole<HTMLButtonElement>('button', { name: 'Send' });
const agentOptions = () => form().getByRole('button', { name: /^Agent options/ }).getAttribute('aria-label');
const started = async (main: FakeMain) => {
  await waitFor(() => expect(sendButton().disabled).toBe(false));
  fireEvent.click(sendButton());
  await waitFor(() => expect(main.calls('sessions.start')).toHaveLength(1));
  return main.calls('sessions.start')[0]!;
};

const branches = (change: Partial<Branches> = {}): Branches => ({ defaultBase: { name: 'main', remote: true }, bases: [{ name: 'main', remote: true }], existing: [], worktrees: [], checkoutBranch: 'main', ...change });
const model = (id: string, change: Partial<ModelChoice> = {}): ModelChoice => ({ id, name: id, ...change }) as ModelChoice;

describe('the machine a new Session starts on', () => {
  it('is not asked without a linked machine', () => {
    start({ projects: [here], sessions: [fixLogin], machines: linkedTo(), machinesInView: [] });
    startNewSession();
    expect(machine()).toBeNull();
  });

  it('is not asked for a machine this one can’t use', () => {
    start({ projects: [here], sessions: [fixLogin], machines: linkedTo({ ...linkedMachine(desk), link: null, address: null, reachesThis: true }), machinesInView: [] });
    startNewSession();
    expect(machine()).toBeNull();
  });

  it('is this one until another is picked, and the Session starts there', async () => {
    const main = start();
    startNewSession();
    expect(picked()).toBe('This machine');
    openMachines();
    expect(options()).toEqual(['This machine', 'desk']);
    fireEvent.click(screen.getByRole('option', { name: 'desk' }));
    expect(picked()).toBe('desk');
    typeIn(composer(), 'Do it');
    expect(await started(main)).toMatchObject({ projectId: there.id, prompt: 'Do it' });
  });

  it('is offered only where the Project is', () => {
    start({ machines: linkedTo(linkedMachine(desk), linkedMachine(laptop)), machinesInView: [desk, laptop] });
    startNewSession();
    openMachines();
    expect(options()).toEqual(['This machine', 'desk']);
  });

  it.each<[string, LinkState, string]>([
    ['offline', { state: 'offline' }, 'laptop is offline.'],
    ['reconnecting', { state: 'connecting' }, 'Loom is connecting to laptop.'],
    ['too old', { state: 'incompatible', update: 'other' }, 'Update Loom on laptop to use it from here.'],
    ['too new', { state: 'incompatible', update: 'this' }, 'Update Loom on this machine to use laptop.'],
    ['closed to this one', { state: 'offline', reason: 'refused' }, 'laptop no longer accepts this machine. Link it again.'],
  ])('can’t be one that is %s, and says why', (_, link, reason) => {
    start({ machines: linkedTo(linkedMachine(desk), linkedMachine(laptop, link)) });
    startNewSession();
    openMachines();
    const away = screen.getByRole('option', { name: 'laptop' });
    expect(away.getAttribute('aria-disabled')).toBe('true');
    expect(within(away).getByText(reason)).toBeTruthy();
    fireEvent.click(away);
    expect(picked()).toBe('This machine');
  });

  it('doesn’t list a machine that is away for a Project with no origin', () => {
    start({ projects: [project(5, 'notes')], sessions: [], machines: linkedTo(linkedMachine(laptop, { state: 'offline' })), machinesInView: [] });
    startNewSession();
    openMachines();
    expect(options()).toEqual(['This machine']);
  });

  it('is fixed for a fork, which stays on its Session’s machine', async () => {
    const main = start(usedLast(0));
    act(() => main.publish('transcript', [{ kind: 'user', id: 1, text: 'Export as CSV' }, { kind: 'agent', id: 2, text: 'Done.', streaming: false }, { kind: 'user', id: 3, text: 'And as JSON' }], { sessionId: deskId }));
    openFromSidebar('Add export');
    fireEvent.click(within(screen.getByText('And as JSON').closest<HTMLElement>('.msg')!).getByRole('button', { name: 'Fork into a new Session' }));
    await screen.findByRole('main', { name: 'New Session' });
    expect(machine()).toBeNull();
    expect(form().getByText('desk')).toBeTruthy();
    expect(await started(main)).toMatchObject({ projectId: there.id });
  });
});

describe('the machine last used for a Project', () => {
  it('is kept in this Loom once a Session started there', async () => {
    const main = start();
    startNewSession();
    pickMachine('desk');
    typeIn(composer(), 'Do it');
    await started(main);
    await waitFor(() => expect(main.value('settings').lastMachines).toEqual({ [LOOM]: DESK }));
    startNewSession();
    expect(picked()).toBe('desk');
  });

  it('is not kept without a linked machine', async () => {
    const main = start({ projects: [here], sessions: [], machines: linkedTo(), machinesInView: [] });
    startNewSession();
    typeIn(composer(), 'Do it');
    await started(main);
    expect(main.calls('settings.set')).toEqual([]);
  });

  it('is found again when the Project is picked', () => {
    start({ ...usedLast(DESK), projects: [project(2, 'other', 'git@github.com:acme/other.git'), here, there], sessions: [session(8, 'Elsewhere', { projectId: 2 })] });
    startNewSession();
    expect(picked()).toBe('This machine');
    pickProject(screen.getByRole('main', { name: 'New Session' }), 'loom');
    expect(picked()).toBe('desk');
  });

  it('gives way to one that has the Project when it is away, and says so', async () => {
    const main = start({ ...usedLast(LAPTOP), machines: linkedTo(linkedMachine(desk), linkedMachine(laptop, { state: 'offline' })) });
    startNewSession();
    expect(picked()).toBe('This machine');
    expect(form().getByText('laptop is offline. This Session starts on this machine.')).toBeTruthy();
    typeIn(composer(), 'Do it');
    expect(await started(main)).toMatchObject({ projectId: here.id });
  });

  it('gives way to another linked one when this one doesn’t have the Project', () => {
    start({ ...usedLast(LAPTOP), projects: [there], sessions: [addExport], machines: linkedTo(linkedMachine(desk), linkedMachine(laptop, { state: 'offline' })) });
    startNewSession();
    expect(picked()).toBe('desk');
    expect(form().getByText('laptop is offline. This Session starts on desk.')).toBeTruthy();
  });

  it('gives way when the Project left it, and says so', () => {
    start({ ...usedLast(LAPTOP), machines: linkedTo(linkedMachine(desk), linkedMachine(laptop)), machinesInView: [desk, laptop] });
    startNewSession();
    expect(form().getByText('laptop no longer has this Project. This Session starts on this machine.')).toBeTruthy();
  });

  it('never moves an open form when it is back, and stops saying so once a machine is picked', () => {
    const main = start({ ...usedLast(DESK), projects: [here], machines: linkedTo(linkedMachine(desk, { state: 'connecting' })), machinesInView: [] });
    startNewSession();
    expect(form().getByText(/^Loom is connecting to desk\. This Session starts on this machine/)).toBeTruthy();
    act(() => {
      main.publish('machines', linkedTo(linkedMachine(desk)));
      main.publish('machinesInView', [desk]);
      main.publish('projects', [here, there]);
    });
    expect(picked()).toBe('This machine');
    pickMachine('desk');
    expect(form().queryByText(/This Session starts on/)).toBeNull();
  });

  it('holds the prompt on the machine picked when it leaves, rather than move it', async () => {
    const main = start();
    startNewSession();
    pickMachine('desk');
    typeIn(composer(), 'Do it');
    act(() => {
      main.publish('machines', linkedTo(linkedMachine(desk, { state: 'offline' })));
      main.publish('machinesInView', []);
      main.publish('projects', [here]);
      main.publish('environments', [environment('native')]);
    });
    expect(picked()).toBe('desk');
    expect(sendButton().disabled).toBe(true);
    pickMachine('This machine');
    expect(promptText(composer())).toBe('Do it');
    expect(await started(main)).toMatchObject({ projectId: here.id });
  });

  it('holds the prompt when the Project is removed from this machine, rather than start it on another', async () => {
    const main = start();
    startNewSession();
    typeIn(composer(), 'Do it');
    act(() => main.publish('projects', [there]));
    expect(picked()).toBe('This machine');
    expect(form().getByText('This machine no longer has this Project. Pick another Project or machine.')).toBeTruthy();
    expect(sendButton().disabled).toBe(true);
    pickMachine('desk');
    expect(await started(main)).toMatchObject({ projectId: there.id, prompt: 'Do it' });
  });

  it('says so when it was this one, which no longer has the Project', () => {
    start({ ...usedLast(0), projects: [there], sessions: [addExport] });
    startNewSession();
    expect(picked()).toBe('desk');
    expect(form().getByText('This machine no longer has this Project. This Session starts on desk.')).toBeTruthy();
  });

  it('lets a held prompt go to this machine once the last machine is unlinked', async () => {
    const main = start();
    startNewSession();
    pickMachine('desk');
    typeIn(composer(), 'Do it');
    act(() => {
      main.publish('machines', linkedTo());
      main.publish('machinesInView', []);
      main.publish('projects', [here]);
      main.publish('sessions', [fixLogin]);
      main.publish('environments', [environment('native')]);
    });
    expect(form().getByText('That machine is no longer linked. Pick another Project or machine.')).toBeTruthy();
    expect(sendButton().disabled).toBe(true);
    pickMachine('This machine');
    expect(machine()).toBeNull();
    expect(await started(main)).toMatchObject({ projectId: here.id, prompt: 'Do it' });
  });

  it('asks to pick again when the Project was removed and added back on the machine', async () => {
    const main = start();
    startNewSession();
    pickMachine('desk');
    typeIn(composer(), 'Do it');
    act(() => main.publish('projects', [here, { ...there, id: there.id + 1 }]));
    expect(form().getByText('This Project was removed. Pick another Project or machine.')).toBeTruthy();
    expect(sendButton().disabled).toBe(true);
    pickMachine('desk');
    expect(await started(main)).toMatchObject({ projectId: there.id + 1, prompt: 'Do it' });
  });

  it('still says why another machine was chosen once the draft is reopened', () => {
    start({ ...usedLast(DESK), machines: linkedTo(linkedMachine(desk, { state: 'offline' })), machinesInView: [], projects: [here], sessions: [fixLogin], environments: [environment('native')] });
    startNewSession();
    typeIn(composer(), 'Do it');
    openFromSidebar('Fix login');
    fireEvent.click(within(screen.getByRole('complementary', { name: 'Inbox' })).getByRole('button', { name: 'New Session draft' }));
    expect(form().getByText('desk is offline. This Session starts on this machine.')).toBeTruthy();
  });

  it('no longer matters once it is unlinked', () => {
    const main = start({ ...usedLast(DESK), machines: linkedTo(linkedMachine(desk, { state: 'offline' })), machinesInView: [], projects: [here], sessions: [fixLogin], environments: [environment('native')] });
    startNewSession();
    act(() => main.publish('machines', linkedTo()));
    expect(form().queryByText(/This Session starts on/)).toBeNull();
    expect(machine()).toBeNull();
  });

  it('is not shared with another checkout of the same repository', async () => {
    const second = project(2, 'loom-again', here.forge.remote);
    const main = start({ ...usedLast(DESK), projects: [here, second, there] });
    startNewSession();
    pickProject(screen.getByRole('main', { name: 'New Session' }), 'loom-again');
    expect(picked()).toBe('This machine');
    expect(form().queryByText(/This Session starts on/)).toBeNull();
    typeIn(composer(), 'Do it');
    expect(await started(main)).toMatchObject({ projectId: second.id });
    expect(main.value('settings').lastMachines).toEqual({ [LOOM]: DESK });
  });

  it('is not used by a Session asked for on one machine', () => {
    start({ ...usedLast(DESK) });
    fireEvent.click(within(screen.getByRole('complementary', { name: 'Inbox' })).getByRole('button', { name: 'Projects' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Projects' })).getByRole('button', { name: /New Session|Start a Session/ }));
    expect(picked()).toBe('This machine');
  });
});

describe('what the picked machine offers', () => {
  it('is its own agents, branches and commands', async () => {
    const main = start(
      { environments: [environment('native', { agents: agents('OpenCode', 'Codex') }), environment(nameOnMachine(DESK, 'native'), { agents: agents('OpenCode', 'Claude Code') })] },
      { 'projects.branches': ({ id }) => branches({ checkoutBranch: id === there.id ? 'on-desk' : 'main' }) },
    );
    startNewSession();
    pickMachine('desk');
    expect(await form().findByRole('radio', { name: 'Checkout (on-desk)' })).toBeTruthy();
    fireEvent.click(form().getByRole('button', { name: 'Agent' }));
    expect(options()).toEqual(['OpenCode', 'Claude Code']);
    for (const command of ['projects.models', 'projects.primaryAgents', 'projects.commands', 'projects.branches'] as const) expect(main.calls(command).at(-1)).toMatchObject({ id: there.id });
  });

  it('leaves out an agent turned off there, and not one turned off here', () => {
    start({
      settings: { ...DEFAULT_SETTINGS, agentsOff: ['OpenCode'] },
      environments: [environment('native', { agents: agents('OpenCode', 'Codex') }), environment(nameOnMachine(DESK, 'native'), { agents: agents('OpenCode', 'Codex', 'Claude Code'), agentsOff: ['Codex'] })],
    });
    startNewSession();
    pickMachine('desk');
    fireEvent.click(form().getByRole('button', { name: 'Agent' }));
    expect(options()).toEqual(['OpenCode', 'Claude Code']);
  });

  it('names the branch as that machine does', () => {
    start({ environments: [environment('native'), environment(nameOnMachine(DESK, 'native'), { smartNames: true })] });
    startNewSession();
    expect(form().getByRole('textbox', { name: 'Branch' }).getAttribute('placeholder')).toBe('loom/…');
    pickMachine('desk');
    expect(form().getByRole('textbox', { name: 'Branch' }).getAttribute('placeholder')).toBe('Named from your prompt');
  });

  it('keeps the prompt, the issue and what it has too: the model, the Effort and the branch to start from', async () => {
    const both = [model('big', { efforts: ['low', 'high'] })];
    const main = start({}, { 'projects.models': () => both, 'projects.branches': () => branches({ bases: [{ name: 'main', remote: true }, { name: 'next', remote: true }] }), 'projects.issues': () => [{ number: 12, title: 'Slow list', body: '', url: 'https://github.com/theholocoder/loom/issues/12' }] });
    startNewSession();
    typeIn(composer(), 'Do it');
    fireEvent.click(form().getByRole('button', { name: /Link an issue/ }));
    fireEvent.click(await screen.findByRole('option', { name: /Slow list/ }));
    fireEvent.click(form().getByRole('button', { name: 'Branch from' }));
    fireEvent.click(await screen.findByRole('option', { name: /next/ }));
    await waitFor(() => fireEvent.click(form().getByRole('button', { name: /^Agent options/ })));
    fireEvent.click(await screen.findByRole('option', { name: 'big' }));
    fireEvent.click(await screen.findByRole('option', { name: 'high' }));
    pickMachine('desk');
    expect(await started(main)).toMatchObject({ projectId: there.id, prompt: 'Do it', model: 'big', effort: 'high', base: { name: 'next', remote: true }, issue: { number: 12 } });
  });

  it('drops the model, the agent and the branch it doesn’t have', async () => {
    const main = start(
      { environments: [environment('native', { agents: agents('OpenCode', 'Codex') }), environment(nameOnMachine(DESK, 'native'))] },
      {
        'projects.models': ({ id }) => (id === here.id ? [model('only-here')] : [model('only-there')]),
        'projects.branches': ({ id }) => branches(id === here.id ? { bases: [{ name: 'main', remote: true }, { name: 'mine', remote: false }] } : {}),
      },
    );
    startNewSession();
    fireEvent.click(form().getByRole('button', { name: 'Agent' }));
    fireEvent.click(screen.getByRole('option', { name: 'Codex' }));
    fireEvent.click(form().getByRole('button', { name: 'Branch from' }));
    fireEvent.click(await screen.findByRole('option', { name: /mine/ }));
    fireEvent.click(form().getByRole('button', { name: /^Agent options/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'only-here' }));
    typeIn(composer(), 'Do it');
    pickMachine('desk');
    const params = await started(main);
    expect(params).toMatchObject({ projectId: there.id, agent: 'OpenCode' });
    expect(params).not.toHaveProperty('model');
    expect(params).not.toHaveProperty('base');
  });

  it('holds sending until it knows whether the machine has what was picked', async () => {
    let answer: (models: ModelChoice[]) => void = () => {};
    const main = start({}, { 'projects.models': ({ id }) => (id === here.id ? [model('big')] : new Promise((resolve) => (answer = resolve))) });
    startNewSession();
    fireEvent.click(form().getByRole('button', { name: /^Agent options/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'big' }));
    typeIn(composer(), 'Do it');
    pickMachine('desk');
    expect(sendButton().disabled).toBe(true);
    expect(form().getByText('Checking what desk has…')).toBeTruthy();
    await act(async () => answer([model('big')]));
    expect(agentOptions()).toContain('big');
    expect(await started(main)).toMatchObject({ model: 'big' });
  });

  it('takes an Effort picked there after a model it lacks was dropped', async () => {
    const onDesk = { ...there, defaultModel: { model: 'small' } };
    const main = start({ projects: [here, onDesk] }, { 'projects.models': ({ id }) => (id === here.id ? [model('big')] : [model('small', { efforts: ['low', 'high'] })]) });
    startNewSession();
    fireEvent.click(form().getByRole('button', { name: /^Agent options/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'big' }));
    typeIn(composer(), 'Do it');
    pickMachine('desk');
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    fireEvent.click(await screen.findByRole('option', { name: 'high' }));
    expect(await started(main)).toMatchObject({ projectId: there.id, effort: 'high' });
  });

  it('keeps the model when its models can’t be listed', async () => {
    const main = start({}, {
      'projects.models': ({ id }) => {
        if (id === here.id) return [model('big')];
        throw new Error('OpenCode did not answer.');
      },
    });
    startNewSession();
    fireEvent.click(form().getByRole('button', { name: /^Agent options/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'big' }));
    typeIn(composer(), 'Do it');
    pickMachine('desk');
    expect(await started(main)).toMatchObject({ projectId: there.id, model: 'big' });
  });

  it.each([
    ['can’t be listed', (): ModelChoice[] => { throw new Error('OpenCode did not answer.'); }],
    ['hold one of the same name', () => [model('big')]],
  ])('drops the model of an agent it lacks when its models %s', async (_, onDesk) => {
    const main = start(
      { environments: [environment('native', { agents: agents('OpenCode', 'Codex') }), environment(nameOnMachine(DESK, 'native'))] },
      { 'projects.models': ({ id }) => (id === here.id ? [model('big')] : onDesk()) },
    );
    startNewSession();
    fireEvent.click(form().getByRole('button', { name: 'Agent' }));
    fireEvent.click(screen.getByRole('option', { name: 'Codex' }));
    fireEvent.click(form().getByRole('button', { name: /^Agent options/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'big' }));
    typeIn(composer(), 'Do it');
    pickMachine('desk');
    const params = await started(main);
    expect(params).toMatchObject({ projectId: there.id, agent: 'OpenCode' });
    expect(params).not.toHaveProperty('model');
  });

  it('drops the model of an agent turned off there while the form is open', async () => {
    const onDesk = (change: Partial<EnvironmentStatus> = {}) => [environment('native'), environment(nameOnMachine(DESK, 'native'), { agents: agents('OpenCode', 'Codex'), ...change })];
    const main = start({ ...usedLast(DESK), environments: onDesk() }, { 'projects.models': () => [model('big')] });
    startNewSession();
    fireEvent.click(form().getByRole('button', { name: 'Agent' }));
    fireEvent.click(screen.getByRole('option', { name: 'Codex' }));
    fireEvent.click(form().getByRole('button', { name: /^Agent options/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'big' }));
    typeIn(composer(), 'Do it');
    act(() => main.publish('environments', onDesk({ agentsOff: ['Codex'] })));
    const params = await started(main);
    expect(params).toMatchObject({ projectId: there.id, agent: 'OpenCode' });
    expect(params).not.toHaveProperty('model');
  });

  it('keeps the agent a model was picked for when its default agent is another', async () => {
    const both = agents('OpenCode', 'Codex');
    const main = start(
      { projects: [here, { ...there, defaultAgent: 'Codex' }], environments: [environment('native', { agents: both }), environment(nameOnMachine(DESK, 'native'), { agents: both })] },
      { 'projects.models': () => [model('big')] },
    );
    startNewSession();
    fireEvent.click(form().getByRole('button', { name: /^Agent options/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'big' }));
    typeIn(composer(), 'Do it');
    pickMachine('desk');
    expect(await started(main)).toMatchObject({ projectId: there.id, agent: 'OpenCode', model: 'big' });
  });

  it('keeps the model picked there on the way back, over the agent picked before', async () => {
    const main = start(
      { environments: [environment('native', { agents: agents('OpenCode', 'Codex') }), environment(nameOnMachine(DESK, 'native'))] },
      { 'projects.models': () => [model('big')] },
    );
    startNewSession();
    fireEvent.click(form().getByRole('button', { name: 'Agent' }));
    fireEvent.click(screen.getByRole('option', { name: 'Codex' }));
    typeIn(composer(), 'Do it');
    pickMachine('desk');
    fireEvent.click(form().getByRole('button', { name: /^Agent options/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'big' }));
    pickMachine('This machine');
    expect(await started(main)).toMatchObject({ projectId: here.id, agent: 'OpenCode', model: 'big' });
  });

  it('is still checked when the form is left meanwhile', async () => {
    let answer: (models: ModelChoice[]) => void = () => {};
    const main = start({}, { 'projects.models': ({ id }) => (id === here.id ? [model('big')] : new Promise((resolve) => (answer = resolve))) });
    startNewSession();
    fireEvent.click(form().getByRole('button', { name: /^Agent options/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'big' }));
    typeIn(composer(), 'Do it');
    pickMachine('desk');
    openFromSidebar('Fix login');
    fireEvent.click(within(screen.getByRole('complementary', { name: 'Inbox' })).getByRole('button', { name: 'New Session draft' }));
    expect(sendButton().disabled).toBe(true);
    await act(async () => answer([model('big')]));
    expect(await started(main)).toMatchObject({ projectId: there.id, model: 'big' });
  });

  it('finds the existing branch in its own worktrees, or asks for another', async () => {
    const worktree = (path: string) => ({ path, branch: 'feature' });
    const main = start(
      {},
      { 'projects.branches': ({ id }) => branches({ worktrees: [id === here.id ? worktree('/here/feature') : worktree('/there/feature')] }) },
    );
    startNewSession();
    fireEvent.click(await form().findByRole('radio', { name: 'Existing branch' }));
    fireEvent.click(form().getByRole('button', { name: 'Existing branch' }));
    fireEvent.click(await screen.findByRole('option', { name: /feature/ }));
    typeIn(composer(), 'Do it');
    pickMachine('desk');
    expect(await started(main)).toMatchObject({ projectId: there.id, existing: { worktree: '/there/feature' } });
  });

  it('asks for another branch when it doesn’t have the one picked', async () => {
    start({}, { 'projects.branches': ({ id }) => branches({ worktrees: id === here.id ? [{ path: '/here/feature', branch: 'feature' }] : [{ path: '/there/other', branch: 'other' }] }) });
    startNewSession();
    fireEvent.click(await form().findByRole('radio', { name: 'Existing branch' }));
    fireEvent.click(form().getByRole('button', { name: 'Existing branch' }));
    fireEvent.click(await screen.findByRole('option', { name: /feature/ }));
    pickMachine('desk');
    await waitFor(() => expect(form().getByRole('button', { name: 'Existing branch' }).textContent).toContain('Pick a branch'));
    expect(sendButton().disabled).toBe(true);
    fireEvent.click(form().getByRole('button', { name: 'Existing branch' }));
    fireEvent.click(await screen.findByRole('option', { name: /other/ }));
    expect(form().getByRole('button', { name: 'Existing branch' }).textContent).toContain('other');
  });
});

describe('Sessions started from an issue or a Merge request', () => {
  it('start on the machine last used for the Project', async () => {
    const main = start({ ...usedLast(DESK) });
    fireEvent.click(screen.getByRole('button', { name: 'More ways to start' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /issue/i }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Pick a Project' })).getByRole('option', { name: /loom/ }));
    expect(picked()).toBe('desk');
    await waitFor(() => expect(main.calls('projects.issues')).toEqual([{ id: there.id }]));
  });

  it('start on a machine that can read the issues when the last one can’t, and say so', async () => {
    const main = start({ ...usedLast(DESK), projects: [here, { ...there, forge: { ...there.forge, state: 'signed-out' } }] });
    fireEvent.click(screen.getByRole('button', { name: 'More ways to start' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /issue/i }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Pick a Project' })).getByRole('option', { name: /loom/ }));
    expect(picked()).toBe('This machine');
    expect(form().getByText('desk can’t read the issues of this Project. This Session starts on this machine.')).toBeTruthy();
    await waitFor(() => expect(main.calls('projects.issues')).toEqual([{ id: here.id }]));
  });

  it('move a held draft to a machine that can read them, and say so', async () => {
    const main = start({ projects: [here, { ...there, forge: { ...there.forge, state: 'signed-out' } }] });
    startNewSession();
    pickMachine('desk');
    typeIn(composer(), 'Do it');
    openFromSidebar('Fix login');
    fireEvent.click(screen.getByRole('button', { name: 'More ways to start' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /issue/i }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Pick a Project' })).getByRole('option', { name: /loom/ }));
    expect(picked()).toBe('This machine');
    expect(form().getByText('desk can’t read the issues of this Project. This Session starts on this machine.')).toBeTruthy();
    expect(promptText(composer())).toBe('Do it');
    await waitFor(() => expect(main.calls('projects.issues')).toEqual([{ id: here.id }]));
  });

  it('are offered by the Forge access of that machine', () => {
    const signedOut = { ...here, forge: { ...here.forge, state: 'signed-out' as const } };
    start({ ...usedLast(DESK), projects: [signedOut, there] });
    fireEvent.click(screen.getByRole('button', { name: 'More ways to start' }));
    expect(screen.getByRole('menuitem', { name: /issue/i })).toBeTruthy();
  });
});

it('keeps a Project of a linked machine as its own when it has no origin', () => {
  const notes = onMachine(DESK, project(9, 'notes'));
  start({ projects: [here, notes], sessions: [session(deskId, 'Note it', { projectId: notes.id })] });
  openFromSidebar('Note it');
  startNewSession();
  openMachines();
  expect(options()).toEqual(['desk']);
});
