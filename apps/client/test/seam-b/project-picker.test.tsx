import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { Project, Session } from '../../src/shared/api';
import { openFromSidebar } from './sidebar';
import { fromTheNewMenu, moreWaysToStart, newSessionButton, pickedProject, pickProject, startNewSession } from './new-session';
import { FakeMain } from './fake-main';

afterEach(cleanup);

const project = (id: number, name: string, path: string): Project => ({
  id,
  name,
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path },
  forge: { state: 'available', kind: 'github', checking: false },
});
const projects = [project(1, 'billing-api', '/home/dev/billing-api'), project(2, 'web-shop', '/home/dev/shop'), project(3, 'docs', '/srv/handbook')];

function openPicker(list: Project[] = projects, sessions: Session[] = [], main = new FakeMain({ projects: list, sessions })) {
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  fromTheNewMenu('New Session from an issue…');
  return screen.queryByRole('dialog', { name: 'Pick a Project' });
}

const session = (id: number, projectId: number, updatedAt: number): Session => ({
  id,
  projectId,
  title: `Session ${id}`,
  workingCopy: { kind: 'checkout', path: '/home/dev' },
  agent: 'OpenCode',
  status: 'waiting',
  waitingReason: 'finished',
  unread: false,
  createdAt: 1,
  updatedAt,
});

function adding(added: Project, { before = projects, restorable = false, chooseFolder = () => added.checkout.path }: { before?: Project[]; restorable?: boolean; chooseFolder?: () => Promise<string> | string } = {}) {
  const main: FakeMain = new FakeMain(
    { projects: before },
    {
      'dialogs.chooseFolder': chooseFolder,
      'projects.restorable': () => (restorable ? { ...added, sessions: 0 } : null),
      'projects.link': () => {
        main.publish('projects', [...before, added]);
        return added;
      },
    },
  );
  return main;
}

function openNewSession(main: FakeMain) {
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  return startNewSession();
}

const projectSelect = (pane: HTMLElement) => within(pane).getByRole('button', { name: 'Project' });

const filter = () => screen.getByRole('combobox', { name: 'Filter Projects' });
const rows = () => screen.getAllByRole('option').filter((row) => row.querySelector('.picker-name'));
const addOption = () => screen.getByRole('option', { name: 'Add a Project…' });
const names = () => rows().map((row) => row.querySelector('.picker-name')?.textContent);
const highlighted = () => {
  const id = filter().getAttribute('aria-activedescendant');
  return id ? document.getElementById(id)?.querySelector('.picker-name')?.textContent : undefined;
};

