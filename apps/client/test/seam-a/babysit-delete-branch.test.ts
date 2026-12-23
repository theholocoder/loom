import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { git, until, waitFor } from './harness';
import { URLS, BRANCH, babysat, sessionOf, endedCards, pollEnded } from './babysit';

const hasBranch = (checkout: string, name: string) => git(checkout, 'branch', '--list', name) !== '';
const branchErrors = (error: { mock: { calls: unknown[][] } }) => error.mock.calls.filter(([said]) => String(said).startsWith('could not delete the merged branch'));

describe('Delete branch when merged', () => {
  afterEach(() => vi.restoreAllMocks());

  it('keeps the local branch of a merged Session by default', async () => {
    const { main, id, forge, checkout } = await babysat('gh', {}, { worktree: true });
    forge({ state: 'merged' });
    await pollEnded(main);

    await waitFor(main.api, 'sessions', (sessions) => sessionOf(sessions, id).status === 'archived');
    expect(hasBranch(checkout, BRANCH)).toBe(true);
  });

  it('deletes the local branch once its Session is archived on merge, saying so in its conversation', async () => {
    const { main, id, forge, checkout } = await babysat('gh', {}, { worktree: true });
    await main.api.invoke('settings.set', { deleteMergedBranches: true });
    const deleting = waitFor(main.api, 'sessions', (sessions) => sessionOf(sessions, id).archiving?.done === 3);
    const ended = waitFor(main.api, 'sessions', (sessions) => sessionOf(sessions, id).archiving?.done === 4);
    forge({ state: 'merged' });
    await pollEnded(main);

    const during = sessionOf(await deleting, id);
    expect(during).toMatchObject({ status: 'archived', archiving: { steps: ['unsaved-work', 'stop-agent', 'remove-worktree', 'delete-branch'] } });
    await ended;
    const items = await waitFor(main.api, 'transcript', (all) => endedCards(all).length > 0, { sessionId: id });
    expect(endedCards(items)[0]).toMatchObject({ state: 'merged', archived: true, branchDeleted: BRANCH });
    expect(hasBranch(checkout, BRANCH)).toBe(false);
    expect(await waitFor(main.api, 'cleanupNotice', (notice) => notice !== null)).toEqual({ kind: 'branch-deleted', sessionId: id, branch: BRANCH });
  });

  it.skipIf(process.platform === 'win32')('keeps a merged Session being archived while it deletes the branch, archived again meanwhile', async () => {
    const { machine, main, id, forge, checkout } = await babysat('gh', {}, { worktree: true });
    await main.api.invoke('settings.set', { deleteMergedBranches: true });
    const { held, release } = machine.holdCommand('git', `branch -D ${BRANCH}`);
    forge({ state: 'merged' });
    const polled = pollEnded(main);
    await until(held);

    const again = main.api.invoke('sessions.archive', { id }).then((result) => ({ result, branchKept: hasBranch(checkout, BRANCH) }));
    await expect(main.api.invoke('sessions.delete', { id })).rejects.toThrow('This Session is being archived.');
    release();

    expect(await again).toEqual({ result: { archived: true }, branchKept: false });
    await polled;
    const items = await waitFor(main.api, 'transcript', (all) => endedCards(all).length > 0, { sessionId: id });
    expect(endedCards(items)[0]).toMatchObject({ archived: true, branchDeleted: BRANCH });
  });

  it('keeps the branch and the worktree another Session still works in, logging no error', async () => {
    const { main, id, forge, checkout, path, projectId } = await babysat('gh', {}, { worktree: true });
    await main.api.invoke('settings.set', { deleteMergedBranches: true });
    const other = await main.api.invoke('sessions.create', { projectId, workingCopy: 'worktree', existing: { worktree: path }, prompt: 'Also this' });
    await waitFor(main.api, 'sessions', (sessions) => sessionOf(sessions, other.id).status === 'waiting' && !!sessionOf(sessions, other.id).mergeRequest);
    await main.api.invoke('sessions.setBabysitting', { id: other.id, on: false });
    const error = vi.spyOn(console, 'error');
    forge({ state: 'merged' });
    await pollEnded(main);

    const items = await waitFor(main.api, 'transcript', (all) => endedCards(all).length > 0, { sessionId: id });
    expect(endedCards(items)[0]).toMatchObject({ state: 'merged', archived: true, branch: BRANCH });
    expect(endedCards(items)[0]).not.toHaveProperty('branchDeleted');
    const sessions = await main.api.invoke('sessions.list');
    expect(sessionOf(sessions, id)).toMatchObject({ status: 'archived', archiving: { steps: ['stop-agent'], done: 1 } });
    expect(sessionOf(sessions, other.id).status).toBe('waiting');
    expect(hasBranch(checkout, BRANCH)).toBe(true);
    expect(existsSync(path)).toBe(true);
    expect(branchErrors(error)).toEqual([]);
  });

  it("keeps the branch a worktree Loom didn't make has checked out, logging no error", async () => {
    const { main, id, forge, checkout } = await babysat('gh', {}, { worktree: true });
    await main.api.invoke('settings.set', { deleteMergedBranches: true });
    git(checkout, 'worktree', 'add', '--quiet', '--force', join(checkout, '..', 'elsewhere'), BRANCH);
    const error = vi.spyOn(console, 'error');
    forge({ state: 'merged' });
    await pollEnded(main);

    const items = await waitFor(main.api, 'transcript', (all) => endedCards(all).length > 0, { sessionId: id });
    expect(endedCards(items)[0]).toMatchObject({ state: 'merged', archived: true, branch: BRANCH });
    expect(endedCards(items)[0]).not.toHaveProperty('branchDeleted');
    expect(sessionOf(await main.api.invoke('sessions.list'), id).archiving).toMatchObject({ steps: ['unsaved-work', 'stop-agent', 'remove-worktree'], done: 3 });
    expect(hasBranch(checkout, BRANCH)).toBe(true);
    expect(branchErrors(error)).toEqual([]);
  });

  it('logs a deletion that fails for another reason', async () => {
    const { main, id, forge, checkout } = await babysat('gh', {}, { worktree: true });
    await main.api.invoke('settings.set', { deleteMergedBranches: true });
    writeFileSync(join(checkout, '.git', 'refs', 'heads', `${BRANCH}.lock`), '');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    forge({ state: 'merged' });
    await pollEnded(main);

    const items = await waitFor(main.api, 'transcript', (all) => endedCards(all).length > 0, { sessionId: id });
    expect(endedCards(items)[0]).not.toHaveProperty('branchDeleted');
    expect(hasBranch(checkout, BRANCH)).toBe(true);
    expect(branchErrors(error)).toHaveLength(1);
  });

  it('deletes the kept branch when the user says so from the card', async () => {
    const { main, id, forge, checkout } = await babysat('gh', {}, { worktree: true });
    forge({ state: 'merged' });
    await pollEnded(main);
    const items = await waitFor(main.api, 'transcript', (all) => endedCards(all).length > 0, { sessionId: id });
    const card = endedCards(items)[0]!;
    expect(card).toMatchObject({ state: 'merged', archived: true, branch: BRANCH });
    expect(card).not.toHaveProperty('branchDeleted');

    await main.api.invoke('sessions.deleteEndedBranch', { id, itemId: card.id });

    expect(hasBranch(checkout, BRANCH)).toBe(false);
    const after = await waitFor(main.api, 'transcript', (all) => endedCards(all)[0]?.branchDeleted === BRANCH, { sessionId: id });
    expect(endedCards(after)).toHaveLength(1);
  });

  it('refuses to delete the branch of a Session held open by unsaved work, until it is archived', async () => {
    const { main, id, forge, checkout, path } = await babysat('gh', {}, { worktree: true });
    writeFileSync(join(path, 'README.md'), 'half done\n');
    forge({ state: 'merged' });
    await pollEnded(main);
    const items = await waitFor(main.api, 'transcript', (all) => endedCards(all).length > 0, { sessionId: id });
    const card = endedCards(items)[0]!;

    await expect(main.api.invoke('sessions.deleteEndedBranch', { id, itemId: card.id })).rejects.toThrow('Archive this Session before deleting its branch.');
    expect(hasBranch(checkout, BRANCH)).toBe(true);

    await main.api.invoke('sessions.archive', { id, discard: true });
    const archived = endedCards(await waitFor(main.api, 'transcript', (all) => endedCards(all)[0]?.archived === true, { sessionId: id }));
    expect(archived).toEqual([{ kind: 'merge-request-ended', id: card.id, number: 12, url: URLS.gh, state: 'merged', archived: true, archivedByUser: true, branch: BRANCH, mergedHead: 'commit-1' }]);
    expect(await main.api.invoke('sessions.endedBranch', { id, itemId: card.id })).toEqual({ state: 'kept', unpushedCommits: 0 });

    await main.api.invoke('sessions.deleteEndedBranch', { id, itemId: card.id });
    expect(hasBranch(checkout, BRANCH)).toBe(false);
  });

  it("lets a squash merge's source branch go once the Forge deleted it, its commits in what was merged", async () => {
    const { machine, main, id, forge, checkout, path } = await babysat('gh', {}, { worktree: true });
    machine.commit(path, 'fix.txt', 'fixed\n');
    const head = git(path, 'rev-parse', 'HEAD');
    forge({ state: 'merged', oid: head });
    await pollEnded(main);
    const items = await waitFor(main.api, 'transcript', (all) => endedCards(all).length > 0, { sessionId: id });
    const card = endedCards(items)[0]!;
    expect(card).toMatchObject({ archived: false, mergedHead: head });
    await main.api.invoke('sessions.archive', { id, commitWork: true });

    expect(await main.api.invoke('sessions.endedBranch', { id, itemId: card.id })).toEqual({ state: 'kept', unpushedCommits: 0 });
    await main.api.invoke('sessions.deleteEndedBranch', { id, itemId: card.id });
    expect(hasBranch(checkout, BRANCH)).toBe(false);
  });

  it('keeps a branch a worktree still has checked out', async () => {
    const { main, id, forge, checkout } = await babysat('gh', {}, { worktree: true });
    forge({ state: 'merged' });
    await pollEnded(main);
    const items = await waitFor(main.api, 'transcript', (all) => endedCards(all).length > 0, { sessionId: id });
    const card = endedCards(items)[0]!;
    git(checkout, 'worktree', 'add', '--quiet', join(checkout, '..', 'elsewhere'), BRANCH);

    expect(await main.api.invoke('sessions.endedBranch', { id, itemId: card.id })).toEqual({ state: 'checked-out' });
    await expect(main.api.invoke('sessions.deleteEndedBranch', { id, itemId: card.id })).rejects.toThrow('checked out in a worktree still');
    expect(hasBranch(checkout, BRANCH)).toBe(true);
  });

  it('leaves the card of a branch deleted outside Loom as it was', async () => {
    const { main, id, forge, checkout } = await babysat('gh', {}, { worktree: true });
    forge({ state: 'merged' });
    await pollEnded(main);
    const items = await waitFor(main.api, 'transcript', (all) => endedCards(all).length > 0, { sessionId: id });
    const card = endedCards(items)[0]!;
    git(checkout, 'branch', '-D', BRANCH);

    expect(await main.api.invoke('sessions.endedBranch', { id, itemId: card.id })).toEqual({ state: 'gone' });
    await main.api.invoke('sessions.deleteEndedBranch', { id, itemId: card.id });
    expect(endedCards(await waitFor(main.api, 'transcript', () => true, { sessionId: id }))[0]).not.toHaveProperty('branchDeleted');
  });

  it('keeps a branch with commits on no remote branch, saying how many', async () => {
    const { machine, main, id, forge, checkout, path } = await babysat('gh', {}, { worktree: true });
    machine.commit(path, 'fix.txt', 'fixed\n');
    forge({ state: 'merged' });
    await pollEnded(main);
    const items = await waitFor(main.api, 'transcript', (all) => endedCards(all).length > 0, { sessionId: id });
    const card = endedCards(items)[0]!;
    await main.api.invoke('sessions.archive', { id, commitWork: true });

    expect(await main.api.invoke('sessions.endedBranch', { id, itemId: card.id })).toEqual({ state: 'kept', unpushedCommits: 1 });
    await expect(main.api.invoke('sessions.deleteEndedBranch', { id, itemId: card.id })).rejects.toThrow('has 1 commit on no remote branch');
    expect(hasBranch(checkout, BRANCH)).toBe(true);
  });

  it('keeps the branch of a Merge request closed without merging', async () => {
    const { main, id, forge, checkout } = await babysat('gh', {}, { worktree: true });
    await main.api.invoke('settings.set', { deleteMergedBranches: true });
    forge({ state: 'closed' });
    await pollEnded(main);

    await waitFor(main.api, 'sessions', (sessions) => sessionOf(sessions, id).status === 'archived');
    expect(hasBranch(checkout, BRANCH)).toBe(true);
  });

  it("keeps the branch a checkout Session's checkout has checked out", async () => {
    const { main, id, forge, checkout } = await babysat('gh');
    await main.api.invoke('settings.set', { deleteMergedBranches: true });
    forge({ state: 'merged' });
    await pollEnded(main);

    const items = await waitFor(main.api, 'transcript', (all) => endedCards(all).length > 0, { sessionId: id });
    expect(endedCards(items)[0]).not.toHaveProperty('branchDeleted');
    expect(hasBranch(checkout, BRANCH)).toBe(true);
  });
});
