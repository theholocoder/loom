import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir, waitFor, type AcpMessage } from './harness';
import type { TranscriptItem } from '../../src/shared/api';
import { session, started, loomTool, startSession, toolOutputs, turnDone, parentMachine, withNestedSessions } from './nested-sessions';

describe('a Session driving its Nested sessions', () => {
  const parsed = (output: { output: string }) => JSON.parse(output.output) as Record<string, unknown>;

  it('reads a summary of one of its Nested sessions, then its conversation in pages, newest first, and sends it a message at once when it is not running', async () => {
    const cart = `${'A'.repeat(5000)} Cart written.`;
    const totals = `${'B'.repeat(5000)} Totals added.`;
    const { machine, checkout } = parentMachine(
      {
        prompt: 'Redesign the checkout',
        chunks: [
          startSession({ prompt: 'Write the cart', title: 'Cart' }),
          { hold: 'written' },
          loomTool('send_message', { session: 2, message: 'Add the totals too.' }),
          { hold: 'totals' },
          loomTool('read_session', { session: 2 }),
          loomTool('read_session', { session: 2, before: 1_000_000 }),
          loomTool('read_session', { session: 2, before: 2 }),
          loomTool('read_session', { session: 2, before: 'the start' }),
          'Done.',
        ],
      },
      { 'Write the cart': [{ chunks: [cart] }, { chunks: [totals] }] },
    );
    const { main, project } = await withNestedSessions(machine, checkout);

    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Redesign the checkout' });
    const task = (await waitFor(main.api, 'sessions', (list) => list.some((s) => s.parentId === parent.id && s.status === 'waiting'))).find((s) => s.parentId === parent.id)!;
    writeFileSync(join(task.workingCopy.path, 'cart.ts'), 'export const cart = [];\nexport const total = 0;\nexport const items = 0;\n');
    machine.release('written');
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === totals), { sessionId: task.id });
    await waitFor(main.api, 'sessions', session(task.id, (s) => s.status === 'waiting'));
    machine.release('totals');

    const [, sent, summary, latest, older, badPage] = toolOutputs(await turnDone(main, parent.id));
    const userItems = (await waitFor(main.api, 'transcript', () => true, { sessionId: task.id })).filter((i) => i.kind === 'user');
    expect(userItems.map((i) => i.kind === 'user' && i.text)).toEqual(['Write the cart', 'Add the totals too.']);
    expect(parsed(sent!)).toMatchObject({ id: task.id, message: 'sent' });
    expect(parsed(summary!)).toEqual({
      id: task.id,
      title: 'Cart',
      status: 'waiting',
      waitingReason: 'finished',
      branch: task.branch,
      lastMessage: totals,
      changes: { base: expect.any(String), files: 1, added: 3, removed: 0, list: ['cart.ts +3 -0 (untracked)'] },
      conversationBefore: expect.any(Number),
    });
    expect(parsed(latest!)).toEqual({ id: task.id, turns: [expect.stringMatching(/^User: Add the totals too\.\nAgent: B+/)], before: userItems[1]!.id });
    expect(userItems[1]!.id).toBe(2);
    expect(parsed(older!)).toEqual({ id: task.id, turns: [expect.stringMatching(/^User: Write the cart\nAgent: A+/)] });
    expect(badPage).toEqual({ status: 'failed', output: 'Loom refused to read this Session: before is a point in its conversation, as conversationBefore or a page gives it.' });
  });

  it('queues a message for one of its Nested sessions that is running, never interrupting it, sends it once its run settles, and tells the user', async () => {
    const { machine, checkout } = parentMachine(
      {
        prompt: 'Redesign the checkout',
        chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), loomTool('send_message', { session: 2, message: 'Add the totals too.' }), loomTool('send_message', { session: 2, message: '  ' }), 'Done.'],
      },
      { 'Write the cart': [{ chunks: [{ hold: 'cart' }, 'Cart written.'] }, { chunks: ['Totals added.'] }] },
    );
    const { main, project } = await withNestedSessions(machine, checkout);

    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Redesign the checkout' });

    const [, queued, empty] = toolOutputs(await turnDone(main, parent.id));
    expect(parsed(queued!)).toMatchObject({ id: 2, status: 'working', message: 'queued' });
    expect(empty).toEqual({ status: 'failed', output: 'Loom refused to send this message: give it a message: what to tell the Session.' });
    expect(await waitFor(main.api, 'nestedSessionAction', (action) => action !== null)).toEqual({ kind: 'messaged', parentId: parent.id, sessionId: 2 });
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === 2)!.queue).toEqual([expect.objectContaining({ text: 'Add the totals too.' })]);
    machine.release('cart');
    const items = await waitFor(main.api, 'transcript', (list) => list.some((i) => i.kind === 'agent' && i.text === 'Totals added.'), { sessionId: 2 });
    expect(items.flatMap((i) => (i.kind === 'user' || i.kind === 'agent' || i.kind === 'interruption' ? [[i.kind, 'text' in i ? i.text : i.by]] : []))).toEqual([
      ['user', 'Write the cart'],
      ['agent', 'Cart written.'],
      ['user', 'Add the totals too.'],
      ['agent', 'Totals added.'],
    ]);
  });

  it("names itself to its Nested session's agent on every prompt it sends, queued ones too, but for a slash command, and the user's own messages stay unmarked", async () => {
    const { machine, checkout } = parentMachine(
      {
        prompt: 'Redesign the checkout',
        chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), { hold: 'written' }, loomTool('send_message', { session: 2, message: 'Add the totals too.' }), loomTool('send_message', { session: 2, message: '/review' }), 'Done.'],
      },
      { 'Write the cart': [{ chunks: ['Cart written.'] }, { chunks: [{ hold: 'totals' }, 'Totals added.'] }, { chunks: ['Reviewed.'] }, { chunks: ['Euros it is.'] }] },
    );
    const { main, project } = await withNestedSessions(machine, checkout);

    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Redesign the checkout' });
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting'));
    machine.release('written');
    await turnDone(main, parent.id);
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === 2)!.queue).toEqual([expect.objectContaining({ text: '/review', byParent: true })]);
    machine.release('totals');
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Reviewed.'), { sessionId: 2 });
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting'));
    await main.api.invoke('sessions.send', { id: 2, prompt: 'Use euros.' });
    const items = await waitFor(main.api, 'transcript', (list) => list.some((i) => i.kind === 'agent' && i.text === 'Euros it is.'), { sessionId: 2 });

    const note = '[Loom: your Parent session 1 "Redesign the checkout" sent this message, not the user.]';
    const textOf = (m: AcpMessage) => (m.message.params!.prompt as Array<{ text?: string }>).map((block) => block.text ?? '').join('');
    const prompts = machine.acpMessages().filter((m) => m.message.method === 'session/prompt');
    const pid = prompts.find((m) => textOf(m).includes('Write the cart'))!.pid;
    expect(prompts.filter((m) => m.pid === pid).map(textOf)).toEqual([`${note}\n\nWrite the cart`, `${note}\n\nAdd the totals too.`, '/review', 'Use euros.']);
    expect(items.flatMap((i) => (i.kind === 'user' ? [{ text: i.text, ...(i.byParent && { byParent: i.byParent }) }] : []))).toEqual([
      { text: 'Write the cart', byParent: true },
      { text: 'Add the totals too.', byParent: true },
      { text: '/review', byParent: true },
      { text: 'Use euros.' },
    ]);
  });

  it("archives one of its Nested sessions as the user's Archive does, holding it back while its worktree has unsaved work, and tells the user, then sends it no message", async () => {
    const { machine, checkout } = parentMachine(
      {
        prompt: 'Redesign the checkout',
        chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), { hold: 'written' }, loomTool('archive_session', { session: 2 }), { hold: 'cleaned' }, loomTool('archive_session', { session: 2 }), loomTool('send_message', { session: 2, message: 'Add the totals too.' }), 'Done.'],
      },
      { 'Write the cart': [{ chunks: ['Cart written.'] }] },
    );
    const { main, project } = await withNestedSessions(machine, checkout);

    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Redesign the checkout' });
    const task = (await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting'))).find((s) => s.id === 2)!;
    const scratch = join(task.workingCopy.path, 'cart.ts');
    writeFileSync(scratch, 'export const cart = [];\n');
    machine.release('written');
    await waitFor(main.api, 'transcript', (items) => items.filter((i) => i.kind === 'tool' && i.status !== 'running').length === 2, { sessionId: parent.id });
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === 2)).toMatchObject({ status: 'waiting' });
    rmSync(scratch);
    machine.release('cleaned');

    const [, held, archived, toArchived] = toolOutputs(await turnDone(main, parent.id));
    expect(held).toEqual({ status: 'failed', output: 'Loom refused to archive this Session: its worktree has uncommitted changes, which archiving would lose. Commit or push what you need, or ask the user.' });
    expect(parsed(archived!)).toMatchObject({ id: 2, status: 'archived' });
    expect(existsSync(task.workingCopy.path)).toBe(false);
    expect(toArchived).toEqual({ status: 'failed', output: "Loom couldn't send this message: This Session is archived." });
    expect(await waitFor(main.api, 'nestedSessionAction', (action) => action !== null)).toEqual({ kind: 'archived', parentId: parent.id, sessionId: 2 });
  });

  it("queues a message behind a question one of its Nested sessions asked, which only the user answers, and sends it once its run settles", async () => {
    const question = { elicit: { message: 'Which currency?', toolCallId: 'call_q', requestedSchema: { type: 'object', properties: { q0: { type: 'string', title: 'Currency' } }, required: [] } } };
    const { machine, checkout } = parentMachine(
      { prompt: 'Redesign the checkout', chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), { hold: 'asked' }, loomTool('send_message', { session: 2, message: 'Add the totals too.' }), 'Done.'] },
      { 'Write the cart': [{ chunks: [question, 'Cart written in euros.'] }, { chunks: ['Totals added.'] }] },
    );
    const { main, project } = await withNestedSessions(machine, checkout);

    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Redesign the checkout' });
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting' && s.waitingReason === 'question'));
    machine.release('asked');

    const [, queued] = toolOutputs(await turnDone(main, parent.id));
    expect(parsed(queued!)).toMatchObject({ id: 2, status: 'waiting', waitingReason: 'question', message: 'queued' });
    const card = (await waitFor(main.api, 'transcript', () => true, { sessionId: 2 })).find((i) => i.kind === 'question')!;
    await main.api.invoke('sessions.answer', { id: 2, itemId: card.id, answer: { q0: 'euros' } });
    const items = await waitFor(main.api, 'transcript', (list) => list.some((i) => i.kind === 'agent' && i.text === 'Totals added.'), { sessionId: 2 });
    expect(items.flatMap((i) => (i.kind === 'user' || i.kind === 'agent' ? [i.text] : []))).toEqual(['Write the cart', 'Cart written in euros.', 'Add the totals too.', 'Totals added.']);
  });

  it("stops one of its Nested sessions' run as the user's Stop does, telling the user, its last turn then saying nothing", async () => {
    const { machine, checkout } = parentMachine(
      {
        prompt: 'Redesign the checkout',
        chunks: [
          startSession({ prompt: 'Write the cart', title: 'Cart' }),
          { hold: 'written' },
          loomTool('send_message', { session: 2, message: 'Add the totals too.' }),
          { hold: 'totalling' },
          loomTool('stop_session', { session: 2 }),
          { hold: 'stopped' },
          loomTool('stop_session', { session: 2 }),
          loomTool('read_session', { session: 2 }),
          'Done.',
        ],
      },
      { 'Write the cart': [{ chunks: ['Cart written.'] }, { chunks: [{ hold: 'never' }, 'Totals added.'] }] },
    );
    const { main, project } = await withNestedSessions(machine, checkout);

    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Redesign the checkout' });
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting' && s.waitingReason === 'finished'));
    machine.release('written');
    await waitFor(main.api, 'transcript', (items) => items.filter((i) => i.kind === 'user').length === 2, { sessionId: 2 });
    machine.release('totalling');
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting' && s.waitingReason === 'stopped'));
    expect(await waitFor(main.api, 'nestedSessionAction', (action) => action?.kind === 'stopped')).toEqual({ kind: 'stopped', parentId: parent.id, sessionId: 2 });
    if (process.platform !== 'win32') await main.api.invoke('sessions.runUserCommand', { id: 2, command: 'while :; do :; done' });
    machine.release('stopped');

    const [, , stopped, again, read] = toolOutputs(await turnDone(main, parent.id));
    expect(parsed(stopped!)).toMatchObject({ id: 2, title: 'Cart' });
    expect(again).toEqual({ status: 'failed', output: "Loom couldn't stop this Session: The agent is not working on this Session." });
    expect(parsed(read!)).toMatchObject({ status: 'waiting', waitingReason: 'stopped' });
    expect(parsed(read!)).not.toHaveProperty('lastMessage');
    expect((await waitFor(main.api, 'transcript', () => true, { sessionId: 2 })).filter((i) => i.kind === 'interruption')).toEqual([expect.objectContaining({ by: 'stop' })]);
    const usersCommands = (await waitFor(main.api, 'transcript', () => true, { sessionId: 2 })).filter((i) => i.kind === 'user-command');
    expect(usersCommands.every((command) => !command.ended)).toBe(true);
  });

  it("refuses every tool for a Session that isn't one of its own Nested sessions, its Parent session, its siblings and theirs included, saying so", async () => {
    const targets = [1, 2, 4, 5, 999];
    const tools = ['read_session', 'send_message', 'stop_session', 'archive_session'];
    const calls = tools.flatMap((name) => targets.map((id) => loomTool(name, { session: id, message: 'Stop that.' })));
    const { machine, checkout } = parentMachine(
      { prompt: 'Redesign the checkout', chunks: [{ hold: 'plain' }, startSession({ prompt: 'Build the cart', title: 'Cart' }), startSession({ prompt: 'Write the address form', title: 'Address' }), 'Started.'] },
      {
        'Fix the login bug': [{ chunks: [{ hold: 'login' }, 'Fixed.'] }],
        'Build the cart': [{ chunks: [{ hold: 'siblings' }, ...calls, 'Done.'] }],
        'Write the address form': [{ chunks: [startSession({ prompt: 'Spell the street names', title: 'Streets' }), { hold: 'address' }, 'Written.'] }],
        'Spell the street names': [{ chunks: [{ hold: 'streets' }, 'Spelt.'] }],
      },
    );
    const { main, project } = await withNestedSessions(machine, checkout);
    const plain = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix the login bug' });
    expect(plain.id).toBe(1);

    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Redesign the checkout' });
    machine.release('plain');
    await waitFor(main.api, 'sessions', (list) => list.some((s) => s.id === 4 && s.parentId === parent.id) && list.some((s) => s.id === 5 && s.parentId === 4));
    machine.release('siblings');

    const outputs = toolOutputs(await turnDone(main, 3));
    expect(outputs).toEqual(
      tools.flatMap(() => targets).map((id) => ({
        status: 'failed',
        output: `Loom refused this call: Session ${id} isn't one of your Nested sessions. You see and drive only the Nested sessions you started, never the Session that started you, its other Nested sessions or theirs.`,
      })),
    );
    const untouched = await main.api.invoke('sessions.list');
    expect(untouched.find((s) => s.id === plain.id)).toMatchObject({ status: 'working' });
    expect(untouched.find((s) => s.id === 4)).toMatchObject({ status: 'working' });
    expect(untouched.find((s) => s.id === 5)).toMatchObject({ status: 'working' });
    for (const s of untouched) expect(s).not.toHaveProperty('queue');
    machine.release('login');
    machine.release('streets');
    machine.release('address');
    await waitFor(main.api, 'sessions', session(plain.id, (s) => s.status === 'waiting'));
  });
});

