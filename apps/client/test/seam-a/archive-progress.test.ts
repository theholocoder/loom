import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { git, startMain, tempMachine, until, waitFor } from './harness';
import { ARCHIVE_LEAVE_MS } from '../../src/main/sessions/archive-progress';
import type { ArchiveProgress, EnvironmentStatus, LoomApi, Session } from '../../src/shared/api';

const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready') === true;
const signedIn = [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }];

const GIT_IDENTITY = '[user]\n\tname = Dev\n\temail = dev@example.com\n[commit]\n\tgpgsign = false\n';

const session = (id: number, check: (s: Session) => boolean) => (sessions: Session[]) => {
  const found = sessions.find((s) => s.id === id);
  return !!found && check(found);
};

/** A Waiting worktree Session, its agent done and still running. */
async function worktreeSession() {
  const machine = tempMachine();
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [{ chunks: ['Done.'] }, { chunks: ['Again.'] }] } });
  const checkout = machine.gitClone(machine.gitOrigin('billing-api', 'main'), 'billing-api');
  const main = await startMain({ machine });
  await waitFor(main.api, 'environments', ready);
  const project = await main.api.invoke('projects.link', { path: checkout });
  const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix the login bug' });
  await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'waiting'));
  return { machine, checkout, main, id: created.id, path: created.workingCopy.path };
}

/** Every change to the Session's archive progress from now on, `undefined` when none shows, leaving out the Session as archiving found it and when it began. */
function progressOf(api: LoomApi, id: number): Array<Pick<ArchiveProgress, 'steps' | 'done' | 'error'> | undefined> {
  const seen: Array<Pick<ArchiveProgress, 'steps' | 'done' | 'error'> | undefined> = [];
  api.subscribe('sessions', (sessions) => {
    const progress = sessions.find((s) => s.id === id)?.archiving;
    const now = progress && { steps: progress.steps, done: progress.done, ...(progress.error && { error: progress.error }) };
    if (seen.length === 0 && now === undefined) return;
    if (JSON.stringify(now) !== JSON.stringify(seen.at(-1))) seen.push(now);
  });
  return seen;
}

