import { describe, expect, it } from 'vitest';
import { startMain, tempDir, waitFor, type MainHarness } from './harness';
import type { ReviewThread } from '../../src/shared/api';
import { URLS, MINUTE, QUIET_WINDOW, babysat, sessionOf, pollAfter, cardsOf, nextCard, pollNow, infoCards, graphql } from './babysit';

const threadsWhere = (main: MainHarness, id: number, predicate: (threads: ReviewThread[]) => boolean = () => true) => waitFor(main.api, 'reviewThreads', predicate, { sessionId: id });

describe('Babysit on GitHub', () => {
  it('treats what was there at link time as seen, and wakes the Session for a new comment after the quiet window', async () => {
    const { main, id, forge } = await babysat('gh', { comments: [{ id: 1, author: 'alice', body: 'Old news', url: `${URLS.gh}#c1` }] });
    expect(await cardsOf(main, id)).toEqual([]);

    forge({ comments: [{ id: 1, author: 'alice', body: 'Old news', url: `${URLS.gh}#c1` }, { id: 2, author: 'bob', body: 'Please add a test', url: `${URLS.gh}#c2` }] });
    await pollAfter(main, id, 3 * MINUTE);
    expect(await cardsOf(main, id)).toEqual([]);
    expect(sessionOf(await main.api.invoke('sessions.list'), id).waitingReason).toBe('finished');

    await main.elapse(QUIET_WINDOW);
    const card = await nextCard(main, id);
    expect(card).toEqual({ kind: 'feedback', id: card.id, number: 12, url: URLS.gh, state: 'new', items: [{ kind: 'comment', author: 'bob', excerpt: 'Please add a test', url: `${URLS.gh}#c2` }] });
    const session = await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).waitingReason === 'feedback');
    expect(sessionOf(session, id)).toMatchObject({ status: 'waiting', unread: true });
  });

  it('notifies the new feedback, once desktop notifications of it are on', async () => {
    const { main, id, forge } = await babysat('gh');
    await main.api.invoke('settings.set', { notifications: { feedback: true } });
    forge({ comments: [{ id: 2, author: 'bob', body: 'Please add a test', url: `${URLS.gh}#c2` }] });
    await pollAfter(main, id, 3 * MINUTE);
    await main.elapse(QUIET_WINDOW);
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).waitingReason === 'feedback');

    expect(main.notifications.map(({ title, body }) => ({ title, body }))).toEqual([{ title: 'Fix the login bug', body: 'loom: New feedback on its Merge request' }]);
  });
});

