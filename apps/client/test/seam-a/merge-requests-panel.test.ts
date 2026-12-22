import { describe, expect, it } from 'vitest';
import { eventually, git, waitFor } from './harness';
import type { ApprovalNeed, TranscriptItem } from '../../src/shared/api';
import { GITHUB, GITLAB, pr, mr, machineOn, withSession, session, type MergeRequests } from './merge-requests';

describe("the Merge request Panel's read of it", () => {
  it('reads its state, branches, description, reviewers, commits, changes, checks and everyone\'s reviews and comments from GitHub', async () => {
    const { machine, checkout } = machineOn('gh', GITHUB, {
      mergeRequests: [
        {
          number: 12,
          url: pr(12),
          branch: 'loom/fix-login',
          title: 'Fix the login bug',
          draft: true,
          author: 'octocat',
          description: '## What\n\n```mermaid\nflowchart LR\n  a --> b\n```',
          reviewers: ['dave', 'acme/billing', 'alice'],
          commits: 3,
          additions: 67,
          deletions: 1,
          changedFiles: 3,
          checks: [
            { id: 1, name: 'test', conclusion: 'FAILURE', url: 'https://ci/1' },
            { id: 2, name: 'lint', conclusion: 'SUCCESS' },
          ],
          reviews: [
            { id: 1, author: 'alice', state: 'CHANGES_REQUESTED', body: 'Needs **work**', url: `${pr(12)}#r1`, submittedAt: '2026-11-01T10:00:00Z', comments: [{ path: 'src/a.ts', line: 3, body: 'Off by one', url: `${pr(12)}#c1`, createdAt: '2026-11-01T10:00:00Z' }] },
            { id: 2, author: 'octocat', state: 'PENDING', body: 'Draft', url: `${pr(12)}#r2` },
            { id: 3, author: 'bob', state: 'COMMENTED', url: `${pr(12)}#r3` },
            { id: 4, author: 'octocat', state: 'COMMENTED', body: 'Done', url: `${pr(12)}#r4` },
          ],
          comments: [{ id: 5, author: 'carol', body: 'Ship it', url: `${pr(12)}#c5`, createdAt: '2026-11-01T11:00:00Z' }],
        },
      ],
    });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === 12));

    expect(await main.api.invoke('sessions.mergeRequest', { id })).toEqual({
      number: 12,
      url: pr(12),
      title: 'Fix the login bug',
      state: 'open',
      draft: true,
      sourceBranch: 'loom/fix-login',
      targetBranch: 'main',
      head: 'commit-1',
      author: 'octocat',
      description: '## What\n\n```mermaid\nflowchart LR\n  a --> b\n```',
      reviewers: ['alice', 'dave', 'acme/billing'],
      commits: 3,
      files: 3,
      added: 67,
      removed: 1,
      ci: {
        status: 'failed',
        checks: [
          { name: 'test', state: 'failed', url: 'https://ci/1' },
          { name: 'lint', state: 'passed' },
        ],
      },
      branch: 'unknown',
      approval: { needs: 'nothing' },
      reviews: [
        {
          author: 'alice',
          verdict: 'changes-requested',
          body: 'Needs **work**',
          at: Date.parse('2026-11-01T10:00:00Z'),
          url: `${pr(12)}#r1`,
          comments: [{ author: 'alice', body: 'Off by one', path: 'src/a.ts', line: 3, at: Date.parse('2026-11-01T10:00:00Z'), url: `${pr(12)}#c1` }],
        },
        { author: 'octocat', verdict: 'commented', body: 'Done', url: `${pr(12)}#r4`, comments: [] },
      ],
      comments: [{ author: 'carol', body: 'Ship it', at: Date.parse('2026-11-01T11:00:00Z'), url: `${pr(12)}#c5` }],
    });
    const query = machine.forgeCliInvocations('gh').findLast((args) => args[1] === 'graphql')!;
    expect(query).toEqual(expect.arrayContaining(['--hostname', 'github.com', 'owner=theholocoder', 'name=loom', 'number=12']));
  });

  it('reads it from GitLab through glab, in the working copy, approvals and reviewers asking for changes as its reviews, and approvers among its reviewers', async () => {
    const { machine, checkout } = machineOn('glab', GITLAB, {
      mergeRequests: [
        {
          number: 87,
          url: mr(87),
          branch: 'loom/fix-login',
          title: 'Fix the login bug',
          author: 'dave',
          description: 'Fixes the **login**.',
          reviewers: ['frank', 'erin'],
          requestedChanges: ['frank'],
          target: 'develop',
          commits: 2,
          diffs: [
            { new_path: 'lib/a.rb', diff: '@@ -1,2 +1,2 @@\n-old\n+new\n+more\n context' },
            { new_path: 'lib/b.rb', diff: '@@ -1 +0,0 @@\n-gone' },
          ],
          pipeline: { id: 77, status: 'success', jobs: [{ id: 1, name: 'rspec', status: 'success', url: 'https://ci/1' }] },
          approvedBy: ['erin', 'grace'],
          comments: [
            { id: 1, author: 'erin', body: 'On the code', path: 'lib/a.rb', line: 2, createdAt: '2026-11-01T10:00:00Z' },
            { id: 2, author: 'gitlab', body: 'added 1 commit', system: true },
          ],
        },
      ],
    });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === 87));

    expect(await main.api.invoke('sessions.mergeRequest', { id })).toEqual({
      number: 87,
      url: mr(87),
      title: 'Fix the login bug',
      state: 'open',
      draft: false,
      sourceBranch: 'loom/fix-login',
      targetBranch: 'develop',
      head: 'commit-1',
      author: 'dave',
      description: 'Fixes the **login**.',
      reviewers: ['frank', 'erin', 'grace'],
      commits: 2,
      files: 2,
      added: 2,
      removed: 2,
      ci: { status: 'passed', checks: [{ name: 'rspec', state: 'passed', url: 'https://ci/1' }] },
      branch: 'unknown',
      approval: { needs: 'changes' },
      reviews: [
        { author: 'erin', verdict: 'approved', body: '', url: mr(87), comments: [] },
        { author: 'grace', verdict: 'approved', body: '', url: mr(87), comments: [] },
        { author: 'frank', verdict: 'changes-requested', body: '', url: mr(87), comments: [] },
      ],
      comments: [{ author: 'erin', body: 'On the code', path: 'lib/a.rb', line: 2, at: Date.parse('2026-11-01T10:00:00Z'), url: `${mr(87)}#note_1` }],
    });
    const at = machine.forgeCliInvocations('glab').findLastIndex((args) => args[0] === 'api' && /\/diffs/.test(args[1]!));
    expect(machine.forgeCliCwds('glab')[at]).toBe(checkout);
  });

  it("reads a worktree Session's from GitLab in the Project's checkout, which outlives the worktree", async () => {
    const pipeline = { id: 77, status: 'success', jobs: [{ id: 1, name: 'rspec', status: 'success', url: 'https://ci/1' }] };
    const { machine, checkout } = machineOn('glab', GITLAB, { branch: 'main', mergeRequests: [{ number: 87, url: mr(87), branch: 'loom/fix-login', pipeline }] });
    const worktree = machine.folder('loom-fix-login');
    git(checkout, 'worktree', 'add', '--quiet', '-b', 'loom/fix-login', worktree);
    const { main, id } = await withSession(machine, checkout, worktree);
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === 87));
    const before = machine.forgeCliCwds('glab').length;

    expect(await main.api.invoke('sessions.mergeRequest', { id })).toMatchObject({ ci: { status: 'passed' } });
    await main.api.invoke('sessions.mergeRequestDiff', { id });

    const cwds = machine.forgeCliCwds('glab').slice(before);
    expect(cwds.length).toBeGreaterThan(0);
    expect(new Set(cwds)).toEqual(new Set([checkout]));
  });

  it("reads a fork's pipeline on GitLab from the fork, where its jobs are", async () => {
    const pipeline = { id: 77, projectId: 4321, status: 'success', jobs: [{ id: 1, name: 'rspec', status: 'success', url: 'https://ci/1' }] };
    const { machine, checkout } = machineOn('glab', GITLAB, { mergeRequests: [{ number: 87, url: mr(87), branch: 'loom/fix-login', pipeline }] });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === 87));

    expect(await main.api.invoke('sessions.mergeRequest', { id })).toMatchObject({ ci: { status: 'passed', checks: [{ name: 'rspec', state: 'passed', url: 'https://ci/1' }] } });
  });

  it("reads the rest of it from GitLab when its CI jobs can't be read, and says why they couldn't", async () => {
    const { machine, checkout } = machineOn('glab', GITLAB, { mergeRequests: [{ number: 87, url: mr(87), branch: 'loom/fix-login', title: 'Fix the login bug', pipeline: { id: 77, status: 'success', jobsUnreadable: true } }] });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === 87));

    const details = await main.api.invoke('sessions.mergeRequest', { id });
    expect(details).toMatchObject({ title: 'Fix the login bug', ci: { error: expect.stringContaining("it wasn't found, or you don't have access to it") } });
  });

  it('rejects a Session with no Merge request, and says why the Forge could not answer', async () => {
    const { machine, checkout, forge } = machineOn('gh', GITHUB, { mergeRequests: [] });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
    await expect(main.api.invoke('sessions.mergeRequest', { id })).rejects.toThrow('This Session has no Merge request.');

    forge([{ number: 12, url: pr(12), branch: 'loom/fix-login' }]);
    await main.api.invoke('sessions.linkMergeRequest', { id, mergeRequest: '12' });
    forge([]);
    await expect(main.api.invoke('sessions.mergeRequest', { id })).rejects.toThrow('GitHub has no pull request #12 in theholocoder/loom.');
  });
});

