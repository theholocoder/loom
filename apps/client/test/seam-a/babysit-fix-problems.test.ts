import { describe, expect, it } from 'vitest';
import { eventually, waitFor, type Machine, type MainHarness } from './harness';
import { babysat, cardsOf, nextCard, pollNow, QUIET_WINDOW, sessionOf, URLS, type Activity, prompts } from './babysit';

const promptAfter = (machine: Machine, count: number) => eventually(() => prompts(machine)[count]);
const now = async (main: MainHarness, id: number) => sessionOf(await main.api.invoke('sessions.list'), id);

const review = `${URLS.gh}#r2`;
const failing: Activity['checks'] = [
  { id: 7, name: 'test', conclusion: 'FAILURE', url: 'https://ci/7' },
  { id: 8, name: 'lint', conclusion: 'SUCCESS' },
];
const asked: Activity = {
  reviews: [
    { id: 2, author: 'bob', state: 'CHANGES_REQUESTED', body: 'A few things', url: review, comments: [{ path: 'src/a.ts', line: 3, body: 'Off by one', url: `${review}-open` }, { path: 'src/b.ts', line: 4, body: 'Typo', url: `${review}-done` }] },
    { id: 3, author: 'carol', state: 'CHANGES_REQUESTED', body: 'No longer', url: `${URLS.gh}#r3` },
    { id: 4, author: 'carol', state: 'APPROVED', url: `${URLS.gh}#r4` },
  ],
  threads: [
    { id: 't1', path: 'src/a.ts', line: 3, comments: [{ author: 'bob', body: 'Off by one', url: `${review}-open` }] },
    { id: 't2', path: 'src/b.ts', line: 4, resolved: true, comments: [{ author: 'bob', body: 'Typo', url: `${review}-done` }] },
  ],
};
const turns = [{ chunks: ['Done.'] }, { chunks: ['Fixed.'] }, { chunks: ['Again.'] }];

