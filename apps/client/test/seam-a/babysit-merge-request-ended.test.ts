import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { git, ready, startMain, tempDir, until, waitFor, type MainHarness } from './harness';
import { URLS, BRANCH, MINUTE, babysat, sessionOf, graphql, endedCards, pollEnded } from './babysit';

const sessionNow = async (main: MainHarness, id: number) => sessionOf(await main.api.invoke('sessions.list'), id);

async function mergedAndDeleted() {
  const babysitting = await babysat('gh', {}, { worktree: true, turns: [{ chunks: ['Done.'] }], resumedTurns: [{ chunks: ['Back at it.'] }] });
  const { main, id, forge, checkout } = babysitting;
  await main.api.invoke('settings.set', { deleteMergedBranches: true });
  forge({ state: 'merged' });
  await pollEnded(main);
  await waitFor(main.api, 'transcript', (all) => endedCards(all).some((card) => card.branchDeleted === BRANCH), { sessionId: id });
  git(checkout, 'remote', 'set-url', 'origin', git(checkout, 'remote', 'get-url', 'mirror'));
  return babysitting;
}

function forgeDeletesBranchAfterLastFetch(checkout: string) {
  git(checkout, 'fetch', '--quiet', 'origin');
  git(git(checkout, 'remote', 'get-url', 'origin'), 'branch', '-D', BRANCH);
}

