import { describe, expect, it } from 'vitest';
import { waitFor } from './harness';
import { readCiOf } from '../../src/shared/api';
import { URLS, MINUTE, PENDING_CI_POLL, QUIET_WINDOW, babysat, sessionOf, pollAfter, cardsOf, nextCard, pollNow, infoCards, graphql } from './babysit';

describe('the polling rhythm and CI', () => {
  it('polls every 3 minutes with no CI pending, every 30 seconds while some is, and reports CI only once it has all finished', async () => {
    const running = { id: 2, name: 'e2e', status: 'IN_PROGRESS' };
    const failed = { id: 1, name: 'unit', conclusion: 'FAILURE', url: 'https://ci/1' };
    const { machine, main, id, forge } = await babysat('gh');

    const before = graphql(machine).length;
    await main.elapse(MINUTE);
    expect(graphql(machine)).toHaveLength(before);

    forge({ checks: [failed, running] });
    await pollAfter(main, id, 2 * MINUTE);
    expect(sessionOf(await main.api.invoke('sessions.list'), id).babysit!.ci).toMatchObject({ status: 'pending' });
    await main.elapse(QUIET_WINDOW);
    expect(await cardsOf(main, id)).toEqual([]);

    forge({ checks: [failed, { ...running, status: 'COMPLETED', conclusion: 'SUCCESS' }] });
    await main.api.invoke('sessions.check');
    await waitFor(main.api, 'sessions', (list) => readCiOf(sessionOf(list, id).babysit!.ci)?.status === 'failed');
    await main.elapse(QUIET_WINDOW);
    const card = await nextCard(main, id);
    expect(card.items).toEqual([{ kind: 'ci-failed', checks: [{ name: 'unit', url: 'https://ci/1' }] }]);
    expect(card.ci).toBe('failed');
  });

  it('polls 30 seconds after a poll that saw CI pending', async () => {
    const { main, id } = await babysat('gh', { checks: [{ id: 2, name: 'e2e', status: 'QUEUED' }] });
    await pollAfter(main, id, PENDING_CI_POLL);
    expect(sessionOf(await main.api.invoke('sessions.list'), id).babysit!.ci).toMatchObject({ status: 'pending' });
  });

  it('counts CI as pending while GitHub does, even with every check it lists finished', async () => {
    const { main, id } = await babysat('gh', { rollupState: 'PENDING', checks: [{ id: 1, name: 'unit', conclusion: 'FAILURE' }] });
    expect(sessionOf(await main.api.invoke('sessions.list'), id).babysit!.ci).toMatchObject({ status: 'pending' });
    await main.elapse(QUIET_WINDOW);
    expect(await cardsOf(main, id)).toEqual([]);
  });

  it('reports a re-run that fails again, and a green card when one finally passes', async () => {
    const failing = (job: number) => ({ pipeline: { id: 77, status: 'failed', failedJobs: [{ id: job, name: 'rspec', url: `https://ci/${job}` }] } });
    const { main, id, forge } = await babysat('glab', failing(501));
    await main.elapse(QUIET_WINDOW);
    await nextCard(main, id);

    forge(failing(502));
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);
    expect((await nextCard(main, id, 2)).items).toEqual([{ kind: 'ci-failed', checks: [{ name: 'rspec', url: 'https://ci/502' }] }]);

    forge({ pipeline: { id: 77, status: 'success' } });
    await pollNow(main, id);
    const items = await waitFor(main.api, 'transcript', (list) => infoCards(list).length === 1, { sessionId: id });
    expect(infoCards(items)).toEqual([{ kind: 'feedback-info', id: expect.any(Number), event: 'ci-passed', url: URLS.glab }]);
  });

  it('shows a green CI as an info card, once', async () => {
    const { main, id, forge } = await babysat('gh', { checks: [{ id: 2, name: 'e2e', status: 'IN_PROGRESS' }] });
    forge({ checks: [{ id: 2, name: 'e2e', conclusion: 'SUCCESS' }] });
    await pollAfter(main, id, PENDING_CI_POLL);
    await pollNow(main, id);

    const items = await waitFor(main.api, 'transcript', (list) => infoCards(list).length > 0, { sessionId: id });
    expect(infoCards(items)).toEqual([{ kind: 'feedback-info', id: expect.any(Number), event: 'ci-passed', url: URLS.gh }]);
    expect(sessionOf(await main.api.invoke('sessions.list'), id).waitingReason).toBe('finished');
  });
});

