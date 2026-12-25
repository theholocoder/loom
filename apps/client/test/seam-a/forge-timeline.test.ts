import { describe, expect, it } from 'vitest';
import { session, startMain, tempMachine, waitFor } from './harness';
import type { ForgeCliScript } from './machine';
import type { TimelineEntry } from '../../src/shared/api';
import { GITHUB, GITLAB, machineOn, mr, pr, withSession } from './merge-requests';

const at = (minute: number) => `2026-11-01T10:${String(minute).padStart(2, '0')}:00Z`;
const ms = (minute: number) => Date.parse(at(minute));

describe('the timeline of an issue', () => {
  const read = async (kind: 'github' | 'gitlab', url: string, script: Partial<NonNullable<ForgeCliScript['issues']>[number]>, machine = tempMachine()) => {
    const host = new URL(url).host;
    machine.installForgeCli(kind === 'github' ? 'gh' : 'glab', { signedInHosts: [host], issues: [{ number: 12, url, title: 'Flaky login', body: '', ...script }] });
    const main = await startMain({ machine });
    await waitFor(main.api, 'environments', (envs) => envs.find((e) => e.id === 'native')?.state === 'connected');
    await main.api.invoke('forge.myIssues');
    return main.api.invoke('forge.issueTimeline', { account: { kind, host, user: 'octocat', environmentId: 'native' }, repository: 'acme/api', number: 12 });
  };

  it("reads GitHub's events as short sentences, with links to what they name, one for changes made in a row", async () => {
    const by = (__typename: string, minute: number, login = 'alice') => ({ __typename, createdAt: at(minute), actor: { login } });
    const pull = (number: number, nameWithOwner: string) => ({ __typename: 'PullRequest', number, title: 'Fix it', url: `https://github.com/${nameWithOwner}/pull/${number}`, repository: { nameWithOwner } });

    const timeline = await read('github', 'https://github.com/acme/api/issues/12', {
      timeline: [
        { ...by('LabeledEvent', 1), label: { name: 'bug' } },
        { ...by('LabeledEvent', 1), label: { name: 'sso' } },
        { ...by('LabeledEvent', 2, 'bob'), label: { name: 'p1' } },
        { ...by('AssignedEvent', 3), assignee: { login: 'bob' } },
        { ...by('CrossReferencedEvent', 4), willCloseTarget: true, source: pull(13, 'acme/api') },
        { ...by('CrossReferencedEvent', 5), willCloseTarget: false, source: pull(4, 'acme/web') },
        { ...by('ClosedEvent', 6), actor: null, closer: pull(13, 'acme/api') },
      ],
    });

    expect(timeline).toEqual({
      entries: [
        { type: 'event', kind: 'label', actor: 'alice', text: 'added the labels bug, sso', at: ms(1) },
        { type: 'event', kind: 'label', actor: 'bob', text: 'added the label p1', at: ms(2) },
        { type: 'event', kind: 'people', actor: 'alice', text: 'assigned bob', at: ms(3) },
        { type: 'event', kind: 'mention', actor: 'alice', text: 'linked a pull request that closes this:', link: { label: '#13 Fix it', url: 'https://github.com/acme/api/pull/13' }, at: ms(4) },
        { type: 'event', kind: 'mention', actor: 'alice', text: 'mentioned this in', link: { label: 'acme/web#4 Fix it', url: 'https://github.com/acme/web/pull/4' }, at: ms(5) },
        { type: 'event', kind: 'closed', actor: 'ghost', text: 'closed this with', link: { label: '#13 Fix it', url: 'https://github.com/acme/api/pull/13' }, at: ms(6) },
      ],
    });
  });

  const page = 'https://gitlab.example.org/acme/api/-/issues/12';
  const system = (id: number, body: string, minute: number) => ({ id, author: 'alice', body, createdAt: at(minute), system: true });

  it("nests GitLab's replies, and reads its own notes and its label, milestone and state events as one timeline", async () => {
    const timeline = await read('gitlab', page, {
      comments: [
        system(1, 'assigned to @bob', 1),
        { id: 2, author: 'bob', body: 'Which browser?', createdAt: at(3), replies: [{ id: 3, author: 'alice', body: 'Firefox', createdAt: at(20) }] },
        system(4, 'mentioned in merge request !13', 4),
        system(5, 'mentioned in merge request web!4', 5),
        system(6, 'mentioned in issue other/group/app#9', 6),
        system(7, 'mentioned in commit 402b06fc04abfe01ea8cff2989c5471ba0349d46', 7),
        system(8, '<p>changed title from <code class="idiff">Login <span class="idiff left">&amp; out</span></code> to <code class="idiff">Login</code></p>', 8),
        system(9, 'changed title from **List<String>** to **Map<K, V>**', 9),
      ],
      resourceEvents: {
        label: [
          { created_at: at(2), user: { username: 'alice' }, action: 'add', label: { name: 'bug' } },
          { created_at: at(2), user: { username: 'alice' }, action: 'add', label: { name: 'sso' } },
          { created_at: at(2), user: { username: 'alice' }, action: 'add', label: null },
        ],
        milestone: [{ created_at: at(10), user: { username: 'bob' }, action: 'add', milestone: { title: 'v2' } }],
        state: [{ created_at: at(11), user: { username: 'bob' }, state: 'closed' }],
      },
    });

    const event = (kind: string, minute: number, text: string, actor = 'alice') => ({ type: 'event', kind, actor, text, at: ms(minute) });
    expect(timeline).toEqual({
      entries: [
        event('people', 1, 'assigned to @bob'),
        event('label', 2, 'added the labels bug, sso'),
        { type: 'comment', author: 'bob', body: 'Which browser?', at: ms(3), url: `${page}#note_2`, replies: [{ author: 'alice', body: 'Firefox', at: ms(20), url: `${page}#note_3` }] },
        { ...event('mention', 4, 'mentioned in merge request'), link: { label: '!13', url: 'https://gitlab.example.org/acme/api/-/merge_requests/13' } },
        { ...event('mention', 5, 'mentioned in merge request'), link: { label: 'web!4', url: 'https://gitlab.example.org/acme/web/-/merge_requests/4' } },
        { ...event('mention', 6, 'mentioned in issue'), link: { label: 'other/group/app#9', url: 'https://gitlab.example.org/other/group/app/-/issues/9' } },
        event('title', 8, 'changed title from “Login & out” to “Login”'),
        event('title', 9, 'changed title from “List<String>” to “Map<K, V>”'),
        event('milestone', 10, 'added this to the milestone v2', 'bob'),
        event('closed', 11, 'closed this', 'bob'),
      ],
    });
  });

  it.each([
    ['changed title from **Support `{-**-}` [globs](x)** to **Support `{+src/**+}` [globs](x)**'],
    ['<p>changed title from <code class="idiff">Support `<span class="idiff left right deletion">**</span>` [globs](x)</code> to <code class="idiff">Support `<span class="idiff left right addition">src/**</span>` [globs](x)</code></p>'],
  ])("keeps the markup of a title GitLab says changed: %s", async (body) => {
    const { entries } = await read('gitlab', page, { comments: [system(1, body, 1)] });

    expect(entries).toEqual([expect.objectContaining({ kind: 'title', text: 'changed title from “Support `**` [globs](x)” to “Support `src/**` [globs](x)”' })]);
  });

  it('still reads the comments when GitLab refuses its label, milestone and state events', async () => {
    const timeline = await read('gitlab', page, { comments: [{ id: 2, author: 'bob', body: 'Which browser?' }], resourceEventsFail: true });

    expect(timeline).toEqual({ entries: [expect.objectContaining({ type: 'comment', body: 'Which browser?' })], missing: 'unread' });
  });

  it('starts another event for the same change made over an hour later', async () => {
    const label = (name: string, createdAt: string) => ({ __typename: 'LabeledEvent', createdAt, actor: { login: 'alice' }, label: { name } });

    const { entries } = await read('github', 'https://github.com/acme/api/issues/12', { timeline: [label('bug', '2026-01-05T10:00:00Z'), label('sso', '2026-01-05T10:30:00Z'), label('urgent', '2026-06-01T10:00:00Z')] });

    expect(entries.map((entry) => entry.type === 'event' && entry.text)).toEqual(['added the labels bug, sso', 'added the label urgent']);
  });

  it('shows what GitHub gives of a timeline it refuses a part of, leaving out what it hides', async () => {
    const hidden = { __typename: 'CrossReferencedEvent', createdAt: at(1), actor: { login: 'alice' }, willCloseTarget: false, source: null };

    const timeline = await read('github', 'https://github.com/acme/api/issues/12', { timeline: [hidden], comments: [{ id: 1, author: 'bob', body: 'Seen it too.' }], timelineFails: 'partly' });

    expect(timeline).toEqual({ entries: [expect.objectContaining({ type: 'comment', body: 'Seen it too.' })], missing: 'unread' });
  });

  it('links a project of another group on a GitLab served under a path', async () => {
    const { entries } = await read('gitlab', 'https://gitlab.example.org/git/acme/api/-/issues/12', { comments: [system(1, 'mentioned in issue other/app#9', 1)] });

    expect(entries).toEqual([expect.objectContaining({ link: { label: 'other/app#9', url: 'https://gitlab.example.org/git/other/app/-/issues/9' } })]);
  });

  const numbered = (count: number, body = '') => Array.from({ length: count }, (_, n) => ({ id: n + 1, author: 'bob', body: `${n + 1} ${body}` }));
  const numbersOf = (entries: TimelineEntry[]) => entries.map((entry) => (entry.type === 'comment' ? parseInt(entry.body) : undefined));

  it.each([
    ['github', 'https://github.com/acme/api/issues/12'],
    ['gitlab', page],
  ] as const)('reads a busy issue in smaller pages when one is more than Loom can read: %s', async (kind, url) => {
    const comments = numbered(105, 'x'.repeat(100_000));

    const timeline = await read(kind, url, { comments });

    expect(numbersOf(timeline.entries)).toEqual(comments.map(({ id }) => id));
    expect(timeline.missing).toBeUndefined();
  });

  it("reads past a GitLab page that lacks what the user can't see", async () => {
    const comments = numbered(250).map((comment) => ({ ...comment, hidden: comment.id === 7 }));

    const { entries, missing } = await read('gitlab', page, { comments });

    expect(entries).toHaveLength(249);
    expect(numbersOf(entries).at(-1)).toBe(250);
    expect(missing).toBeUndefined();
  });

  it("reads only the latest pages of a very busy GitLab issue, and says so", async () => {
    const { entries, missing } = await read('gitlab', page, { comments: numbered(1030) });

    expect([numbersOf(entries)[0], numbersOf(entries).at(-1)]).toEqual([601, 1030]);
    expect(missing).toBe('older');
  });

  it('shows a new reply to a GitLab discussion older than those read, on its own', async () => {
    const [first, ...others] = numbered(1030);
    const reply = { id: 5000, author: 'alice', body: 'Still happens', createdAt: '2026-12-01T00:00:00Z' };

    const { entries } = await read('gitlab', page, { comments: [{ ...first!, replies: [reply] }, ...others] });

    expect(entries.at(-1)).toMatchObject({ type: 'comment', author: 'alice', body: 'Still happens' });
    expect(entries).toHaveLength(431);
  });

  it('reads the newest notes of a very busy GitLab issue in smaller pages too', async () => {
    const { entries, missing } = await read('gitlab', page, { comments: numbered(300, 'x'.repeat(100_000)) });

    expect(numbersOf(entries).at(-1)).toBe(300);
    expect(missing).toBe('older');
  });

  it.each([
    ['github', 'https://github.com/acme/api/issues/12', (id: number) => id > 150],
    ['gitlab', page, (id: number) => id <= 100 || id > 150],
  ] as const)('keeps the pages it read when another fails: %s', async (kind, url, kept) => {
    const { entries, missing } = await read(kind, url, { comments: numbered(250), timelineFails: 'older' });

    expect(numbersOf(entries).sort((a, b) => a! - b!)).toEqual(numbered(250).map(({ id }) => id).filter(kept));
    expect(missing).toBe('unread');
  });

  it('says why GitHub refuses it, rather than that there is no such issue', async () => {
    await expect(read('github', 'https://github.com/acme/api/issues/12', { timelineFails: 'refused' })).rejects.toThrow('SAML enforcement');
  });

  it("reads a transferred GitHub issue's timeline where it now is", async () => {
    const machine = tempMachine();
    const { entries } = await read('github', 'https://github.com/acme/web/issues/40', { number: 40, transferredFrom: 12, comments: [{ id: 1, author: 'bob', body: 'Seen it too.' }] }, machine);

    expect(entries).toEqual([expect.objectContaining({ body: 'Seen it too.' })]);
    expect(machine.forgeCliInvocations('gh').at(-1)).toEqual(expect.arrayContaining(['owner=acme', 'name=web', 'number=40']));
  });
});