describe('a Merge request no longer open', () => {
  it('archives the Session once merged, saying so in its conversation, and stops being polled', async () => {
    const { machine, main, id, forge } = await babysat('gh');
    forge({ state: 'merged' });
    await pollEnded(main);

    const list = await waitFor(main.api, 'sessions', (sessions) => sessionOf(sessions, id).status === 'archived');
    expect(sessionOf(list, id)).toMatchObject({ mergeRequestState: 'merged', unread: false });
    const items = await waitFor(main.api, 'transcript', (all) => endedCards(all).length > 0, { sessionId: id });
    expect(endedCards(items)).toEqual([{ kind: 'merge-request-ended', id: expect.any(Number), number: 12, url: URLS.gh, state: 'merged', archived: true }]);

    const before = graphql(machine).length;
    await main.elapse(10 * MINUTE);
    expect(graphql(machine)).toHaveLength(before);
  });

  it('leaves alone a Session reopened after its Merge request merged while it was archived', async () => {
    const userDataDir = tempDir('loom-babysit-');
    const { machine, main, id, forge } = await babysat('gh', {}, { turns: [{ chunks: ['Done.'] }], resumedTurns: [{ chunks: ['Back at it.'] }], userDataDir });
    await main.api.invoke('sessions.archive', { id });
    forge({ state: 'merged' });

    await main.api.invoke('sessions.send', { id, prompt: 'One more thing' });
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).status === 'waiting');
    await pollEnded(main);
    await main.elapse(10 * MINUTE);

    expect(sessionOf(await main.api.invoke('sessions.list'), id)).toMatchObject({ status: 'waiting', mergeRequestState: 'merged' });
    expect(sessionOf(await main.api.invoke('sessions.list'), id).babysit).toBeUndefined();

    await main.close();
    const again = await startMain({ machine, userDataDir });
    await waitFor(again.api, 'environments', ready);
    await again.elapse(10 * MINUTE);
    expect(sessionOf(await again.api.invoke('sessions.list'), id)).toMatchObject({ status: 'waiting' });
    expect(sessionOf(await again.api.invoke('sessions.list'), id).babysit).toBeUndefined();
  });

  it('archives the Session once closed without merging, leaving it unread for the user to notice', async () => {
    const { main, id, forge } = await babysat('gh');
    await main.api.invoke('sessions.setUnread', { id, unread: false });
    forge({ state: 'closed' });
    await pollEnded(main);

    const list = await waitFor(main.api, 'sessions', (sessions) => sessionOf(sessions, id).status === 'archived' && sessionOf(sessions, id).unread);
    expect(sessionOf(list, id)).toMatchObject({ mergeRequestState: 'closed' });
    const items = await waitFor(main.api, 'transcript', (all) => endedCards(all).length > 0, { sessionId: id });
    expect(endedCards(items)).toEqual([{ kind: 'merge-request-ended', id: expect.any(Number), number: 12, url: URLS.gh, state: 'closed', archived: true }]);
  });

  it('puts a worktree Session with uncommitted changes in the Inbox instead, its worktree untouched', async () => {
    const { main, id, forge, path } = await babysat('gh', {}, { worktree: true });
    writeFileSync(join(path, 'README.md'), 'half done\n');
    forge({ state: 'merged' });
    await pollEnded(main);

    const list = await waitFor(main.api, 'sessions', (sessions) => sessionOf(sessions, id).waitingReason === 'unsaved-work');
    expect(sessionOf(list, id)).toMatchObject({ status: 'waiting', unread: true, mergeRequestState: 'merged' });
    const items = await waitFor(main.api, 'transcript', (all) => endedCards(all).length > 0, { sessionId: id });
    expect(endedCards(items)).toEqual([
      { kind: 'merge-request-ended', id: expect.any(Number), number: 12, url: URLS.gh, state: 'merged', archived: false, unsavedWork: { uncommitted: true, unpushedCommits: 0, detached: false }, branch: BRANCH, mergedHead: 'commit-1' },
    ]);
    expect(readFileSync(join(path, 'README.md'), 'utf8')).toBe('half done\n');

    await pollEnded(main);
    await main.elapse(10 * MINUTE);
    expect(endedCards(await waitFor(main.api, 'transcript', () => true, { sessionId: id }))).toHaveLength(1);
    expect(await sessionNow(main, id)).toMatchObject({ status: 'waiting', waitingReason: 'unsaved-work' });
  });

  it('puts a worktree Session with unpushed commits in the Inbox instead', async () => {
    const { machine, main, id, forge, path } = await babysat('gh', {}, { worktree: true });
    machine.commit(path, 'fix.txt', 'fixed\n');
    forge({ state: 'closed' });
    await pollEnded(main);

    await waitFor(main.api, 'sessions', (sessions) => sessionOf(sessions, id).waitingReason === 'unsaved-work');
    const items = await waitFor(main.api, 'transcript', (all) => endedCards(all).length > 0, { sessionId: id });
    expect(endedCards(items)[0]).toMatchObject({ state: 'closed', archived: false, unsavedWork: { uncommitted: false, unpushedCommits: 1 } });
    expect(existsSync(path)).toBe(true);
  });

  it('archives a worktree Session with nothing unsaved, removing its worktree', async () => {
    const { main, id, forge, path } = await babysat('gh', {}, { worktree: true });
    forge({ state: 'merged' });
    await pollEnded(main);

    await waitFor(main.api, 'sessions', (sessions) => sessionOf(sessions, id).status === 'archived');
    expect(existsSync(path)).toBe(false);
  });

  it('waits for the run going to end before archiving', async () => {
    const { machine, main, id, forge } = await babysat('gh', {}, { turns: [{ chunks: ['Done.'] }, { chunks: ['Working.'], hold: 'second' }] });
    await main.api.invoke('sessions.send', { id, prompt: 'Carry on' });
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Working.'), { sessionId: id });
    forge({ state: 'merged' });
    await pollEnded(main);
    await waitFor(main.api, 'sessions', (sessions) => sessionOf(sessions, id).mergeRequestState === 'merged');
    await main.elapse(0);
    expect(await sessionNow(main, id)).toMatchObject({ status: 'working' });

    machine.release('second');
    await waitFor(main.api, 'sessions', (sessions) => sessionOf(sessions, id).status === 'archived');
  });

  it.skipIf(process.platform === 'win32')('waits for a running User command to end before archiving', async () => {
    const { main, id, forge } = await babysat('gh');
    await main.api.invoke('sessions.runUserCommand', { id, command: 'while [ ! -f done.txt ]; do :; done' });
    forge({ state: 'merged' });
    await pollEnded(main);
    await waitFor(main.api, 'sessions', (sessions) => sessionOf(sessions, id).mergeRequestState === 'merged');
    await main.elapse(0);
    expect(await sessionNow(main, id)).toMatchObject({ status: 'working', runningUserCommands: 1 });

    await main.api.invoke('sessions.runUserCommand', { id, command: ': > done.txt' });
    await waitFor(main.api, 'transcript', (items) => items.every((i) => i.kind !== 'user-command' || i.ended), { sessionId: id });
    await pollEnded(main);
    await waitFor(main.api, 'sessions', (sessions) => sessionOf(sessions, id).status === 'archived');
  });

  it('archives a Session whose run, going when it merged, ends on the default branch', async () => {
    const { machine, main, id, forge, checkout } = await babysat('gh', {}, { turns: [{ chunks: ['Done.'] }, { chunks: ['Working.'], hold: 'second' }] });
    await main.api.invoke('sessions.send', { id, prompt: 'Carry on' });
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Working.'), { sessionId: id });
    forge({ state: 'merged' });
    await pollEnded(main);
    await waitFor(main.api, 'sessions', (sessions) => sessionOf(sessions, id).mergeRequestState === 'merged');
    git(checkout, 'checkout', '--quiet', 'main');

    machine.release('second');
    await waitFor(main.api, 'sessions', (sessions) => sessionOf(sessions, id).status === 'archived');
    const items = await waitFor(main.api, 'transcript', (all) => endedCards(all).length > 0, { sessionId: id });
    expect(endedCards(items)[0]).toMatchObject({ number: 12, state: 'merged', archived: true });
  });

  it('archives after a restart a Session whose Merge request ended while its run went on', async () => {
    const { machine, main, id, forge } = await babysat('gh', {}, { userDataDir: tempDir('loom-babysit-'), turns: [{ chunks: ['Done.'] }, { chunks: ['Working.'], hold: 'second' }] });
    await main.api.invoke('sessions.send', { id, prompt: 'Carry on' });
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Working.'), { sessionId: id });
    forge({ state: 'merged' });
    await pollEnded(main);
    await waitFor(main.api, 'sessions', (sessions) => sessionOf(sessions, id).mergeRequestState === 'merged');
    await main.close();

    const again = await startMain({ machine, userDataDir: main.userDataDir, now: main.clock.now() });
    await waitFor(again.api, 'environments', ready);
    await waitFor(again.api, 'sessions', (sessions) => sessionOf(sessions, id).status === 'archived');
  });

  it("archives a checkout Session whatever its checkout holds", async () => {
    const { main, id, forge, checkout } = await babysat('gh');
    writeFileSync(join(checkout, 'README.md'), 'half done\n');
    forge({ state: 'merged' });
    await pollEnded(main);

    await waitFor(main.api, 'sessions', (sessions) => sessionOf(sessions, id).status === 'archived');
    expect(readFileSync(join(checkout, 'README.md'), 'utf8')).toBe('half done\n');
  });
});

