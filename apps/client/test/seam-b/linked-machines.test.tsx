import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { Commands, Server } from '../../src/shared/api';
import { nameOnMachine } from '../../src/shared/machine-ids';
import { DEFAULT_LAYOUT } from '../../src/shared/panels';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import { FakeMain } from './fake-main';
import { addExport, desk, DESK, deskId, environment, fixLogin, here, laptop, LAPTOP, linkedMachine, linkedTo, LOOM_ORIGIN, onMachine, project, session, there } from './linked-looms';
import { typeIn } from './prompt';
import { settingsPage } from './settings-page';
import { openFromSidebar } from './sidebar';

afterEach(cleanup);

type Handlers = ConstructorParameters<typeof FakeMain>[1];

function start(topics: ConstructorParameters<typeof FakeMain>[0] = {}, handlers: Handlers = {}): FakeMain {
  const main = new FakeMain({ projects: [here, there], sessions: [fixLogin, addExport], machinesInView: [desk], environments: [environment('native'), environment(nameOnMachine(DESK, 'native'))], ...topics }, handlers);
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  return main;
}

const inbox = () => within(screen.getByRole('complementary', { name: 'Inbox' }));
const card = (title: string) => within(inbox().getByRole('listitem', { name: title }));
const cards = () => within(inbox().getByRole('list', { name: 'Inbox' })).getAllByRole('listitem').map((row) => row.getAttribute('aria-label'));
const header = () => within(screen.getByRole('region', { name: 'Session header' }));
const machineFilter = () => inbox().queryByRole('button', { name: 'Machine' });
const pickMachine = (name: string) => {
  fireEvent.click(machineFilter()!);
  fireEvent.click(screen.getByRole('option', { name }));
};
const openPalette = (query = '') => {
  fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
  const palette = within(screen.getByRole('dialog', { name: 'Command palette' }));
  if (query) fireEvent.change(palette.getByRole('combobox'), { target: { value: query } });
  return palette;
};
const composer = () => screen.getByRole('textbox', { name: /message|prompt|reply/i });

describe('Sessions of linked machines', () => {
  it('wear their machine’s name in the Inbox, and this machine’s own don’t', () => {
    start();
    expect(card('Add export').getByTitle('Runs on desk').textContent).toBe('desk');
    expect(card('Fix login').queryByTitle(/^Runs on/)).toBeNull();
  });

  it('wear it in their header and their details', () => {
    start();
    openFromSidebar('Add export');
    expect(header().getByTitle('Runs on desk')).toBeTruthy();
    fireEvent.click(header().getByRole('button', { name: 'Add export' }));
    expect(within(screen.getByRole('dialog', { name: 'Session details' })).getByText(/desk · Linux/)).toBeTruthy();
  });

  it('are found in the palette by their machine’s name', () => {
    start();
    const palette = openPalette('desk');
    const found = palette.getByRole('option', { name: 'Add export' });
    expect(within(found).getByTitle('Runs on desk')).toBeTruthy();
    expect(palette.queryByRole('option', { name: 'Fix login' })).toBeNull();
  });

  it('are filtered by machine in the palette', () => {
    start();
    const palette = openPalette();
    fireEvent.click(palette.getByRole('button', { name: 'machine:desk' }));
    expect(palette.getByRole('option', { name: 'Add export' })).toBeTruthy();
    expect(palette.queryByRole('option', { name: 'Fix login' })).toBeNull();
  });

  it('are searched for what was said on each machine, a slow one not holding the others', async () => {
    let answerDesk: (found: Commands['sessions.searchConversations']['result']) => void = () => {};
    const match = (id: number) => ({ id, itemId: 1, words: ['parrot'], excerpt: 'about a parrot' });
    const main = start({}, { 'sessions.searchConversations': ({ machine }) => (machine === DESK ? new Promise((resolve) => (answerDesk = resolve)) : [match(7)]) });
    const palette = openPalette('parrot');
    expect(await palette.findByRole('option', { name: 'Fix login' })).toBeTruthy();
    expect(palette.queryByRole('option', { name: 'Add export' })).toBeNull();
    await act(async () => answerDesk([match(deskId)]));
    expect(palette.getByRole('option', { name: 'Add export' })).toBeTruthy();
    expect(main.invoked.filter(({ command }) => command === 'sessions.searchConversations').map(({ params }) => params)).toEqual([{ words: ['parrot'] }, { words: ['parrot'], machine: DESK }]);
  });

  it('open again when Loom starts, once their machine is connected', async () => {
    const main = start({ sessions: [fixLogin], machinesInView: [], settings: { ...DEFAULT_SETTINGS, lastSession: deskId } });
    expect(screen.queryByRole('region', { name: 'Session header' })).toBeNull();
    act(() => {
      main.publish('machinesInView', [desk]);
      main.publish('sessions', [fixLogin, addExport]);
    });
    expect(header().getByRole('button', { name: 'Add export' })).toBeTruthy();
  });

  it('don’t take the place of a Session opened before their machine connected', () => {
    const main = start({ sessions: [fixLogin], machinesInView: [], settings: { ...DEFAULT_SETTINGS, lastSession: deskId } });
    openFromSidebar('Fix login');
    act(() => main.publish('sessions', [fixLogin, addExport]));
    expect(header().getByRole('button', { name: 'Fix login' })).toBeTruthy();
  });
});