describe('the Project picker for a new Session from an issue', () => {
  it('opens as a modal with its filter focused', () => {
    const dialog = openPicker()!;
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(filter());
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.queryByRole('main', { name: 'New Session' })).toBeNull();
  });

  it("highlights the Project of the most recent Session, rather than the first Project", () => {
    openPicker(projects, [session(1, 1, 10), session(2, 3, 30), session(3, 2, 20)]);
    expect(highlighted()).toBe('docs');
    fireEvent.keyDown(filter(), { key: 'Enter' });
    expect(pickedProject(screen.getByRole('main', { name: 'New Session' }))).toBe('docs');
  });

  it('highlights the open Session\'s Project above all', () => {
    render(
      <ApiProvider api={new FakeMain({ projects, sessions: [session(1, 2, 10), session(2, 3, 30)] })}>
        <App />
      </ApiProvider>,
    );
    openFromSidebar('Session 1');
    fromTheNewMenu('New Session from an issue…');
    expect(highlighted()).toBe('web-shop');
  });

  it('filters by name and by path, case-insensitively, highlighting the first match', () => {
    openPicker();
    fireEvent.keyDown(filter(), { key: 'ArrowDown' });
    fireEvent.keyDown(filter(), { key: 'ArrowDown' });
    expect(highlighted()).toBe('docs');
    fireEvent.change(filter(), { target: { value: 'DEV' } });
    expect(names()).toEqual(['billing-api', 'web-shop']);
    expect(highlighted()).toBe('billing-api');
    fireEvent.change(filter(), { target: { value: 'SHOP' } });
    expect(names()).toEqual(['web-shop']);
    expect(highlighted()).toBe('web-shop');

    fireEvent.change(filter(), { target: { value: 'handbook' } });
    expect(names()).toEqual(['docs']);

    fireEvent.change(filter(), { target: { value: 'nothing' } });
    expect(screen.getAllByRole('option')).toEqual([addOption()]);
    expect(screen.getByText('No matching Project.')).toBeTruthy();
  });

  it('moves the highlight with the arrow keys, stopping at the ends, and Enter starts the Session with that Project', () => {
    openPicker();
    fireEvent.keyDown(filter(), { key: 'ArrowUp' });
    expect(highlighted()).toBe('billing-api');
    fireEvent.keyDown(filter(), { key: 'ArrowDown' });
    fireEvent.keyDown(filter(), { key: 'ArrowDown' });
    expect(highlighted()).toBe('docs');
    fireEvent.keyDown(filter(), { key: 'ArrowDown' });
    fireEvent.keyDown(filter(), { key: 'ArrowDown' });
    expect(filter().getAttribute('aria-activedescendant')).toBe(addOption().id);
    fireEvent.keyDown(filter(), { key: 'ArrowUp' });
    fireEvent.keyDown(filter(), { key: 'ArrowUp' });
    expect(highlighted()).toBe('web-shop');

    fireEvent.keyDown(filter(), { key: 'Enter' });

    expect(screen.queryByRole('dialog', { name: 'Pick a Project' })).toBeNull();
    const pane = screen.getByRole('main', { name: 'New Session' });
    expect(pickedProject(pane)).toBe('web-shop');
  });

  it('picks with the mouse too', () => {
    openPicker();
    fireEvent.mouseMove(rows()[2]!);
    expect(highlighted()).toBe('docs');
    fireEvent.click(rows()[2]!);
    expect(pickedProject(screen.getByRole('main', { name: 'New Session' }))).toBe('docs');
  });

  it('starts over with the newly picked Project when already on New Session', () => {
    openPicker();
    fireEvent.keyDown(filter(), { key: 'Enter' });
    fromTheNewMenu('New Session from an issue…');
    fireEvent.change(filter(), { target: { value: 'docs' } });
    fireEvent.keyDown(filter(), { key: 'Enter' });
    expect(pickedProject(screen.getByRole('main', { name: 'New Session' }))).toBe('docs');
  });

  it('closes on Escape, leaving the view as it was and focus on the arrow that opened it', () => {
    openPicker();
    fireEvent.keyDown(filter(), { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Pick a Project' })).toBeNull();
    expect(screen.queryByRole('main', { name: 'New Session' })).toBeNull();
    expect(document.activeElement).toBe(moreWaysToStart());
  });

  it('closes on a click on the backdrop', () => {
    const dialog = openPicker()!;
    fireEvent.mouseDown(dialog.parentElement!);
    expect(screen.queryByRole('dialog', { name: 'Pick a Project' })).toBeNull();
  });

  it('ends the list with adding a Project, reached by the arrow keys, which opens the folder dialog on the Projects page', async () => {
    const main = new FakeMain({ projects });
    openPicker(projects, [], main);
    expect(screen.getAllByRole('option').at(-1)).toBe(addOption());
    for (let i = 0; i < 4; i++) fireEvent.keyDown(filter(), { key: 'ArrowDown' });
    expect(filter().getAttribute('aria-activedescendant')).toBe(addOption().id);
    expect(addOption().getAttribute('aria-selected')).toBe('true');

    fireEvent.keyDown(filter(), { key: 'Enter' });

    expect(screen.queryByRole('dialog', { name: 'Pick a Project' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Projects' }).getAttribute('aria-current')).toBe('page');
    await waitFor(() => expect(main.invoked.map((i) => i.command)).toContain('dialogs.chooseFolder'));
  });

  it('offers adding a Project when no Project matches, Enter then adding one', async () => {
    const main = new FakeMain({ projects });
    openPicker(projects, [], main);
    fireEvent.change(filter(), { target: { value: 'nothing' } });
    expect(addOption().getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(filter(), { key: 'Enter' });
    await waitFor(() => expect(main.invoked.map((i) => i.command)).toContain('dialogs.chooseFolder'));
  });

  it('adds a Project with the mouse too', async () => {
    const main = new FakeMain({ projects });
    openPicker(projects, [], main);
    fireEvent.click(addOption());
    expect(screen.queryByRole('dialog', { name: 'Pick a Project' })).toBeNull();
    await waitFor(() => expect(main.invoked.map((i) => i.command)).toContain('dialogs.chooseFolder'));
  });

  it('puts focus back on the arrow when the Projects page it opened for adding a Project closes', async () => {
    const main = new FakeMain({ projects });
    openPicker(projects, [], main);
    fireEvent.click(addOption());
    await waitFor(() => expect(main.invoked.map((i) => i.command)).toContain('dialogs.chooseFolder'));

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });

    expect(screen.queryByRole('button', { name: 'Projects', current: 'page' })).toBeNull();
    expect(document.activeElement).toBe(moreWaysToStart());
  });

  it('starts the New Session with the Project it added', async () => {
    const added = project(4, 'loom', '/home/dev/loom');
    const main = adding(added);
    openPicker(projects, [], main);
    fireEvent.click(addOption());

    await waitFor(() => expect(pickedProject(screen.getByRole('main', { name: 'New Session' }))).toBe('loom'));
    expect(screen.queryByRole('button', { name: 'Projects', current: 'page' })).toBeNull();
  });
});

describe('the + button', () => {
  const start = (sessions: Session[], list = projects) => {
    render(
      <ApiProvider api={new FakeMain({ projects: list, sessions })}>
        <App />
      </ApiProvider>,
    );
  };

  it('opens the form at once on the Project of the Session shown, with the prompt focused', () => {
    start([session(1, 2, 10), session(2, 3, 30)]);
    openFromSidebar('Session 1');
    const pane = startNewSession();
    expect(screen.queryByRole('dialog', { name: 'Pick a Project' })).toBeNull();
    expect(pickedProject(pane)).toBe('web-shop');
    expect(document.activeElement).toBe(within(pane).getByRole('textbox', { name: 'Prompt' }));
  });

  it('opens it on the last Project used when no Session is shown, passing over a removed one', () => {
    start([session(1, 1, 10), session(2, 3, 30), session(3, 2, 20), session(4, 9, 40)]);
    expect(pickedProject(startNewSession())).toBe('docs');
  });

  it('opens it on the last Project used when the Session shown is in a removed one', () => {
    start([session(1, 9, 40), session(2, 3, 30), session(3, 2, 20)]);
    openFromSidebar('Session 1');
    expect(pickedProject(startNewSession())).toBe('docs');
  });

  it('opens it on the first Project before any Session, and asks for one when there is none', () => {
    start([]);
    expect(pickedProject(startNewSession())).toBe('billing-api');
    cleanup();
    start([], []);
    expect(within(startNewSession()).getByText('Add a Project before starting a Session.')).toBeTruthy();
  });

  it('keeps the form as it is when already on it, giving the prompt the focus back', () => {
    start([]);
    const pane = startNewSession();
    pickProject(pane, 'docs');
    fireEvent.click(within(pane).getByRole('radio', { name: 'Checkout' }));
    newSessionButton().focus();
    startNewSession();
    expect(pickedProject(pane)).toBe('docs');
    expect(within(pane).getByRole('radio', { name: 'Checkout' }).getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(within(pane).getByRole('textbox', { name: 'Prompt' }));
  });

  it('has an arrow with the rarer ways to start, from an issue only with a Project on a Forge', () => {
    start([]);
    fireEvent.click(moreWaysToStart());
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['New Session from an issue…', 'Add a Project…']);
    cleanup();
    start([], [{ ...projects[0]!, forge: { state: 'no-remote', checking: false } }]);
    fireEvent.click(moreWaysToStart());
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Add a Project…']);
  });
});

describe("the New Session screen's Project select", () => {
  it('opens on the selected Project with its filter focused, each Project showing its avatar and path', () => {
    const pane = openNewSession(new FakeMain({ projects, sessions: [session(1, 2, 10)] }));
    fireEvent.click(projectSelect(pane));

    expect(document.activeElement).toBe(filter());
    expect(highlighted()).toBe('web-shop');
    expect(rows().every((row) => row.querySelector('.proj-avatar'))).toBe(true);
    expect(rows().map((row) => row.querySelector('.picker-path')?.textContent)).toEqual(projects.map((p) => p.checkout.path));
  });

  it('filters by name or path and selects the highlighted Project on Enter', () => {
    const pane = openNewSession(new FakeMain({ projects }));
    fireEvent.click(projectSelect(pane));
    fireEvent.change(filter(), { target: { value: 'DEV' } });
    expect(names()).toEqual(['billing-api', 'web-shop']);
    fireEvent.keyDown(filter(), { key: 'ArrowDown' });
    fireEvent.keyDown(filter(), { key: 'Enter' });

    expect(pickedProject(pane)).toBe('web-shop');
    expect(screen.queryByRole('dialog', { name: 'Project' })).toBeNull();
    expect(document.activeElement).toBe(within(pane).getByRole('textbox', { name: 'Prompt' }));
  });

  it('keeps the focus in the filter on Tab', () => {
    const pane = openNewSession(new FakeMain({ projects }));
    fireEvent.click(projectSelect(pane));
    expect(fireEvent.keyDown(filter(), { key: 'Tab' })).toBe(false);
    expect(document.activeElement).toBe(filter());
  });

  it('leaves the keys to an input method while it composes', () => {
    const pane = openNewSession(new FakeMain({ projects }));
    fireEvent.click(projectSelect(pane));
    fireEvent.change(filter(), { target: { value: 'docs' } });
    for (const key of ['Enter', 'Escape']) fireEvent.keyDown(filter(), { key, isComposing: true });
    expect(screen.getByRole('dialog', { name: 'Project' })).toBeTruthy();
    expect(pickedProject(pane)).toBe('billing-api');
  });

  it('stays on the side it opened on when the filter shortens the list', () => {
    const main = new FakeMain({ projects });
    const pane = openNewSession(main);
    const trigger = projectSelect(pane);
    const viewport = window.innerHeight;
    trigger.getBoundingClientRect = () => new DOMRect(100, viewport - 180, 100, 30);
    let height = 400;
    const scrollHeight = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => height);
    fireEvent.click(trigger);
    const side = () => screen.getByRole('dialog', { name: 'Project' }).dataset.side;
    expect(side()).toBe('up');

    height = 60;
    fireEvent(window, new Event('resize'));

    expect(side()).toBe('up');
    scrollHeight.mockRestore();
  });

  it('closes on Escape, keeping the Project and giving the select the focus back', () => {
    const pane = openNewSession(new FakeMain({ projects }));
    fireEvent.click(projectSelect(pane));
    fireEvent.change(filter(), { target: { value: 'docs' } });
    fireEvent.keyDown(filter(), { key: 'Escape' });

    expect(screen.queryByRole('dialog', { name: 'Project' })).toBeNull();
    expect(pickedProject(pane)).toBe('billing-api');
    expect(document.activeElement).toBe(projectSelect(pane));
  });

  it('ends with adding a Project, which opens the folder dialog on the Projects page', async () => {
    const main = new FakeMain({ projects });
    const pane = openNewSession(main);
    fireEvent.click(projectSelect(pane));
    expect(names()).toEqual(['billing-api', 'web-shop', 'docs']);
    expect(screen.getAllByRole('option').at(-1)).toBe(addOption());

    fireEvent.click(addOption());

    expect(screen.queryByRole('dialog', { name: 'Project' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Projects' }).getAttribute('aria-current')).toBe('page');
    await waitFor(() => expect(main.invoked.map((i) => i.command)).toContain('dialogs.chooseFolder'));
  });

  it('selects the Project it added, back on New Session', async () => {
    const pane = openNewSession(adding(project(4, 'loom', '/home/dev/loom')));
    fireEvent.click(projectSelect(pane));
    fireEvent.click(addOption());

    await waitFor(() => expect(pickedProject(pane)).toBe('loom'));
    expect(screen.queryByRole('button', { name: 'Projects', current: 'page' })).toBeNull();
    expect(screen.getByText('Added loom.')).toBeTruthy();
  });

  it('selects the Project it restored', async () => {
    const pane = openNewSession(adding(project(4, 'loom', '/home/dev/loom'), { restorable: true }));
    fireEvent.click(projectSelect(pane));
    fireEvent.click(addOption());

    fireEvent.click(await screen.findByRole('button', { name: 'Restore' }));

    await waitFor(() => expect(pickedProject(pane)).toBe('loom'));
    expect(screen.getByText('Restored loom.')).toBeTruthy();
  });

  it('keeps the Project selected when the folder dialog is cancelled', async () => {
    const main = new FakeMain({ projects });
    const pane = openNewSession(main);
    fireEvent.click(projectSelect(pane));
    fireEvent.click(addOption());
    await waitFor(() => expect(main.invoked.map((i) => i.command)).toContain('dialogs.chooseFolder'));

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });

    expect(pickedProject(pane)).toBe('billing-api');
  });

  it("doesn't select a Project added after leaving the Projects page it opened", async () => {
    let choose: (path: string) => void = () => {};
    const added = project(4, 'loom', '/home/dev/loom');
    const main = adding(added, { chooseFolder: () => new Promise<string>((resolve) => (choose = resolve)) });
    const pane = openNewSession(main);
    fireEvent.click(projectSelect(pane));
    fireEvent.click(addOption());
    await waitFor(() => expect(main.invoked.map((i) => i.command)).toContain('dialogs.chooseFolder'));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });

    choose(added.checkout.path);

    await waitFor(() => expect(main.invoked.map((i) => i.command)).toContain('projects.link'));
    expect(pickedProject(pane)).toBe('billing-api');
  });

  it('selects the first Project added from the empty New Session', async () => {
    const pane = openNewSession(adding(project(1, 'loom', '/home/dev/loom'), { before: [] }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Add a Project…' }));

    await waitFor(() => expect(pickedProject(pane)).toBe('loom'));
    expect(screen.queryByRole('button', { name: 'Projects', current: 'page' })).toBeNull();
  });
});
