import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { Project, Session } from '../../src/shared/api';
import { openFromSidebar } from './sidebar';
import { startNewSession } from './new-session';
import { FakeMain } from './fake-main';

afterEach(cleanup);

const project = (id: number, name: string, path: string): Project => ({
  id,
  name,
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path },
  forge: { state: 'no-remote', checking: false },
});
const projects = [project(1, 'billing-api', '/home/dev/billing-api'), project(2, 'web-shop', '/home/dev/shop'), project(3, 'docs', '/srv/handbook')];

function openPicker(list: Project[] = projects, sessions: Session[] = [], main = new FakeMain({ projects: list, sessions })) {
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'New' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'New Session' }));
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

/** A FakeMain whose folder dialog picks `added`'s checkout, which then links as `added`. */
function adding(added: Project, restorable?: Project) {
  const main: FakeMain = new FakeMain(
    { projects },
    {
      'dialogs.chooseFolder': () => added.checkout.path,
      'projects.restorable': () => (restorable ? { ...restorable, sessions: 0 } : null),
      'projects.link': () => {
        main.publish('projects', [...projects, added]);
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

describe('the Project picker for a new Session', () => {
  it('opens as a centred modal with its filter focused', () => {
    const dialog = openPicker()!;
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.classList).toContain('picker-modal');
    expect(dialog.parentElement!.classList).toContain('scrim');
    expect(document.activeElement).toBe(filter());
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.queryByRole('main', { name: 'New Session' })).toBeNull();
  });

  it("shows each Project's avatar, name and path, the first one highlighted", () => {
    openPicker();
    const first = rows()[0]!;
    expect(first.querySelector('.proj-avatar')?.textContent).toBe('BI');
    expect(within(first).getByText('billing-api')).toBeTruthy();
    expect(within(first).getByText('/home/dev/billing-api').classList).toContain('tech');
    expect(names()).toEqual(['billing-api', 'web-shop', 'docs']);
    expect(highlighted()).toBe('billing-api');
    expect(first.getAttribute('aria-selected')).toBe('true');
  });

  it("highlights the Project of the most recent Session, rather than the first Project", () => {
    openPicker(projects, [session(1, 1, 10), session(2, 3, 30), session(3, 2, 20)]);
    expect(highlighted()).toBe('docs');
    fireEvent.keyDown(filter(), { key: 'Enter' });
    expect(within(screen.getByRole('main', { name: 'New Session' })).getByRole('button', { name: 'Project' }).textContent).toBe('docs');
  });

  it('highlights the open Session\'s Project above all', () => {
    render(
      <ApiProvider api={new FakeMain({ projects, sessions: [session(1, 2, 10), session(2, 3, 30)] })}>
        <App />
      </ApiProvider>,
    );
    openFromSidebar('Session 1');
    fireEvent.click(screen.getByRole('button', { name: 'New' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New Session' }));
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
    expect(within(pane).getByRole('button', { name: 'Project' }).textContent).toBe('web-shop');
  });

  it('picks with the mouse too', () => {
    openPicker();
    fireEvent.mouseMove(rows()[2]!);
    expect(highlighted()).toBe('docs');
    fireEvent.click(rows()[2]!);
    expect(within(screen.getByRole('main', { name: 'New Session' })).getByRole('button', { name: 'Project' }).textContent).toBe('docs');
  });

  it('starts over with the newly picked Project when already on New Session', () => {
    openPicker();
    fireEvent.keyDown(filter(), { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: 'New' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New Session' }));
    fireEvent.change(filter(), { target: { value: 'docs' } });
    fireEvent.keyDown(filter(), { key: 'Enter' });
    expect(within(screen.getByRole('main', { name: 'New Session' })).getByRole('button', { name: 'Project' }).textContent).toBe('docs');
  });

  it('closes on Escape, leaving the view as it was and focus on the New button', () => {
    openPicker();
    fireEvent.keyDown(filter(), { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Pick a Project' })).toBeNull();
    expect(screen.queryByRole('main', { name: 'New Session' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'New' }));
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

  it('puts focus back on the New button when the Projects page it opened for adding a Project closes', async () => {
    const main = new FakeMain({ projects });
    openPicker(projects, [], main);
    fireEvent.click(addOption());
    await waitFor(() => expect(main.invoked.map((i) => i.command)).toContain('dialogs.chooseFolder'));

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });

    expect(screen.queryByRole('button', { name: 'Projects', current: 'page' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'New' }));
  });

  it('starts the New Session with the Project it added', async () => {
    const added = project(4, 'loom', '/home/dev/loom');
    const main = adding(added);
    openPicker(projects, [], main);
    fireEvent.click(addOption());

    await waitFor(() => expect(projectSelect(screen.getByRole('main', { name: 'New Session' })).textContent).toBe('loom'));
    expect(screen.queryByRole('button', { name: 'Projects', current: 'page' })).toBeNull();
  });

  it('goes straight to New Session, which asks for a Project, when there are none', () => {
    expect(openPicker([])).toBeNull();
    expect(within(screen.getByRole('main', { name: 'New Session' })).getByText('Add a Project before starting a Session.')).toBeTruthy();
  });
});

describe("the New Session screen's Project select", () => {
  it('ends with adding a Project, which opens the folder dialog on the Projects page', async () => {
    const main = new FakeMain({ projects });
    const pane = openNewSession(main);
    fireEvent.click(projectSelect(pane));
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['billing-api', 'web-shop', 'docs', 'Add a Project…']);

    fireEvent.click(addOption());

    expect(screen.queryByRole('listbox', { name: 'Project' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Projects' }).getAttribute('aria-current')).toBe('page');
    await waitFor(() => expect(main.invoked.map((i) => i.command)).toContain('dialogs.chooseFolder'));
  });

  it('selects the Project it added, back on New Session', async () => {
    const pane = openNewSession(adding(project(4, 'loom', '/home/dev/loom')));
    fireEvent.click(projectSelect(pane));
    fireEvent.click(addOption());

    await waitFor(() => expect(projectSelect(pane).textContent).toBe('loom'));
    expect(screen.queryByRole('button', { name: 'Projects', current: 'page' })).toBeNull();
  });

  it('selects the Project it restored', async () => {
    const restored = project(4, 'loom', '/home/dev/loom');
    const pane = openNewSession(adding(restored, restored));
    fireEvent.click(projectSelect(pane));
    fireEvent.click(addOption());

    fireEvent.click(await screen.findByRole('button', { name: 'Restore' }));

    await waitFor(() => expect(projectSelect(pane).textContent).toBe('loom'));
  });

  it('keeps the Project selected when the folder dialog is cancelled', async () => {
    const main = new FakeMain({ projects });
    const pane = openNewSession(main);
    fireEvent.click(projectSelect(pane));
    fireEvent.click(addOption());
    await waitFor(() => expect(main.invoked.map((i) => i.command)).toContain('dialogs.chooseFolder'));

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });

    expect(projectSelect(pane).textContent).toBe('billing-api');
  });

  it("doesn't select a Project added after leaving the Projects page it opened", async () => {
    let choose: (path: string) => void = () => {};
    const added = project(4, 'loom', '/home/dev/loom');
    const main: FakeMain = new FakeMain(
      { projects },
      {
        'dialogs.chooseFolder': () => new Promise<string>((resolve) => (choose = resolve)),
        'projects.link': () => {
          main.publish('projects', [...projects, added]);
          return added;
        },
      },
    );
    const pane = openNewSession(main);
    fireEvent.click(projectSelect(pane));
    fireEvent.click(addOption());
    await waitFor(() => expect(main.invoked.map((i) => i.command)).toContain('dialogs.chooseFolder'));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });

    choose(added.checkout.path);

    await waitFor(() => expect(main.invoked.map((i) => i.command)).toContain('projects.link'));
    expect(projectSelect(pane).textContent).toBe('billing-api');
  });

  it('selects the first Project added from the empty New Session', async () => {
    const added = project(1, 'loom', '/home/dev/loom');
    const main: FakeMain = new FakeMain(
      {},
      {
        'dialogs.chooseFolder': () => added.checkout.path,
        'projects.link': () => {
          main.publish('projects', [added]);
          return added;
        },
      },
    );
    const pane = openNewSession(main);
    fireEvent.click(within(pane).getByRole('button', { name: 'Add a Project…' }));

    await waitFor(() => expect(projectSelect(pane).textContent).toBe('loom'));
    expect(screen.queryByRole('button', { name: 'Projects', current: 'page' })).toBeNull();
  });
});
