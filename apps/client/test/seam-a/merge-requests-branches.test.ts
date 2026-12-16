import { describe, expect, it } from 'vitest';
import { git, until, waitFor, type Machine } from './harness';
import { GITHUB, GITLAB, pr, mr, machineOn, withSession, session, cards } from './merge-requests';

describe('a branch pushed under another name', () => {
  const track = (checkout: string, upstream: string) => {
    git(checkout, 'update-ref', `refs/remotes/origin/${upstream}`, 'HEAD');
    git(checkout, 'branch', '--quiet', `--set-upstream-to=origin/${upstream}`);
  };
  const listed = (machine: Machine) =>
    machine
      .forgeCliInvocations('glab')
      .filter((args) => args[0] === 'mr' && args[1] === 'list')
      .map((args) => args[args.indexOf('--source-branch') + 1]);
  const pushed = [{ number: 87, url: mr(87), branch: 'dev/feat/fix-login' }];

  it('links the open merge request of the branch it tracks, and keeps it after the next turn', async () => {
    const { machine, checkout } = machineOn('glab', GITLAB, { mergeRequests: pushed });
    track(checkout, 'dev/feat/fix-login');
    const { main, id } = await withSession(machine, checkout);

    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === 87));
    expect(listed(machine)).toEqual(['loom/fix-login', 'dev/feat/fix-login']);

    await main.api.invoke('sessions.send', { id, prompt: 'Carry on' });
    await until(() => listed(machine).length === 4);
    await main.elapse(0);
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)!.mergeRequest).toEqual({ number: 87, url: mr(87) });
  });

  it("prefers the merge request under the branch's own name", async () => {
    const { machine, checkout } = machineOn('glab', GITLAB, { mergeRequests: [...pushed, { number: 90, url: mr(90), branch: 'loom/fix-login' }] });
    track(checkout, 'dev/feat/fix-login');
    const { main, id } = await withSession(machine, checkout);

    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === 90));
    expect(listed(machine)).toEqual(['loom/fix-login']);
  });

  it.each([
    { what: 'the default branch', upstream: 'main', from: 'HEAD' },
    { what: 'the branch it started from', upstream: 'develop', from: 'origin/develop' },
    { what: 'the branch it started from, as git branch -a names it', upstream: 'develop', from: 'remotes/origin/develop' },
    { what: 'the branch it started from, with another diff base picked', upstream: 'develop', from: 'origin/develop', diffBase: 'origin/main' },
  ])("doesn't link the merge request of $what when that is what it tracks", async ({ upstream, from, diffBase }) => {
    const { machine, checkout } = machineOn('glab', GITLAB, { mergeRequests: [{ number: 5, url: mr(5), branch: upstream }] });
    git(checkout, 'update-ref', `refs/remotes/origin/${upstream}`, 'HEAD');
    git(checkout, 'checkout', '--quiet', '-b', 'loom/started', from);
    git(checkout, 'branch', '--quiet', `--set-upstream-to=origin/${upstream}`);
    if (diffBase) git(checkout, 'config', '--local', 'branch.loom/started.loomBase', diffBase);
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
    await until(() => listed(machine).length === 1);
    await main.elapse(0);

    expect(listed(machine)).toEqual(['loom/started']);
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)!.mergeRequest).toBeUndefined();
  });
});

describe('the link following the branch', () => {
  it('moves to the new branch’s Merge request, and goes when the branch has none', async () => {
    const { machine, checkout, forge } = machineOn('gh', GITHUB, { mergeRequests: [{ number: 12, url: pr(12), branch: 'loom/fix-login' }] });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === 12));
    await main.elapse(0);

    git(checkout, 'checkout', '--quiet', '-b', 'loom/other');
    forge([
      { number: 12, url: pr(12), branch: 'loom/fix-login' },
      { number: 13, url: pr(13), branch: 'loom/other' },
    ]);
    await main.api.invoke('sessions.send', { id, prompt: 'Now the other one' });
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === 13));
    await main.elapse(0);

    git(checkout, 'checkout', '--quiet', '-b', 'loom/third');
    await main.api.invoke('sessions.send', { id, prompt: 'And a third' });
    await waitFor(main.api, 'sessions', session(id, (s) => s.branch === 'loom/third' && !s.mergeRequest));

    const items = await waitFor(main.api, 'transcript', (list) => cards(list).length === 2, { sessionId: id });
    expect(cards(items).map((c) => c.kind === 'merge-request' && c.number)).toEqual([12, 13]);
  });

  it('stays while the branch does, even when no open Merge request is found on it any more', async () => {
    const { machine, checkout, forge } = machineOn('gh', GITHUB, { mergeRequests: [{ number: 12, url: pr(12), branch: 'loom/fix-login' }] });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === 12));
    const lookups = () => machine.forgeCliInvocations('gh').filter((args) => args[0] === 'pr' && args[1] === 'list').length;
    const before = lookups();

    forge([{ number: 12, url: pr(12), branch: 'loom/fix-login', state: 'merged' }]);
    await main.api.invoke('sessions.send', { id, prompt: 'Anything else?' });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
    await until(() => lookups() > before);
    await main.elapse(0);

    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)!.mergeRequest).toEqual({ number: 12, url: pr(12) });
  });

  it('never links on the default branch, nor asks the Forge', async () => {
    const { machine, checkout } = machineOn('gh', GITHUB, { branch: 'main', mergeRequests: [{ number: 5, url: pr(5), branch: 'main' }] });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
    await main.elapse(0);

    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)!.mergeRequest).toBeUndefined();
    expect(machine.forgeCliInvocations('gh').filter((args) => args[0] === 'pr')).toEqual([]);
    await expect(main.api.invoke('sessions.linkMergeRequest', { id, mergeRequest: '5' })).rejects.toThrow('This Session is on main, the default branch, which has no Merge request.');
  });
});