describe('Whether the Forge would merge it', () => {
  const read = async (cli: 'gh' | 'glab', fields: Partial<MergeRequests[number]>, script: { mergeChecksUnsupported?: boolean } = {}) => {
    const [origin, number, url] = cli === 'gh' ? ([GITHUB, 12, pr(12)] as const) : ([GITLAB, 87, mr(87)] as const);
    const { machine, checkout } = machineOn(cli, origin, { ...script, mergeRequests: [{ number, url, branch: 'loom/fix-login', ...fields }] });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === number));
    const { branch, approval } = await main.api.invoke('sessions.mergeRequest', { id });
    return { machine, main, id, branch, approval };
  };

  it.each([
    ['gh', { conflicts: false }, 'mergeable'],
    ['gh', { conflicts: true }, 'conflicts'],
    ['gh', { conflicts: false, behind: true }, 'behind'],
    ['gh', {}, 'unknown'],
    ['glab', { conflicts: false }, 'mergeable'],
    ['glab', { conflicts: true }, 'conflicts'],
    ['glab', { conflicts: false, behind: true }, 'behind'],
    ['glab', { conflicts: false, behind: 'hidden' }, 'behind'],
    ['glab', {}, 'unknown'],
    ['glab', { conflictCheck: 'FAILED' }, 'unknown'],
    ['glab', { conflicts: false, conflictCheck: 'CHECKING' }, 'unknown'],
  ] as const)('reads how the branch stands from %s: %j', async (cli, fields, branch) => {
    expect((await read(cli, fields)).branch).toBe(branch);
  });

  it.each([
    [{ conflicts: false }, 'mergeable'],
    [{ conflicts: true }, 'conflicts'],
    [{ conflicts: false, behind: true }, 'behind'],
    [{ conflicts: false, behind: 'hidden' }, 'unknown'],
  ] as const)("falls back to GitLab's merge status where it can't list its merge checks: %j", async (fields, branch) => {
    expect((await read('glab', fields, { mergeChecksUnsupported: true })).branch).toBe(branch);
  });

  it.each([
    ['gh', { conflicts: false, behind: 'hidden', reviewDecision: 'REVIEW_REQUIRED' }, { needs: 'approval' }],
    ['gh', { conflicts: false, behind: 'hidden', reviewDecision: 'CHANGES_REQUESTED' }, { needs: 'changes' }],
    ['gh', { conflicts: false, reviewDecision: 'CHANGES_REQUESTED' }, { needs: 'nothing' }],
    ['gh', { reviewDecision: 'CHANGES_REQUESTED' }, { needs: 'nothing' }],
    ['glab', { conflicts: false, reviewers: ['erin'], requestedChanges: ['erin'] }, { needs: 'changes' }],
    ['gh', { conflicts: false, reviewDecision: 'APPROVED' }, { needs: 'nothing' }],
    ['glab', { conflicts: false, approvalsLeft: 2 }, { needs: 'approval', missing: 2 }],
    ['glab', { conflicts: false, approvalsLeft: 0 }, { needs: 'nothing' }],
    ['glab', { conflicts: false }, { needs: 'nothing' }],
  ] satisfies ['gh' | 'glab', Partial<MergeRequests[number]>, ApprovalNeed][])('reads what it needs from reviewers from %s: %j', async (cli, fields, approval) => {
    expect((await read(cli, fields)).approval).toEqual(approval);
  });

  it('asks the agent to rebase it onto its target', async () => {
    const { machine, main, id } = await read('gh', { conflicts: true });
    await main.api.invoke('sessions.requestRebase', { id, problem: 'conflicts', target: 'main' });
    await eventually(() => machine.acpMessages().filter((m) => m.message.method === 'session/prompt').length === 2 || undefined);
    expect(machine.acpMessages().findLast((m) => m.message.method === 'session/prompt')!.message.params?.prompt).toEqual([
      { type: 'text', text: `The Merge request has conflicts with its target branch \`main\`: fetch it, rebase the branch onto it resolving them, then push with \`git push --force-with-lease\`. It is ${pr(12)}.` },
    ]);
  });
});