describe('what counts as feedback', () => {
  it("ignores the user's own comments and counts bots", async () => {
    const { main, id, forge } = await babysat('gh');
    forge({ comments: [{ id: 1, author: 'OctoCat', body: 'Pushed a fix', url: `${URLS.gh}#c1` }, { id: 2, author: 'codecov', body: 'Coverage fell', url: `${URLS.gh}#c2` }] });
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);

    expect((await nextCard(main, id)).items).toEqual([{ kind: 'comment', author: 'codecov', excerpt: 'Coverage fell', url: `${URLS.gh}#c2` }]);
  });

  it('makes one item of a review and its inline comments', async () => {
    const { main, id, forge } = await babysat('gh');
    const url = `${URLS.gh}#r1`;
    forge({ reviews: [{ id: 1, author: 'alice', state: 'CHANGES_REQUESTED', body: 'Needs work', url, comments: [{ path: 'src/a.ts', line: 10, body: 'Off by one', url: `${url}-a` }, { path: 'src/b.ts', originalLine: 4, body: 'Rename', url: `${url}-b` }] }] });
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);

    expect((await nextCard(main, id)).items).toEqual([
      { kind: 'review', author: 'alice', verdict: 'changes-requested', excerpt: 'Needs work', url, comments: [{ path: 'src/a.ts', line: 10, excerpt: 'Off by one', url: `${url}-a` }, { path: 'src/b.ts', line: 4, excerpt: 'Rename', url: `${url}-b` }] },
    ]);
  });

  it('shows an approval as an info card, without waking the Session', async () => {
    const { main, id, forge } = await babysat('gh');
    forge({ reviews: [{ id: 1, author: 'alice', state: 'APPROVED', url: `${URLS.gh}#r1` }] });
    await pollNow(main, id);

    const items = await waitFor(main.api, 'transcript', (list) => infoCards(list).length === 1, { sessionId: id });
    expect(infoCards(items)).toEqual([{ kind: 'feedback-info', id: expect.any(Number), event: 'approved', author: 'alice', url: `${URLS.gh}#r1` }]);
    await main.elapse(QUIET_WINDOW);
    expect(sessionOf(await main.api.invoke('sessions.list'), id).waitingReason).toBe('finished');
    expect(await cardsOf(main, id)).toEqual([]);
  });

  it("counts others' reviews and comments for the Glance strip, changes requested while a reviewer's latest verdict asks for them", async () => {
    const { main, id, forge } = await babysat('gh');
    expect(sessionOf(await main.api.invoke('sessions.list'), id).babysit!.reviews).toEqual({ reviews: 0, comments: 0, changesRequested: false });

    forge({
      reviews: [
        { id: 1, author: 'alice', state: 'CHANGES_REQUESTED', body: 'Needs work', url: `${URLS.gh}#r1` },
        { id: 2, author: 'alice', state: 'COMMENTED', body: 'And this', url: `${URLS.gh}#r2` },
        { id: 3, author: 'octocat', state: 'COMMENTED', body: 'My own', url: `${URLS.gh}#r3` },
      ],
      comments: [{ id: 4, author: 'bob', body: 'Nice', url: `${URLS.gh}#c4` }],
    });
    await pollNow(main, id);
    expect(sessionOf(await main.api.invoke('sessions.list'), id).babysit!.reviews).toEqual({ reviews: 2, comments: 1, changesRequested: true });

    forge({
      reviews: [
        { id: 1, author: 'alice', state: 'CHANGES_REQUESTED', body: 'Needs work', url: `${URLS.gh}#r1` },
        { id: 5, author: 'alice', state: 'APPROVED', url: `${URLS.gh}#r5` },
      ],
    });
    await pollNow(main, id);
    expect(sessionOf(await main.api.invoke('sessions.list'), id).babysit!.reviews).toEqual({ reviews: 2, comments: 0, changesRequested: false });
  });

  it('counts failing checks and conflicts that were there at link time, but not a green CI', async () => {
    const { main, id } = await babysat('gh', { conflicts: true, checks: [{ id: 7, name: 'test', conclusion: 'FAILURE', url: 'https://ci/7' }, { id: 8, name: 'lint', conclusion: 'SUCCESS' }] });
    await main.elapse(QUIET_WINDOW);

    expect((await nextCard(main, id)).items).toEqual([{ kind: 'ci-failed', checks: [{ name: 'test', url: 'https://ci/7' }] }, { kind: 'conflicts', target: 'main' }]);
    expect(infoCards(await waitFor(main.api, 'transcript', () => true, { sessionId: id }))).toEqual([]);
  });

  it('reports a conflict once, and again if it comes back after being resolved', async () => {
    const { main, id, forge } = await babysat('gh', { conflicts: false });
    forge({ conflicts: true });
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);
    await nextCard(main, id);
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);
    expect(await cardsOf(main, id)).toHaveLength(1);

    forge({ conflicts: false });
    await pollNow(main, id);
    forge({ conflicts: true });
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);
    expect((await nextCard(main, id, 2)).items).toEqual([{ kind: 'conflicts', target: 'main' }]);
  });

  it('reports a branch GitHub won\'t merge until it is brought up to date with its target', async () => {
    const { main, id, forge } = await babysat('gh', { conflicts: false });
    forge({ conflicts: false, behind: true, target: 'develop' });
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);

    expect((await nextCard(main, id)).items).toEqual([{ kind: 'behind', target: 'develop' }]);
  });

  it('reports a branch behind once, and again if it falls behind after being brought up to date', async () => {
    const { main, id, forge } = await babysat('gh', { conflicts: false });
    forge({ conflicts: false, behind: true });
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);
    await nextCard(main, id);
    // GitHub's BLOCKED, on a review, may be hiding a BEHIND: it is no sign the branch was brought up to date.
    forge({ conflicts: false, behind: 'hidden' });
    await pollNow(main, id);
    forge({ conflicts: false, behind: true });
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);

    forge({ conflicts: false, behind: false, target: 'develop' });
    await pollNow(main, id);
    forge({ conflicts: false, behind: true, target: 'develop' });
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);
    expect((await nextCard(main, id, 2)).items).toEqual([{ kind: 'behind', target: 'develop' }]);
  });

  it('reports a branch behind again once a push has brought it up to date, though GitHub never said so', async () => {
    const { main, id, forge } = await babysat('gh', { conflicts: false });
    forge({ conflicts: false, behind: true });
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);
    await nextCard(main, id);
    forge({ conflicts: false, behind: 'hidden', oid: 'commit-2' });
    await pollNow(main, id);
    forge({ conflicts: false, behind: true, oid: 'commit-2', target: 'develop' });
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);

    expect((await nextCard(main, id, 2)).items).toEqual([{ kind: 'behind', target: 'develop' }]);
  });

  it("doesn't report a branch behind that conflicts, nor one brought up to date before the quiet window ends", async () => {
    const { main, id, forge } = await babysat('gh', { conflicts: false });
    forge({ conflicts: true, behind: true });
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);
    expect((await nextCard(main, id)).items).toEqual([{ kind: 'conflicts', target: 'main' }]);

    forge({ conflicts: false, behind: false });
    await pollNow(main, id);
    forge({ conflicts: false, behind: true });
    await pollNow(main, id);
    forge({ conflicts: false, behind: false });
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);
    expect(await cardsOf(main, id)).toHaveLength(1);
  });
});

