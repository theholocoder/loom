import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { Issue, IssueDetails, Timeline, Project, Session } from '../../src/shared/api';
import { startNewSession } from './new-session';
import { openFromSidebar } from './sidebar';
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
  forge: { state: 'available', checking: false, kind: 'github', repository: 'acme/billing-api' },
};
const loginBug: Issue = { number: 31, title: 'Fix the login bug', body: 'SSO 500s.', url: 'https://github.com/acme/billing-api/issues/31' };
const darkMode: Issue = { number: 7, title: 'Dark mode', body: '', url: 'https://github.com/acme/billing-api/issues/7' };

const fromIssue: Session = {
  id: 9,
  projectId: 1,
  title: '#31 Fix the login bug',
  workingCopy: { kind: 'worktree', path: '/home/dev/loom/worktrees/billing-api/31-fix-login-bug' },
  agent: 'OpenCode',
  branch: 'loom/31-fix-login-bug',
  issue: { number: 31, url: loginBug.url },
  status: 'waiting',
  waitingReason: 'finished',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};

describe('starting a Session from an issue', () => {
  it('searches open issues, names the branch after the one picked, and starts with no prompt of its own', async () => {
    const main = renderApp(
      new FakeMain({ projects: [project] }, {
        'projects.issues': ({ search }) => [loginBug, darkMode].filter((i) => !search || i.title.toLowerCase().includes(search.toLowerCase())),
        'sessions.start': () => {
          main.publish('sessions', [fromIssue]);
          return fromIssue;
        },
      }),
    );
    const pane = startNewSession();

    fireEvent.click(within(pane).getByRole('button', { name: 'Link an issue…' }));
    await within(pane).findByRole('option', { name: '#7 Dark mode' });
    fireEvent.change(within(pane).getByRole('textbox', { name: 'Search issues' }), { target: { value: 'login' } });
    await waitFor(() => expect(within(pane).queryByRole('option', { name: '#7 Dark mode' })).toBeNull());
    fireEvent.click(within(pane).getByRole('option', { name: '#31 Fix the login bug' }));

    expect(within(pane).getByTitle(loginBug.url).textContent).toContain('#31 Fix the login bug');
    expect((within(pane).getByRole('textbox', { name: 'Branch' }) as HTMLInputElement).value).toBe('loom/31-fix-login-bug');
    fireEvent.click(within(pane).getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(screen.getByRole('main', { name: 'Session' })).toBeTruthy());
    expect(main.invoked.find((i) => i.command === 'sessions.start')?.params).toEqual({ projectId: 1, workingCopy: 'worktree', agent: 'OpenCode', issue: loginBug, approvalMode: 'supervised', prompt: '' });
    expect(main.invoked.find((i) => i.command === 'projects.issues')?.params).toEqual({ id: 1 });
  });

  it('goes from Ctrl+Shift+N to a started Session with the keyboard alone: Enter picks the first issue listed, then sends', async () => {
    const main = renderApp(
      new FakeMain({ projects: [project] }, {
        'projects.issues': ({ search }) => [loginBug, darkMode].filter((i) => !search || i.title.toLowerCase().includes(search.toLowerCase())),
        'sessions.start': () => {
          main.publish('sessions', [fromIssue]);
          return fromIssue;
        },
      }),
    );

    fireEvent.keyDown(document.body, { key: 'N', ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Filter Projects' }), { key: 'Enter' });
    const search = screen.getByRole('textbox', { name: 'Search issues' });
    expect(document.activeElement).toBe(search);
    await screen.findByRole('option', { name: '#7 Dark mode' });
    expect(screen.getAllByRole('option')[0]!.hasAttribute('data-enter')).toBe(true);
    fireEvent.change(search, { target: { value: 'login' } });
    fireEvent.keyDown(search, { key: 'Enter' });

    const pane = screen.getByRole('main', { name: 'New Session' });
    expect((await within(pane).findByTitle(loginBug.url)).textContent).toContain('#31 Fix the login bug');
    const prompt = within(pane).getByRole('textbox', { name: 'Prompt' });
    expect(document.activeElement).toBe(prompt);
    fireEvent.keyDown(prompt, { key: 'Enter' });

    await waitFor(() => expect(screen.getByRole('main', { name: 'Session' })).toBeTruthy());
    expect(main.invoked.find((i) => i.command === 'sessions.start')?.params).toMatchObject({ issue: loginBug, prompt: '' });
  });

  it('can be unlinked before starting, going back to the branch from the prompt', async () => {
    renderApp(new FakeMain({ projects: [project] }, { 'projects.issues': () => [loginBug] }));
    const pane = startNewSession();
    fireEvent.click(within(pane).getByRole('button', { name: 'Link an issue…' }));
    fireEvent.click(await within(pane).findByRole('option', { name: '#31 Fix the login bug' }));

    fireEvent.click(within(pane).getByRole('button', { name: 'Unlink issue' }));

    expect((within(pane).getByRole('textbox', { name: 'Branch' }) as HTMLInputElement).value).toBe('');
    expect((within(pane).getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it.each([
    [{ state: 'cli-missing', kind: 'gitlab', host: 'git.acme.dev' }, 'Install glab and sign in to git.acme.dev'],
    [{ state: 'cli-missing', kind: 'github', host: 'github.com' }, 'Install gh and sign in to github.com'],
    [{ state: 'cli-outdated', kind: 'gitlab', host: 'git.acme.dev', cliVersion: '1.33.0' }, 'glab 1.33.0 is too old. Install glab 1.37.0 or later to start from an issue.'],
    [{ state: 'signed-out', kind: 'gitlab', host: 'git.acme.dev' }, 'Run `glab auth login --hostname git.acme.dev`'],
    [{ state: 'signed-out', kind: 'github', host: 'github.com' }, 'Run `gh auth login --hostname github.com`'],
    [{ state: 'unsupported', host: 'git.acme.dev' }, 'needs an origin on GitHub or GitLab; git.acme.dev'],
    [{ state: 'unsupported', host: 'gitlab-ssh.axiocode.net', error: 'none of the git remotes point to a known GitLab host' }, 'glab said: none of the git remotes point to a known GitLab host'],
    [{ state: 'no-remote' }, 'needs an origin remote'],
    [{ state: 'error', error: 'boom' }, 'boom'],
  ] as const)('is off with a hint when the Forge is %o', (forge, hint) => {
    renderApp(new FakeMain({ projects: [{ ...project, forge: { ...forge, checking: false } }] }));
    const button = within(startNewSession()).getByRole('button', { name: 'Link an issue…' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toContain(hint);
    expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toContain(hint);
  });

  it('is on for a GitLab glab resolved from the checkout, whose web host differs from the SSH one', () => {
    const forge = { state: 'available', checking: false, kind: 'gitlab', host: 'gitlab.axiocode.net', repository: 'axio/team/app', remote: 'git@gitlab-ssh.axiocode.net:axio/team/app.git' } as const;
    renderApp(new FakeMain({ projects: [{ ...project, forge }] }));
    expect((within(startNewSession()).getByRole('button', { name: 'Link an issue…' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("isn't shown before the Forge is checked", () => {
    renderApp(new FakeMain({ projects: [{ ...project, forge: { state: 'unknown', checking: true } }] }));
    expect(within(startNewSession()).queryByRole('button', { name: 'Link an issue…' })).toBeNull();
  });
});

describe("a Session's linked issue", () => {
  const glance = () => screen.getByRole('group', { name: 'Session at a glance' });
  const openSession = (title: string) => openFromSidebar(title);
  const plain: Session = { ...fromIssue, title: 'Fix SSO', issue: undefined };

  it('is linked from the Link issue chip, searching the open issues', async () => {
    const main = renderApp(
      new FakeMain({ projects: [project], sessions: [plain] }, {
        'projects.issues': () => [loginBug, darkMode],
        'sessions.linkIssue': ({ issue }) => main.publish('sessions', [{ ...plain, issue }]),
      }),
    );
    openSession('Fix SSO');

    fireEvent.click(within(glance()).getByRole('button', { name: 'Link issue' }));
    const picker = screen.getByRole('dialog', { name: 'Pick an issue' });
    fireEvent.click(await within(picker).findByRole('option', { name: '#7 Dark mode' }));

    expect(screen.queryByRole('dialog', { name: 'Pick an issue' })).toBeNull();
    expect(main.invoked).toContainEqual({ command: 'sessions.linkIssue', params: { id: 9, issue: { number: 7, url: darkMode.url } } });
    await waitFor(() => expect(within(glance()).getByRole('button', { name: '#7' })).toBeTruthy());
  });

  it('links the issue a pasted URL names, with Enter', async () => {
    const main = renderApp(
      new FakeMain({ projects: [project], sessions: [plain] }, {
        'projects.issues': ({ search }) => (search === darkMode.url ? [darkMode] : [loginBug]),
        'sessions.linkIssue': ({ issue }) => main.publish('sessions', [{ ...plain, issue }]),
      }),
    );
    openSession('Fix SSO');
    fireEvent.click(within(glance()).getByRole('button', { name: 'Link issue' }));
    const search = within(screen.getByRole('dialog', { name: 'Pick an issue' })).getByRole('textbox', { name: 'Search issues' });
    expect(search.getAttribute('placeholder')).toBe('Search open issues, or paste a number or URL…');

    fireEvent.change(search, { target: { value: darkMode.url } });
    fireEvent.keyDown(search, { key: 'Enter' });

    await waitFor(() => expect(main.invoked).toContainEqual({ command: 'sessions.linkIssue', params: { id: 9, issue: { number: 7, url: darkMode.url } } }));
    expect(main.invoked.filter((c) => c.command === 'sessions.linkIssue')).toHaveLength(1);
  });

  it("shows why the agent's Link issue tool couldn't link one", () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [plain] }));
    const reason = "https://github.com/someone/else/issues/31 isn't an issue of this Project's repository.";
    main.publish('transcript', [{ kind: 'issue-refused', id: 0, issue: 'https://github.com/someone/else/issues/31', reason }], { sessionId: 9 });
    openSession('Fix SSO');
    expect(within(screen.getByRole('log', { name: 'Conversation' })).getByRole('note').textContent).toBe(`Couldn't link issue https://github.com/someone/else/issues/31: ${reason}`);
  });

  it('says why linking one failed', async () => {
    renderApp(
      new FakeMain({ projects: [project], sessions: [plain] }, {
        'projects.issues': () => [loginBug],
        'sessions.linkIssue': () => {
          throw new Error("This Session's Project was removed, so it can't be linked to an issue.");
        },
      }),
    );
    openSession('Fix SSO');
    fireEvent.click(within(glance()).getByRole('button', { name: 'Link issue' }));
    fireEvent.click(await within(screen.getByRole('dialog', { name: 'Pick an issue' })).findByRole('option', { name: '#31 Fix the login bug' }));

    expect((await screen.findByRole('alert')).textContent).toContain("can't be linked to an issue");
  });

  it('offers no Link issue with the Forge off, nor on an archived Session', () => {
    renderApp(new FakeMain({ projects: [{ ...project, forge: { state: 'no-remote', checking: false } }], sessions: [plain] }));
    openSession('Fix SSO');
    expect(within(glance()).queryByRole('button', { name: 'Link issue' })).toBeNull();
    cleanup();

    renderApp(new FakeMain({ projects: [project], sessions: [{ ...plain, status: 'archived', waitingReason: undefined }] }));
    openFromSidebar('Archived');
    openSession('Fix SSO');
    expect(within(glance()).queryByRole('button', { name: 'Link issue' })).toBeNull();
  });
});

describe('the Issue Panel', () => {
  const glance = () => screen.getByRole('group', { name: 'Session at a glance' });
  const openSession = (title: string) => openFromSidebar(title);
  const details: IssueDetails = {
    number: 31,
    url: loginBug.url,
    title: 'Fix the login bug',
    state: 'open',
    labels: ['bug', 'sso'],
    author: 'aduval',
    at: Date.now() - 3 * 60 * 60_000,
    body: 'Signing in with **SSO** returns a 500.',
    commentCount: 2,
  };
  const timeline: Timeline = {
    entries: [
      { type: 'comment', author: 'mlefort', body: 'Only with *Okta*, not Google.', at: Date.now() - 2 * 60 * 60_000, url: `${loginBug.url}#issuecomment-501`, replies: [{ author: 'bob', body: 'Same here.', url: `${loginBug.url}#issuecomment-503` }] },
      { type: 'event', kind: 'people', actor: 'aduval', text: 'assigned bob', at: Date.now() - 60 * 60_000 },
      { type: 'comment', author: 'aduval', body: 'Logs attached.', url: `${loginBug.url}#issuecomment-502`, replies: [] },
    ],
  };
  const panel = () => {
    if (!screen.queryByRole('tabpanel', { name: 'Issue' })) fireEvent.click(within(glance()).getByRole('button', { name: '#31' }));
    return screen.getByRole('tabpanel', { name: 'Issue' });
  };

  it("opens from the issue's chip in the Glance strip, showing its state, reference, labels, title, author, age, comments and body", async () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [fromIssue] }, { 'sessions.issue': () => details }));
    openSession(fromIssue.title);

    const shown = panel();
    await within(shown).findByRole('heading', { name: 'Fix the login bug' });
    expect(main.invoked).toContainEqual({ command: 'sessions.issue', params: { id: 9 } });
    expect(within(shown).getByText('Open')).toBeTruthy();
    expect(within(shown).getByText('acme/billing-api#31')).toBeTruthy();
    expect(within(shown).getByRole('list', { name: 'Labels' }).textContent).toBe('bugsso');
    expect(within(shown).getByText(/Opened by aduval/).textContent).toBe('Opened by aduval · 3 h ago');
    expect(within(shown).getByText('2 comments')).toBeTruthy();
    expect(within(shown).getByText('SSO').tagName).toBe('STRONG');
    expect(main.invoked.some((i) => i.command === 'links.open')).toBe(false);
  });

  it('shows its comments, their replies nested, and its events, oldest first, each comment opening on the Forge', async () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [fromIssue] }, { 'sessions.issue': () => details, 'sessions.issueTimeline': () => timeline }));
    openSession(fromIssue.title);

    const shown = panel();
    const comments = await within(shown).findByRole('region', { name: 'Activity' });
    await within(comments).findByRole('listitem', { name: 'Comment by mlefort' });
    const [first, event, second] = [...comments.querySelector('ul')!.children] as HTMLElement[];
    expect(within(within(first!).getByRole('list', { name: 'Replies to mlefort' })).getByRole('listitem', { name: 'Reply by bob' }).textContent).toContain('Same here.');
    expect(event!.textContent).toBe('aduval assigned bob1 h ago');
    expect(first!.getAttribute('aria-label')).toBe('Comment by mlefort');
    expect(within(first!).getByText('2 h ago')).toBeTruthy();
    expect(within(first!).getByText('Okta').tagName).toBe('EM');
    expect(second!.getAttribute('aria-label')).toBe('Comment by aduval');
    expect(within(second!).getByText('Logs attached.')).toBeTruthy();
    expect(within(shown).queryByText(/Only the latest/)).toBeNull();

    fireEvent.click(within(first!).getByRole('button', { name: 'Open the comment by mlefort' }));
    expect(main.invoked).toContainEqual({ command: 'links.open', params: { url: `${loginBug.url}#issuecomment-501` } });
  });

  it('shows the issue while its activity is still read', async () => {
    let answer: ((read: Timeline) => void) | undefined;
    renderApp(new FakeMain({ projects: [project], sessions: [fromIssue] }, { 'sessions.issue': () => details, 'sessions.issueTimeline': () => new Promise<Timeline>((resolve) => (answer = resolve)) }));
    openSession(fromIssue.title);

    const shown = panel();
    expect((await within(shown).findByText('SSO')).tagName).toBe('STRONG');
    expect(within(shown).getByText('Reading its activity from GitHub…')).toBeTruthy();

    act(() => answer!(timeline));
    expect(await within(shown).findByRole('listitem', { name: 'Comment by mlefort' })).toBeTruthy();
    expect(within(shown).queryByText('Reading its activity from GitHub…')).toBeNull();
  });

  it('keeps the activity it shows when reading it again fails, and says why', async () => {
    let fails = false;
    renderApp(new FakeMain({ projects: [project], sessions: [fromIssue] }, {
      'sessions.issue': () => details,
      'sessions.issueTimeline': () => {
        if (fails) throw new Error('error connecting to github.com');
        return timeline;
      },
    }));
    openSession(fromIssue.title);
    const shown = panel();
    await within(shown).findByRole('listitem', { name: 'Comment by mlefort' });

    fails = true;
    fireEvent.click(within(shown).getByRole('button', { name: 'Refresh the issue' }));
    const alert = await within(shown).findByRole('alert');
    expect(alert.textContent).toContain("Couldn't read its activity from GitHub: error connecting to github.com");
    expect(within(shown).getByRole('listitem', { name: 'Comment by mlefort' })).toBeTruthy();

    fails = false;
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(within(shown).queryByRole('alert')).toBeNull());
  });

  it.each([
    ['older', 'Only the latest activity shows here; open it on GitHub for the rest.'],
    ['unread', "Some of its activity couldn't be read; open it on GitHub to see it all."],
  ] as const)('says when some of its activity is missing: %s', async (missing, said) => {
    renderApp(new FakeMain({ projects: [project], sessions: [fromIssue] }, { 'sessions.issue': () => ({ ...details, commentCount: 130 }), 'sessions.issueTimeline': () => ({ ...timeline, missing }) }));
    openSession(fromIssue.title);

    const shown = panel();
    await within(shown).findByRole('region', { name: 'Activity' });
    expect(within(shown).getByText('130 comments')).toBeTruthy();
    expect(await within(shown).findByText(said)).toBeTruthy();
  });

  it('opens it on the Forge, and unlinks it, closing the Panel', async () => {
    const main = renderApp(
      new FakeMain({ projects: [project], sessions: [fromIssue] }, {
        'sessions.issue': () => details,
        'sessions.unlinkIssue': () => main.publish('sessions', [{ ...fromIssue, issue: undefined }]),
      }),
    );
    openSession(fromIssue.title);
    const shown = panel();

    fireEvent.click(within(shown).getByRole('button', { name: 'Open on GitHub' }));
    expect(main.invoked).toContainEqual({ command: 'links.open', params: { url: loginBug.url } });

    fireEvent.click(within(shown).getByRole('button', { name: 'Unlink' }));
    await waitFor(() => expect(screen.queryByRole('tabpanel', { name: 'Issue' })).toBeNull());
    expect(main.invoked).toContainEqual({ command: 'sessions.unlinkIssue', params: { id: 9 } });
    expect(within(glance()).getByRole('button', { name: 'Link issue' })).toBeTruthy();
  });

  it('says it is closed, and on GitLab, opens it there', async () => {
    const gitlab: Project = { ...project, forge: { state: 'available', checking: false, kind: 'gitlab', repository: 'acme/billing-api' } };
    renderApp(new FakeMain({ projects: [gitlab], sessions: [fromIssue] }, { 'sessions.issue': () => ({ ...details, state: 'closed', labels: [], commentCount: 0, body: '' }) }));
    openSession(fromIssue.title);

    const shown = panel();
    await within(shown).findByText('Closed');
    expect(within(shown).queryByRole('list', { name: 'Labels' })).toBeNull();
    expect(within(shown).getByText('0 comments')).toBeTruthy();
    expect(within(shown).getByText('No description.')).toBeTruthy();
    expect(await within(shown).findByText('No activity yet.')).toBeTruthy();
    expect(within(shown).getByRole('button', { name: 'Open on GitLab' })).toBeTruthy();
  });

  it("says why it couldn't be read, and reads it again on asking", async () => {
    let fail = true;
    renderApp(
      new FakeMain({ projects: [project], sessions: [fromIssue] }, {
        'sessions.issue': () => {
          if (fail) throw new Error('gh: Not Found (HTTP 404)');
          return details;
        },
      }),
    );
    openSession(fromIssue.title);

    const shown = panel();
    expect((await within(shown).findByRole('alert')).textContent).toContain("Couldn't read it from GitHub: gh: Not Found (HTTP 404)");
    fail = false;
    fireEvent.click(within(shown).getByRole('button', { name: 'Try again' }));
    await within(shown).findByRole('heading', { name: 'Fix the login bug' });
    expect(within(shown).queryByRole('alert')).toBeNull();
  });

  it('is offered by the + menu only while the Session has an issue', () => {
    renderApp(new FakeMain({ projects: [project], sessions: [fromIssue] }, { 'sessions.issue': () => details }));
    openSession(fromIssue.title);
    fireEvent.click(screen.getByRole('button', { name: 'Add a Panel to the Side area' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Issue' }));
    expect(screen.getByRole('tabpanel', { name: 'Issue' })).toBeTruthy();
    cleanup();

    renderApp(new FakeMain({ projects: [project], sessions: [{ ...fromIssue, issue: undefined }] }));
    openSession(fromIssue.title);
    fireEvent.click(screen.getByRole('button', { name: 'Add a Panel to the Side area' }));
    expect(screen.queryByRole('menuitem', { name: 'Issue' })).toBeNull();
  });
});
