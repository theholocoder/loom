import { describe, expect, it, vi } from 'vitest';
import type { AutoMergeHold } from '../../src/shared/api';
import { ready, startMain, tempDir, until, waitFor, type Machine, type MainHarness } from './harness';
import { BRANCH, MINUTE, URLS, babysat, endedCards, graphql, pollNow, sessionOf, type Activity } from './babysit';

const timingOut = vi.hoisted(() => ({ merges: 0 }));
vi.mock('../../src/main/environments/exec', async (original) => {
  const actual = await original<typeof import('../../src/main/environments/exec')>();
  const { BridgeRequestError } = await import('../../src/main/environments/bridge-connection');
  const exec: typeof actual.exec = (call, command, args, ...rest) => {
    if (args[1] !== 'merge' || timingOut.merges === 0) return actual.exec(call, command, args, ...rest);
    timingOut.merges--;
    return Promise.reject(new BridgeRequestError('timeout', `${command} did not finish within 1m0s`));
  };
  return { ...actual, exec };
});

const passed = { id: 1, name: 'unit', conclusion: 'SUCCESS', url: 'https://ci/1' };
const running = { id: 1, name: 'unit', status: 'IN_PROGRESS', url: 'https://ci/1' };
const failed = { id: 1, name: 'unit', conclusion: 'FAILURE', url: 'https://ci/1' };
const thread = { id: 'T1', path: 'a.ts', line: 1, comments: [{ author: 'bob', body: 'Why?' }] };
const green: Activity = { conflicts: false, behind: false, checks: [passed], title: 'Fix login', description: 'Why & how.\n\nCloses #3.' };
const blocked: Activity = { ...green, behind: 'hidden', checks: [running], autoMergeAllowed: true };

const merges = (machine: Machine, cli: 'gh' | 'glab' = 'gh') => machine.forgeCliInvocations(cli).filter((args) => (args[1] === 'merge' || args[1]?.endsWith('/merge')) && !args.includes('--disable-auto'));
const cancels = (machine: Machine, cli: 'gh' | 'glab' = 'gh') => machine.forgeCliInvocations(cli).filter((args) => args.includes('--disable-auto') || args[1]?.endsWith('/cancel_merge_when_pipeline_succeeds'));
const dequeues = (machine: Machine) => machine.forgeCliInvocations('gh').filter((args) => args.includes('id=PR_12'));
const turn = (main: MainHarness, id: number, on: boolean) => main.api.invoke('sessions.setAutoMerge', { id, on });
const held = (main: MainHarness, id: number, on: AutoMergeHold['on']) => waitFor(main.api, 'sessions', (list) => sessionOf(list, id).babysit?.autoMergeHold?.on === on);
const archived = (main: MainHarness, id: number) => waitFor(main.api, 'sessions', (list) => sessionOf(list, id).status === 'archived');
const armed = (main: MainHarness, id: number) => waitFor(main.api, 'sessions', (list) => sessionOf(list, id).babysit?.forgeMerges === true);