describe('the timeline of a Merge request', () => {
  const onMergeRequest = async (cli: 'gh' | 'glab', script: Partial<NonNullable<ForgeCliScript['mergeRequests']>[number]>) => {
    const place = cli === 'gh' ? { number: 12, url: pr(12) } : { number: 87, url: mr(87) };
    const { machine, checkout } = machineOn(cli, cli === 'gh' ? GITHUB : GITLAB, { mergeRequests: [{ ...place, branch: 'loom/fix-login', ...script }] });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === place.number));
    return { main, id };
  };

  const review = (id: number, replyTo?: string) => ({ id, author: 'alice', state: 'COMMENTED' as const, url: `${pr(12)}#r${id}`, submittedAt: at(5), comments: [{ path: 'src/a.ts', line: 3, body: `${id}`, url: `${pr(12)}#c${id}`, createdAt: at(5), ...(replyTo ? { replyTo } : {}) }] });

  it("nests GitHub's replies under the review comment they answer, their authors still reviewers, and splits its commits where a review came in", async () => {
    const commit = (oid: string, minute: number) => ({ __typename: 'PullRequestCommit', commit: { oid, committedDate: at(minute), author: { name: 'Octo Cat', user: { login: 'octocat' } } } });
    const root = `${pr(12)}#c1`;
    const { main, id } = await onMergeRequest('gh', {
      reviews: [
        { id: 1, author: 'alice', state: 'COMMENTED', url: `${pr(12)}#r1`, submittedAt: at(5), comments: [{ path: 'src/a.ts', line: 3, body: 'Off by one', url: root, createdAt: at(5) }] },
        { id: 2, author: 'bob', state: 'COMMENTED', url: `${pr(12)}#r2`, submittedAt: at(6), comments: [{ path: 'src/a.ts', line: 3, body: 'Agreed', url: `${pr(12)}#c2`, createdAt: at(6), replyTo: root }, { path: 'src/a.ts', line: 3, body: 'Twice', url: `${pr(12)}#c4`, createdAt: at(6), replyTo: root }] },
        { id: 3, author: 'carol', state: 'COMMENTED', url: `${pr(12)}#r3`, submittedAt: at(7), comments: [{ path: 'src/b.ts', line: 1, body: 'Fixed', url: `${pr(12)}#c3`, createdAt: at(7), replyTo: root }] },
      ],
      timeline: [
        commit('a', 1),
        commit('b', 2),
        { ...commit('c', 3), createdAt: at(8) },
        { __typename: 'MergedEvent', createdAt: at(9), actor: { login: 'alice' }, mergeRefName: 'main' },
        { __typename: 'ClosedEvent', createdAt: at(9), actor: { login: 'alice' }, closer: null },
      ],
    });

    const { reviewers } = await main.api.invoke('sessions.mergeRequest', { id });
    const { entries } = await main.api.invoke('sessions.mergeRequestTimeline', { id });

    expect(entries.flatMap((entry) => (entry.type === 'review' ? [{ author: entry.author, comments: entry.comments.map(({ body, replies }) => [body, ...replies.map((reply) => `${reply.author}: ${reply.body}`)]) }] : []))).toEqual([
      { author: 'alice', comments: [['Off by one', 'bob: Agreed', 'bob: Twice', 'carol: Fixed']] },
    ]);
    expect(reviewers).toEqual(['alice', 'bob', 'carol']);
    expect(entries.map((entry) => (entry.type === 'review' ? { review: entry.author } : entry))).toEqual([
      { type: 'event', kind: 'commits', actor: 'octocat', text: 'added 2 commits', at: ms(1) },
      { review: 'alice' },
      { type: 'event', kind: 'commits', actor: 'octocat', text: 'added 1 commit', at: ms(3) },
      { type: 'event', kind: 'merged', actor: 'alice', text: 'merged this into main', at: ms(9) },
    ]);
  });

  it('nests a reply under a comment of a review over 100 reviews before it, and keeps a thread whose first comment was deleted', async () => {
    const { main, id } = await onMergeRequest('gh', {
      reviews: [review(1), ...Array.from({ length: 98 }, (_, n) => review(n + 2, `${pr(12)}#c1`)), review(200, `${pr(12)}#deleted`), ...Array.from({ length: 101 }, (_, n) => review(n + 300))],
    });

    const { entries } = await main.api.invoke('sessions.mergeRequestTimeline', { id });

    expect(entries[0]).toMatchObject({ type: 'review', url: `${pr(12)}#r1`, comments: [{ replies: { length: 98 } }] });
    expect(entries.filter((entry) => entry.type === 'comment')).toEqual([expect.objectContaining({ body: '200', path: 'src/a.ts' })]);
    expect(entries).toHaveLength(103);
  });

  it("says the latest replies of a thread are left out when it has more than GitHub gives at once", async () => {
    const reviews = Array.from({ length: 102 }, (_, n) => review(n, n ? `${pr(12)}#c0` : undefined));
    const { main, id } = await onMergeRequest('gh', { reviews });

    expect(await main.api.invoke('sessions.mergeRequestTimeline', { id })).toMatchObject({ entries: [{ comments: [{ replies: { length: 99 } }] }], missing: 'replies' });
  });

  it("still shows the reviews when GitHub doesn't give their replies", async () => {
    const comments = [{ path: 'src/a.ts', line: 3, body: 'Off by one', url: `${pr(12)}#c1`, createdAt: at(5) }];
    const { main, id } = await onMergeRequest('gh', { updatedAt: at(9), timelineFails: 'threads', reviews: [{ id: 1, author: 'alice', state: 'COMMENTED', url: `${pr(12)}#r1`, submittedAt: at(5), comments }] });

    expect(await main.api.invoke('sessions.mergeRequestTimeline', { id })).toEqual({ entries: [expect.objectContaining({ type: 'review', comments: [expect.objectContaining({ body: 'Off by one', replies: [] })] })], missing: 'unread', updatedAt: ms(9) });
  });

  it("still shows the discussions when GitLab doesn't give the reviewers", async () => {
    const { main, id } = await onMergeRequest('glab', { updatedAt: at(9), reviewersUnreadable: true, comments: [{ id: 1, author: 'erin', body: 'Nice', createdAt: at(1) }] });

    expect(await main.api.invoke('sessions.mergeRequestTimeline', { id })).toEqual({ entries: [expect.objectContaining({ type: 'comment', body: 'Nice' })], missing: 'unread', updatedAt: ms(9) });
  });

  it('fails alone, the rest of the pull request still read', async () => {
    const { main, id } = await onMergeRequest('gh', { title: 'Fix the login bug', timelineFails: 'all' });

    expect(await main.api.invoke('sessions.mergeRequest', { id })).toMatchObject({ title: 'Fix the login bug' });
    await expect(main.api.invoke('sessions.mergeRequestTimeline', { id })).rejects.toThrow('Something went wrong');
  });

  it("nests GitLab's replies, and dates an approval by its event rather than showing both", async () => {
    const { main, id } = await onMergeRequest('glab', {
      approvedBy: ['erin'],
      comments: [
        { id: 1, author: 'erin', body: 'Off by one', path: 'lib/a.rb', line: 2, createdAt: at(1), replies: [{ id: 2, author: 'dave', body: 'Fixed', createdAt: at(2) }] },
        { id: 3, author: 'frank', body: 'approved this merge request', system: true, createdAt: at(3) },
        { id: 4, author: 'erin', body: 'approved this merge request', system: true, createdAt: at(4) },
      ],
    });

    const { entries } = await main.api.invoke('sessions.mergeRequestTimeline', { id });

    expect(entries).toEqual([
      { type: 'comment', author: 'erin', body: 'Off by one', path: 'lib/a.rb', line: 2, at: ms(1), url: `${mr(87)}#note_1`, replies: [{ author: 'dave', body: 'Fixed', at: ms(2), url: `${mr(87)}#note_2` }] },
      { type: 'event', kind: 'review', actor: 'frank', text: 'approved this merge request', at: ms(3) },
      { type: 'review', author: 'erin', verdict: 'approved', body: '', at: ms(4), url: mr(87), comments: [] },
    ]);
  });
});
