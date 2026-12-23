import { describe, expect, it } from 'vitest';
import { eventually, git, startMain, tempDir, tempMachine, waitFor, type AcpTurn, type ForgeCliScript, type Machine } from './harness';
import type { EnvironmentStatus, Issue, Session } from '../../src/shared/api';

const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready') === true;
const signedIn = [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }];

const loginBug: Issue = {
  number: 31,
  title: 'Fix the login bug',
  body: 'Signing in with SSO returns a 500.\nSteps: …',
  url: 'https://github.com/theholocoder/loom/issues/31',
};
const darkMode: Issue = { number: 7, title: 'Dark mode', body: 'Assigned to someone else.', url: 'https://github.com/theholocoder/loom/issues/7' };
const issues: ForgeCliScript['issues'] = [loginBug, darkMode];

async function withProject(machine: Machine, checkout: string, userDataDir?: string) {
  const main = await startMain({ machine, userDataDir });
  await waitFor(main.api, 'environments', ready);
  const project = await main.api.invoke('projects.link', { path: checkout });
  return { main, project };
}

function machineOn(cli: 'gh' | 'glab', origin: string, turns: AcpTurn[] = [{ chunks: ['On it.'] }]) {
  const machine = tempMachine();
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns } });
  machine.installForgeCli(cli, { signedInHosts: [cli === 'gh' ? 'github.com' : 'gitlab.example.org'], issues });
  return { machine, checkout: machine.gitRepo('loom', { origin }) };
}

const session = (id: number, check: (s: Session) => boolean) => (sessions: Session[]) => {
  const found = sessions.find((s) => s.id === id);
  return !!found && check(found);
};