describe("a Session's archive progress", () => {
  it('shows each step that applies as it runs, then all done for the card to leave, then nothing', async () => {
    const { main, id } = await worktreeSession();
    const waitingSince = (await main.api.invoke('sessions.list')).find((s) => s.id === id)!.updatedAt;
    const seen = progressOf(main.api, id);

    expect(await main.api.invoke('sessions.archive', { id })).toEqual({ archived: true });

    const steps = ['unsaved-work', 'stop-agent', 'remove-worktree'];
    expect(seen).toEqual([
      { steps, done: 0 },
      { steps, done: 1 },
      { steps, done: 2 },
      { steps, done: 3 },
    ]);
    // Archived, it keeps the Session as archiving found it, for its card to leave from where it was.
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)).toMatchObject({ status: 'archived', archiving: { done: 3, before: { status: 'waiting', waitingReason: 'finished', updatedAt: waitingSince } } });
    await main.elapse(ARCHIVE_LEAVE_MS);
    expect(seen.at(-1)).toBeUndefined();
  });

  it('keeps the first archive\'s progress when a second one overlaps it, then ends', async () => {
    const { main, id } = await worktreeSession();
    const seen = progressOf(main.api, id);

    await Promise.all([main.api.invoke('sessions.archive', { id }), main.api.invoke('sessions.archive', { id })]);

    const done = seen.map((p) => p?.done);
    expect(done).toEqual([...done].sort());
    expect(seen.at(-1)).toEqual({ steps: ['unsaved-work', 'stop-agent', 'remove-worktree'], done: 3 });
    await main.elapse(ARCHIVE_LEAVE_MS);
    expect(seen.at(-1)).toBeUndefined();
  });

  it('skips stopping an agent that no longer runs', async () => {
    const { main, id } = await worktreeSession();
    // Reopening an archived Session leaves its agent stopped until the next message.
    await main.api.invoke('sessions.archive', { id, discard: true });
    await main.api.invoke('sessions.unarchive', { id });
    const seen = progressOf(main.api, id);

    await main.api.invoke('sessions.archive', { id });

    expect(seen[0]).toEqual({ steps: ['unsaved-work', 'remove-worktree'], done: 0 });
  });

  it('clears when unsaved work holds it back; kept, the work is checked again, then committed', async () => {
    const { machine, main, id, path } = await worktreeSession();
    writeFileSync(join(machine.home, '.gitconfig'), GIT_IDENTITY);
    writeFileSync(join(path, 'README.md'), 'half done\n');
    const seen = progressOf(main.api, id);

    expect(await main.api.invoke('sessions.archive', { id })).toMatchObject({ archived: false });
    expect(seen).toEqual([{ steps: ['unsaved-work', 'stop-agent', 'remove-worktree'], done: 0 }, undefined]);

    seen.length = 0;
    expect(await main.api.invoke('sessions.archive', { id, commitWork: true })).toEqual({ archived: true });
    const steps = ['unsaved-work', 'stop-agent', 'commit-work', 'remove-worktree'];
    expect(seen).toEqual([0, 1, 2, 3, 4].map((done) => ({ steps, done })));
  });

  it('goes on from the check once the user chose to discard the work', async () => {
    const { main, id, path } = await worktreeSession();
    writeFileSync(join(path, 'README.md'), 'half done\n');
    const seen = progressOf(main.api, id);

    expect(await main.api.invoke('sessions.archive', { id, discard: true })).toEqual({ archived: true });

    expect(seen.map((p) => p?.done)).toEqual([1, 2, 3]);
  });

  it.skipIf(process.platform === 'win32')('drops removing the worktree once another Session comes to work in it meanwhile, keeping it', async () => {
    const { machine, main, id, path } = await worktreeSession();
    const { projectId } = (await main.api.invoke('sessions.list')).find((s) => s.id === id)!;
    const { held, release } = machine.holdCommand('git', `-C ${path} status --porcelain`);
    const archived = main.api.invoke('sessions.archive', { id });
    await until(held);
    const joined = await main.api.invoke('sessions.create', { projectId, workingCopy: 'worktree', existing: { worktree: path }, prompt: 'Also this' });
    release();

    expect(await archived).toEqual({ archived: true });

    expect(existsSync(path)).toBe(true);
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)?.archiving).toMatchObject({ steps: ['unsaved-work', 'stop-agent'], done: 2 });
    await waitFor(main.api, 'sessions', session(joined.id, (s) => s.status === 'waiting'));
  });

  it('names committing the work when that fails, once kept', async () => {
    const { main, id, path } = await worktreeSession();
    writeFileSync(join(path, 'README.md'), 'half done\n');
    // Another git holds the worktree's index: staging the work fails.
    writeFileSync(join(git(path, 'rev-parse', '--absolute-git-dir'), 'index.lock'), '');

    await expect(main.api.invoke('sessions.archive', { id, commitWork: true })).rejects.toThrow();

    const { archiving } = (await main.api.invoke('sessions.list')).find((s) => s.id === id)!;
    expect(archiving).toMatchObject({ steps: ['unsaved-work', 'stop-agent', 'commit-work', 'remove-worktree'], done: 2 });
    expect(archiving!.error).toMatch(/^Couldn't commit the work/);
  });

  it('names the check for unsaved work when it finds a worktree on no branch to commit to', async () => {
    const { main, id, path } = await worktreeSession();
    git(path, 'switch', '--quiet', '--detach');
    writeFileSync(join(path, 'README.md'), 'half done\n');

    await expect(main.api.invoke('sessions.archive', { id, commitWork: true })).rejects.toThrow('on no branch');

    const { archiving } = (await main.api.invoke('sessions.list')).find((s) => s.id === id)!;
    expect(archiving).toMatchObject({ done: 0, error: "Couldn't check for unsaved work: This Session's worktree is on no branch, so its work can't be committed to one." });
  });

  it('says which step failed and why, until the Session is archived on a retry', async () => {
    const { checkout, main, id, path } = await worktreeSession();
    git(checkout, 'worktree', 'lock', path);

    await expect(main.api.invoke('sessions.archive', { id })).rejects.toThrow('is still there');

    const failed = (await main.api.invoke('sessions.list')).find((s) => s.id === id)!;
    expect(failed).toMatchObject({ status: 'waiting', archiving: { steps: ['unsaved-work', 'stop-agent', 'remove-worktree'], done: 2 } });
    expect(failed.archiving!.error).toMatch(/^Couldn't remove the worktree: cannot remove a locked working tree/);

    git(checkout, 'worktree', 'unlock', path);
    const seen = progressOf(main.api, id);
    expect(await main.api.invoke('sessions.archive', { id })).toEqual({ archived: true });
    expect(seen[1]).toEqual({ steps: ['unsaved-work', 'remove-worktree'], done: 0 });
  });

  it.skipIf(process.platform === 'win32')('stops saying an archive failed once another, waiting behind it, archived the Session', async () => {
    const { machine, checkout, main, id, path } = await worktreeSession();
    git(checkout, 'worktree', 'lock', path);
    const { held, release } = machine.holdCommand('git', 'worktree remove');
    const first = main.api.invoke('sessions.archive', { id });
    first.catch(() => {});
    await until(held);
    const second = main.api.invoke('sessions.archive', { id });
    release();
    await expect(first).rejects.toThrow('is still there');
    git(checkout, 'worktree', 'unlock', path);

    expect(await second).toEqual({ archived: true });

    const archived = (await main.api.invoke('sessions.list')).find((s) => s.id === id)!;
    expect(archived.status).toBe('archived');
    expect(archived.archiving).toBeUndefined();
  });

  it('goes once a failed Session works again', async () => {
    const { checkout, main, id, path } = await worktreeSession();
    git(checkout, 'worktree', 'lock', path);
    await expect(main.api.invoke('sessions.archive', { id })).rejects.toThrow();

    await main.api.invoke('sessions.send', { id, prompt: 'Keep going' });

    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'working' && s.archiving === undefined));
  });

  it("shows on a Lead's card with its Sessions' archive as a step, each of them showing its own", async () => {
    const machine = tempMachine();
    const checkout = machine.gitClone(machine.gitOrigin('billing-api', 'main'), 'billing-api');
    const startCart = { loomTool: { name: 'start_session', arguments: { prompt: 'Write the cart', title: 'Cart' } } };
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [{ chunks: ['Started.'] }], promptTurns: { 'Lead the checkout': [{ chunks: [startCart, 'Done.'] }], 'Write the cart': [{ chunks: ['Cart written.'] }] } } });
    const main = await startMain({ machine });
    await waitFor(main.api, 'environments', ready);
    await main.api.invoke('settings.set', { leads: true });
    const project = await main.api.invoke('projects.link', { path: checkout });
    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Lead the checkout', lead: true });
    const [cart] = (await waitFor(main.api, 'sessions', (sessions) => sessions.some((s) => s.leadId === lead.id && s.status === 'waiting') && sessions.some((s) => s.id === lead.id && s.status === 'waiting'))).filter((s) => s.leadId === lead.id);
    const leadSeen = progressOf(main.api, lead.id);
    const cartSeen = progressOf(main.api, cart!.id);

    expect(await main.api.invoke('sessions.archive', { id: lead.id })).toEqual({ archived: true });

    expect(leadSeen[0]?.steps).toEqual(['unsaved-work', 'lead-sessions', 'stop-agent']);
    expect(leadSeen.map((p) => p?.done)).toEqual([0, 1, 2, 3]);
    expect(cartSeen[0]?.steps).toEqual(['unsaved-work', 'stop-agent', 'remove-worktree']);
    expect(cartSeen.map((p) => p?.done)).toEqual([0, 1, 2, 3]);
  });

  it.skipIf(process.platform === 'win32')("shows a Lead's Sessions' archive as a step when its only Session is still starting", async () => {
    const machine = tempMachine();
    const checkout = machine.gitClone(machine.gitOrigin('billing-api', 'main'), 'billing-api');
    const startCart = { loomTool: { name: 'start_session', arguments: { prompt: 'Write the cart', title: 'Cart' } } };
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [{ chunks: ['Started.'] }], promptTurns: { 'Lead the checkout': [{ chunks: [startCart, 'Done.'] }], 'Write the cart': [{ chunks: ['Cart written.'] }] } } });
    const main = await startMain({ machine });
    await waitFor(main.api, 'environments', ready);
    await main.api.invoke('settings.set', { leads: true });
    const project = await main.api.invoke('projects.link', { path: checkout });
    const { held, release } = machine.holdCommand('git', 'check-ref-format --branch');
    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Lead the checkout', lead: true });
    await until(held);
    const leadSeen = progressOf(main.api, lead.id);

    const archived = main.api.invoke('sessions.archive', { id: lead.id });
    await waitFor(main.api, 'sessions', session(lead.id, (s) => s.archiving !== undefined));
    release();

    expect(await archived).toEqual({ archived: true });
    expect(leadSeen[0]?.steps).toEqual(['unsaved-work', 'lead-sessions', 'stop-agent']);
    expect((await main.api.invoke('sessions.list')).filter((s) => s.leadId === lead.id).map((s) => s.status)).toEqual(['archived']);
  });

  it("names removing a Lead's worktree when that fails, once the Session working in it with the Lead is archived", async () => {
    const machine = tempMachine();
    const checkout = machine.gitClone(machine.gitOrigin('billing-api', 'main'), 'billing-api');
    const startCart = { loomTool: { name: 'start_session', arguments: { prompt: 'Write the cart', title: 'Cart', branch: 'lead' } } };
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [{ chunks: ['Started.'] }], promptTurns: { 'Lead the checkout': [{ chunks: [startCart, 'Done.'] }], 'Write the cart': [{ chunks: ['Cart written.'] }] } } });
    const main = await startMain({ machine });
    await waitFor(main.api, 'environments', ready);
    await main.api.invoke('settings.set', { leads: true });
    const project = await main.api.invoke('projects.link', { path: checkout });
    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Lead the checkout', lead: true });
    await waitFor(main.api, 'sessions', (sessions) => sessions.some((s) => s.leadId === lead.id && s.status === 'waiting') && sessions.some((s) => s.id === lead.id && s.status === 'waiting'));
    git(checkout, 'worktree', 'lock', lead.workingCopy.path);

    await expect(main.api.invoke('sessions.archive', { id: lead.id })).rejects.toThrow('is still there');

    const { archiving } = (await main.api.invoke('sessions.list')).find((s) => s.id === lead.id)!;
    expect(archiving).toMatchObject({ steps: ['unsaved-work', 'lead-sessions', 'stop-agent', 'remove-worktree'], done: 3 });
    expect(archiving!.error).toMatch(/^Couldn't remove the worktree: cannot remove a locked working tree/);
  });
});
