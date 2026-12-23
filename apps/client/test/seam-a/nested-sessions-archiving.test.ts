import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { git, until, waitFor, type MainHarness, type Machine } from './harness';
import { session, startSession, turnDone, parentMachine, withNestedSessions } from './nested-sessions';

describe('archiving or deleting a Session with Nested sessions', () => {
  const twoSessions = () =>
    parentMachine(
      {
        prompt: 'Redesign the checkout',
        chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), startSession({ prompt: 'Write the totals', title: 'Totals' }), 'Done.'],
        then: [{ chunks: ['Noted.'] }],
      },
      { 'Write the cart': [{ chunks: [{ hold: 'cart' }, 'Cart written.'] }], 'Write the totals': [{ chunks: ['Totals written.'] }] },
    );

  async function withTwoNestedSessions(machine: Machine, checkout: string) {
    const { main, project } = await withNestedSessions(machine, checkout);
    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Redesign the checkout' });
    await turnDone(main, parent.id);
    await waitFor(main.api, 'sessions', session(parent.id, (s) => s.status === 'waiting'));
    const tasks = await waitFor(main.api, 'sessions', (list) => list.filter((s) => s.parentId === parent.id).length === 2);
    const cart = tasks.find((s) => s.title === 'Cart')!;
    const totals = tasks.find((s) => s.title === 'Totals')!;
    await waitFor(main.api, 'sessions', session(cart.id, (s) => s.status === 'working'));
    await waitFor(main.api, 'sessions', session(totals.id, (s) => s.status === 'waiting'));
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Noted.'), { sessionId: parent.id });
    await waitFor(main.api, 'sessions', session(parent.id, (s) => s.status === 'waiting'));
    return { main, parent, cart, totals };
  }

  const statuses = async (main: MainHarness) => Object.fromEntries((await main.api.invoke('sessions.list')).map((s) => [s.title, s.status]));

  it("archives its Nested sessions with it, stopping the running ones, closing none while a worktree has unsaved work until the user says what to do with it; reopening it leaves them archived", async () => {
    const { machine, checkout } = twoSessions();
    const { main, parent, cart, totals } = await withTwoNestedSessions(machine, checkout);
    writeFileSync(join(machine.home, '.gitconfig'), '[user]\n\tname = Dev\n\temail = dev@example.com\n[commit]\n\tgpgsign = false\n');
    writeFileSync(join(totals.workingCopy.path, 'totals.ts'), 'export const total = 0;\n');

    const held = await main.api.invoke('sessions.archive', { id: parent.id });

    expect(held).toEqual({ archived: false, unsavedWork: { uncommitted: true, unpushedCommits: 0, detached: false }, heldBack: [{ sessionId: totals.id, title: 'Totals', unsavedWork: { uncommitted: true, unpushedCommits: 0, detached: false } }] });
    expect(await statuses(main)).toEqual({ 'Redesign the checkout': 'waiting', Cart: 'working', Totals: 'waiting' });

    expect(await main.api.invoke('sessions.archive', { id: parent.id, commitWork: true })).toEqual({ archived: true });
    expect(await statuses(main)).toEqual({ 'Redesign the checkout': 'archived', Cart: 'archived', Totals: 'archived' });
    expect(git(checkout, 'log', '-1', '--format=%s', totals.branch!)).toBe('WIP: Totals');
    for (const path of [parent.workingCopy.path, cart.workingCopy.path, totals.workingCopy.path]) expect(existsSync(path)).toBe(false);

    expect(await main.api.invoke('sessions.unarchive', { id: parent.id })).toEqual({ reopened: true });
    expect(await statuses(main)).toEqual({ 'Redesign the checkout': 'waiting', Cart: 'archived', Totals: 'archived' });
  });

  it("holds the Session and its Nested sessions back on the Session's own worktree's unsaved work", async () => {
    const { machine, checkout } = twoSessions();
    const { main, parent } = await withTwoNestedSessions(machine, checkout);
    writeFileSync(join(parent.workingCopy.path, 'notes.md'), 'Not committed yet\n');

    expect(await main.api.invoke('sessions.archive', { id: parent.id })).toMatchObject({ archived: false, heldBack: [{ sessionId: parent.id, title: 'Redesign the checkout' }] });
    expect(await statuses(main)).toEqual({ 'Redesign the checkout': 'waiting', Cart: 'working', Totals: 'waiting' });

    expect(await main.api.invoke('sessions.archive', { id: parent.id, discard: true })).toEqual({ archived: true });
    expect(await statuses(main)).toEqual({ 'Redesign the checkout': 'archived', Cart: 'archived', Totals: 'archived' });
  });

  it("holds the Session and the Nested session working in its worktree with it back on that worktree's unsaved work, archiving neither", async () => {
    const { machine, checkout } = parentMachine(
      { prompt: 'Redesign the checkout', chunks: [startSession({ prompt: 'Write the cart', title: 'Cart', branch: 'here' }), 'Done.'] },
      { 'Write the cart': [{ chunks: ['Cart written.'] }] },
    );
    const { main, project } = await withNestedSessions(machine, checkout);
    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Redesign the checkout' });
    await turnDone(main, parent.id);
    await waitFor(main.api, 'sessions', (list) => list.some((s) => s.parentId === parent.id && s.status === 'waiting') && list.some((s) => s.id === parent.id && s.status === 'waiting'));
    writeFileSync(join(parent.workingCopy.path, 'notes.md'), 'Not committed yet\n');

    expect(await main.api.invoke('sessions.archive', { id: parent.id })).toMatchObject({ archived: false, unsavedWork: { uncommitted: true } });
    expect(await statuses(main)).toEqual({ 'Redesign the checkout': 'waiting', Cart: 'waiting' });

    expect(await main.api.invoke('sessions.archive', { id: parent.id, discard: true })).toEqual({ archived: true });
    expect(await statuses(main)).toEqual({ 'Redesign the checkout': 'archived', Cart: 'archived' });
    expect(existsSync(parent.workingCopy.path)).toBe(false);
  });

  it('deletes its Nested sessions with it, archived ones too, stopping the running ones and holding back unsaved work as archiving does', async () => {
    const { machine, checkout } = twoSessions();
    const { main, parent, cart, totals } = await withTwoNestedSessions(machine, checkout);
    expect(await main.api.invoke('sessions.archive', { id: totals.id })).toEqual({ archived: true });
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'user' && i.notifications?.some((n) => n.kind === 'archived')), { sessionId: parent.id });
    await waitFor(main.api, 'sessions', session(parent.id, (s) => s.status === 'waiting'));
    writeFileSync(join(cart.workingCopy.path, 'cart.ts'), 'export const cart = [];\n');

    expect(await main.api.invoke('sessions.delete', { id: parent.id })).toEqual({
      deleted: false,
      unsavedWork: { uncommitted: true, unpushedCommits: 0, detached: false },
      heldBack: [{ sessionId: cart.id, title: 'Cart', unsavedWork: { uncommitted: true, unpushedCommits: 0, detached: false } }],
    });
    expect(await statuses(main)).toEqual({ 'Redesign the checkout': 'waiting', Cart: 'working', Totals: 'archived' });

    expect(await main.api.invoke('sessions.delete', { id: parent.id, discard: true })).toEqual({ deleted: true });
    expect(await main.api.invoke('sessions.list')).toEqual([]);
    for (const path of [parent.workingCopy.path, cart.workingCopy.path]) expect(existsSync(path)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('archives it while one of its Nested sessions is being deleted, once that one is gone', async () => {
    const { machine, checkout } = twoSessions();
    const { main, parent, totals } = await withTwoNestedSessions(machine, checkout);
    const { held, release } = machine.holdCommand('git', `worktree remove ${totals.workingCopy.path}`);
    const deleting = main.api.invoke('sessions.delete', { id: totals.id });
    await until(held);

    const archiving = main.api.invoke('sessions.archive', { id: parent.id, discard: true });
    await waitFor(main.api, 'sessions', session(parent.id, (s) => s.archiving?.steps[s.archiving.done] === 'nested-sessions'));
    release();

    expect(await deleting).toEqual({ deleted: true });
    expect(await archiving).toEqual({ archived: true });
    expect(await statuses(main)).toEqual({ 'Redesign the checkout': 'archived', Cart: 'archived' });
  });

  describe('two levels deep', () => {
    const threeLevels = () =>
      parentMachine(
        { prompt: 'Redesign the checkout', chunks: [startSession({ prompt: 'Build the cart', title: 'Cart' }), 'Done.'], then: [{ chunks: ['Noted.'] }, { chunks: ['Noted.'] }] },
        { 'Build the cart': [{ chunks: [startSession({ prompt: 'Total the cart', title: 'Cart totals' }), 'Done.'] }, { chunks: ['Noted.'] }], 'Total the cart': [{ chunks: [{ hold: 'totals' }, 'Totals built.'] }] },
      );

    async function withANestedSessionOfANestedSession(machine: Machine, checkout: string) {
      const { main, project } = await withNestedSessions(machine, checkout);
      const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Redesign the checkout' });
      const list = await waitFor(main.api, 'sessions', (all) => all.some((s) => s.title === 'Cart totals' && s.status === 'working') && all.some((s) => s.title === 'Cart' && s.status === 'waiting'));
      const cart = list.find((s) => s.title === 'Cart')!;
      const totals = list.find((s) => s.title === 'Cart totals')!;
      await waitFor(main.api, 'sessions', session(parent.id, (s) => s.status === 'waiting'));
      return { main, parent, cart, totals };
    }

    it("archives a Session's Nested sessions and theirs, holding them all back on unsaved work in any of their worktrees", async () => {
      const { machine, checkout } = threeLevels();
      const { main, parent, totals } = await withANestedSessionOfANestedSession(machine, checkout);
      writeFileSync(join(totals.workingCopy.path, 'totals.ts'), 'export const total = 0;\n');

      expect(await main.api.invoke('sessions.archive', { id: parent.id })).toMatchObject({ archived: false, heldBack: [{ sessionId: totals.id, title: 'Cart totals' }] });
      expect(await statuses(main)).toEqual({ 'Redesign the checkout': 'waiting', Cart: 'waiting', 'Cart totals': 'working' });

      expect(await main.api.invoke('sessions.archive', { id: parent.id, discard: true })).toEqual({ archived: true });
      expect(await statuses(main)).toEqual({ 'Redesign the checkout': 'archived', Cart: 'archived', 'Cart totals': 'archived' });
      expect(existsSync(totals.workingCopy.path)).toBe(false);
    });

    it('names a worktree two Nested sessions below work in once, holding back its unsaved work', async () => {
      const { machine, checkout } = parentMachine(
        { prompt: 'Redesign the checkout', chunks: [startSession({ prompt: 'Build the cart', title: 'Cart' }), 'Done.'], then: [{ chunks: ['Noted.'] }, { chunks: ['Noted.'] }] },
        { 'Build the cart': [{ chunks: [startSession({ prompt: 'Total the cart', title: 'Cart totals', branch: 'here' }), 'Done.'] }, { chunks: ['Noted.'] }], 'Total the cart': [{ chunks: [{ hold: 'totals' }, 'Totals built.'] }] },
      );
      const { main, parent, cart, totals } = await withANestedSessionOfANestedSession(machine, checkout);
      expect(totals.workingCopy.path).toBe(cart.workingCopy.path);
      writeFileSync(join(cart.workingCopy.path, 'cart.ts'), 'export const cart = [];\n');

      const result = await main.api.invoke('sessions.archive', { id: parent.id });

      expect(result).toMatchObject({ archived: false });
      expect(result.archived ? [] : result.heldBack).toHaveLength(1);
    });

    it("archives a Nested session with its own, leaving its Parent session alone", async () => {
      const { machine, checkout } = threeLevels();
      const { main, parent, cart } = await withANestedSessionOfANestedSession(machine, checkout);

      expect(await main.api.invoke('sessions.archive', { id: cart.id })).toEqual({ archived: true });
      const items = await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'user' && i.notifications?.some((n) => n.kind === 'archived')), { sessionId: parent.id });
      expect(items.flatMap((i) => (i.kind === 'user' ? (i.notifications ?? []) : [])).filter((n) => n.kind === 'archived')).toEqual([{ sessionId: cart.id, title: 'Cart', kind: 'archived', by: 'user' }]);
      await waitFor(main.api, 'sessions', session(parent.id, (s) => s.status === 'waiting'));
      expect(await statuses(main)).toEqual({ 'Redesign the checkout': 'waiting', Cart: 'archived', 'Cart totals': 'archived' });
    });

    it("deletes a Session's Nested sessions and theirs", async () => {
      const { machine, checkout } = threeLevels();
      const { main, parent } = await withANestedSessionOfANestedSession(machine, checkout);

      expect(await main.api.invoke('sessions.delete', { id: parent.id })).toEqual({ deleted: true });
      expect(await main.api.invoke('sessions.list')).toEqual([]);
    });
  });
});