describe("fixing a Merge request's problems with the agent", () => {
  it('sends the failed checks and the unresolved reviews in one prompt, whatever their age, and Babysit sends none of it again', async () => {
    const { machine, main, id } = await babysat('gh', { ...asked, checks: failing }, { turns });
    await main.api.invoke('sessions.setAutoPrompt', { id, on: true });

    await main.api.invoke('sessions.fixMergeRequest', { id, problems: ['checks', 'reviews'] });
    const sent = (await promptAfter(machine, 1)).split('\n').slice(2, -2);
    expect(sent).toEqual(['1. CI failed:', '   - test (https://ci/7)', `2. Review by bob, who requested changes: "A few things" (${review})`, `   - src/a.ts:3: "Off by one" (${review}-open)`]);

    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).status === 'waiting');
    await main.elapse(QUIET_WINDOW);
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);
    expect(prompts(machine)).toHaveLength(2);
    expect(await cardsOf(main, id)).toEqual([]);
  });

  it('sends only what is asked for, leaving the rest to Babysit', async () => {
    const { machine, main, id } = await babysat('gh', { ...asked, checks: failing, conflicts: true }, { turns });
    await main.api.invoke('sessions.fixMergeRequest', { id, problems: ['checks'] });
    expect(await promptAfter(machine, 1)).not.toContain('bob');
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).status === 'waiting');
    await main.elapse(QUIET_WINDOW);
    expect((await nextCard(main, id)).items).toEqual([{ kind: 'conflicts', target: 'main' }]);
  });

  it('sends a check that failed while others still run', async () => {
    const { machine, main, id, forge } = await babysat('gh', { checks: [failing[0]!, { id: 9, name: 'e2e', status: 'IN_PROGRESS' }], rollupState: 'PENDING' }, { turns });
    await main.api.invoke('sessions.fixMergeRequest', { id, problems: ['checks'] });
    expect(await promptAfter(machine, 1)).toContain('   - test (https://ci/7)');
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).status === 'waiting');

    forge({ checks: [failing[0]!, { id: 9, name: 'e2e', conclusion: 'FAILURE', url: 'https://ci/9' }] });
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);
    expect((await nextCard(main, id)).items).toEqual([{ kind: 'ci-failed', checks: [{ name: 'e2e', url: 'https://ci/9' }] }]);

    forge({ checks: [{ id: 10, name: 'test', conclusion: 'FAILURE', url: 'https://ci/10' }] });
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);
    expect((await nextCard(main, id, 2)).items).toEqual([{ kind: 'ci-failed', checks: [{ name: 'test', url: 'https://ci/10' }] }]);
  });

  it('sends nothing twice when the run ends with only the failures already sent', async () => {
    const running: Activity = { checks: [failing[0]!, { id: 9, name: 'e2e', status: 'IN_PROGRESS' }], rollupState: 'PENDING' };
    const { machine, main, id, forge } = await babysat('gh', running, { turns });
    await main.api.invoke('sessions.fixMergeRequest', { id, problems: ['checks'] });
    await promptAfter(machine, 1);
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).status === 'waiting');
    forge({ checks: failing });
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);
    expect(await cardsOf(main, id)).toEqual([]);
  });

  it('still has Babysit report the same check failing again on a later commit', async () => {
    const status = (state: string) => ({ context: 'jenkins', state });
    const { machine, main, id, forge } = await babysat('gh', { checks: [status('FAILURE'), status('PENDING')], rollupState: 'PENDING', oid: 'one' }, { turns });
    await main.api.invoke('sessions.fixMergeRequest', { id, problems: ['checks'] });
    await promptAfter(machine, 1);
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).status === 'waiting');
    forge({ checks: [status('FAILURE')], oid: 'two' });
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);
    expect((await nextCard(main, id)).items).toEqual([{ kind: 'ci-failed', checks: [{ name: 'jenkins' }] }]);
  });

  it('still has Babysit report a check run again on the same commit that fails again', async () => {
    const status = (state: string, createdAt: string) => ({ context: 'jenkins', state, createdAt });
    const { machine, main, id, forge } = await babysat('gh', { checks: [status('FAILURE', '2026-11-01T00:00:00Z'), { id: 9, name: 'e2e', status: 'IN_PROGRESS' }], rollupState: 'PENDING' }, { turns });
    await main.api.invoke('sessions.fixMergeRequest', { id, problems: ['checks'] });
    await promptAfter(machine, 1);
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).status === 'waiting');
    forge({ checks: [status('FAILURE', '2026-11-01T01:00:00Z'), { id: 9, name: 'e2e', conclusion: 'SUCCESS' }] });
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);
    expect((await nextCard(main, id)).items).toEqual([{ kind: 'ci-failed', checks: [{ name: 'jenkins' }] }]);
  });

  it.each([
    ['gh', 'conflicts', {}, { conflicts: true }],
    ['glab', 'conflicts', {}, { conflicts: true }],
    ['gh', 'behind', { conflicts: false, behind: 'hidden' }, { conflicts: false, behind: true }],
  ] as const)('sends a rebase the Forge is still working out, Babysit not repeating it once it has: %s, %s', async (cli, problem, unknown, known) => {
    const { machine, main, id, forge } = await babysat(cli, unknown, { turns });
    await main.api.invoke('sessions.fixMergeRequest', { id, problems: [problem] });
    await promptAfter(machine, 1);
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).status === 'waiting');
    forge({ ...known, comments: [{ id: 1, author: 'bob', body: 'Please add a test', url: `${URLS[cli]}#c1` }] });
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);
    expect((await nextCard(main, id)).items).toMatchObject([{ kind: 'comment' }]);
  });

  it.each([
    ['conflicts', { conflicts: true }, 'has conflicts with its target branch `main`'],
    ['behind', { conflicts: false, behind: true }, 'is behind its target branch `main`'],
  ] as const)('asks for a rebase once, Babysit not repeating it: %s', async (problem, activity, said) => {
    const { machine, main, id } = await babysat('gh', activity, { turns });
    await main.api.invoke('sessions.fixMergeRequest', { id, problems: [problem] });
    expect(await promptAfter(machine, 1)).toContain(said);
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).status === 'waiting');
    await main.elapse(QUIET_WINDOW);
    expect(await cardsOf(main, id)).toEqual([]);
  });

  it.each(['success', 'canceled', 'manual', 'running'])('sends a GitLab job that failed in a pipeline that is %s', async (status) => {
    const { machine, main, id } = await babysat('glab', { pipeline: { id: 5, status, jobs: [{ id: 51, name: 'rspec', status: 'failed', url: 'https://ci/51' }] } }, { turns });
    await main.api.invoke('sessions.fixMergeRequest', { id, problems: ['checks'] });
    expect(await promptAfter(machine, 1)).toContain('   - rspec (https://ci/51)');
  });

  it.each(['running', 'canceled', 'manual', 'success'])('has Babysit report only the GitLab job that fails after one was sent from a pipeline that is %s', async (status) => {
    const job = (id: number, name: string, state = 'failed') => ({ id, name, status: state, url: `https://ci/${id}` });
    const { machine, main, id, forge } = await babysat('glab', { pipeline: { id: 5, status, jobs: [job(51, 'rspec'), job(52, 'e2e', 'canceled')] } }, { turns });
    await main.api.invoke('sessions.fixMergeRequest', { id, problems: ['checks'] });
    await promptAfter(machine, 1);
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).status === 'waiting');
    forge({ pipeline: { id: 5, status: 'failed', jobs: [job(51, 'rspec'), job(53, 'e2e', 'success')] } });
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);
    expect(await cardsOf(main, id)).toEqual([]);
    forge({ pipeline: { id: 5, status: 'failed', jobs: [job(51, 'rspec'), job(54, 'e2e')] } });
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);
    expect((await nextCard(main, id)).items).toEqual([{ kind: 'ci-failed', checks: [{ name: 'e2e', url: 'https://ci/54' }] }]);
  });

  it('has Babysit report only the check run again when several were sent', async () => {
    const lint = { id: 8, name: 'lint', conclusion: 'FAILURE', url: 'https://ci/8' };
    const { machine, main, id, forge } = await babysat('gh', { checks: [failing[0]!, lint] }, { turns });
    await main.api.invoke('sessions.fixMergeRequest', { id, problems: ['checks'] });
    await promptAfter(machine, 1);
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).status === 'waiting');
    forge({ checks: [failing[0]!, { ...lint, id: 9, url: 'https://ci/9' }] });
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);
    expect((await nextCard(main, id)).items).toEqual([{ kind: 'ci-failed', checks: [{ name: 'lint', url: 'https://ci/9' }] }]);
  });

  it('drops the failure Babysit was holding for a busy agent once only failures already sent are left', async () => {
    const e2e = { id: 9, name: 'e2e', conclusion: 'FAILURE', url: 'https://ci/9' };
    const { machine, main, id, forge } = await babysat('gh', { checks: [failing[0]!, { id: 9, name: 'e2e', status: 'IN_PROGRESS' }], rollupState: 'PENDING' }, { turns: [turns[0]!, { chunks: ['Fixing.'], hold: 'fix' }] });
    await main.api.invoke('sessions.fixMergeRequest', { id, problems: ['checks'] });
    await promptAfter(machine, 1);
    forge({ checks: [failing[0]!, e2e] });
    await pollNow(main, id);
    forge({ checks: [failing[0]!, { ...e2e, id: 10, conclusion: 'SUCCESS' }] });
    await pollNow(main, id);
    machine.release('fix');
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).status === 'waiting');
    await main.elapse(QUIET_WINDOW);
    expect(await cardsOf(main, id)).toEqual([]);
  });

  it("sends GitLab's conflict while GitLab checks again whether it can merge", async () => {
    const { machine, main, id, forge } = await babysat('glab', { conflicts: true }, { turns });
    forge({});
    await main.api.invoke('sessions.fixMergeRequest', { id, problems: ['conflicts'] });
    expect(await promptAfter(machine, 1)).toContain('has conflicts with its target branch `main`');
  });

  it('leaves out a conflict resolved since', async () => {
    const { machine, main, id, forge } = await babysat('gh', { conflicts: true, checks: failing }, { turns });
    forge({ conflicts: false, checks: failing });
    await main.api.invoke('sessions.fixMergeRequest', { id, problems: ['checks', 'conflicts'] });
    expect(await promptAfter(machine, 1)).not.toContain('rebase');
  });

  it("says so when GitLab's reviewers can't be read, sending nothing", async () => {
    const { machine, main, id } = await babysat('glab', { reviewersUnreadable: true }, { turns });
    await expect(main.api.invoke('sessions.fixMergeRequest', { id, problems: ['reviews'] })).rejects.toThrow("Loom couldn't read the reviews of !12");
    expect(prompts(machine)).toHaveLength(1);
  });

  it.skipIf(process.platform === 'win32')('repeats nothing a poll took in while the ask was still reading', async () => {
    const { machine, main, id, forge } = await babysat('glab', { conflicts: true }, { turns });
    const reviewers = machine.holdCommand('glab', 'api projects/acme%2Floom/merge_requests/12/reviewers');
    const fixing = main.api.invoke('sessions.fixMergeRequest', { id, problems: ['conflicts'] });
    await eventually(() => reviewers.held() || undefined);
    forge({ conflicts: true, comments: [{ id: 1, author: 'bob', body: 'Please add a test' }] });
    await main.api.invoke('sessions.check');
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).babysit?.reviews?.comments === 1);
    reviewers.release();
    await fixing;
    await promptAfter(machine, 1);
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).status === 'waiting');
    await main.elapse(QUIET_WINDOW);
    expect((await nextCard(main, id)).items).toMatchObject([{ excerpt: 'Please add a test' }]);
    forge({ conflicts: true, comments: [{ id: 1, author: 'bob', body: 'Please add a test' }, { id: 2, author: 'bob', body: 'And docs' }] });
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);
    expect((await nextCard(main, id, 2)).items).toMatchObject([{ excerpt: 'And docs' }]);
  });

  it('answers two asks at once with one prompt each, repeating nothing', async () => {
    const { machine, main, id } = await babysat('gh', { ...asked, checks: failing }, { turns });
    await Promise.all([main.api.invoke('sessions.fixMergeRequest', { id, problems: ['checks'] }), main.api.invoke('sessions.fixMergeRequest', { id, problems: ['reviews'] })]);
    await promptAfter(machine, 2);
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).status === 'waiting');
    await main.elapse(QUIET_WINDOW);
    expect(prompts(machine).slice(1).map((text) => text.includes('bob'))).toEqual([false, true]);
    expect(await cardsOf(main, id)).toEqual([]);
  });

  it('queues it while the agent works', async () => {
    const { machine, main, id } = await babysat('gh', { checks: failing }, { turns: [turns[0]!, { chunks: ['Working.'], hold: 'second' }, turns[1]!] });
    await main.api.invoke('sessions.send', { id, prompt: 'Something else' });
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).status === 'working');
    await main.api.invoke('sessions.fixMergeRequest', { id, problems: ['checks'] });
    expect((await now(main, id)).queue).toHaveLength(1);
    expect(prompts(machine)).toHaveLength(2);
    machine.release('second');
    expect(await promptAfter(machine, 2)).toContain('CI failed');
  });

  it('works with Babysit off, and does not repeat it once Babysit is back on', async () => {
    const { machine, main, id } = await babysat('gh', { ...asked, checks: failing }, { turns });
    await main.api.invoke('sessions.setBabysitting', { id, on: false });
    await main.api.invoke('sessions.fixMergeRequest', { id, problems: ['checks', 'reviews'] });
    expect(await promptAfter(machine, 1)).toContain('bob');
    expect((await now(main, id)).babysit).toBeUndefined();
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).status === 'waiting');
    await main.api.invoke('sessions.setBabysitting', { id, on: true });
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).babysit?.lastPollAt !== undefined);
    await main.elapse(QUIET_WINDOW);
    expect(await cardsOf(main, id)).toEqual([]);
  });

  it('refuses when the Merge request has none of the problems any more, sending nothing', async () => {
    const { machine, main, id, forge } = await babysat('gh', { checks: failing }, { turns });
    forge({ checks: [failing[1]!] });
    await expect(main.api.invoke('sessions.fixMergeRequest', { id, problems: ['checks'] })).rejects.toThrow('#12 has none of these problems any more.');
    expect(prompts(machine)).toHaveLength(1);
  });

  it("says so when the checks can't be read, sending nothing", async () => {
    const { machine, main, id } = await babysat('glab', { pipeline: { id: 5, status: 'failed', jobsUnreadable: true } }, { turns });
    await expect(main.api.invoke('sessions.fixMergeRequest', { id, problems: ['checks', 'reviews'] })).rejects.toThrow("Loom couldn't read the checks of !12");
    expect(prompts(machine)).toHaveLength(1);
  });

  it("sends GitLab's requested changes and unresolved threads", async () => {
    const { machine, main, id } = await babysat(
      'glab',
      {
        reviewers: ['erin'],
        requestedChanges: ['erin'],
        threads: [
          { id: 'd1', path: 'src/a.ts', line: 3, comments: [{ id: 51, author: 'erin', body: 'Off by one' }] },
          { id: 'd2', path: 'src/b.ts', line: 4, resolved: true, comments: [{ id: 52, author: 'erin', body: 'Typo' }] },
        ],
      },
      { turns },
    );
    await main.api.invoke('sessions.fixMergeRequest', { id, problems: ['reviews'] });
    expect((await promptAfter(machine, 1)).split('\n').slice(2, -2)).toEqual([`1. Review by erin, who requested changes (${URLS.glab})`, `2. Comment by erin on src/a.ts:3: "Off by one" (${URLS.glab}#note_51)`]);
  });
});