describe('Auto-merge by Loom', () => {
  it('is off by default, and squashes a green Merge request under its title and description once on', async () => {
    const { machine, main, id } = await babysat('gh', green);
    expect(sessionOf(await main.api.invoke('sessions.list'), id).autoMerge).toBeUndefined();
    await pollNow(main, id);
    expect(merges(machine)).toEqual([]);

    await turn(main, id, true);
    await archived(main, id);
    expect(merges(machine)).toEqual([['pr', 'merge', '12', '--repo', 'github.com/theholocoder/loom', '--squash', '--subject', 'Fix login (#12)', '--body-file', expect.any(String), '--match-head-commit', 'commit-1']]);
    expect(machine.forgeCliBodies('gh')).toEqual(['Why & how.\n\nCloses #3.']);
    const items = await waitFor(main.api, 'transcript', (list) => endedCards(list).length > 0, { sessionId: id });
    expect(endedCards(items)).toMatchObject([{ state: 'merged', archived: true }]);
  });

  it('merges on GitLab, the description under the title', async () => {
    const { machine, main, id } = await babysat('glab', { ...green, pipeline: { id: 7, status: 'success' } });
    await turn(main, id, true);
    await archived(main, id);
    expect(merges(machine, 'glab')).toEqual([['api', 'projects/acme%2Floom/merge_requests/12/merge', '--method', 'PUT', '-F', 'squash=true', '-F', expect.stringMatching(/^squash_commit_message=@/), '-f', 'sha=commit-1']]);
    expect(machine.forgeCliBodies('glab')).toEqual(['Fix login\n\nWhy & how.\n\nCloses #3.']);
  });

  it.each<[AutoMergeHold['on'], Activity]>([
    ['draft', { draft: true }],
    ['conflicts', { conflicts: true }],
    ['behind', { behind: true }],
    ['forge-rules', { behind: 'hidden' }],
    ['changes-requested', { reviews: [{ id: 5, author: 'bob', state: 'CHANGES_REQUESTED', url: `${URLS.gh}#r5` }] }],
    ['threads', { threads: [thread] }],
    ['checks-pending', { checks: [running] }],
    ['checks-failed', { checks: [passed, { ...failed, id: 2, name: 'optional' }] }],
  ])('waits while held on %s, then merges the commit that turned green', async (on, activity) => {
    const { machine, main, id, forge } = await babysat('gh', { ...green, ...activity });
    await turn(main, id, true);
    await held(main, id, on);
    expect(merges(machine)).toEqual([]);

    forge({ ...green, oid: 'commit-2' });
    await main.elapse(1000);
    await main.api.invoke('sessions.check');
    await archived(main, id);
    expect(merges(machine)).toHaveLength(1);
    expect(merges(machine)[0]!.at(-1)).toBe('commit-2');
  });

  const passedPipeline = { id: 7, status: 'success' };
  it.each<[string, AutoMergeHold['on'], Activity]>([
    ["a passed pipeline is the previous commit's", 'checks-missing', { oid: 'commit-2', pipeline: { ...passedPipeline, sha: 'commit-1' } }],
    ["a merged results pipeline is the previous commit's", 'checks-missing', { oid: 'commit-2', pipeline: { ...passedPipeline, sha: 'merge-1', ref: 'refs/merge-requests/12/merge', parents: ['main-1', 'commit-1'] } }],
    ['a job allowed to fail failed', 'checks-failed', { pipeline: { ...passedPipeline, jobs: [{ id: 1, name: 'lint', status: 'failed', url: 'https://ci/1' }] } }],
    ['a pipeline is only scheduled', 'checks-pending', { pipeline: { id: 7, status: 'scheduled' } }],
    ['a thread on no line is open', 'threads', { pipeline: passedPipeline, threads: [{ ...thread, general: true }] }],
    ['an open thread is past the first 100', 'threads', { pipeline: passedPipeline, threads: [...Array.from({ length: 100 }, (_, n) => ({ ...thread, id: `R${n}`, resolved: true })), thread] }],
    ["the reviewers can't be read", 'reviews-unreadable', { pipeline: passedPipeline, reviewersUnreadable: true }],
  ])('waits on GitLab while %s', async (_what, on, activity) => {
    const { machine, main, id } = await babysat('glab', { ...green, ...activity });
    await turn(main, id, true);
    await held(main, id, on);
    expect(merges(machine, 'glab')).toEqual([]);
  });

  it('merges on GitLab once a merged results pipeline of the latest commit passed', async () => {
    const { machine, main, id } = await babysat('glab', { ...green, pipeline: { ...passedPipeline, sha: 'merge-1', ref: 'refs/merge-requests/12/merge', parents: ['main-1', 'commit-1'] } });
    await turn(main, id, true);
    await archived(main, id);
    expect(merges(machine, 'glab')).toHaveLength(1);
  });

  it('waits on GitHub when a check past those it lists failed', async () => {
    const { machine, main, id } = await babysat('gh', { ...green, rollupState: 'FAILURE' });
    await turn(main, id, true);
    await held(main, id, 'checks-failed');
    expect(merges(machine)).toEqual([]);
  });

  it('waits for changes requested on GitLab', async () => {
    const { machine, main, id } = await babysat('glab', { ...green, pipeline: { id: 7, status: 'success' }, reviewers: ['bob'], requestedChanges: ['bob'] });
    await turn(main, id, true);
    await held(main, id, 'changes-requested');
    expect(merges(machine, 'glab')).toEqual([]);
  });

  it('gives the first check 2 minutes to appear when it has never seen one', async () => {
    const { machine, main, id } = await babysat('gh', { ...green, checks: [] });
    await turn(main, id, true);
    await held(main, id, 'first-check');
    await main.elapse(MINUTE);
    expect(merges(machine)).toEqual([]);

    await main.elapse(MINUTE);
    await archived(main, id);
    expect(merges(machine)).toHaveLength(1);
  });

  it('never takes a new commit without checks as green once it has seen some', async () => {
    const { machine, main, id, forge } = await babysat('gh', { ...green, checks: [failed] });
    await turn(main, id, true);
    await held(main, id, 'checks-failed');
    forge({ ...green, checks: [], oid: 'commit-2' });
    await pollNow(main, id);
    await held(main, id, 'checks-missing');
    await main.elapse(10 * MINUTE);
    expect(merges(machine)).toEqual([]);
  });

  it("waits for the agent's run to end", async () => {
    const { machine, main, id } = await babysat('gh', green, { turns: [{ chunks: ['Done.'] }, { chunks: ['Working.'], hold: 'second' }] });
    await main.api.invoke('sessions.send', { id, prompt: 'Carry on' });
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Working.'), { sessionId: id });
    await turn(main, id, true);
    await held(main, id, 'agent');
    await pollNow(main, id);
    expect(merges(machine)).toEqual([]);

    machine.release('second');
    await archived(main, id);
    expect(merges(machine)).toHaveLength(1);
  });

  it.skipIf(process.platform === 'win32')('waits for a running User command to end', async () => {
    const { machine, main, id } = await babysat('gh', green);
    await main.api.invoke('sessions.runUserCommand', { id, command: 'while :; do :; done' });
    await turn(main, id, true);
    await held(main, id, 'agent');
    expect(merges(machine)).toEqual([]);

    await main.api.invoke('sessions.stop', { id });
    await archived(main, id);
    expect(merges(machine)).toHaveLength(1);
  });

  it('turns off and says why when the Forge refuses', async () => {
    const { machine, main, id } = await babysat('gh', { ...green, mergeRefusal: 'Squash merges are not allowed on this repository.' });
    await turn(main, id, true);
    const list = await waitFor(main.api, 'sessions', (all) => sessionOf(all, id).waitingReason === 'error');
    expect(sessionOf(list, id).autoMerge).toBeUndefined();
    expect(sessionOf(list, id).error).toContain("Loom couldn't merge #12, so Auto-merge is now off.");
    expect(sessionOf(list, id).error).toContain('Squash merges are not allowed');
    await pollNow(main, id);
    expect(merges(machine)).toHaveLength(1);
  });

  it('tries again when the Forge went out of reach during the merge', async () => {
    const { machine, main, id, forge } = await babysat('gh', { ...green, mergeRefusal: 'error connecting', offlineAfterRefusal: true });
    await turn(main, id, true);
    await until(() => merges(machine).length === 1);
    await main.elapse(1000);
    await main.api.invoke('sessions.check');
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).babysit?.stale === true);
    expect(sessionOf(await main.api.invoke('sessions.list'), id).autoMerge).toBe(true);

    forge(green);
    await main.elapse(1000);
    await main.api.invoke('sessions.check');
    await archived(main, id);
    expect(merges(machine)).toHaveLength(2);
  });

  it('stays on when the Forge did not answer in time, and tries again at the next check', async () => {
    const { machine, main, id } = await babysat('gh', green);
    timingOut.merges = 1;
    await turn(main, id, true);
    await until(() => timingOut.merges === 0);
    await until(() => graphql(machine).length >= 3);
    await main.elapse(0);
    const session = sessionOf(await main.api.invoke('sessions.list'), id);
    expect([session.autoMerge, session.waitingReason]).toEqual([true, 'finished']);

    await main.elapse(3 * MINUTE);
    await archived(main, id);
    expect(merges(machine)).toHaveLength(1);
  });

  it('asks only once for a commit the Forge merges later, as a merge queue does', async () => {
    const { machine, main, id } = await babysat('gh', { ...green, mergeLater: true });
    await turn(main, id, true);
    await held(main, id, 'forge-merge');
    await pollNow(main, id);
    expect(merges(machine)).toHaveLength(1);

    await turn(main, id, false);
    await waitFor(main.api, 'sessions', (list) => !sessionOf(list, id).babysit?.forgeMerges);
    expect(dequeues(machine)).toHaveLength(1);
    expect(sessionOf(await main.api.invoke('sessions.list'), id).waitingReason).toBe('finished');
  });

  it('is taken out of the merge queue GitHub put it in, when a run starts, and waits for a new commit if the queue dropped it', async () => {
    const { machine, main, id, forge } = await babysat('gh', blocked, { turns: [{ chunks: ['Done.'] }, { chunks: ['Working.'], hold: 'second' }] });
    await turn(main, id, true);
    await armed(main, id);
    forge({ ...green, queued: true });
    await pollNow(main, id);
    await main.api.invoke('sessions.send', { id, prompt: 'Carry on' });
    await until(() => dequeues(machine).length === 1);
    expect(cancels(machine)).toEqual([]);
    machine.release('second');
    await archived(main, id);
  });

  it('merges a new commit after the merge queue dropped the last one', async () => {
    const { machine, main, id, forge } = await babysat('gh', { ...green, mergeLater: true }, { turns: [{ chunks: ['Done.'] }, { chunks: ['Fixed.'] }] });
    await turn(main, id, true);
    await held(main, id, 'forge-merge');
    forge({ ...green, oid: 'commit-2' });
    await main.api.invoke('sessions.send', { id, prompt: 'Fix it' });
    await archived(main, id);
    expect([merges(machine).length, dequeues(machine).length]).toEqual([2, 0]);
  });

  it('keeps trying to leave the merge queue once switched off, and says it could not', async () => {
    const { machine, main, id, forge } = await babysat('gh', { ...green, mergeLater: true });
    await turn(main, id, true);
    await held(main, id, 'forge-merge');
    forge({ ...green, queued: true, cancelRefusal: 'Bad gateway' });
    await main.api.invoke('sessions.setBabysitting', { id, on: false });
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'error' && i.message.includes('GitHub may still merge it')), { sessionId: id });

    forge({ ...green, queued: true });
    const before = dequeues(machine).length;
    await main.elapse(3 * MINUTE);
    await until(() => dequeues(machine).length === before + 1);
    await main.elapse(6 * MINUTE);
    expect(dequeues(machine)).toHaveLength(before + 1);
  });

  it('needs Babysit: turning that off turns it off for good', async () => {
    const { main, id } = await babysat('gh', { ...green, draft: true });
    await turn(main, id, true);
    await main.api.invoke('sessions.setBabysitting', { id, on: false });
    await expect(turn(main, id, true)).rejects.toThrow('Auto-merge needs Babysit on.');
    await main.api.invoke('sessions.setBabysitting', { id, on: true });
    expect(sessionOf(await main.api.invoke('sessions.list'), id).autoMerge).toBeUndefined();
  });

  it('turns off when another Merge request is linked', async () => {
    const { machine, main, id } = await babysat('gh', { ...green, draft: true });
    await turn(main, id, true);
    const url = 'https://github.com/theholocoder/loom/pull/13';
    machine.installForgeCli('gh', { signedInHosts: ['github.com'], mergeRequests: [{ number: 13, url, branch: BRANCH, ...green }] });
    await main.api.invoke('sessions.linkMergeRequest', { id, mergeRequest: '13' });
    const list = await waitFor(main.api, 'sessions', (all) => sessionOf(all, id).mergeRequest?.number === 13);
    expect(sessionOf(list, id).autoMerge).toBeUndefined();
    expect(merges(machine)).toEqual([]);
  });
});