describe('the issue picker', () => {
  it("lists any open issue on a GitHub Project's repository, and searches them", async () => {
    const { machine, checkout } = machineOn('gh', 'https://github.com/theholocoder/loom.git');
    const { main, project } = await withProject(machine, checkout);

    expect(await main.api.invoke('projects.issues', { id: project.id })).toEqual([loginBug, darkMode]);
    expect(await main.api.invoke('projects.issues', { id: project.id, search: 'SSO' })).toEqual([loginBug]);

    const lists = machine.forgeCliInvocations('gh').filter((args) => args[0] === 'issue');
    expect(lists[0]).toEqual(expect.arrayContaining(['issue', 'list', '--repo', 'github.com/theholocoder/loom', '--state', 'open', '--limit', '100']));
    expect(lists[0]).not.toContain('--assignee');
    expect(lists[1]).toEqual(expect.arrayContaining(['--search', 'SSO']));
  });

  it.each([
    ['gh', 'https://github.com/theholocoder/loom.git'],
    ['glab', 'https://gitlab.example.org/acme/loom.git'],
  ] as const)('lists the first issues %s gives when together they are too much to read', async (cli, origin) => {
    const { machine, checkout } = machineOn(cli, origin);
    const long = Array.from({ length: 100 }, (_, i) => ({ ...loginBug, number: i + 1, body: 'x'.repeat(100_000) }));
    machine.installForgeCli(cli, { signedInHosts: ['github.com', 'gitlab.example.org'], issues: long });
    const { main, project } = await withProject(machine, checkout);

    const listed = await main.api.invoke('projects.issues', { id: project.id });

    expect(listed.map((issue) => issue.number)).toEqual(long.slice(0, 50).map((issue) => issue.number));
  });

  it("lists a GitLab Project's open issues through glab", async () => {
    const { machine, checkout } = machineOn('glab', 'git@gitlab.example.org:acme/loom.git');
    const { main, project } = await withProject(machine, checkout);

    expect(await main.api.invoke('projects.issues', { id: project.id, search: 'login' })).toEqual([loginBug]);
    const list = machine.forgeCliInvocations('glab').find((args) => args[0] === 'issue')!;
    expect(list).toEqual(expect.arrayContaining(['issue', 'list', '--per-page', '100', '--search', 'login']));
    expect(list).not.toContain('--repo');
    expect(machine.forgeCliCwds('glab')[machine.forgeCliInvocations('glab').findIndex((args) => args[0] === 'issue')]).toBe(checkout);
  });

  it('finds the issue a pasted number or URL names, whatever its state, ahead of what the search finds', async () => {
    const machine = tempMachine();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [] } });
    const closed = { ...darkMode, state: 'closed' as const };
    const mentions = { number: 12, title: 'Mentions #7 in passing', body: '', url: 'https://github.com/theholocoder/loom/issues/12' };
    machine.installForgeCli('gh', { signedInHosts: ['github.com'], issues: [loginBug, closed, mentions] });
    const { main, project } = await withProject(machine, machine.gitRepo('loom', { origin: 'https://github.com/theholocoder/loom.git' }));
    const darkModeFound = { number: 7, title: 'Dark mode', body: 'Assigned to someone else.', url: darkMode.url };

    expect(await main.api.invoke('projects.issues', { id: project.id, search: '#7' })).toEqual([darkModeFound, mentions]);
    expect(await main.api.invoke('projects.issues', { id: project.id, search: ' 31 ' })).toEqual([loginBug]);
    expect(await main.api.invoke('projects.issues', { id: project.id, search: `${loginBug.url}#issuecomment-1` })).toEqual([loginBug]);
    expect(await main.api.invoke('projects.issues', { id: project.id, search: '99' })).toEqual([]);
  });

  it("refuses a pasted URL that isn't one of the repository's issues", async () => {
    const { machine, checkout } = machineOn('gh', 'https://github.com/theholocoder/loom.git');
    const { main, project } = await withProject(machine, checkout);

    await expect(main.api.invoke('projects.issues', { id: project.id, search: 'https://github.com/someone/else/issues/31' })).rejects.toThrow(
      "https://github.com/someone/else/issues/31 isn't an issue of this Project's repository.",
    );
    await expect(main.api.invoke('projects.issues', { id: project.id, search: 'https://github.com/someone/else/issues/9999' })).rejects.toThrow(
      "https://github.com/someone/else/issues/9999 isn't an issue of this Project's repository.",
    );
    expect(machine.forgeCliInvocations('gh').filter((args) => args[0] === 'api' && args[1]?.endsWith('/issues/9999'))).toEqual([]);
    await expect(main.api.invoke('projects.issues', { id: project.id, search: 'https://github.com/theholocoder/loom/pull/31' })).rejects.toThrow(
      "https://github.com/theholocoder/loom/pull/31 isn't an issue's page.",
    );
  });

  it('finds a GitLab issue by its URL, read through glab in the checkout', async () => {
    const machine = tempMachine();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [] } });
    const onGitLab = { ...loginBug, url: 'https://gitlab.example.org/acme/loom/-/issues/31' };
    machine.installForgeCli('glab', { signedInHosts: ['gitlab.example.org'], issues: [onGitLab] });
    const checkout = machine.gitRepo('loom', { origin: 'git@gitlab.example.org:acme/loom.git' });
    const { main, project } = await withProject(machine, checkout);

    expect(await main.api.invoke('projects.issues', { id: project.id, search: onGitLab.url })).toEqual([onGitLab]);
    expect(await main.api.invoke('projects.issues', { id: project.id, search: 'https://gitlab.example.org/acme/loom/-/work_items/31' })).toEqual([onGitLab]);
    expect(machine.forgeCliInvocations('glab').filter((args) => args[0] === 'issue')).toEqual([]);
  });

  it("is refused when the Project's Forge is off", async () => {
    const machine = tempMachine();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [] } });
    const { main, project } = await withProject(machine, machine.gitRepo('loom'));

    await expect(main.api.invoke('projects.issues', { id: project.id })).rejects.toThrow("Issues need the Project's Forge, which is off.");
  });
});