describe('batching', () => {
  it('restarts the quiet window with each new item, and gives one card', async () => {
    const pending = { id: 2, name: 'e2e', status: 'IN_PROGRESS' };
    const comment = (n: number) => ({ id: n, author: 'bob', body: `Note ${n}`, url: `${URLS.gh}#c${n}` });
    const { main, id, forge } = await babysat('gh', { checks: [pending] });

    forge({ checks: [pending], comments: [comment(1)] });
    await pollAfter(main, id, MINUTE);
    forge({ checks: [pending], comments: [comment(1), comment(2)] });
    await pollAfter(main, id, MINUTE);
    await pollAfter(main, id, MINUTE);
    expect(await cardsOf(main, id)).toEqual([]);

    await main.elapse(MINUTE);
    const card = await nextCard(main, id);
    expect(card.items.map((i) => i.kind === 'comment' && i.excerpt)).toEqual(['Note 1', 'Note 2']);
    expect(await cardsOf(main, id)).toHaveLength(1);
  });

  it('holds feedback while the agent works, and gives it once the run has settled', async () => {
    const { machine, main, id, forge } = await babysat('gh', {}, { turns: [{ chunks: ['Done.'] }, { chunks: ['Working.'], hold: 'second' }] });
    await main.api.invoke('sessions.send', { id, prompt: 'Carry on' });
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Working.'), { sessionId: id });

    forge({ comments: [{ id: 1, author: 'bob', body: 'Hello', url: `${URLS.gh}#c1` }] });
    await pollNow(main, id);
    await main.elapse(QUIET_WINDOW);
    expect(sessionOf(await main.api.invoke('sessions.list'), id).status).toBe('working');
    expect(await cardsOf(main, id)).toEqual([]);

    machine.release('second');
    await nextCard(main, id);
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).waitingReason === 'feedback');
  });
});