describe('Squash and merge, from the Merge request Panel', () => {
  const endedCards = (items: TranscriptItem[]) => items.filter((i) => i.kind === 'merge-request-ended');

  it('squashes and merges the pull request with gh into one commit titled as the user confirmed, only at the head they saw; Babysit then archives the Session', async () => {
    const { machine, checkout } = machineOn('gh', GITHUB, { mergeRequests: [{ number: 12, url: pr(12), branch: 'loom/fix-login', title: 'Fix the login bug', oid: 'abc123' }] });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === 12 && s.status === 'waiting'));
    expect((await main.api.invoke('sessions.mergeRequest', { id })).head).toBe('abc123');

    expect(await main.api.invoke('sessions.squashAndMerge', { id, title: '  Fix the login bug\n (#12) ', head: 'abc123' })).toEqual({ state: 'merged' });
    const merge = machine.forgeCliInvocations('gh').find((args) => args[0] === 'pr' && args[1] === 'merge');
    expect(merge).toEqual(['pr', 'merge', '12', '--repo', 'github.com/theholocoder/loom', '--squash', '--subject', 'Fix the login bug (#12)', '--match-head-commit', 'abc123']);

    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'archived' && s.mergeRequestState === 'merged'));
    const items = await waitFor(main.api, 'transcript', (list) => endedCards(list).length > 0, { sessionId: id });
    expect(endedCards(items)).toEqual([{ kind: 'merge-request-ended', id: expect.any(Number), number: 12, url: pr(12), state: 'merged', archived: true }]);
  });

  it("refuses when the branch moved since, when the Forge won't merge it, and without a title, leaving it open", async () => {
    const { machine, checkout, forge } = machineOn('gh', GITHUB, { mergeRequests: [{ number: 12, url: pr(12), branch: 'loom/fix-login', oid: 'new-push' }] });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === 12 && s.status === 'waiting'));

    await expect(main.api.invoke('sessions.squashAndMerge', { id, title: 'Fix it', head: 'abc123' })).rejects.toThrow('Head branch was modified. Review and try the merge again.');
    forge([{ number: 12, url: pr(12), branch: 'loom/fix-login', mergeRefusal: 'X Pull request theholocoder/loom#12 is not mergeable: the base branch policy prohibits the merge.' }]);
    await expect(main.api.invoke('sessions.squashAndMerge', { id, title: 'Fix it', head: 'commit-1' })).rejects.toThrow('is not mergeable: the base branch policy prohibits the merge.');
    await expect(main.api.invoke('sessions.squashAndMerge', { id, title: ' \n ', head: 'commit-1' })).rejects.toThrow('The squash commit needs a title.');

    const now = (await main.api.invoke('sessions.list')).find((s) => s.id === id)!;
    expect([now.status, now.mergeRequestState]).toEqual(['waiting', 'open']);
    expect(machine.forgeCliInvocations('gh').filter((args) => args[1] === 'merge')).toHaveLength(2);
  });

  it('says it is still open when the Forge merges it later, as a merge queue does', async () => {
    const { machine, checkout } = machineOn('gh', GITHUB, { mergeRequests: [{ number: 12, url: pr(12), branch: 'loom/fix-login', mergeLater: true }] });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === 12 && s.status === 'waiting'));

    expect(await main.api.invoke('sessions.squashAndMerge', { id, title: 'Fix it', head: 'commit-1' })).toEqual({ state: 'open' });
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)!.status).toBe('waiting');
  });

  it("merges on GitLab through glab, in the Project's checkout, which outlives the worktree; with Babysit off, it records the merge and leaves the Session as it is", async () => {
    const { machine, checkout } = machineOn('glab', GITLAB, { branch: 'main', mergeRequests: [{ number: 87, url: mr(87), branch: 'loom/fix-login', oid: 'def456' }] });
    const worktree = machine.folder('loom-fix-login');
    git(checkout, 'worktree', 'add', '--quiet', '-b', 'loom/fix-login', worktree);
    const { main, id } = await withSession(machine, checkout, worktree);
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === 87 && s.status === 'waiting'));
    expect((await main.api.invoke('sessions.mergeRequest', { id })).head).toBe('def456');
    await main.api.invoke('sessions.setBabysitting', { id, on: false });

    expect(await main.api.invoke('sessions.squashAndMerge', { id, title: 'Fix the login bug', head: 'def456' })).toEqual({ state: 'merged' });
    const at = machine.forgeCliInvocations('glab').findIndex((args) => args[0] === 'mr' && args[1] === 'merge');
    expect(machine.forgeCliInvocations('glab')[at]).toEqual(['mr', 'merge', '87', '--squash', '--squash-message', 'Fix the login bug', '--sha', 'def456', '--yes']);
    expect(machine.forgeCliCwds('glab')[at]).toBe(checkout);

    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequestState === 'merged'));
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)!.status).toBe('waiting');
  });

  it('refuses an archived Session', async () => {
    const { machine, checkout } = machineOn('gh', GITHUB, { mergeRequests: [{ number: 12, url: pr(12), branch: 'loom/fix-login' }] });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === 12 && s.status === 'waiting'));
    await main.api.invoke('sessions.archive', { id });

    await expect(main.api.invoke('sessions.squashAndMerge', { id, title: 'Fix it', head: 'commit-1' })).rejects.toThrow('This Session is archived.');
    expect(machine.forgeCliInvocations('gh').some((args) => args[1] === 'merge')).toBe(false);
  });
});