describe("a review older than Babysit's watch", () => {
  it('is offered, then sent once, and not again by Babysit', async () => {
    const { machine, main, id } = await babysat('gh', asked, { turns });
    expect((await now(main, id)).babysit!.olderReviewUrls).toEqual([review]);
    await main.elapse(QUIET_WINDOW);
    expect(await cardsOf(main, id)).toEqual([]);

    await main.api.invoke('sessions.fixMergeRequest', { id, problems: ['older-reviews'] });
    expect(await promptAfter(machine, 1)).toContain('1. Review by bob, who requested changes: "A few things"');
    expect((await now(main, id)).babysit!.olderReviewUrls).toBeUndefined();

    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).status === 'waiting');
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);
    expect((await now(main, id)).babysit!.olderReviewUrls).toBeUndefined();
    expect(await cardsOf(main, id)).toEqual([]);
    expect(prompts(machine)).toHaveLength(2);
  });

  it('stays offered when the agent could not take it, and Babysit still reports what is new', async () => {
    const { machine, main, id } = await babysat('gh', { ...asked, checks: failing }, { turns: [turns[0]!, { chunks: [{ permission: { toolCallId: 'p1', name: 'shell', title: 'rm -rf ../cache', kind: 'execute', locations: [{ path: '/tmp' }], rawInput: { command: 'rm -rf ../cache', cwd: '/tmp' } } }] }] });
    await main.api.invoke('sessions.send', { id, prompt: 'Clean up' });
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).waitingReason === 'approval');
    await expect(main.api.invoke('sessions.fixMergeRequest', { id, problems: ['checks', 'older-reviews'] })).rejects.toThrow('answer or dismiss it first');
    expect((await now(main, id)).babysit!.olderReviewUrls).toEqual([review]);

    await main.api.invoke('sessions.stop', { id });
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).waitingReason === 'stopped');
    await main.elapse(QUIET_WINDOW);
    expect((await nextCard(main, id)).items).toEqual([{ kind: 'ci-failed', checks: [{ name: 'test', url: 'https://ci/7' }] }]);
    expect(prompts(machine)).toHaveLength(2);
  });

  it('is offered when it only comments, unless its author approved since, and is not part of what still blocks', async () => {
    const said = (id: number, author: string, state: 'COMMENTED' | 'APPROVED') => ({ id, author, state, body: state === 'COMMENTED' ? 'Consider a cache' : '', url: `${URLS.gh}#r${id}` });
    const { machine, main, id } = await babysat('gh', { reviews: [...asked.reviews!, said(11, 'dan', 'COMMENTED'), said(12, 'eve', 'COMMENTED'), said(13, 'eve', 'APPROVED')], threads: asked.threads }, { turns });
    expect((await now(main, id)).babysit!.olderReviewUrls).toEqual([review, `${URLS.gh}#r11`]);
    await main.api.invoke('sessions.fixMergeRequest', { id, problems: ['reviews'] });
    expect(await promptAfter(machine, 1)).not.toContain('dan');
    expect((await now(main, id)).babysit!.olderReviewUrls).toEqual([`${URLS.gh}#r11`]);
  });

  it('is no longer offered once resolved, and a newer one never is', async () => {
    const { main, id, forge } = await babysat('gh', asked, { turns });
    forge({ reviews: [...asked.reviews!, { id: 5, author: 'bob', state: 'APPROVED', url: `${URLS.gh}#r5` }, { id: 6, author: 'dan', state: 'CHANGES_REQUESTED', body: 'New', url: `${URLS.gh}#r6` }], threads: [] });
    await pollNow(main, id);
    expect((await now(main, id)).babysit!.olderReviewUrls).toBeUndefined();
    await main.elapse(QUIET_WINDOW);
    expect((await nextCard(main, id)).items).toMatchObject([{ kind: 'review', author: 'dan' }]);
  });
});