describe('reopening a Session whose branch was deleted', () => {
  it("brings its branch back from origin's", async () => {
    const { main, id, checkout, path } = await mergedAndDeleted();

    expect(await main.api.invoke('sessions.unarchive', { id })).toEqual({ reopened: true });
    expect(existsSync(path)).toBe(true);
    expect(git(path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(BRANCH);
    expect(git(checkout, 'rev-parse', '--abbrev-ref', `${BRANCH}@{upstream}`)).toBe(`origin/${BRANCH}`);
  });

  it("asks first when origin hasn't it either, then starts fresh on the branch from the default one", async () => {
    const { main, id, checkout, path } = await mergedAndDeleted();
    forgeDeletesBranchAfterLastFetch(checkout);

    expect(await main.api.invoke('sessions.unarchive', { id })).toEqual({ reopened: false, branchGone: BRANCH });
    expect(await sessionNow(main, id)).toMatchObject({ status: 'archived' });
    expect(existsSync(path)).toBe(false);

    expect(await main.api.invoke('sessions.unarchive', { id, startFresh: true })).toEqual({ reopened: true });
    expect(await sessionNow(main, id)).toMatchObject({ status: 'waiting', branch: BRANCH, workingCopy: { kind: 'worktree', path } });
    expect(git(path, 'rev-parse', 'HEAD')).toBe(git(checkout, 'rev-parse', 'origin/main'));
  });

  it('asks the same of a message sent to it, which waits for the answer', async () => {
    const { main, id, checkout } = await mergedAndDeleted();
    forgeDeletesBranchAfterLastFetch(checkout);

    expect(await main.api.invoke('sessions.send', { id, prompt: 'One more thing' })).toEqual({ sent: false, branchGone: BRANCH });
    expect(await sessionNow(main, id)).toMatchObject({ status: 'archived' });

    expect(await main.api.invoke('sessions.send', { id, prompt: 'One more thing', startFresh: true })).toEqual({ sent: true });
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Back at it.'), { sessionId: id });
  });
});

describe('reopening a Session whose Merge request is open', () => {
  it.skipIf(process.platform === 'win32')('refuses to archive it again while it is being reopened, its worktree back', async () => {
    const { machine, main, id, path } = await babysat('gh', {}, { worktree: true });
    await main.api.invoke('sessions.archive', { id });
    const { held, release } = machine.holdCommand('gh', 'pr view');

    const reopened = main.api.invoke('sessions.unarchive', { id });
    await until(held);
    await expect(main.api.invoke('sessions.archive', { id })).rejects.toThrow('This Session is being reopened.');
    release();

    expect(await reopened).toEqual({ reopened: true });
    expect(await sessionNow(main, id)).toMatchObject({ status: 'waiting' });
    expect(existsSync(path)).toBe(true);
  });
});
