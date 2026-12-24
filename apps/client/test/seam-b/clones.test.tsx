import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import { cloneUrl, type CloneElsewhere, type CloneElsewhereState } from '../../src/shared/clones';
import { idOnMachine, nameOnMachine } from '../../src/shared/machine-ids';
import { CLONE_FEATURE, type LinkedMachine } from '../../src/shared/machines';
import { FakeMain } from './fake-main';
import { desk, DESK, environment, fixLogin, here, LAPTOP, laptop, linkedMachine, linkedTo, LOOM_ORIGIN, onMachine, project, session, there } from './linked-looms';
import { pickProject, startNewSession } from './new-session';
import { promptText, typeIn } from './prompt';
import { openFromSidebar } from './sidebar';

afterEach(cleanup);

const DESK_NATIVE = nameOnMachine(DESK, 'native');
const readyDesk = (change: Partial<LinkedMachine> = {}) => linkedMachine(desk, { state: 'connected' }, { features: [CLONE_FEATURE], ...change });
const agents = (...names: string[]) => names.map((name) => ({ name, state: 'ready' as const, checking: false, path: name }));
const SUGGESTED = '/home/desk/code/loom';
const cloned = onMachine(DESK, project(5, 'loom', LOOM_ORIGIN));

function start(topics: ConstructorParameters<typeof FakeMain>[0] = {}, handlers: ConstructorParameters<typeof FakeMain>[1] = {}): FakeMain {
  const main = new FakeMain(
    { projects: [here], sessions: [fixLogin], machines: linkedTo(readyDesk()), machinesInView: [desk], environments: [environment('native'), environment(DESK_NATIVE)], ...topics },
    {
      'projects.cloneSource': () => ({ url: cloneUrl(LOOM_ORIGIN) }),
      'projects.cloneFolder': ({ path }) => ({ path: path ?? SUGGESTED, inUse: false }),
      'projects.ignoredFiles': () => ({
        entries: [
          { path: '.env', size: 120 },
          { path: 'node_modules', size: 2_000_000, folder: true, atLeast: true },
          { path: 'notes.txt', size: 12 },
        ],
      }),
      'clones.start': () => ({ id: 'c1' }),
      'sessions.start': ({ projectId }) => session(90, 'New one', { projectId }),
      ...handlers,
    },
  );
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  return main;
}

const form = () => within(screen.getByRole('main', { name: 'New Session' }));
const openMachines = () => fireEvent.click(form().getByRole('button', { name: 'Machine' }));
const option = (name: string) => screen.getByRole('option', { name: new RegExp(`^${name}`) });
const options = () => screen.getAllByRole('option').map((listed) => listed.textContent);
const pickMachine = (name: string) => {
  openMachines();
  fireEvent.click(option(name));
};
const composer = () => form().getByRole('textbox', { name: /message|prompt|reply/i });
const sendButton = () => form().getByRole<HTMLButtonElement>('button', { name: 'Send' });
const folder = () => form().getByRole<HTMLInputElement>('textbox', { name: 'Folder on desk' });
const file = (name: string) => within(form().getByRole('list', { name: 'Files to send' })).getByRole<HTMLInputElement>('checkbox', { name: new RegExp(`^${name}`) });
const ready = () => waitFor(() => expect(sendButton().disabled).toBe(false));

const clone = (state: CloneElsewhereState, change: Partial<CloneElsewhere> = {}) => ({ id: 'c1', projectId: here.id, environmentId: DESK_NATIVE, path: SUGGESTED, prompt: 'Do it', ...change, ...state }) as CloneElsewhere;
const page = () => within(screen.getByRole('main', { name: 'Clone' }));
const inList = () => within(screen.getByRole('list', { name: 'Clones' }));

async function cloning(handlers: ConstructorParameters<typeof FakeMain>[1] = {}): Promise<FakeMain> {
  const main = start({}, handlers);
  openFromSidebar('Fix login');
  startNewSession();
  pickMachine('desk');
  typeIn(composer(), 'Do it');
  fireEvent.change(form().getByRole('textbox', { name: 'Branch' }), { target: { value: 'loom/mine' } });
  await ready();
  fireEvent.click(sendButton());
  await waitFor(() => expect(main.calls('clones.start')).toHaveLength(1));
  act(() => main.publish('clones', [clone({ state: 'cloning', phase: 'receiving', percent: 40 })]));
  await waitFor(() => expect(page().getByText('Receiving the repository… 40%')).toBeTruthy());
  return main;
}

