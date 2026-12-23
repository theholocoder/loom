import { describe, expect, it } from 'vitest';
import { startMain, tempMachine, waitFor, type Machine } from './harness';
import type { EnvironmentStatus, ForgeAccount } from '../../src/shared/api';

const connected = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.state === 'connected';

async function started(machine: Machine) {
  const main = await startMain({ machine });
  await waitFor(main.api, 'environments', connected);
  return main;
}

const github: ForgeAccount = { kind: 'github', host: 'github.com', user: 'octocat', environmentId: 'native' };
const gitlab: ForgeAccount = { kind: 'gitlab', host: 'gitlab.example.org', user: 'octocat', environmentId: 'native' };

describe('My merge requests', () => {
  it("lists the open merge requests of the signed-in GitHub account, each once with every role it plays", async () => {
    const machine = tempMachine();
    machine.installForgeCli('gh', {
      signedInHosts: ['github.com'],
      mine: [
        { number: 12, url: 'https://github.com/acme/api/pull/12', repository: 'acme/api', title: 'Add retries', roles: ['authored', 'assigned'], draft: true, createdAt: '2026-11-01T10:00:00Z', updatedAt: '2026-11-03T10:00:00Z', checks: 'FAILURE', conflicts: true, branch: 'retries' },
        { number: 4, url: 'https://github.com/acme/web/pull/4', repository: 'acme/web', title: 'New header', roles: ['review-requested'], author: 'alice', checks: 'PENDING', approved: true, branch: 'header', fromFork: true },
      ],
    });
    const main = await started(machine);

    expect(await main.api.invoke('forge.myMergeRequests')).toEqual({
      accounts: [github],
      failures: [],
      mergeRequests: [
        {
          account: github,
          number: 12,
          url: 'https://github.com/acme/api/pull/12',
          repository: 'acme/api',
          title: 'Add retries',
          author: 'octocat',
          draft: true,
          createdAt: Date.parse('2026-11-01T10:00:00Z'),
          updatedAt: Date.parse('2026-11-03T10:00:00Z'),
          roles: ['authored', 'assigned'],
          sourceBranch: 'retries',
          fromFork: false,
          checks: 'failed',
          approved: false,
          changesRequested: false,
          conflicts: true,
        },
        {
          account: github,
          number: 4,
          url: 'https://github.com/acme/web/pull/4',
          repository: 'acme/web',
          title: 'New header',
          author: 'alice',
          draft: false,
          createdAt: Date.parse('2026-11-01T00:00:00Z'),
          updatedAt: Date.parse('2026-11-01T00:00:00Z'),
          roles: ['review-requested'],
          sourceBranch: 'header',
          fromFork: true,
          checks: 'pending',
          approved: true,
          changesRequested: false,
          conflicts: false,
        },
      ],
    });
    expect(machine.forgeCliInvocations('gh').some((args) => args[0] === 'api' && args[1] === 'graphql' && args.includes('--hostname') && args.includes('github.com'))).toBe(true);
  });

  it("lists a GitLab account's merge requests from its own host", async () => {
    const machine = tempMachine();
    machine.installForgeCli('glab', {
      signedInHosts: ['gitlab.example.org'],
      mine: [{ number: 7, url: 'https://gitlab.example.org/acme/api/-/merge_requests/7', repository: 'acme/api', title: 'Fix login', roles: ['review-requested'], author: 'bob', checks: 'SUCCESS', approved: true, branch: 'login', fromFork: true }],
    });
    const main = await started(machine);

    const { accounts, mergeRequests, failures } = await main.api.invoke('forge.myMergeRequests');

    expect(accounts).toEqual([gitlab]);
    expect(failures).toEqual([]);
    expect(mergeRequests).toEqual([
      expect.objectContaining({ account: gitlab, number: 7, repository: 'acme/api', title: 'Fix login', author: 'bob', roles: ['review-requested'], sourceBranch: 'login', fromFork: true, checks: 'passed', approved: true, conflicts: false }),
    ]);
  });

  it.each([
    ['gh', 'github.com', 'https://github.com/acme/api/pull'],
    ['glab', 'gitlab.example.org', 'https://gitlab.example.org/acme/api/-/merge_requests'],
  ] as const)('says which ones a reviewer requested changes on, through %s, in the one request', async (cli, host, url) => {
    const machine = tempMachine();
    machine.installForgeCli(cli, {
      signedInHosts: [host],
      mine: [
        { number: 1, url: `${url}/1`, repository: 'acme/api', title: 'Sent back', roles: ['authored'], checks: 'SUCCESS', changesRequested: true },
        { number: 2, url: `${url}/2`, repository: 'acme/api', title: 'Unread', roles: ['authored'], checks: 'SUCCESS' },
      ],
    });
    const main = await started(machine);

    const { mergeRequests } = await main.api.invoke('forge.myMergeRequests');

    expect(mergeRequests.map(({ number, changesRequested }) => [number, changesRequested])).toEqual([[1, true], [2, false]]);
    const requests = machine.forgeCliInvocations(cli).filter((args) => args[1] === 'graphql');
    expect(requests).toHaveLength(1);
    expect(requests[0]!.find((arg) => arg.startsWith('query='))).toContain(cli === 'gh' ? 'reviewDecision' : 'reviewers { nodes { mergeRequestInteraction { reviewState } } }');
  });

  it("shows the other accounts' merge requests when one account's read fails, and names it", async () => {
    const machine = tempMachine();
    machine.installForgeCli('gh', { signedInHosts: ['github.com'], mine: [{ number: 1, url: 'https://github.com/acme/api/pull/1', repository: 'acme/api', title: 'One', roles: ['authored'] }] });
    machine.installForgeCli('glab', { signedInHosts: ['gitlab.example.org'], mineFails: 'glab: 401 Unauthorized' });
    const main = await started(machine);

    const { mergeRequests, failures } = await main.api.invoke('forge.myMergeRequests');

    expect(mergeRequests.map((m) => m.url)).toEqual(['https://github.com/acme/api/pull/1']);
    expect(failures).toEqual([expect.objectContaining({ kind: 'gitlab', host: 'gitlab.example.org', user: 'octocat', environmentId: 'native', error: expect.stringContaining('401 Unauthorized') })]);
  });

  it('reads every page of each role, asking again only for the roles that have more', async () => {
    const machine = tempMachine();
    const pull = (number: number, roles: ('authored' | 'review-requested')[]) => ({ number, url: `https://gitlab.example.org/acme/api/-/merge_requests/${number}`, repository: 'acme/api', title: `MR ${number}`, roles });
    machine.installForgeCli('glab', { signedInHosts: ['gitlab.example.org'], minePageSize: 2, mine: [pull(1, ['authored']), pull(2, ['authored']), pull(3, ['authored']), pull(4, ['authored']), pull(5, ['authored']), pull(9, ['review-requested'])] });
    const main = await started(machine);

    const { mergeRequests } = await main.api.invoke('forge.myMergeRequests');

    expect(mergeRequests.map((m) => m.number).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 9]);
    const pages = machine.forgeCliInvocations('glab').filter((args) => args[1] === 'graphql');
    expect(pages).toHaveLength(3);
    expect(pages.map((args) => args.filter((a) => /^(authored|assigned|reviewRequested)(After)?=/.test(a)))).toEqual([
      ['authored=true', 'assigned=true', 'reviewRequested=true'],
      ['authored=true', 'authoredAfter=2', 'assigned=false', 'reviewRequested=false'],
      ['authored=true', 'authoredAfter=4', 'assigned=false', 'reviewRequested=false'],
    ]);
  });

  it('names an account whose sign-in has expired', async () => {
    const machine = tempMachine();
    machine.installForgeCli('gh', { signedInHosts: [], expiredHosts: ['github.com'] });
    machine.installForgeCli('glab', { signedInHosts: [], expiredHosts: ['gitlab.example.org'] });
    const main = await started(machine);

    expect(await main.api.invoke('forge.myMergeRequests')).toEqual({
      accounts: [],
      mergeRequests: [],
      failures: [
        { kind: 'github', host: 'github.com', user: 'octocat', environmentId: 'native', error: 'The token in keyring is invalid.' },
        { kind: 'gitlab', host: 'gitlab.example.org', environmentId: 'native', error: 'api call failed: GET https://gitlab.example.org/api/v4/user: 401 {message: 401 Unauthorized}' },
      ],
    });
  });

  it('counts as one account, listing each merge request once, a user signed in through two hosts of the same Forge', async () => {
    const machine = tempMachine();
    const request = { number: 3, url: 'https://gitlab.example.org/acme/api/-/merge_requests/3', repository: 'acme/api', title: 'Shared', roles: ['authored', 'review-requested'] as const };
    machine.installForgeCli('glab', { signedInHosts: ['gitlab.example.org', 'gitlab-ssh.example.org'], profileHost: 'gitlab.example.org', mine: [{ ...request, host: 'gitlab.example.org', roles: [...request.roles] }, { ...request, host: 'gitlab-ssh.example.org', roles: [...request.roles] }] });
    const main = await started(machine);

    const { accounts, mergeRequests } = await main.api.invoke('forge.myMergeRequests');

    expect(accounts).toEqual([gitlab]);
    expect(mergeRequests.map((m) => [m.account.host, m.roles])).toEqual([['gitlab.example.org', ['authored', 'review-requested']]]);
  });

  it('keeps apart two hosts of the same user name whose profiles differ', async () => {
    const machine = tempMachine();
    machine.installForgeCli('glab', { signedInHosts: ['gitlab.example.org', 'gitlab.other.org'] });
    const main = await started(machine);

    const { accounts } = await main.api.invoke('forge.myMergeRequests');

    expect(accounts.map((a) => a.host)).toEqual(['gitlab.example.org', 'gitlab.other.org']);
  });

  it('has no accounts when no Forge CLI is signed in, or installed', async () => {
    const machine = tempMachine();
    machine.installForgeCli('gh', { signedInHosts: [] });
    const main = await started(machine);

    expect(await main.api.invoke('forge.myMergeRequests')).toEqual({ accounts: [], mergeRequests: [], failures: [] });
  });

  it("reads a listed merge request's detail without a Project, from its account's host", async () => {
    const machine = tempMachine();
    machine.installForgeCli('glab', {
      signedInHosts: ['gitlab.example.org'],
      mine: [{ number: 7, url: 'https://gitlab.example.org/acme/api/-/merge_requests/7', repository: 'acme/api', title: 'Fix login', roles: ['assigned'] }],
      mergeRequests: [{ number: 7, url: 'https://gitlab.example.org/acme/api/-/merge_requests/7', branch: 'fix-login', title: 'Fix login', author: 'bob' }],
    });
    const main = await started(machine);
    await main.api.invoke('forge.myMergeRequests');

    const details = await main.api.invoke('forge.mergeRequest', { account: gitlab, repository: 'acme/api', number: 7 });

    expect(details).toEqual(expect.objectContaining({ number: 7, title: 'Fix login', author: 'bob', sourceBranch: 'fix-login', state: 'open' }));
    const glab = machine.forgeCliInvocations('glab').filter((args) => args[0] === 'mr' || (args[0] === 'api' && args[1] !== 'graphql'));
    expect(glab.length).toBeGreaterThan(0);
    for (const args of glab) expect(args).toEqual(expect.arrayContaining(args[0] === 'mr' ? ['--repo', 'https://gitlab.example.org/acme/api'] : ['--hostname', 'gitlab.example.org']));
  });

  it("reads a listed merge request's diff without a Project, from its account's host", async () => {
    const machine = tempMachine();
    machine.installForgeCli('glab', {
      signedInHosts: ['gitlab.example.org'],
      mine: [{ number: 7, url: 'https://gitlab.example.org/acme/api/-/merge_requests/7', repository: 'acme/api', title: 'Fix login', roles: ['assigned'] }],
      mergeRequests: [{ number: 7, url: 'https://gitlab.example.org/acme/api/-/merge_requests/7', branch: 'fix-login', diffs: [{ new_path: 'src/login.ts', diff: '@@ -1 +1 @@\n-old\n+new\n' }] }],
    });
    const main = await started(machine);
    await main.api.invoke('forge.myMergeRequests');

    const diff = await main.api.invoke('forge.mergeRequestDiff', { account: gitlab, repository: 'acme/api', number: 7 });

    expect(diff.files.map((f) => [f.path, f.added, f.removed])).toEqual([['src/login.ts', 1, 1]]);
    expect(machine.forgeCliInvocations('glab').find((args) => args[0] === 'api' && args[1]?.includes('/diffs'))).toEqual(expect.arrayContaining(['--hostname', 'gitlab.example.org']));
  });

  it("refuses to read a merge request for an account it hasn't found", async () => {
    const machine = tempMachine();
    machine.installForgeCli('gh', { signedInHosts: ['github.com'] });
    const main = await started(machine);
    await main.api.invoke('forge.myMergeRequests');

    await expect(main.api.invoke('forge.mergeRequest', { account: { ...github, host: 'evil.example' }, repository: 'acme/api', number: 1 })).rejects.toThrow(/signed in/);
  });
});