describe('review threads, as notes on the diff', () => {
  const others = { author: 'alice', body: 'Off by one', url: `${URLS.gh}#t1`, createdAt: '2026-11-01T10:00:00Z' };
  const oneThread = { threads: [{ id: 'PRRT_1', path: 'src/a.ts', line: 10, comments: [others] }] };

  it("publishes each open thread others wrote in, with its file, line and comments, on the Session's own topic", async () => {
    const { main, id } = await babysat('gh', {
      threads: [
        { id: 'PRRT_1', path: 'src/a.ts', line: 10, code: 'const a = 1;', changesRequested: true, comments: [others, { author: 'octocat', body: 'Fixed?', url: `${URLS.gh}#t1r` }] },
        { id: 'PRRT_2', path: 'src/b.ts', line: 4, side: 'old', comments: [{ author: 'bob', body: 'Why remove it?', url: `${URLS.gh}#t2` }] },
        { id: 'PRRT_3', path: 'src/c.ts', line: 1, outdated: true, canResolve: false, comments: [{ author: 'bob', body: 'Old news', url: `${URLS.gh}#t3` }] },
        { id: 'PRRT_4', path: 'src/d.ts', line: 2, resolved: true, comments: [{ author: 'bob', body: 'Done', url: `${URLS.gh}#t4` }] },
        { id: 'PRRT_5', path: 'src/e.ts', line: 2, comments: [{ author: 'octocat', body: 'Note to self', url: `${URLS.gh}#t5` }] },
      ],
    });

    expect(await threadsWhere(main, id)).toEqual([
      {
        id: 'PRRT_1',
        path: 'src/a.ts',
        line: 10,
        side: 'new',
        code: 'const a = 1;',
        changesRequested: true,
        comments: [
          { author: 'alice', body: 'Off by one', at: Date.parse('2026-11-01T10:00:00Z'), url: `${URLS.gh}#t1` },
          { author: 'octocat', body: 'Fixed?', url: `${URLS.gh}#t1r` },
        ],
        canResolve: true,
      },
      { id: 'PRRT_2', path: 'src/b.ts', line: 4, side: 'old', comments: [{ author: 'bob', body: 'Why remove it?', url: `${URLS.gh}#t2` }], canResolve: true },
      { id: 'PRRT_3', path: 'src/c.ts', side: 'new', comments: [{ author: 'bob', body: 'Old news', url: `${URLS.gh}#t3` }], canResolve: false },
    ]);
  });

  it('keeps the comments off the sessions topic, which every view gets on any change to any Session', async () => {
    const { main, id } = await babysat('gh', oneThread);
    expect((await threadsWhere(main, id)).map((t) => t.id)).toEqual(['PRRT_1']);
    const session = sessionOf(await waitFor(main.api, 'sessions', () => true), id);
    expect(session.babysit).not.toHaveProperty('threads');
    expect(JSON.stringify(session)).not.toContain('Off by one');
  });

  it('publishes no threads while the Session is not watched, and again once it is', async () => {
    const { main, id } = await babysat('gh', oneThread);
    await threadsWhere(main, id, (threads) => threads.length === 1);

    await main.api.invoke('sessions.setBabysitting', { id, on: false });
    await threadsWhere(main, id, (threads) => threads.length === 0);
    await main.api.invoke('sessions.setBabysitting', { id, on: true });
    await threadsWhere(main, id, (threads) => threads.length === 1);

    await main.api.invoke('sessions.archive', { id });
    await threadsWhere(main, id, (threads) => threads.length === 0);
  });

  it('serves the threads kept from the last poll after a restart', async () => {
    const userDataDir = tempDir('loom-babysit-');
    const first = await babysat('gh', oneThread, { userDataDir });
    await first.main.close();
    const main = await startMain({ machine: first.machine, userDataDir });
    expect((await threadsWhere(main, first.id)).map((t) => t.id)).toEqual(['PRRT_1']);
  });

  it("drops a deleted Session's threads, telling those listening there are none", async () => {
    const { main, id } = await babysat('gh', oneThread);
    const seen: ReviewThread[][] = [];
    main.api.subscribe('reviewThreads', (threads) => seen.push(threads), { sessionId: id });
    expect(await main.api.invoke('sessions.delete', { id, discard: true })).toEqual({ deleted: true });
    expect(seen.at(-1)).toEqual([]);
    expect(() => main.api.subscribe('reviewThreads', () => {}, { sessionId: id })).toThrow(/unknown Session/);
  });

  it('replies to and resolves a thread on GitHub, then reads the Merge request again', async () => {
    const { machine, main, id } = await babysat('gh', oneThread);

    await main.api.invoke('sessions.replyToReviewThread', { id, thread: 'PRRT_1', body: '  Good catch:\nfixed in a & b  ' });
    const mutation = graphql(machine).find((args) => args.some((a) => a.includes('addPullRequestReviewThreadReply')))!;
    expect(mutation).toEqual(expect.arrayContaining(['--hostname', 'github.com', 'thread=PRRT_1', '-F', expect.stringMatching(/^body=@.*loom-replies\/[\w-]+\.md$/)]));
    // The reply goes in a file: an argument with a newline or an & wouldn't pass through cmd.exe whole.
    expect(mutation.filter((arg) => /[\n&]/.test(arg))).toEqual([]);
    const replied = await threadsWhere(main, id, (threads) => threads[0]?.comments.length === 2);
    expect(replied[0]!.comments[1]).toMatchObject({ author: 'octocat', body: 'Good catch:\nfixed in a & b' });

    await main.api.invoke('sessions.resolveReviewThread', { id, thread: 'PRRT_1' });
    expect(graphql(machine).some((args) => args.some((a) => a.includes('resolveReviewThread')) && args.includes('thread=PRRT_1'))).toBe(true);
    await threadsWhere(main, id, (threads) => threads.length === 0);
    await main.elapse(QUIET_WINDOW);
    expect(await cardsOf(main, id)).toEqual([]);
  });

  it('reads threads from GitLab discussions, and replies to and resolves them through glab, in the working copy', async () => {
    const { machine, main, id, checkout } = await babysat('glab', {
      comments: [{ id: 1, author: 'carol', body: 'Overall fine' }],
      threads: [
        { id: 'abc123', path: 'lib/a.rb', line: 3, comments: [{ id: 7, author: 'carol', body: 'Rename it', createdAt: '2026-11-01T10:00:00Z' }] },
        { id: 'def456', path: 'lib/b.rb', line: 8, side: 'old', comments: [{ id: 8, author: 'dave', body: 'Keep this' }] },
        { id: 'fed789', path: 'lib/c.rb', line: 1, resolved: true, comments: [{ id: 9, author: 'dave', body: 'Done' }] },
      ],
    });
    expect(await threadsWhere(main, id)).toEqual([
      { id: 'abc123', path: 'lib/a.rb', line: 3, side: 'new', comments: [{ author: 'carol', body: 'Rename it', at: Date.parse('2026-11-01T10:00:00Z'), url: `${URLS.glab}#note_7` }], canResolve: true },
      { id: 'def456', path: 'lib/b.rb', line: 8, side: 'old', comments: [{ author: 'dave', body: 'Keep this', url: `${URLS.glab}#note_8` }], canResolve: true },
    ]);

    await main.api.invoke('sessions.replyToReviewThread', { id, thread: 'abc123', body: 'Renamed' });
    await main.api.invoke('sessions.resolveReviewThread', { id, thread: 'def456' });
    const invocations = machine.forgeCliInvocations('glab');
    const discussion = 'projects/acme%2Floom/merge_requests/12/discussions';
    const reply = invocations.findIndex((args) => args[1] === `${discussion}/abc123/notes`);
    expect(invocations[reply]).toEqual(['api', `${discussion}/abc123/notes`, '--method', 'POST', '-F', expect.stringMatching(/^body=@.*loom-replies\/[\w-]+\.md$/)]);
    expect(invocations).toContainEqual(['api', `${discussion}/def456`, '--method', 'PUT', '-F', 'resolved=true']);
    expect(machine.forgeCliCwds('glab')[reply]).toBe(checkout);
    const after = await threadsWhere(main, id, (threads) => threads.length === 1 && threads[0]!.comments.length === 2);
    expect(after[0]!.comments[1]).toMatchObject({ author: 'octocat', body: 'Renamed' });
  });

  it('refuses an empty reply, a thread the Forge lacks or that names no thread, and an archived Session', async () => {
    const { main, id } = await babysat('gh', oneThread);
    await expect(main.api.invoke('sessions.replyToReviewThread', { id, thread: 'PRRT_1', body: '  ' })).rejects.toThrow('The reply is empty.');
    await expect(main.api.invoke('sessions.resolveReviewThread', { id, thread: 'PRRT_9' })).rejects.toThrow('Could not resolve to a node');
    await expect(main.api.invoke('sessions.resolveReviewThread', { id, thread: '../../merge' })).rejects.toThrow("isn't a review thread");
    await main.api.invoke('sessions.archive', { id });
    await expect(main.api.invoke('sessions.resolveReviewThread', { id, thread: 'PRRT_1' })).rejects.toThrow('archived');
  });
});