describe('a failed poll', () => {
  it('shows only as stale, and clears with the next poll that works', async () => {
    const { main, id, forge } = await babysat('gh');
    forge({}, { offline: true });
    await main.elapse(3 * MINUTE);
    const stale = await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).babysit!.stale);
    expect(sessionOf(stale, id)).toMatchObject({ status: 'waiting', waitingReason: 'finished' });
    expect(await cardsOf(main, id)).toEqual([]);

    forge({});
    await main.elapse(3 * MINUTE);
    await waitFor(main.api, 'sessions', (list) => !sessionOf(list, id).babysit!.stale);
  });
});

describe('the arguments of a poll', () => {
  // A CLI installed as a .cmd shim runs through cmd.exe, which stops at a newline and splits at an &.
  it.each(['gh', 'glab'] as const)('are ones cmd.exe passes on whole, for %s', async (cli) => {
    const { machine } = await babysat(cli, { pipeline: { id: 77, status: 'failed', failedJobs: [{ id: 501, name: 'rspec', url: 'https://ci/job' }] } });
    expect(machine.forgeCliInvocations(cli).flat().filter((arg) => /[\n&]/.test(arg))).toEqual([]);
  });
});

describe('Babysit on GitLab', () => {
  it('reads notes, approvals, the pipeline and conflicts through glab, in the checkout', async () => {
    const pipeline = { id: 77, status: 'running' };
    const { machine, main, id, forge, checkout } = await babysat('glab', { pipeline, comments: [{ id: 1, author: 'carol', body: 'Seen', url: '' }] });
    expect(sessionOf(await main.api.invoke('sessions.list'), id).babysit!.ci).toMatchObject({ status: 'pending' });

    forge({
      pipeline: { id: 77, status: 'failed', failedJobs: [{ id: 501, name: 'rspec', url: 'https://ci/job' }] },
      conflicts: true,
      approvedBy: ['dave', 'octocat'],
      comments: [
        { id: 1, author: 'carol', body: 'Seen', url: '' },
        { id: 2, author: 'carol', body: 'On the code', path: 'lib/a.rb', line: 3 },
        { id: 3, author: 'gitlab', body: 'added 1 commit', system: true },
        { id: 4, author: 'octocat', body: 'My own' },
      ],
    });
    await pollAfter(main, id, PENDING_CI_POLL);
    await main.elapse(QUIET_WINDOW);

    const card = await nextCard(main, id);
    expect(card.items).toEqual([
      { kind: 'comment', author: 'carol', path: 'lib/a.rb', line: 3, excerpt: 'On the code', url: `${URLS.glab}#note_2` },
      { kind: 'ci-failed', checks: [{ name: 'rspec', url: 'https://ci/job' }] },
      { kind: 'conflicts', target: 'main' },
    ]);
    const items = await waitFor(main.api, 'transcript', (list) => infoCards(list).length === 1, { sessionId: id });
    expect(infoCards(items)).toEqual([{ kind: 'feedback-info', id: expect.any(Number), event: 'approved', author: 'dave', url: URLS.glab }]);
    const invocations = machine.forgeCliInvocations('glab');
    const at = invocations.findIndex((args) => args[0] === 'api' && args[1] === 'user');
    expect(machine.forgeCliCwds('glab')[at]).toBe(checkout);
  });

  it("takes in the rest while the pipeline's jobs can't be read, its CI neither passed nor gone", async () => {
    const { main, id, forge } = await babysat('glab', { pipeline: { id: 77, status: 'success' } });
    expect(sessionOf(await main.api.invoke('sessions.list'), id).babysit!.ci).toMatchObject({ status: 'passed' });

    forge({ pipeline: { id: 78, status: 'success', jobsUnreadable: true }, comments: [{ id: 2, author: 'carol', body: 'Please add a test' }] });
    await pollAfter(main, id, 3 * MINUTE);
    const unread = sessionOf(await main.api.invoke('sessions.list'), id).babysit!;
    expect(unread).toMatchObject({ stale: false, ci: { error: expect.stringContaining("it wasn't found, or you don't have access to it") } });
    await main.elapse(QUIET_WINDOW);
    const card = await nextCard(main, id);
    expect(card.items).toMatchObject([{ kind: 'comment', author: 'carol' }]);
    expect(card.ci).toBeUndefined();
    expect(infoCards(await waitFor(main.api, 'transcript', () => true, { sessionId: id }))).toEqual([]);

    forge({ pipeline: { id: 78, status: 'success' } });
    await pollNow(main, id);
    const read = sessionOf(await main.api.invoke('sessions.list'), id).babysit!;
    expect(read.ci).toMatchObject({ status: 'passed' });
  });

  it("still tells of a failed pipeline whose jobs can't be read any more", async () => {
    const { main, id, forge } = await babysat('glab', { pipeline: { id: 77, status: 'running' } });
    forge({ pipeline: { id: 77, status: 'failed', failedJobs: [{ id: 501, name: 'rspec', url: 'https://ci/job' }] } });
    await pollNow(main, id);
    forge({ pipeline: { id: 77, status: 'failed', jobsUnreadable: true } });
    await pollNow(main, id);

    await main.elapse(QUIET_WINDOW);
    expect((await nextCard(main, id)).items).toEqual([{ kind: 'ci-failed', checks: [{ name: 'rspec', url: 'https://ci/job' }] }]);
  });

  it("sees a Merge request merged while its pipeline's jobs can't be read", async () => {
    const { main, id, forge } = await babysat('glab');
    forge({ state: 'merged', pipeline: { id: 77, status: 'success', jobsUnreadable: true } });
    await main.elapse(3 * MINUTE);
    const list = await waitFor(main.api, 'sessions', (all) => sessionOf(all, id).mergeRequestState === 'merged');
    expect(sessionOf(list, id).mergeRequestState).toBe('merged');
  });

  it('reports a branch GitLab says needs a rebase onto its target branch', async () => {
    const { main, id, forge } = await babysat('glab', { conflicts: false });
    forge({ conflicts: false, behind: true, target: 'develop' });
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);

    expect((await nextCard(main, id)).items).toEqual([{ kind: 'behind', target: 'develop' }]);
  });
});