describe('Delegation reports', () => {
  const reports = (items: TranscriptItem[]) => items.flatMap((i) => (i.kind === 'tool' && i.title === 'loom_report' ? [{ status: i.status, output: i.output ?? '' }] : []));
  const turns = (items: TranscriptItem[]) => items.flatMap((i) => (i.kind === 'user' ? [{ text: i.text, ...(i.report && { report: i.report }) }] : []));

  it("tag the turn, one answering the user or one Nested session notifications started, with how much it needs the user and a note, which a restart keeps", async () => {
    const { machine, checkout } = parentMachine(
      {
        prompt: 'Redesign the checkout',
        chunks: [loomTool('report', { attention: 'needs', note: 'Pick the currency.' }), startSession({ prompt: 'Write the cart', title: 'Cart' }), 'Done.'],
        then: [
          {
            chunks: [
              loomTool('report', { attention: 'loud', note: 'Cart written.' }),
              loomTool('report', { attention: 'needs', note: ' ' }),
              loomTool('report', { attention: 'update', note: 'Cart written.' }),
              loomTool('report', { attention: 'needs', note: 'Pick the cart API.' }),
              'Which cart API?',
            ],
          },
        ],
      },
      { 'Write the cart': [{ chunks: ['Cart written.'] }] },
    );
    const userDataDir = tempDir('loom-user-data-');
    const main = await started(machine, userDataDir);
    await main.api.invoke('settings.set', { nestedSessions: true });
    const project = await main.api.invoke('projects.link', { path: checkout });

    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Redesign the checkout' });
    const items = await waitFor(main.api, 'transcript', (list) => list.some((i) => i.kind === 'agent' && i.text === 'Which cart API?'), { sessionId: parent.id });

    expect(reports(items)).toEqual([
      { status: 'completed', output: JSON.stringify({ attention: 'needs', note: 'Pick the currency.' }) },
      { status: 'failed', output: 'Loom refused to report on this turn: attention is none, update or needs, not "loud".' },
      { status: 'failed', output: 'Loom refused to report on this turn: give it a note, the turn in one short line.' },
      { status: 'completed', output: JSON.stringify({ attention: 'update', note: 'Cart written.' }) },
      { status: 'completed', output: JSON.stringify({ attention: 'needs', note: 'Pick the cart API.' }) },
    ]);
    const reported = [{ text: 'Redesign the checkout', report: { attention: 'needs', note: 'Pick the currency.' } }, { text: '', report: { attention: 'needs', note: 'Pick the cart API.' } }];
    expect(turns(items)).toEqual(reported);
    await waitFor(main.api, 'sessions', session(parent.id, (s) => s.status === 'waiting'));
    await main.close();

    expect(turns(await waitFor((await started(machine, userDataDir)).api, 'transcript', (list) => list.length > 0, { sessionId: parent.id }))).toEqual(reported);
  });

  it('are refused on a run no message started, such as one a background Subagent wakes, leaving the last reply its own', async () => {
    const { machine, checkout } = parentMachine({
      prompt: 'Redesign the checkout',
      chunks: [loomTool('report', { attention: 'needs', note: 'Pick the currency.' }), 'Which currency?'],
      after: [{ hold: 'woken' }, 'The search is done.', loomTool('report', { attention: 'update', note: 'Search done.' }), 'Nothing else to say.'],
    });
    const main = await started(machine, tempDir('loom-user-data-'));
    await main.api.invoke('settings.set', { nestedSessions: true });
    const project = await main.api.invoke('projects.link', { path: checkout });
    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Redesign the checkout' });
    await waitFor(main.api, 'sessions', session(parent.id, (s) => s.status === 'waiting'));

    machine.release('woken');
    const items = await waitFor(main.api, 'transcript', (list) => list.some((i) => i.kind === 'agent' && i.text === 'Nothing else to say.'), { sessionId: parent.id });

    expect(reports(items).at(-1)).toEqual({ status: 'failed', output: 'Loom refused to report on this turn: no message started it. Just write your answer.' });
    expect(turns(items)).toEqual([{ text: 'Redesign the checkout', report: { attention: 'needs', note: 'Pick the currency.' } }]);
  });
});