describe('the machine filter', () => {
  it('shows only with a linked machine, like every other sign of machines', () => {
    start({ sessions: [fixLogin], projects: [here], machinesInView: [] });
    expect(machineFilter()).toBeNull();
    const palette = openPalette();
    expect(palette.queryByRole('button', { name: /^machine:/ })).toBeNull();
    expect(palette.queryByText('machine:')).toBeNull();
  });

  it('shows the Sessions of one machine, or of this one', () => {
    start({ machinesInView: [desk, laptop] });
    pickMachine('desk');
    expect(cards()).toEqual(['Add export']);
    pickMachine('This machine');
    expect(cards()).toEqual(['Fix login']);
    pickMachine('laptop');
    expect(inbox().getByText('Nothing needs you right now.')).toBeTruthy();
    pickMachine('All machines');
    expect(cards()).toEqual(['Fix login', 'Add export']);
  });

  it('shows every machine again when the one it was on leaves', () => {
    const main = start({ machinesInView: [desk, laptop] });
    pickMachine('desk');
    act(() => {
      main.publish('machinesInView', [laptop]);
      main.publish('sessions', [fixLogin]);
    });
    expect(cards()).toEqual(['Fix login']);
  });
});

describe('one Project on several machines', () => {
  const grouped = { settings: { ...DEFAULT_SETTINGS, groupByProject: true } };
  const groups = () => inbox().getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);

  it('is one group in the Inbox, under this machine’s name for it', () => {
    start(grouped);
    expect(groups()).toEqual(['loom']);
    expect(within(inbox().getByRole('region', { name: 'loom' })).getAllByRole('listitem').map((row) => row.getAttribute('aria-label'))).toEqual(['Fix login', 'Add export']);
  });

  it('stays apart without an origin, or with another', () => {
    const noOrigin = onMachine(DESK, project(2, 'loom'));
    const other = onMachine(DESK, project(3, 'other', 'git@github.com:theholocoder/other.git'));
    start({ ...grouped, projects: [here, noOrigin, other], sessions: [fixLogin, session(deskId, 'Add export', { projectId: noOrigin.id }), session(deskId + 1, 'Speed up', { projectId: other.id })] });
    expect(groups()).toEqual(['loom', 'loom', 'other']);
  });

  it('never merges two Projects of the same machine', () => {
    const second = project(2, 'loom-again', LOOM_ORIGIN);
    start({ ...grouped, projects: [here, second], sessions: [fixLogin, session(8, 'Tidy up', { projectId: 2 })], machinesInView: [] });
    expect(groups()).toEqual(['loom', 'loom-again']);
  });

  it('never merges two Projects of a linked machine either, when this one has the repository too', () => {
    const second = onMachine(DESK, project(2, 'loom-again', LOOM_ORIGIN));
    start({ ...grouped, projects: [here, there, second], sessions: [fixLogin, addExport, session(deskId + 1, 'Tidy up', { projectId: second.id })] });
    expect(groups()).toEqual(['loom', 'loom-again']);
  });

  it('is one choice for a new Session, which starts on this machine', async () => {
    const main = start({}, { 'sessions.start': () => session(9, 'New one') });
    openFromSidebar('Add export');
    fireEvent.click(inbox().getByRole('button', { name: 'New Session' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Project' }));
    expect(within(screen.getByRole('listbox', { name: 'Projects' })).getAllByRole('option').map((option) => option.textContent)).toEqual([expect.stringContaining('/home/dev/loom'), expect.stringContaining('Add')]);
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Filter Projects' }), { key: 'Escape' });
    await typeIn(composer(), 'Do it');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(main.invoked.find(({ command }) => command === 'sessions.start')?.params).toMatchObject({ projectId: here.id }));
  });

  it('is one row of the Projects page, with the settings of each machine', () => {
    start();
    fireEvent.click(inbox().getByRole('button', { name: 'Projects' }));
    const page = within(screen.getByRole('dialog', { name: 'Projects' }));
    expect(within(page.getByRole('navigation', { name: 'Projects' })).getAllByRole('button')).toHaveLength(1);
    expect(page.getByRole('button', { name: /Choose image/ })).toBeTruthy();
    fireEvent.click(page.getByRole('radio', { name: 'desk' }));
    expect(page.getByRole('heading', { level: 2, name: 'loom-on-desk' })).toBeTruthy();
    expect(page.queryByRole('button', { name: /Choose image/ })).toBeNull();
  });
});

describe('what a linked Session doesn’t offer', () => {
  it('has no editor, terminal app or Browser Panel', () => {
    start({ settings: { ...DEFAULT_SETTINGS, browser: true } });
    openFromSidebar('Add export');
    fireEvent.click(header().getByRole('button', { name: 'More actions' }));
    const menu = within(screen.getByRole('menu', { name: 'Session actions' }));
    expect(menu.queryByRole('menuitem', { name: /Open in (editor|terminal)/ })).toBeNull();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: /^(Add|Open) a Panel/ }));
    expect(screen.getByRole('menuitem', { name: 'Terminal' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Browser' })).toBeNull();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    const palette = openPalette('open in');
    expect(palette.queryByRole('option', { name: /Open in (editor|terminal)/ })).toBeNull();
  });

  it('names its servers’ ports without opening them', () => {
    const server: Server = { kind: 'local', key: 'pid:1', name: 'vite', pid: 1, command: 'vite', ports: [5173] };
    const main = start();
    act(() => main.publish('servers', [server], { sessionId: deskId }));
    openFromSidebar('Add export');
    fireEvent.click(screen.getByRole('button', { name: '1 server running' }));
    expect(screen.getByText(':5173').tagName).toBe('SPAN');
  });

  it('keeps them on this machine’s own', () => {
    start();
    openFromSidebar('Fix login');
    fireEvent.click(header().getByRole('button', { name: 'More actions' }));
    expect(within(screen.getByRole('menu', { name: 'Session actions' })).getAllByRole('menuitem', { name: /Open in (editor|terminal)/ })).toHaveLength(2);
  });
});

describe('a machine that drops', () => {
  it('keeps its conversation on screen, says Reconnecting, holds sending and keeps the draft', async () => {
    const main = start({}, { 'sessions.send': () => ({ sent: true }) });
    act(() => main.publish('transcript', [{ kind: 'user', id: 1, text: 'Export as CSV' }], { sessionId: deskId }));
    openFromSidebar('Add export');
    await typeIn(composer(), 'And as JSON');
    act(() => main.publish('machinesInView', [{ ...desk, reconnecting: true }]));

    expect(header().getByText('Reconnecting to desk…')).toBeTruthy();
    expect(within(screen.getByRole('log', { name: 'Conversation' })).getByText('Export as CSV')).toBeTruthy();
    const send = screen.getByRole<HTMLButtonElement>('button', { name: 'Send' });
    expect(send.disabled).toBe(true);
    expect(composer().textContent).toContain('And as JSON');

    act(() => main.publish('machinesInView', [desk]));
    expect(header().queryByText('Reconnecting to desk…')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(main.invoked.find(({ command }) => command === 'sessions.send')?.params).toMatchObject({ id: deskId, prompt: 'And as JSON' }));
  });

  it.each(['before', 'as'] as const)('reads an image of its agent again once connected, when it was opened %s the connection dropped', async (when) => {
    let connected = when === 'as';
    let reads = 0;
    const main = start(
      { machinesInView: [connected ? desk : { ...desk, reconnecting: true }] },
      {
        'sessions.agentImage': () => {
          reads++;
          if (!connected || reads === 1) throw new Error('desk is offline.');
          return new Uint8Array([1]);
        },
      },
    );
    act(() => main.publish('transcript', [{ kind: 'user', id: 1, text: 'Draw' }, { kind: 'agent', id: 2, text: 'Drawn.', streaming: false, attachments: [{ name: 'home.png', mimeType: 'image/png', size: 3, hash: 'ab'.repeat(32), kept: true }] }], { sessionId: deskId }));
    openFromSidebar('Add export');
    if (when === 'as') {
      expect(await screen.findByText('Image unavailable')).toBeTruthy();
      act(() => main.publish('machinesInView', [{ ...desk, reconnecting: true }]));
    } else reads = 1;
    expect(screen.queryByText('Image unavailable')).toBeNull();
    connected = true;
    act(() => main.publish('machinesInView', [desk]));
    expect(await screen.findByRole('img', { name: 'Preview of home.png' })).toBeTruthy();
  });

  it('brings its Session back with its draft when it was hidden meanwhile', async () => {
    const main = start();
    openFromSidebar('Add export');
    await typeIn(composer(), 'And as JSON');
    act(() => {
      main.publish('machinesInView', []);
      main.publish('sessions', [fixLogin]);
      main.publish('projects', [here]);
    });
    expect(screen.queryByRole('region', { name: 'Session header' })).toBeNull();
    act(() => {
      main.publish('machinesInView', [desk]);
      main.publish('projects', [here, there]);
      main.publish('sessions', [fixLogin, addExport]);
    });
    expect(composer().textContent).toContain('And as JSON');
  });

  it('keeps a held new Session on its Project while the machine is hidden', async () => {
    const onlyThere = onMachine(DESK, project(4, 'billing', 'git@github.com:acme/billing.git'));
    const main = start({ projects: [here, onlyThere], sessions: [session(deskId, 'Add export', { projectId: onlyThere.id })] });
    openFromSidebar('Add export');
    fireEvent.click(inbox().getByRole('button', { name: 'New Session' }));
    await typeIn(composer(), 'Do it');
    fireEvent.click(inbox().getByRole('button', { name: 'Add export' }));
    act(() => {
      main.publish('machinesInView', []);
      main.publish('projects', [here]);
      main.publish('sessions', [fixLogin]);
    });
    fireEvent.click(inbox().getByRole('button', { name: 'New Session draft' }));
    expect(screen.getByRole('button', { name: 'Project' }).textContent).toContain('billing');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send' }).disabled).toBe(true);
    act(() => {
      main.publish('machinesInView', [desk]);
      main.publish('projects', [here, onlyThere]);
    });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send' }).disabled).toBe(false);
    expect(composer().textContent).toContain('Do it');
  });

  it('never moves an open new Session to another Project, even one the user didn’t pick', async () => {
    const billing = onMachine(DESK, project(4, 'billing', 'git@github.com:acme/billing.git'));
    const other = onMachine(LAPTOP, project(1, 'other', 'git@github.com:acme/other.git'));
    const main = start({ projects: [billing, other], sessions: [], machinesInView: [desk, laptop] });
    fireEvent.click(inbox().getByRole('button', { name: 'New Session' }));
    await typeIn(composer(), 'Do it');
    act(() => {
      main.publish('machinesInView', [laptop]);
      main.publish('projects', [other]);
    });
    expect(screen.getByRole('button', { name: 'Project' }).textContent).toContain('billing');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send' }).disabled).toBe(true);
  });

  it('keeps the model of a held fork while its machine is hidden', async () => {
    const agents = ['OpenCode', 'Codex'].map((name) => ({ name, state: 'ready' as const, checking: false, path: name }));
    const environments = [environment('native'), environment(nameOnMachine(DESK, 'native'), { agents })];
    const forked = { ...addExport, agent: 'Codex', model: 'gpt-special' };
    const main = start({ environments, sessions: [fixLogin, forked] }, { 'sessions.start': () => session(9, 'Forked') });
    act(() => main.publish('transcript', [{ kind: 'user', id: 1, text: 'Export as CSV' }, { kind: 'agent', id: 2, text: 'Done.', streaming: false }, { kind: 'user', id: 3, text: 'And as JSON' }], { sessionId: deskId }));
    openFromSidebar('Add export');
    fireEvent.click(within(screen.getByText('And as JSON').closest<HTMLElement>('.msg')!).getByRole('button', { name: 'Fork into a new Session' }));
    await screen.findByRole('main', { name: 'New Session' });
    act(() => {
      main.publish('machinesInView', []);
      main.publish('sessions', [fixLogin]);
      main.publish('projects', [here]);
      main.publish('environments', [environment('native')]);
    });
    openFromSidebar('Fix login');
    act(() => {
      main.publish('machinesInView', [desk]);
      main.publish('environments', environments);
      main.publish('projects', [here, there]);
      main.publish('sessions', [fixLogin, forked]);
    });
    fireEvent.click(inbox().getByRole('button', { name: 'New Session draft' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(main.invoked.find(({ command }) => command === 'sessions.start')?.params).toMatchObject({ projectId: there.id, agent: 'Codex', model: 'gpt-special' }));
  });

  it('says so when a new Session’s Project was removed on its machine', async () => {
    const onlyThere = onMachine(DESK, project(4, 'billing', 'git@github.com:acme/billing.git'));
    const main = start({ machines: linkedTo(linkedMachine(desk)), projects: [here, onlyThere], sessions: [session(deskId, 'Add export', { projectId: onlyThere.id })] });
    openFromSidebar('Add export');
    fireEvent.click(inbox().getByRole('button', { name: 'New Session' }));
    await typeIn(composer(), 'Do it');
    act(() => main.publish('projects', [here]));
    expect(screen.getByText('desk no longer has this Project. Pick another Project or machine.')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send' }).disabled).toBe(true);
  });

  it('doesn’t send a new Session’s prompt to another machine', async () => {
    const onlyThere = onMachine(DESK, project(4, 'billing', 'git@github.com:acme/billing.git'));
    const main = start({ projects: [here, onlyThere], sessions: [session(deskId, 'Add export', { projectId: onlyThere.id })] });
    openFromSidebar('Add export');
    fireEvent.click(inbox().getByRole('button', { name: 'New Session' }));
    await typeIn(composer(), 'Do it');
    act(() => {
      main.publish('machinesInView', []);
      main.publish('projects', [here]);
      main.publish('sessions', []);
    });
    expect(screen.getByRole('button', { name: 'Project' }).textContent).toContain('billing');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send' }).disabled).toBe(true);
    expect(composer().textContent).toContain('Do it');
  });
});

describe('a machine whose Loom is too far apart', () => {
  const tooOld = linkedMachine(desk, { state: 'incompatible', update: 'other' });

  it('says in the Inbox which one to update, and opens Settings', async () => {
    const main = start({ sessions: [fixLogin], projects: [here], machinesInView: [], machines: linkedTo(tooOld) });
    fireEvent.click(inbox().getByRole('button', { name: 'Update Loom on desk to use it from here.' }));
    expect(await screen.findByRole('region', { name: 'Linked machines' })).toBeTruthy();
    act(() => main.publish('machines', linkedTo(linkedMachine(desk, { state: 'incompatible', update: 'this' }))));
    expect(inbox().getByRole('button', { name: 'Update Loom on this machine to use desk.' })).toBeTruthy();
    act(() => main.publish('machines', linkedTo(linkedMachine(desk))));
    expect(inbox().queryByRole('button', { name: /^Update Loom/ })).toBeNull();
  });

  it('says it where its Sessions are searched', () => {
    start({ sessions: [fixLogin], projects: [here], machinesInView: [], machines: linkedTo(tooOld) });
    expect(openPalette('Add export').getByText('Update Loom on desk to use it from here.')).toBeTruthy();
  });
});

describe('a linked Session that was already there', () => {
  it('raises no “started” toast when its machine connects', () => {
    const nested = session(deskId + 1, 'Old nested', { projectId: there.id, parentId: deskId, treeId: deskId });
    const main = start({ sessions: [fixLogin] });
    act(() => main.publish('sessions', [fixLogin, addExport, nested]));
    expect(screen.queryByText(/started/)).toBeNull();
    act(() => main.publish('sessions', [fixLogin, addExport, nested, { ...nested, id: deskId + 2, title: 'New nested' }]));
    expect(screen.getByText('“Add export” started “New nested”.')).toBeTruthy();
  });
});

describe('the Panels of a linked Session', () => {
  it('stay where this Loom puts them, whatever the layout of their own', () => {
    const main = start({ settings: { ...DEFAULT_SETTINGS, layout: { ...DEFAULT_LAYOUT, area: { skills: 'dock' } } } });
    act(() => main.publish('panels', { side: { panels: ['changes', 'skills'], shown: 'skills', open: true }, dock: { panels: [], shown: null, open: false } }, { sessionId: deskId }));
    openFromSidebar('Add export');
    expect(within(screen.getByRole('region', { name: 'Dock' })).getByRole('tab', { name: 'Skills' })).toBeTruthy();
  });
});

describe('agents turned off on this machine', () => {
  it('can still be picked for a Project of another', () => {
    const onlyThere = onMachine(DESK, project(4, 'billing', 'git@github.com:acme/billing.git'));
    start({ projects: [onlyThere], sessions: [], settings: { ...DEFAULT_SETTINGS, agentsOff: ['OpenCode'] } });
    fireEvent.click(inbox().getByRole('button', { name: 'New Session' }));
    expect(composer().getAttribute('aria-placeholder') ?? composer().parentElement!.textContent).toContain('Tell OpenCode what to do');
  });
});

describe('this machine’s own settings', () => {
  it('list only its own Environments', async () => {
    start({ environments: [environment('native', { label: 'Here' }), environment(nameOnMachine(DESK, 'native'), { label: 'There' })] });
    fireEvent.click(inbox().getByRole('button', { name: 'Settings' }));
    await settingsPage('Environments');
    expect(screen.getByRole('cell', { name: 'Here' })).toBeTruthy();
    expect(screen.queryByRole('cell', { name: 'There' })).toBeNull();
  });

  it('offer only its own Projects to a Schedule', () => {
    start({ projects: [there] });
    fireEvent.click(inbox().getByRole('button', { name: 'Schedules' }));
    expect(screen.getByText('Add a Project before making a Schedule.')).toBeTruthy();
  });
});