describe('a machine without the Project', () => {
  it('is offered, and says that Loom clones it there', () => {
    start();
    startNewSession();
    openMachines();
    expect(options()).toEqual(['This machine', 'deskLoom clones the Project there']);
  });

  it.each([
    ['whose Loom can’t clone', { machines: linkedTo(readyDesk({ features: [] })) }],
    ['when the Project has no origin', { projects: [project(1, 'loom')] }],
  ])('is not offered %s', (_, topics) => {
    start(topics);
    startNewSession();
    openMachines();
    expect(options()).toEqual(['This machine']);
  });

  it('can be this one, for a Project that only a linked one has', async () => {
    const main = start({ projects: [there] }, { 'projects.cloneFolder': () => ({ path: '/home/me/loom', inUse: false }) });
    startNewSession();
    pickMachine('This machine');
    typeIn(composer(), 'Do it');
    await ready();
    fireEvent.click(sendButton());
    await waitFor(() => expect(main.calls('clones.start')).toMatchObject([{ projectId: there.id, environmentId: 'native', path: '/home/me/loom' }]));
  });

  it('can’t be picked while Loom clones it there', () => {
    start({ clones: [clone({ state: 'cloning', phase: 'preparing' })] });
    startNewSession();
    openMachines();
    expect(option('desk').getAttribute('aria-disabled')).toBe('true');
    expect(within(option('desk')).getByText('Loom is already cloning it there.')).toBeTruthy();
  });
});

