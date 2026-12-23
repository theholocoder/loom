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

describe('My issues', () => {
  it('lists the open issues assigned to the signed-in GitHub account, with their labels and milestone', async () => {
    const machine = tempMachine();
    machine.installForgeCli('gh', {
      signedInHosts: ['github.com'],
      mineIssues: [
        { number: 31, url: 'https://github.com/acme/api/issues/31', repository: 'acme/api', title: 'Retry on 502', author: 'alice', labels: ['bug', 'api'], milestone: 'v2', createdAt: '2026-11-01T10:00:00Z', updatedAt: '2026-11-04T10:00:00Z' },
        { number: 5, url: 'https://github.com/acme/web/issues/5', repository: 'acme/web', title: 'Dark mode' },
      ],
    });
    const main = await started(machine);

    expect(await main.api.invoke('forge.myIssues')).toEqual({
      accounts: [github],
      failures: [],
      issues: [
        { account: github, number: 31, url: 'https://github.com/acme/api/issues/31', repository: 'acme/api', title: 'Retry on 502', author: 'alice', labels: ['bug', 'api'], milestone: 'v2', createdAt: Date.parse('2026-11-01T10:00:00Z'), updatedAt: Date.parse('2026-11-04T10:00:00Z') },
        { account: github, number: 5, url: 'https://github.com/acme/web/issues/5', repository: 'acme/web', title: 'Dark mode', author: 'octocat', labels: [], createdAt: Date.parse('2026-11-01T00:00:00Z'), updatedAt: Date.parse('2026-11-01T00:00:00Z') },
      ],
    });
  });

  it("lists a GitLab account's issues from its own host, asking for its user's", async () => {
    const machine = tempMachine();
    machine.installForgeCli('glab', {
      signedInHosts: ['gitlab.example.org'],
      mineIssues: [{ number: 150, url: 'https://gitlab.example.org/acme/api/-/work_items/150', repository: 'acme/api', title: 'Update channels', labels: ['Feature'], milestone: 'v4' }],
    });
    const main = await started(machine);

    const { accounts, issues, failures } = await main.api.invoke('forge.myIssues');

    expect(accounts).toEqual([gitlab]);
    expect(failures).toEqual([]);
    expect(issues).toEqual([expect.objectContaining({ account: gitlab, number: 150, repository: 'acme/api', title: 'Update channels', labels: ['Feature'], milestone: 'v4' })]);
    const query = machine.forgeCliInvocations('glab').find((args) => args[1] === 'graphql')!;
    expect(query).toEqual(expect.arrayContaining(['--hostname', 'gitlab.example.org', 'me=octocat']));
  });

  it('reads every page of the assigned issues', async () => {
    const machine = tempMachine();
    const issue = (number: number) => ({ number, url: `https://github.com/acme/api/issues/${number}`, repository: 'acme/api', title: `Issue ${number}` });
    machine.installForgeCli('gh', { signedInHosts: ['github.com'], minePageSize: 2, mineIssues: [issue(1), issue(2), issue(3), issue(4), issue(5)] });
    const main = await started(machine);

    const { issues } = await main.api.invoke('forge.myIssues');

    expect(issues.map((i) => i.number)).toEqual([1, 2, 3, 4, 5]);
    expect(machine.forgeCliInvocations('gh').filter((args) => args[1] === 'graphql')).toHaveLength(3);
  });

  it("shows the other accounts' issues when one account's read fails, and names it", async () => {
    const machine = tempMachine();
    machine.installForgeCli('gh', { signedInHosts: ['github.com'], mineIssues: [{ number: 1, url: 'https://github.com/acme/api/issues/1', repository: 'acme/api', title: 'One' }] });
    machine.installForgeCli('glab', { signedInHosts: ['gitlab.example.org'], mineFails: 'glab: 401 Unauthorized' });
    const main = await started(machine);

    const { issues, failures } = await main.api.invoke('forge.myIssues');

    expect(issues.map((i) => i.url)).toEqual(['https://github.com/acme/api/issues/1']);
    expect(failures).toEqual([expect.objectContaining({ kind: 'gitlab', host: 'gitlab.example.org', error: expect.stringContaining('401 Unauthorized') })]);
  });

  it('counts as one account, listing each issue once, a user signed in through two hosts of the same Forge', async () => {
    const machine = tempMachine();
    const issue = { number: 8, url: 'https://gitlab.example.org/acme/api/-/issues/8', repository: 'acme/api', title: 'Shared' };
    machine.installForgeCli('glab', { signedInHosts: ['gitlab.example.org', 'gitlab-ssh.example.org'], profileHost: 'gitlab.example.org', mineIssues: [{ ...issue, host: 'gitlab.example.org' }, { ...issue, host: 'gitlab-ssh.example.org' }] });
    const main = await started(machine);

    const { accounts, issues } = await main.api.invoke('forge.myIssues');

    expect(accounts).toEqual([gitlab]);
    expect(issues.map((i) => i.account.host)).toEqual(['gitlab.example.org']);
  });

  it('keeps the host of the profile when the other host of the same Forge signed in first', async () => {
    const machine = tempMachine();
    const issue = { number: 8, url: 'https://gitlab.example.org/acme/api/-/issues/8', repository: 'acme/api', title: 'Shared' };
    machine.installForgeCli('glab', { signedInHosts: ['gitlab-ssh.example.org', 'gitlab.example.org'], profileHost: 'gitlab.example.org', mineIssues: [{ ...issue, host: 'gitlab-ssh.example.org' }, { ...issue, host: 'gitlab.example.org' }] });
    const main = await started(machine);

    const { accounts, issues } = await main.api.invoke('forge.myIssues');

    expect(accounts).toEqual([gitlab]);
    expect(issues.map((i) => i.account)).toEqual([gitlab]);
  });

  it("reads a listed issue's detail without a Project, from its account's host", async () => {
    const machine = tempMachine();
    machine.installForgeCli('glab', {
      signedInHosts: ['gitlab.example.org'],
      mineIssues: [{ number: 12, url: 'https://gitlab.example.org/acme/api/-/issues/12', repository: 'acme/api', title: 'Flaky login' }],
      issues: [{ number: 12, url: 'https://gitlab.example.org/acme/api/-/issues/12', title: 'Flaky login', body: 'It fails.', labels: ['bug'], comments: [{ id: 1, author: 'bob', body: 'Seen it too.' }] }],
    });
    const main = await started(machine);
    await main.api.invoke('forge.myIssues');

    const details = await main.api.invoke('forge.issue', { account: gitlab, repository: 'acme/api', number: 12 });

    expect(details).toEqual(expect.objectContaining({ number: 12, title: 'Flaky login', body: 'It fails.', labels: ['bug'] }));
    expect(await main.api.invoke('forge.issueTimeline', { account: gitlab, repository: 'acme/api', number: 12 })).toEqual({ entries: [expect.objectContaining({ author: 'bob', body: 'Seen it too.' })] });
    for (const args of machine.forgeCliInvocations('glab').filter((a) => a[0] === 'api' && a[1] !== 'graphql')) expect(args).toEqual(expect.arrayContaining(['--hostname', 'gitlab.example.org']));
  });

  it("reads a listed GitHub issue's detail without a Project", async () => {
    const machine = tempMachine();
    machine.installForgeCli('gh', {
      signedInHosts: ['github.com'],
      mineIssues: [{ number: 31, url: 'https://github.com/acme/api/issues/31', repository: 'acme/api', title: 'Retry on 502' }],
      issues: [{ number: 31, url: 'https://github.com/acme/api/issues/31', title: 'Retry on 502', body: 'Retry it.' }],
    });
    const main = await started(machine);
    await main.api.invoke('forge.myIssues');

    expect(await main.api.invoke('forge.issue', { account: github, repository: 'acme/api', number: 31 })).toEqual(expect.objectContaining({ number: 31, title: 'Retry on 502', body: 'Retry it.' }));
  });

  it("refuses to read an issue for an account it hasn't found", async () => {
    const machine = tempMachine();
    machine.installForgeCli('gh', { signedInHosts: ['github.com'] });
    const main = await started(machine);
    await main.api.invoke('forge.myIssues');

    await expect(main.api.invoke('forge.issue', { account: { ...github, host: 'evil.example' }, repository: 'acme/api', number: 1 })).rejects.toThrow(/signed in/);
  });
});