describe('a Session started from an issue', () => {
  it('is linked to the issue, its first prompt giving the title, body and URL', async () => {
    const { machine, checkout } = machineOn('gh', 'https://github.com/theholocoder/loom.git');
    const { main, project } = await withProject(machine, checkout);

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', issue: loginBug, prompt: 'Keep it small.' });

    expect(created).toMatchObject({ title: '#31 Fix the login bug', issue: { number: 31, url: loginBug.url } });
    expect(created.issue).toEqual({ number: 31, url: loginBug.url });
    const prompt = await eventually(() => machine.acpMessages().find((m) => m.message.method === 'session/prompt'));
    expect(prompt.message.params?.prompt).toEqual([
      {
        type: 'text',
        text: `#31 Fix the login bug\n${loginBug.url}\n\nSigning in with SSO returns a 500.\nSteps: …\n\nKeep it small.`,
      },
    ]);
    await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'waiting'));
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === created.id)?.issue).toEqual({ number: 31, url: loginBug.url });
  });

  it("needs no prompt of the user's own", async () => {
    const { machine, checkout } = machineOn('gh', 'https://github.com/theholocoder/loom.git');
    const { main, project } = await withProject(machine, checkout);

    await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', issue: darkMode, prompt: '' });

    const prompt = await eventually(() => machine.acpMessages().find((m) => m.message.method === 'session/prompt'));
    expect(prompt.message.params?.prompt).toEqual([{ type: 'text', text: `#7 Dark mode\n${darkMode.url}\n\nAssigned to someone else.` }]);
  });

  it('rejects an issue whose link is not a web page', async () => {
    const { machine, checkout } = machineOn('gh', 'https://github.com/theholocoder/loom.git');
    const { main, project } = await withProject(machine, checkout);

    await expect(
      main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', issue: { ...loginBug, url: 'file:///etc/passwd' }, prompt: '' }),
    ).rejects.toThrow('An issue needs a number and an http(s) link.');
  });

  it('gets a worktree on <prefix>/<issue#>-<slug>, and an issue can have several Sessions', async () => {
    const machine = tempMachine();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [] } });
    const origin = machine.gitOrigin('billing-api', 'main');
    const checkout = machine.gitClone(origin, 'billing-api');
    const { main, project } = await withProject(machine, checkout);

    const first = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', issue: loginBug, prompt: '' });
    const second = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', issue: loginBug, prompt: 'Another try' });

    expect(first).toMatchObject({ branch: 'loom/31-fix-login-bug', issue: { number: 31 } });
    expect(git(first.workingCopy.path, 'symbolic-ref', '--short', 'HEAD')).toBe('loom/31-fix-login-bug');
    expect(second).toMatchObject({ branch: 'loom/31-fix-login-bug-2', issue: { number: 31 } });
    const third = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', issue: loginBug, branch: 'loom/sso', prompt: '' });
    expect(third.branch).toBe('loom/sso');
  });
});

describe('linking an issue to a Session', () => {
  it('links it, in place of any it had, kept when main starts again', async () => {
    const { machine, checkout } = machineOn('gh', 'https://github.com/theholocoder/loom.git');
    const userDataDir = tempDir('loom-issues-');
    const { main, project } = await withProject(machine, checkout, userDataDir);
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Fix SSO' });
    expect(created.issue).toBeUndefined();

    await main.api.invoke('sessions.linkIssue', { id: created.id, issue: { number: darkMode.number, url: darkMode.url } });
    await waitFor(main.api, 'sessions', session(created.id, (s) => s.issue?.number === 7));
    await main.api.invoke('sessions.linkIssue', { id: created.id, issue: { number: loginBug.number, url: loginBug.url } });
    await waitFor(main.api, 'sessions', session(created.id, (s) => s.issue?.number === 31));
    await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'waiting'));
    await main.close();

    const again = await startMain({ machine, userDataDir });
    expect((await again.api.invoke('sessions.list')).find((s) => s.id === created.id)?.issue).toEqual({ number: 31, url: loginBug.url });
  });

  it('rejects an issue with no number, or whose link is not a web page', async () => {
    const { machine, checkout } = machineOn('gh', 'https://github.com/theholocoder/loom.git');
    const { main, project } = await withProject(machine, checkout);
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Fix SSO' });

    await expect(main.api.invoke('sessions.linkIssue', { id: created.id, issue: { number: 31, url: 'file:///etc/passwd' } })).rejects.toThrow('An issue needs a number and an http(s) link.');
    await expect(main.api.invoke('sessions.linkIssue', { id: created.id, issue: { number: 0, url: loginBug.url } })).rejects.toThrow('An issue needs a number and an http(s) link.');
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === created.id)?.issue).toBeUndefined();
  });
});