describe('the form for a Project to clone', () => {
  it('offers the machine’s own agents and nothing Loom would have to guess', async () => {
    const main = start({ environments: [environment('native'), environment(DESK_NATIVE, { agents: agents('Claude Code') })] });
    startNewSession();
    await waitFor(() => expect(main.calls('projects.models').length).toBeGreaterThan(0));
    const asked = main.calls('projects.models').length;
    pickMachine('desk');
    expect(form().queryByRole('button', { name: /^Agent options/ })).toBeNull();
    expect(form().queryByRole('button', { name: 'Branch from' })).toBeNull();
    expect(form().queryByRole('radio', { name: /existing/i })).toBeNull();
    expect(form().getByText('Default branch')).toBeTruthy();
    expect(form().getByText(/starts with Claude Code's default model/)).toBeTruthy();
    typeIn(composer(), 'Do it');
    await ready();
    expect(main.calls('projects.models')).toHaveLength(asked);
  });

  it('suggests a folder, ticks .env and sends what is ticked with the first prompt', async () => {
    const main = start();
    startNewSession();
    pickMachine('desk');
    await waitFor(() => expect(folder().value).toBe(SUGGESTED));
    await waitFor(() => expect(file('.env').checked).toBe(true));
    expect(file('node_modules/').checked).toBe(false);
    expect(file('notes.txt').checked).toBe(false);
    fireEvent.click(file('notes.txt'));
    typeIn(composer(), 'Do it');
    await ready();
    fireEvent.click(sendButton());
    await waitFor(() => expect(main.calls('clones.start')).toHaveLength(1));
    expect(main.calls('clones.start')[0]).toMatchObject({
      projectId: here.id,
      environmentId: DESK_NATIVE,
      url: LOOM_ORIGIN,
      path: SUGGESTED,
      files: [{ path: '.env' }, { path: 'notes.txt' }],
      session: { workingCopy: 'worktree', agent: 'OpenCode', prompt: 'Do it' },
    });
    expect(main.calls('sessions.start')).toEqual([]);
  });

  it('says which files a new worktree gets', async () => {
    start();
    startNewSession();
    pickMachine('desk');
    const note = /A new worktree gets those the repository's \.worktreeinclude names\./;
    expect(await form().findByText(note)).toBeTruthy();
    fireEvent.click(form().getByRole('radio', { name: 'Checkout' }));
    expect(form().queryByText(note)).toBeNull();
  });

  it('sends nothing that was unticked', async () => {
    const main = start();
    startNewSession();
    pickMachine('desk');
    await waitFor(() => expect(file('.env').checked).toBe(true));
    fireEvent.click(file('.env'));
    typeIn(composer(), 'Do it');
    await ready();
    fireEvent.click(sendButton());
    await waitFor(() => expect(main.calls('clones.start')).toMatchObject([{ files: [] }]));
  });

  it('keeps a file unticked when the machine changes', async () => {
    const bothMachines = linkedTo(readyDesk(), linkedMachine(laptop, { state: 'connected' }, { features: [CLONE_FEATURE] }));
    const main = start({ machines: bothMachines, machinesInView: [desk, laptop] });
    startNewSession();
    pickMachine('desk');
    await waitFor(() => expect(file('.env').checked).toBe(true));
    fireEvent.click(file('.env'));
    pickMachine('laptop');
    await waitFor(() => expect(file('.env').checked).toBe(false));
    pickMachine('This machine');
    pickMachine('desk');
    await waitFor(() => expect(file('.env').checked).toBe(false));
    typeIn(composer(), 'Do it');
    await ready();
    fireEvent.click(sendButton());
    await waitFor(() => expect(main.calls('clones.start')).toMatchObject([{ files: [] }]));
  });

  it('shows the address it clones from', async () => {
    start();
    startNewSession();
    pickMachine('desk');
    expect(await form().findByText(new RegExp(`from ${LOOM_ORIGIN}`))).toBeTruthy();
  });

  it('looks again once a machine that dropped is back', async () => {
    let reachable = false;
    const main = start({}, { 'projects.cloneFolder': () => (reachable ? { path: SUGGESTED, inUse: false } : Promise.reject(new Error('desk is offline.'))) });
    startNewSession();
    pickMachine('desk');
    typeIn(composer(), 'Do it');
    await form().findByText('desk is offline.');
    act(() => main.publish('machines', linkedTo(readyDesk({ link: { state: 'offline' } }))));
    reachable = true;
    act(() => main.publish('machines', linkedTo(readyDesk())));
    await ready();
    expect(folder().value).toBe(SUGGESTED);
  });

  it('remembers the working copy picked for the machine that has the Project', async () => {
    const main = start({}, { 'projects.branches': () => ({ defaultBase: { name: 'main', remote: true }, bases: [{ name: 'main', remote: true }], existing: [{ name: 'fix', remote: false }], worktrees: [], checkoutBranch: 'main' }) });
    startNewSession();
    await waitFor(() => expect(main.calls('projects.branches').length).toBeGreaterThan(0));
    fireEvent.click(await form().findByRole('radio', { name: /existing/i }));
    pickMachine('desk');
    typeIn(composer(), 'Do it');
    openFromSidebar('Fix login');
    fireEvent.click(within(screen.getByRole('complementary', { name: 'Inbox' })).getByRole('button', { name: 'New Session draft' }));
    pickMachine('This machine');
    expect((await form().findByRole('radio', { name: /existing/i })).getAttribute('aria-checked')).toBe('true');
  });

  it('clones into the folder typed, once it is free', async () => {
    const main = start({}, { 'projects.cloneFolder': ({ path }) => ({ path: path ?? SUGGESTED, inUse: path === '/taken' }) });
    startNewSession();
    pickMachine('desk');
    typeIn(composer(), 'Do it');
    await ready();
    fireEvent.change(folder(), { target: { value: '/taken' } });
    expect(sendButton().disabled).toBe(true);
    expect(await form().findByText("/taken already exists and isn't an empty folder. Pick another folder.")).toBeTruthy();
    fireEvent.change(folder(), { target: { value: ' ' } });
    expect(form().getByText('Type the folder to clone into.')).toBeTruthy();
    expect(sendButton().disabled).toBe(true);
    fireEvent.change(folder(), { target: { value: '/free' } });
    await ready();
    fireEvent.click(sendButton());
    await waitFor(() => expect(main.calls('clones.start')).toMatchObject([{ path: '/free' }]));
  });

  it('says why the Project can’t be cloned, and holds the prompt', async () => {
    start({}, { 'projects.cloneSource': () => Promise.reject(new Error('Loom clones over https or ssh only.')) });
    startNewSession();
    pickMachine('desk');
    typeIn(composer(), 'Do it');
    expect(await form().findByText('Loom clones over https or ssh only.')).toBeTruthy();
    expect(sendButton().disabled).toBe(true);
  });

  it('still clones when the ignored files can’t be listed, and says that none is sent', async () => {
    const main = start({}, { 'projects.ignoredFiles': () => Promise.reject(new Error('git failed.')) });
    startNewSession();
    pickMachine('desk');
    typeIn(composer(), 'Do it');
    expect(await form().findByText(/so none is sent: git failed\./)).toBeTruthy();
    await ready();
    fireEvent.click(sendButton());
    await waitFor(() => expect(main.calls('clones.start')).toMatchObject([{ files: [] }]));
  });

  it('looks again when asked, once the user mended what was wrong', async () => {
    let mended = false;
    start({}, { 'projects.cloneSource': () => (mended ? { url: LOOM_ORIGIN } : Promise.reject(new Error('Loom clones over https or ssh only.'))) });
    startNewSession();
    pickMachine('desk');
    typeIn(composer(), 'Do it');
    await form().findByText('Loom clones over https or ssh only.');
    mended = true;
    fireEvent.click(form().getByRole('button', { name: 'Look again' }));
    await ready();
    expect(folder().value).toBe(SUGGESTED);
  });

  it('waits for the list of ignored files', async () => {
    let list = (_: { entries: [] }) => {};
    start({}, { 'projects.ignoredFiles': () => new Promise((resolve) => (list = resolve)) });
    startNewSession();
    pickMachine('desk');
    typeIn(composer(), 'Do it');
    await waitFor(() => expect(folder().value).toBe(SUGGESTED));
    expect(form().getByText('Listing the files git ignores…')).toBeTruthy();
    expect(sendButton().disabled).toBe(true);
    act(() => list({ entries: [] }));
    await ready();
  });

  it('keeps the prompt and goes back to the Project here', async () => {
    const main = start();
    startNewSession();
    pickMachine('desk');
    typeIn(composer(), 'Do it');
    pickMachine('This machine');
    expect(promptText(composer())).toBe('Do it');
    expect(form().queryByRole('textbox', { name: 'Folder on desk' })).toBeNull();
    await ready();
    fireEvent.click(sendButton());
    await waitFor(() => expect(main.calls('sessions.start')).toMatchObject([{ projectId: here.id, prompt: 'Do it' }]));
  });

  it('is kept in the draft', async () => {
    start();
    startNewSession();
    pickMachine('desk');
    typeIn(composer(), 'Do it');
    await waitFor(() => expect(folder().value).toBe(SUGGESTED));
    fireEvent.change(folder(), { target: { value: '/free' } });
    openFromSidebar('Fix login');
    fireEvent.click(within(screen.getByRole('complementary', { name: 'Inbox' })).getByRole('button', { name: 'New Session draft' }));
    expect(folder().value).toBe('/free');
  });

  it('is left for another Project', () => {
    start({ projects: [here, project(2, 'site')] });
    const pane = startNewSession();
    pickMachine('desk');
    pickProject(pane, 'site');
    expect(form().queryByRole('textbox', { name: 'Folder on desk' })).toBeNull();
  });

  it('uses the Project once the machine has it', async () => {
    const main = start();
    startNewSession();
    pickMachine('desk');
    typeIn(composer(), 'Do it');
    act(() => main.publish('projects', [here, cloned]));
    expect(form().queryByRole('textbox', { name: 'Folder on desk' })).toBeNull();
    await ready();
    fireEvent.click(sendButton());
    await waitFor(() => expect(main.calls('sessions.start')).toMatchObject([{ projectId: cloned.id, prompt: 'Do it' }]));
  });

  it('holds the prompt when the machine leaves', async () => {
    const main = start();
    startNewSession();
    pickMachine('desk');
    typeIn(composer(), 'Do it');
    await ready();
    act(() => main.publish('machines', linkedTo(readyDesk({ link: { state: 'offline' } }))));
    expect(form().getByText('desk is offline. Pick another Project or machine.')).toBeTruthy();
    expect(sendButton().disabled).toBe(true);
  });
});

describe('a clone', () => {
  it('shows its progress, on its page and in the sidebar', async () => {
    const main = await cloning();
    expect(page().getByText('Do it')).toBeTruthy();
    expect(inList().getByText('Receiving the repository… 40%')).toBeTruthy();
    act(() => main.publish('clones', [clone({ state: 'copying', copied: 1, total: 2 })]));
    expect(page().getByText('Sending your files… 1 of 2')).toBeTruthy();
    act(() => main.publish('clones', [clone({ state: 'copying', copied: 1, total: 2 }, { reconnecting: 'desk' })]));
    expect(page().getByText('Reconnecting to desk…')).toBeTruthy();
  });

  it('opens its Session once started, and makes the machine the one last used', async () => {
    const main = await cloning();
    const started = session(idOnMachine(DESK, 90), 'New one', { projectId: cloned.id });
    act(() => {
      main.publish('projects', [here, cloned]);
      main.publish('sessions', [fixLogin, started]);
      main.publish('clones', [clone({ state: 'started', clonedAs: cloned.id, sessionId: started.id }, { leftOut: ['.env'] })]);
    });
    expect(await screen.findByRole('heading', { name: 'New one' })).toBeTruthy();
    expect(screen.getByText('Not sent, since the repository has its own: .env')).toBeTruthy();
    expect(main.calls('clones.dismiss')).toEqual([{ id: 'c1' }]);
    expect(main.calls('settings.set')).toContainEqual({ lastMachines: { 'github.com/theholocoder/loom': DESK } });
    act(() => main.publish('clones', [clone({ state: 'started', clonedAs: cloned.id, sessionId: started.id })]));
    expect(main.calls('clones.dismiss')).toHaveLength(1);
  });

  it('doesn’t take the user away from another Session', async () => {
    const main = await cloning();
    openFromSidebar('Fix login');
    const started = session(idOnMachine(DESK, 90), 'New one', { projectId: cloned.id });
    act(() => {
      main.publish('projects', [here, cloned]);
      main.publish('sessions', [fixLogin, started]);
      main.publish('clones', [clone({ state: 'started', clonedAs: cloned.id, sessionId: started.id })]);
    });
    expect(screen.getByRole('heading', { name: 'Fix login' })).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    expect(await screen.findByRole('heading', { name: 'New one' })).toBeTruthy();
  });

  it('starts its Session behind Settings, without closing it', async () => {
    const main = await cloning();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    const started = session(idOnMachine(DESK, 90), 'New one', { projectId: cloned.id });
    act(() => {
      main.publish('projects', [here, cloned]);
      main.publish('sessions', [fixLogin, started]);
      main.publish('clones', [clone({ state: 'started', clonedAs: cloned.id, sessionId: started.id })]);
    });
    expect(await screen.findByRole('button', { name: 'Open' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeTruthy();
  });

  it('says both that its Session started and which files were not sent', async () => {
    const main = await cloning();
    openFromSidebar('Fix login');
    const started = session(idOnMachine(DESK, 90), 'New one', { projectId: cloned.id });
    act(() => {
      main.publish('projects', [here, cloned]);
      main.publish('sessions', [fixLogin, started]);
      main.publish('clones', [clone({ state: 'started', clonedAs: cloned.id, sessionId: started.id }, { leftOut: ['.env'] })]);
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    expect(await screen.findByText('Not sent, since the repository has its own: .env')).toBeTruthy();
  });

  it('keeps the other prompt when its Session started before the answer', async () => {
    const main = await cloning({ 'clones.dismiss': () => Promise.reject(new Error('This clone is over.')) });
    startNewSession();
    typeIn(composer(), 'Something else');
    fireEvent.click(inList().getByRole('button'));
    fireEvent.click(page().getByRole('button', { name: 'Cancel' }));
    act(() => main.publish('clones', []));
    fireEvent.click(within(screen.getByRole('alertdialog', { name: 'Replace your unsent prompt?' })).getByRole('button', { name: 'Replace' }));
    await waitFor(() => expect(main.calls('clones.dismiss')).toHaveLength(1));
    fireEvent.click(within(screen.getByRole('complementary', { name: 'Inbox' })).getByRole('button', { name: 'New Session draft' }));
    expect(promptText(composer())).toBe('Something else');
  });

  it('leaves no page behind once cancelled', async () => {
    const main = await cloning();
    fireEvent.click(page().getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(promptText(composer())).toBe('Do it'));
    act(() => main.publish('clones', []));
    fireEvent.click(form().getByRole('button', { name: 'Discard draft' }));
    await waitFor(() => expect(main.calls('window.showing').at(-1)).toEqual({ sessionId: fixLogin.id }));
  });

  it('shows git’s error, and tries again', async () => {
    const main = await cloning();
    act(() => main.publish('clones', [clone({ state: 'failed', error: 'Permission denied (publickey).' })]));
    expect(page().getByRole('heading', { name: "Couldn't clone loom on desk" })).toBeTruthy();
    expect(page().getByRole('alert').textContent).toContain('Permission denied (publickey).');
    fireEvent.click(page().getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(main.calls('clones.retry')).toEqual([{ id: 'c1' }]));
  });

  it('goes back to the form with the prompt, the choices and the error', async () => {
    const main = await cloning();
    act(() => main.publish('clones', [clone({ state: 'failed', error: 'Permission denied (publickey).' })]));
    fireEvent.click(page().getByRole('button', { name: 'Back to the form' }));
    await waitFor(() => expect(promptText(composer())).toBe('Do it'));
    expect(main.calls('clones.dismiss')).toEqual([{ id: 'c1' }]);
    expect(form().getByRole<HTMLInputElement>('textbox', { name: 'Branch' }).value).toBe('loom/mine');
    expect(form().getByText('Permission denied (publickey).')).toBeTruthy();
    await waitFor(() => expect(folder().value).toBe(SUGGESTED));
  });

  it('asks before the prompt it held replaces another', async () => {
    const main = await cloning();
    startNewSession();
    typeIn(composer(), 'Something else');
    fireEvent.click(inList().getByRole('button'));
    fireEvent.click(page().getByRole('button', { name: 'Cancel' }));
    const dialog = within(screen.getByRole('alertdialog', { name: 'Replace your unsent prompt?' }));
    expect(main.calls('clones.dismiss')).toEqual([]);
    fireEvent.click(dialog.getByRole('button', { name: 'Replace' }));
    await waitFor(() => expect(promptText(composer())).toBe('Do it'));
    expect(main.calls('clones.dismiss')).toEqual([{ id: 'c1' }]);
  });

  it('starts from the Project cloned when only its Session failed', async () => {
    const main = await cloning();
    act(() => {
      main.publish('projects', [here, cloned]);
      main.publish('clones', [clone({ state: 'failed', error: 'No agent.', clonedAs: cloned.id })]);
    });
    expect(page().getByRole('heading', { name: "loom is cloned, but its Session couldn't start" })).toBeTruthy();
    fireEvent.click(page().getByRole('button', { name: 'Back to the form' }));
    await waitFor(() => expect(promptText(composer())).toBe('Do it'));
    expect(form().queryByRole('textbox', { name: 'Folder on desk' })).toBeNull();
    expect(form().getByRole('button', { name: 'Machine' }).textContent).toBe('desk');
  });

  it('is discarded', async () => {
    const main = await cloning();
    act(() => main.publish('clones', [clone({ state: 'failed', error: 'No.' })]));
    fireEvent.click(page().getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(main.calls('clones.dismiss')).toEqual([{ id: 'c1' }]));
    await waitFor(() => expect(screen.queryByRole('main', { name: 'Clone' })).toBeNull());
  });

  it('shows no empty message when its Session starts from an issue alone', async () => {
    const main = await cloning();
    act(() => main.publish('clones', [clone({ state: 'cloning', phase: 'preparing' }, { prompt: '' })]));
    expect(screen.getByRole('main', { name: 'Clone' }).querySelector('.bubble')).toBeNull();
  });

  it('is found again by its folder when its Project is gone', () => {
    start({ projects: [project(2, 'site')], machinesInView: [desk, laptop], clones: [clone({ state: 'failed', error: 'No.' }, { environmentId: nameOnMachine(LAPTOP, 'native') })] });
    expect(inList().getByText('loom')).toBeTruthy();
  });
});
