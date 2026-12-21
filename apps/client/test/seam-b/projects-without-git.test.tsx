import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { Project, Session, TranscriptItem } from '../../src/shared/api';
import { FakeMain } from './fake-main';
import { typeIn } from './prompt';
import { openFromSidebar } from './sidebar';

afterEach(cleanup);

const withGit: Project = {
  id: 1,
  name: 'notes',
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/notes' },
  forge: { state: 'no-remote', checking: false },
};
const plain: Project = { ...withGit, checkout: { ...withGit.checkout, noGit: true } };
const session: Session = {
  id: 7,
  projectId: 1,
  title: 'Sort the ideas',
  workingCopy: { kind: 'checkout', path: '/home/dev/notes' },
  agent: 'OpenCode',
  status: 'waiting',
  waitingReason: 'finished',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};

function renderApp(main: FakeMain) {
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  return main;
}

describe('adding a folder without git', () => {
  const adding = (initGit: () => Project = () => withGit) => {
    const main = renderApp(
      new FakeMain(
        {},
        {
          'dialogs.chooseFolder': () => '/home/dev/notes',
          'projects.link': () => {
            main.publish('projects', [plain]);
            return plain;
          },
          'projects.initGit': initGit,
        },
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Projects' })).getByRole('button', { name: 'Add a Project…' }));
    return main;
  };
  const offer = () => screen.findByRole('alertdialog', { name: 'Initialize git in notes?' });

  it('offers to initialize git, and does on yes', async () => {
    const main = adding();

    fireEvent.click(within(await offer()).getByRole('button', { name: 'Initialize git' }));

    expect(await screen.findByText('Added notes.')).toBeTruthy();
    expect(main.calls('projects.initGit')).toEqual([{ id: 1 }]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('keeps the Project without git on no', async () => {
    const main = adding();

    fireEvent.click(within(await offer()).getByRole('button', { name: 'Continue without git' }));

    expect(await screen.findByText('Added notes.')).toBeTruthy();
    expect(main.calls('projects.initGit')).toEqual([]);
  });

  it('keeps the Project when git could not be initialized, and says why', async () => {
    adding(() => {
      throw new Error("Couldn't initialize git in /home/dev/notes");
    });

    fireEvent.click(within(await offer()).getByRole('button', { name: 'Initialize git' }));

    expect((await screen.findByRole('alert')).textContent).toMatch("Couldn't initialize git");
    expect(screen.getByText('Added notes.')).toBeTruthy();
  });
});

describe("a Project's settings without git", () => {
  it('leave out what needs git, and can initialize it', async () => {
    const main = renderApp(new FakeMain({ projects: [plain] }, { 'projects.initGit': () => withGit }));
    fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
    const page = within(screen.getByRole('dialog', { name: 'Projects' }));

    expect(page.queryByText('Branch prefix')).toBeNull();
    expect(page.queryByText('Default branch')).toBeNull();
    expect(page.queryByText('Default working copy')).toBeNull();
    expect(page.queryByText('Worktree script')).toBeNull();
    expect(page.queryByText('Forge')).toBeNull();
    fireEvent.click(page.getByRole('button', { name: 'Initialize git' }));

    await waitFor(() => expect(main.calls('projects.initGit')).toEqual([{ id: 1 }]));
  });
});

describe('a Session without git', () => {
  const open = (project: Project) => {
    renderApp(new FakeMain({ projects: [project], sessions: [session] }));
    openFromSidebar(session.title);
    return within(screen.getByRole('group', { name: 'Session at a glance' }));
  };

  it('shows no branch, Changes, issue or Merge request at a glance', () => {
    const glance = open(plain);

    for (const name of [/branch/i, /changes/i, /issue/i, /merge request/i]) expect(glance.queryByRole('button', { name })).toBeNull();
  });

  it('shows its branch and Changes once the Project has git', () => {
    const glance = open(withGit);

    expect(glance.getByRole('button', { name: /branch/i })).toBeTruthy();
    expect(glance.getByRole('button', { name: /changes/i })).toBeTruthy();
  });

  it('leaves the branch out of Session details', () => {
    open(plain);
    fireEvent.click(within(screen.getByRole('region', { name: 'Session header' })).getByRole('button', { name: 'Sort the ideas' }));

    const where = within(screen.getByRole('dialog', { name: 'Session details' })).getByRole('region', { name: 'Where' });
    expect(within(where).getAllByRole('term').map((t) => t.textContent)).toEqual(['Project', 'Environment', 'Working copy', 'Path']);
    expect(within(where).getByText('folder')).toBeTruthy();
  });

  it('leaves Review mode when its repository goes away', async () => {
    const main = renderApp(new FakeMain({ projects: [withGit], sessions: [session] }));
    openFromSidebar(session.title);
    fireEvent.click(await screen.findByRole('button', { name: 'Review Changes' }));
    expect(screen.getByRole('region', { name: 'Review mode' })).toBeTruthy();

    act(() => main.publish('projects', [plain]));

    expect(screen.queryByRole('region', { name: 'Review mode' })).toBeNull();
  });

  it('names the places of earlier feedback without leading to Changes', async () => {
    const url = 'https://github.com/acme/notes/pull/12';
    const feedback: TranscriptItem = {
      kind: 'feedback',
      id: 0,
      number: 12,
      url,
      state: 'sent',
      items: [{ kind: 'review', author: 'alice', verdict: 'changes-requested', excerpt: 'Needs work', url, comments: [{ path: 'src/a.ts', line: 10, excerpt: 'Off by one', url }] }],
    };
    const main = renderApp(new FakeMain({ projects: [plain], sessions: [session] }));
    act(() => main.publish('transcript', [feedback], { sessionId: session.id }));
    openFromSidebar(session.title);

    expect(await screen.findByText(/src\/a\.ts/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /src\/a\.ts/ })).toBeNull();
  });

  it('offers no Changes action', () => {
    open(plain);
    fireEvent.click(screen.getByRole('button', { name: 'Search Sessions and actions' }));

    expect(screen.queryByRole('option', { name: /Changes/ })).toBeNull();
  });
});

describe('the New Session form', () => {
  const form = (main: FakeMain) => {
    renderApp(main);
    fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start a Session' }));
    return within(screen.getByRole('region', { name: 'Session setup' }));
  };

  it('asks for no working copy nor issue in a Project without git', () => {
    const setup = form(new FakeMain({ projects: [plain] }));

    expect(setup.queryByRole('radiogroup', { name: 'Working copy' })).toBeNull();
    expect(setup.queryByText('Issue')).toBeNull();
  });

  it('starts a draft kept without git on a new worktree, once the Project has git', async () => {
    const main = new FakeMain({ projects: [plain], sessions: [session] });
    form(main);
    typeIn(screen.getByRole('textbox', { name: 'Prompt' }), 'Sort my ideas');
    openFromSidebar('Sort the ideas');
    act(() => main.publish('projects', [withGit]));
    fireEvent.click(screen.getByRole('button', { name: 'New Session draft' }));

    const setup = within(screen.getByRole('region', { name: 'Session setup' }));
    expect((await setup.findByRole('radio', { checked: true })).textContent).toBe('New worktree');
  });

  it('offers only the checkout before the first commit', async () => {
    const setup = form(new FakeMain({ projects: [withGit] }, { 'projects.branches': () => ({ bases: [], existing: [], worktrees: [], checkoutBranch: 'main' }) }));

    await waitFor(() => expect(setup.getAllByRole('radio').map((r) => r.textContent)).toEqual(['Stay on main']));
    expect(setup.getByRole('radio', { checked: true })).toBeTruthy();
  });
});