describe("the agent's Link issue tool", () => {
  const toolCall = (title: string, rawInput: Record<string, unknown>): AcpTurn['chunks'] => [
    { update: { sessionUpdate: 'tool_call', toolCallId: 'call_issue', title, kind: 'other', status: 'pending', rawInput } },
    { update: { sessionUpdate: 'tool_call_update', toolCallId: 'call_issue', status: 'completed' } },
    'Done.',
  ];

  it('links the issue the agent names when it calls the tool, in place of any the Session had', async () => {
    const { machine, checkout } = machineOn('gh', 'https://github.com/theholocoder/loom.git', [{ chunks: toolCall('loom_link_issue', { number: 7 }) }, { chunks: toolCall('mcp__loom__link_issue', { url: loginBug.url }) }]);
    const { main, project } = await withProject(machine, checkout);
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Fix SSO' });

    await waitFor(main.api, 'sessions', session(created.id, (s) => s.issue?.number === 7));
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === created.id)!.issue).toEqual({ number: 7, url: darkMode.url });

    await main.api.invoke('sessions.send', { id: created.id, prompt: 'It was the other one' });
    await waitFor(main.api, 'sessions', session(created.id, (s) => s.issue?.number === 31));
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === created.id)!.issue).toEqual({ number: 31, url: loginBug.url });
  });

  it('links the issue a script the agent ran named with the tool, not one whose call failed', async () => {
    const toolCalls = [
      { tool: 'loom.link_issue', status: 'completed', input: { number: 7 } },
      { tool: 'loom.link_issue', status: 'error', input: { number: 31 } },
    ];
    const chunks: AcpTurn['chunks'] = [
      { update: { sessionUpdate: 'tool_call', toolCallId: 'call_script', name: 'execute', title: 'execute', kind: 'other', status: 'pending', rawInput: {} } },
      { update: { sessionUpdate: 'tool_call_update', toolCallId: 'call_script', status: 'failed', rawOutput: { metadata: { toolCalls }, error: 'The second call failed' } } },
      'Done.',
    ];
    const { machine, checkout } = machineOn('gh', 'https://github.com/theholocoder/loom.git', [{ chunks }]);
    const { main, project } = await withProject(machine, checkout);
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Fix SSO' });

    await waitFor(main.api, 'sessions', session(created.id, (s) => s.issue?.number === 7 && s.status === 'waiting'));
    await main.elapse(0);
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === created.id)!.issue).toEqual({ number: 7, url: darkMode.url });
  });

  it("shows why Loom couldn't link what the agent's tool named, and keeps the issue it had", async () => {
    const elsewhere = 'https://github.com/someone/else/issues/31';
    const { machine, checkout } = machineOn('gh', 'https://github.com/theholocoder/loom.git', [{ chunks: toolCall('loom_link_issue', { url: elsewhere }) }]);
    const { main, project } = await withProject(machine, checkout);
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', issue: darkMode, prompt: '' });

    const items = await waitFor(main.api, 'transcript', (list) => list.some((i) => i.kind === 'issue-refused'), { sessionId: created.id });
    expect(items.find((i) => i.kind === 'issue-refused')).toEqual({ kind: 'issue-refused', id: expect.any(Number), issue: elsewhere, reason: `${elsewhere} isn't an issue of this Project's repository.` });
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === created.id)!.issue).toEqual({ number: 7, url: darkMode.url });
  });
});