describe("Auto-merge by the Forge's own", () => {
  it('is used when the repository allows it and a requirement blocks the merge, and turned off with the switch', async () => {
    const { machine, main, id } = await babysat('gh', blocked);
    await turn(main, id, true);
    await armed(main, id);
    await held(main, id, 'forge-merge');
    expect(merges(machine)).toHaveLength(1);
    expect(merges(machine)[0]).toContain('--auto');
    await pollNow(main, id);
    expect(merges(machine)).toHaveLength(1);

    await turn(main, id, false);
    await waitFor(main.api, 'sessions', (list) => !sessionOf(list, id).babysit?.forgeMerges);
    expect(cancels(machine)).toEqual([['pr', 'merge', '12', '--repo', 'github.com/theholocoder/loom', '--disable-auto']]);
  });

  it.each(['pending', 'running'])('is asked for by name on GitLab while the pipeline is %s', async (status) => {
    const { machine, main, id } = await babysat('glab', { ...green, pipeline: { id: 7, status } });
    await turn(main, id, true);
    await armed(main, id);
    expect(merges(machine, 'glab')).toHaveLength(1);
    expect(merges(machine, 'glab')[0]).toContain('auto_merge=true');

    await main.api.invoke('sessions.setBabysitting', { id, on: false });
    await until(() => cancels(machine, 'glab').length === 1);
    expect(cancels(machine, 'glab')).toEqual([['api', 'projects/acme%2Floom/merge_requests/12/cancel_merge_when_pipeline_succeeds', '--method', 'POST']]);
  });

  it.each<[string, Activity]>([
    ['a thread opens', { threads: [thread] }],
    ['changes are requested', { reviews: [{ id: 5, author: 'bob', state: 'CHANGES_REQUESTED', url: `${URLS.gh}#r5` }] }],
  ])('is turned off when %s, and back on once clear', async (_what, activity) => {
    const { machine, main, id, forge } = await babysat('gh', blocked);
    await turn(main, id, true);
    await armed(main, id);
    forge({ ...blocked, ...activity, autoMerge: true });
    await pollNow(main, id);
    await waitFor(main.api, 'sessions', (list) => !sessionOf(list, id).babysit?.forgeMerges);
    expect(cancels(machine)).toHaveLength(1);

    forge(blocked);
    await pollNow(main, id);
    await armed(main, id);
    expect(merges(machine)).toHaveLength(2);
  });

  it("is turned off for the agent's run, and back on after it", async () => {
    const { machine, main, id } = await babysat('gh', blocked, { turns: [{ chunks: ['Done.'] }, { chunks: ['Working.'], hold: 'second' }] });
    await turn(main, id, true);
    await armed(main, id);
    await main.api.invoke('sessions.send', { id, prompt: 'Carry on' });
    await until(() => cancels(machine).length === 1);

    machine.release('second');
    await until(() => merges(machine).length === 2);
  });

  it('is set again when the title changes', async () => {
    const { machine, main, id, forge } = await babysat('gh', blocked);
    await turn(main, id, true);
    await armed(main, id);
    forge({ ...blocked, title: 'Fix sign-in', autoMerge: true });
    await pollNow(main, id);
    await until(() => merges(machine).length === 2);
    expect(cancels(machine)).toHaveLength(1);
    expect(merges(machine)[1]).toContain('Fix sign-in (#12)');
  });

  it('is left alone when turned on outside Loom', async () => {
    const { machine, main, id } = await babysat('gh', { ...blocked, autoMerge: true, threads: [thread] });
    await armed(main, id);
    expect(sessionOf(await main.api.invoke('sessions.list'), id).autoMerge).toBeUndefined();
    await turn(main, id, true);
    await held(main, id, 'forge-merge');
    await turn(main, id, false);
    await pollNow(main, id);
    expect([merges(machine), cancels(machine)]).toEqual([[], []]);
  });

  it('is turned off when the Session is archived', async () => {
    const { machine, main, id } = await babysat('gh', blocked);
    await turn(main, id, true);
    await armed(main, id);
    await main.api.invoke('sessions.archive', { id });
    await until(() => cancels(machine).length === 1);
  });

  it('says so when it could not be turned off with the watch', async () => {
    const { main, id, forge } = await babysat('gh', blocked);
    await turn(main, id, true);
    await armed(main, id);
    forge({ ...blocked, autoMerge: true, cancelRefusal: 'Bad gateway' });
    await main.api.invoke('sessions.setBabysitting', { id, on: false });
    const list = await waitFor(main.api, 'sessions', (all) => sessionOf(all, id).waitingReason === 'error');
    expect(sessionOf(list, id).error).toContain("Loom couldn't turn off GitHub's auto-merge on #12, so GitHub may still merge it.");
  });

  it('is not set again when the switch goes off while Loom is setting it anew', async () => {
    const { machine, main, id, forge } = await babysat('gh', blocked);
    await turn(main, id, true);
    await armed(main, id);
    forge({ ...blocked, title: 'Fix sign-in', autoMerge: true, mergeDelayMs: 1000 });
    await pollNow(main, id);
    await until(() => cancels(machine).length === 1);
    await turn(main, id, false);
    await waitFor(main.api, 'sessions', (list) => !sessionOf(list, id).babysit?.forgeMerges);
    expect(merges(machine)).toHaveLength(1);
  });

  it.each<[string, (main: MainHarness, id: number) => Promise<unknown>]>([
    ['Babysit went off', (main, id) => main.api.invoke('sessions.setBabysitting', { id, on: false })],
    ['the Session was archived', (main, id) => main.api.invoke('sessions.archive', { id })],
  ])('is turned off after a restart when the Forge could not be reached as %s', async (_what, end) => {
    const { machine, main, id, forge } = await babysat('gh', blocked, { userDataDir: tempDir('loom-auto-merge-') });
    await turn(main, id, true);
    await armed(main, id);
    forge({ ...blocked, autoMerge: true, cancelRefusal: 'error connecting' }, { offline: true });
    await end(main, id);
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'error' && i.message.includes('GitHub may still merge it')), { sessionId: id });
    await main.close();

    forge({ ...blocked, autoMerge: true });
    const before = cancels(machine).length;
    const again = await startMain({ machine, userDataDir: main.userDataDir, now: main.clock.now() });
    await waitFor(again.api, 'environments', ready);
    await until(() => cancels(machine).length === before + 1);
    await again.api.invoke('sessions.check');
    await again.elapse(1000);
    expect(cancels(machine)).toHaveLength(before + 1);
  });

  it('is still known as its own after a restart', async () => {
    const { machine, main, id } = await babysat('gh', blocked, { userDataDir: tempDir('loom-auto-merge-') });
    await turn(main, id, true);
    await armed(main, id);
    await main.close();
    const again = await startMain({ machine, userDataDir: main.userDataDir, now: main.clock.now() });
    await waitFor(again.api, 'environments', ready);
    expect(sessionOf(await again.api.invoke('sessions.list'), id).autoMerge).toBe(true);
    await turn(again, id, false);
    await until(() => cancels(machine).length === 1);
  });
});