describe('the CI checks of a Merge request', () => {
  it('lists every check GitHub has, however far along, with its link', async () => {
    const { main, id } = await babysat('gh', {
      checks: [
        { id: 1, name: 'unit', conclusion: 'FAILURE', url: 'https://ci/1' },
        { id: 2, name: 'lint', conclusion: 'SUCCESS', url: 'https://ci/2' },
        { id: 3, name: 'docs', conclusion: 'SKIPPED' },
        { id: 4, name: 'e2e', status: 'IN_PROGRESS', url: 'https://ci/4' },
        { id: 5, name: 'old', conclusion: 'CANCELLED' },
        { context: 'codecov', state: 'SUCCESS', url: 'https://ci/6' },
      ],
    });

    expect(sessionOf(await main.api.invoke('sessions.list'), id).babysit).toMatchObject({
      ci: {
        status: 'pending',
        checks: [
          { name: 'unit', state: 'failed', url: 'https://ci/1' },
          { name: 'lint', state: 'passed', url: 'https://ci/2' },
          { name: 'docs', state: 'passed' },
          { name: 'e2e', state: 'pending', url: 'https://ci/4' },
          { name: 'old', state: 'not-run' },
          { name: 'codecov', state: 'passed', url: 'https://ci/6' },
        ],
      },
    });
  });

  it('lists every job of the pipeline on GitLab, finished or not', async () => {
    const jobs = [
      { id: 1, name: 'lint', status: 'success', url: 'https://ci/1' },
      { id: 2, name: 'rspec', status: 'running', url: 'https://ci/2' },
      { id: 3, name: 'deploy', status: 'manual', url: 'https://ci/3' },
    ];
    const { main, id } = await babysat('glab', { pipeline: { id: 77, status: 'running', jobs } });

    expect(sessionOf(await main.api.invoke('sessions.list'), id).babysit).toMatchObject({
      ci: {
        status: 'pending',
        checks: [
          { name: 'lint', state: 'passed', url: 'https://ci/1' },
          { name: 'rspec', state: 'pending', url: 'https://ci/2' },
          { name: 'deploy', state: 'not-run', url: 'https://ci/3' },
        ],
      },
    });
  });

  it('follows the checks from poll to poll', async () => {
    const { main, id, forge } = await babysat('gh', { checks: [{ id: 1, name: 'unit', status: 'QUEUED' }] });
    expect(sessionOf(await main.api.invoke('sessions.list'), id).babysit!.ci).toMatchObject({ checks: [{ name: 'unit', state: 'pending' }] });

    forge({ checks: [{ id: 1, name: 'unit', conclusion: 'SUCCESS' }] });
    await pollAfter(main, id, PENDING_CI_POLL);
    expect(sessionOf(await main.api.invoke('sessions.list'), id).babysit!.ci).toMatchObject({ checks: [{ name: 'unit', state: 'passed' }] });
  });
});