describe("the Issue Panel's read of the linked issue", () => {
  const scripted = {
    ...loginBug,
    labels: ['bug', 'sso'],
    author: 'aduval',
    createdAt: '2026-11-09T10:00:00Z',
    comments: [
      { id: 501, author: 'mlefort', body: 'Only with **Okta**, not Google.', createdAt: '2026-11-09T11:00:00Z' },
      { id: 502, author: 'aduval', body: 'Logs attached.', createdAt: '2026-11-10T09:30:00Z' },
    ],
  };

  it('reads its state, labels, title, author, age, body and comments, oldest first, from GitHub', async () => {
    const machine = tempMachine();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [{ chunks: ['On it.'] }] } });
    machine.installForgeCli('gh', { signedInHosts: ['github.com'], issues: [scripted, { ...darkMode, state: 'closed' }] });
    const { main, project } = await withProject(machine, machine.gitRepo('loom', { origin: 'https://github.com/theholocoder/loom.git' }));
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', issue: loginBug, prompt: '' });

    expect(await main.api.invoke('sessions.issue', { id: created.id })).toEqual({
      number: 31,
      url: loginBug.url,
      title: 'Fix the login bug',
      state: 'open',
      labels: ['bug', 'sso'],
      author: 'aduval',
      at: Date.parse('2026-11-09T10:00:00Z'),
      body: loginBug.body,
      commentCount: 2,
    });
    expect(await main.api.invoke('sessions.issueTimeline', { id: created.id })).toEqual({
      entries: [
        { type: 'comment', author: 'mlefort', body: 'Only with **Okta**, not Google.', at: Date.parse('2026-11-09T11:00:00Z'), url: `${loginBug.url}#issuecomment-501`, replies: [] },
        { type: 'comment', author: 'aduval', body: 'Logs attached.', at: Date.parse('2026-11-10T09:30:00Z'), url: `${loginBug.url}#issuecomment-502`, replies: [] },
      ],
    });
    const reads = machine.forgeCliInvocations('gh').filter((args) => args[0] === 'api');
    expect(reads).toContainEqual(expect.arrayContaining(['repos/theholocoder/loom/issues/31', '--hostname', 'github.com']));
    expect(reads).toContainEqual(expect.arrayContaining(['graphql', '--hostname', 'github.com', 'owner=theholocoder', 'name=loom', 'number=31']));

    await main.api.invoke('sessions.linkIssue', { id: created.id, issue: { number: 7, url: darkMode.url } });
    expect(await main.api.invoke('sessions.issue', { id: created.id })).toMatchObject({ number: 7, state: 'closed', labels: [], commentCount: 0 });
  });

  it("reads it from GitLab through glab, in the working copy, leaving the noise of GitLab's own notes out", async () => {
    const { machine, checkout } = machineOn('glab', 'git@gitlab.example.org:acme/loom.git');
    const system = { id: 503, author: 'aduval', body: 'changed the description', createdAt: '2026-11-09T10:05:00Z', system: true };
    machine.installForgeCli('glab', { signedInHosts: ['gitlab.example.org'], issues: [{ ...scripted, comments: [system, ...scripted.comments] }] });
    const { main, project } = await withProject(machine, checkout);
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', issue: loginBug, prompt: '' });

    expect(await main.api.invoke('sessions.issue', { id: created.id })).toEqual({
      number: 31,
      url: loginBug.url,
      title: 'Fix the login bug',
      state: 'open',
      labels: ['bug', 'sso'],
      author: 'aduval',
      at: Date.parse('2026-11-09T10:00:00Z'),
      body: loginBug.body,
      commentCount: 2,
    });
    expect(await main.api.invoke('sessions.issueTimeline', { id: created.id })).toEqual({
      entries: [
        { type: 'comment', author: 'mlefort', body: 'Only with **Okta**, not Google.', at: Date.parse('2026-11-09T11:00:00Z'), url: `${loginBug.url}#note_501`, replies: [] },
        { type: 'comment', author: 'aduval', body: 'Logs attached.', at: Date.parse('2026-11-10T09:30:00Z'), url: `${loginBug.url}#note_502`, replies: [] },
      ],
    });
    const invocations = machine.forgeCliInvocations('glab');
    for (const read of [['api', 'projects/acme%2Floom/issues/31'], ['api', 'projects/acme%2Floom/issues/31/discussions', '--include', '--method', 'GET', '-f', 'per_page=100', '-f', 'page=1']]) {
      const at = invocations.findLastIndex((args) => JSON.stringify(args) === JSON.stringify(read));
      expect(at, read.join(' ')).toBeGreaterThanOrEqual(0);
      expect(machine.forgeCliCwds('glab')[at]).toBe(checkout);
    }
  });

  it('reads its latest 500 comments, page by page, and how many it has', async () => {
    const { machine, checkout } = machineOn('gh', 'https://github.com/theholocoder/loom.git');
    const many = Array.from({ length: 501 }, (_, n) => ({ id: 600 + n, author: 'mlefort', body: `Comment ${n + 1}` }));
    machine.installForgeCli('gh', { signedInHosts: ['github.com'], issues: [{ ...loginBug, comments: many }] });
    const { main, project } = await withProject(machine, checkout);
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', issue: loginBug, prompt: '' });

    const read = await main.api.invoke('sessions.issue', { id: created.id });
    const timeline = await main.api.invoke('sessions.issueTimeline', { id: created.id });
    expect(timeline.entries).toHaveLength(500);
    expect(timeline.entries.at(-1)).toMatchObject({ body: 'Comment 501' });
    expect(timeline.entries[0]).toMatchObject({ body: 'Comment 2' });
    expect(timeline.missing).toBe('older');
    expect(read.commentCount).toBe(501);
  });

  it("doesn't read its timeline to look it up by its number", async () => {
    const { machine, checkout } = machineOn('gh', 'https://github.com/theholocoder/loom.git');
    const { main, project } = await withProject(machine, checkout);

    expect((await main.api.invoke('projects.issues', { id: project.id, search: '#31' }))[0]).toMatchObject({ number: 31 });

    expect(machine.forgeCliInvocations('gh').filter((args) => args[1] === 'graphql')).toEqual([]);
  });

  it('rejects a Session with no issue, and says why the Forge could not answer', async () => {
    const { machine, checkout } = machineOn('gh', 'https://github.com/theholocoder/loom.git');
    const { main, project } = await withProject(machine, checkout);
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Fix SSO' });
    await expect(main.api.invoke('sessions.issue', { id: created.id })).rejects.toThrow('This Session has no issue.');

    await main.api.invoke('sessions.linkIssue', { id: created.id, issue: { number: 99, url: 'https://github.com/theholocoder/loom/issues/99' } });
    await expect(main.api.invoke('sessions.issue', { id: created.id })).rejects.toThrow("gh api repos/theholocoder/loom/issues/99 failed: it wasn't found, or you don't have access to it\n\nDetails:\ngh: Not Found (HTTP 404)");
  });

  it("rejects one of GitHub's pull requests linked as an issue", async () => {
    const machine = tempMachine();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [{ chunks: ['On it.'] }] } });
    const pull = { number: 40, title: 'Fix SSO', body: '', url: 'https://github.com/theholocoder/loom/pull/40', pullRequest: true };
    machine.installForgeCli('gh', { signedInHosts: ['github.com'], issues: [pull] });
    const { main, project } = await withProject(machine, machine.gitRepo('loom', { origin: 'https://github.com/theholocoder/loom.git' }));
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Fix SSO' });
    await main.api.invoke('sessions.linkIssue', { id: created.id, issue: { number: 40, url: pull.url } });

    await expect(main.api.invoke('sessions.issue', { id: created.id })).rejects.toThrow('#40 is a pull request on GitHub, not an issue.');
  });
});

describe('unlinking the issue from a Session', () => {
  it('unlinks it, kept when main starts again', async () => {
    const { machine, checkout } = machineOn('gh', 'https://github.com/theholocoder/loom.git');
    const userDataDir = tempDir('loom-issues-');
    const { main, project } = await withProject(machine, checkout, userDataDir);
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', issue: loginBug, prompt: '' });
    await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'waiting'));

    await main.api.invoke('sessions.unlinkIssue', { id: created.id });
    await waitFor(main.api, 'sessions', session(created.id, (s) => s.issue === undefined));
    await main.close();

    const again = await startMain({ machine, userDataDir });
    expect((await again.api.invoke('sessions.list')).find((s) => s.id === created.id)?.issue).toBeUndefined();
  });
});
