import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { git, until, waitFor, type MainHarness, type Machine } from './harness';
import { session, startSession, leadDone, leadMachine, withLeads } from './leads';

describe('archiving or deleting a Lead', () => {
  const twoSessions = () =>
    leadMachine(
      {
        prompt: 'Lead the checkout redesign',
        chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), startSession({ prompt: 'Write the totals', title: 'Totals' }), 'Done.'],
        then: [{ chunks: ['Noted.'] }],
      },
      { 'Write the cart': [{ chunks: [{ hold: 'cart' }, 'Cart written.'] }], 'Write the totals': [{ chunks: ['Totals written.'] }] },
    );

  async function leading(machine: Machine, checkout: string) {
    const { main, project } = await withLeads(machine, checkout);
    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    await leadDone(main, lead.id);
    await waitFor(main.api, 'sessions', session(lead.id, (s) => s.status === 'waiting'));
    const tasks = await waitFor(main.api, 'sessions', (list) => list.filter((s) => s.leadId === lead.id).length === 2);
    const cart = tasks.find((s) => s.title === 'Cart')!;
    const totals = tasks.find((s) => s.title === 'Totals')!;
    await waitFor(main.api, 'sessions', session(cart.id, (s) => s.status === 'working'));
    await waitFor(main.api, 'sessions', session(totals.id, (s) => s.status === 'waiting'));
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Noted.'), { sessionId: lead.id });
    await waitFor(main.api, 'sessions', session(lead.id, (s) => s.status === 'waiting'));
    return { main, lead, cart, totals };
  }

  const statuses = async (main: MainHarness) => Object.fromEntries((await main.api.invoke('sessions.list')).map((s) => [s.title, s.status]));

  it("archives its Sessions with it, stopping the running ones, closing none while a worktree has unsaved work until the user says what to do with it; reopening it leaves them archived", async () => {
    const { machine, checkout } = twoSessions();
    const { main, lead, cart, totals } = await leading(machine, checkout);
    writeFileSync(join(machine.home, '.gitconfig'), '[user]\n\tname = Dev\n\temail = dev@example.com\n[commit]\n\tgpgsign = false\n');
    writeFileSync(join(totals.workingCopy.path, 'totals.ts'), 'export const total = 0;\n');

    const held = await main.api.invoke('sessions.archive', { id: lead.id });

    expect(held).toEqual({ archived: false, unsavedWork: { uncommitted: true, unpushedCommits: 0, detached: false }, heldBack: [{ sessionId: totals.id, title: 'Totals', unsavedWork: { uncommitted: true, unpushedCommits: 0, detached: false } }] });
    expect(await statuses(main)).toEqual({ 'Lead the checkout redesign': 'waiting', Cart: 'working', Totals: 'waiting' });

    expect(await main.api.invoke('sessions.archive', { id: lead.id, commitWork: true })).toEqual({ archived: true });
    expect(await statuses(main)).toEqual({ 'Lead the checkout redesign': 'archived', Cart: 'archived', Totals: 'archived' });
    expect(git(checkout, 'log', '-1', '--format=%s', totals.branch!)).toBe('WIP: Totals');
    for (const path of [lead.workingCopy.path, cart.workingCopy.path, totals.workingCopy.path]) expect(existsSync(path)).toBe(false);

    expect(await main.api.invoke('sessions.unarchive', { id: lead.id })).toEqual({ reopened: true });
    expect(await statuses(main)).toEqual({ 'Lead the checkout redesign': 'waiting', Cart: 'archived', Totals: 'archived' });
  });

  it("holds the Lead and its Sessions back on the Lead's own worktree's unsaved work", async () => {
    const { machine, checkout } = twoSessions();
    const { main, lead } = await leading(machine, checkout);
    writeFileSync(join(lead.workingCopy.path, 'notes.md'), 'Not committed yet\n');

    expect(await main.api.invoke('sessions.archive', { id: lead.id })).toMatchObject({ archived: false, heldBack: [{ sessionId: lead.id, title: 'Lead the checkout redesign' }] });
    expect(await statuses(main)).toEqual({ 'Lead the checkout redesign': 'waiting', Cart: 'working', Totals: 'waiting' });

    expect(await main.api.invoke('sessions.archive', { id: lead.id, discard: true })).toEqual({ archived: true });
    expect(await statuses(main)).toEqual({ 'Lead the checkout redesign': 'archived', Cart: 'archived', Totals: 'archived' });
  });

  it("holds the Lead and the Session working in its worktree with it back on that worktree's unsaved work, archiving neither", async () => {
    const { machine, checkout } = leadMachine(
      { prompt: 'Lead the checkout redesign', chunks: [startSession({ prompt: 'Write the cart', title: 'Cart', branch: 'lead' }), 'Done.'] },
      { 'Write the cart': [{ chunks: ['Cart written.'] }] },
    );
    const { main, project } = await withLeads(machine, checkout);
    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    await leadDone(main, lead.id);
    await waitFor(main.api, 'sessions', (list) => list.some((s) => s.leadId === lead.id && s.status === 'waiting') && list.some((s) => s.id === lead.id && s.status === 'waiting'));
    writeFileSync(join(lead.workingCopy.path, 'notes.md'), 'Not committed yet\n');

    expect(await main.api.invoke('sessions.archive', { id: lead.id })).toMatchObject({ archived: false, unsavedWork: { uncommitted: true } });
    expect(await statuses(main)).toEqual({ 'Lead the checkout redesign': 'waiting', Cart: 'waiting' });

    expect(await main.api.invoke('sessions.archive', { id: lead.id, discard: true })).toEqual({ archived: true });
    expect(await statuses(main)).toEqual({ 'Lead the checkout redesign': 'archived', Cart: 'archived' });
    expect(existsSync(lead.workingCopy.path)).toBe(false);
  });

  it('deletes its Sessions with it, archived ones too, stopping the running ones and holding back unsaved work as archiving does', async () => {
    const { machine, checkout } = twoSessions();
    const { main, lead, cart, totals } = await leading(machine, checkout);
    expect(await main.api.invoke('sessions.archive', { id: totals.id })).toEqual({ archived: true });
    writeFileSync(join(cart.workingCopy.path, 'cart.ts'), 'export const cart = [];\n');

    expect(await main.api.invoke('sessions.delete', { id: lead.id })).toEqual({
      deleted: false,
      unsavedWork: { uncommitted: true, unpushedCommits: 0, detached: false },
      heldBack: [{ sessionId: cart.id, title: 'Cart', unsavedWork: { uncommitted: true, unpushedCommits: 0, detached: false } }],
    });
    expect(await statuses(main)).toEqual({ 'Lead the checkout redesign': 'waiting', Cart: 'working', Totals: 'archived' });

    expect(await main.api.invoke('sessions.delete', { id: lead.id, discard: true })).toEqual({ deleted: true });
    expect(await main.api.invoke('sessions.list')).toEqual([]);
    for (const path of [lead.workingCopy.path, cart.workingCopy.path]) expect(existsSync(path)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('archives it while one of its Sessions is being deleted, once that one is gone', async () => {
    const { machine, checkout } = twoSessions();
    const { main, lead, totals } = await leading(machine, checkout);
    const { held, release } = machine.holdCommand('git', `worktree remove ${totals.workingCopy.path}`);
    const deleting = main.api.invoke('sessions.delete', { id: totals.id });
    await until(held);

    const archiving = main.api.invoke('sessions.archive', { id: lead.id, discard: true });
    await waitFor(main.api, 'sessions', session(lead.id, (s) => s.archiving?.steps[s.archiving.done] === 'lead-sessions'));
    release();

    expect(await deleting).toEqual({ deleted: true });
    expect(await archiving).toEqual({ archived: true });
    expect(await statuses(main)).toEqual({ 'Lead the checkout redesign': 'archived', Cart: 'archived' });
  });
});
