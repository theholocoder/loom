import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { git, signedIn, tempMachine, until, waitFor, type AcpMessage, type AcpTurn, type MainHarness, type Machine } from './harness';
import type { TranscriptItem } from '../../src/shared/api';
import { session, loomTool, mcpEnv, startSession, parentMachine, withNestedSessions } from './nested-sessions';

describe('Nested session notifications', () => {
  const textOf = (m: AcpMessage) => (m.message.params!.prompt as Array<{ text?: string }>).map((block) => block.text ?? '').join('');
  const promptsTo = (machine: Machine, first: string) => {
    const prompts = machine.acpMessages().filter((m) => m.message.method === 'session/prompt');
    const pid = prompts.find((m) => textOf(m).includes(first))!.pid;
    return prompts.filter((m) => m.pid === pid).map(textOf);
  };
  const said = (main: MainHarness, id: number, text: string) => waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === text), { sessionId: id });
  const prompted = (items: TranscriptItem[]) => items.flatMap((i) => (i.kind === 'user' ? [{ text: i.text, ...(i.notifications && { notifications: i.notifications }) }] : []));
  const HEADING = 'Nested session notification from Loom, not a message from the user:';
  const OPENING = ['session/new', 'session/resume', 'session/load'];
  const delegates = (m: AcpMessage) => mcpEnv(m).some((v) => v.name === 'LOOM_NESTED_SESSIONS');

  it("are held while the Parent session works and sent together once its run ends, as Loom's prompt, out of its conversation and queue but for a label", async () => {
    const { machine, checkout } = parentMachine(
      {
        prompt: 'Redesign the checkout',
        chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), startSession({ prompt: 'Write the totals', title: 'Totals' }), { hold: 'parent' }, 'Done.'],
        then: [{ chunks: ['Noted.'] }],
      },
      { 'Write the cart': [{ chunks: ['Cart written.'] }], 'Write the totals': [{ chunks: [{ hold: 'totals' }, 'Totals written.'] }] },
    );
    const { main, project } = await withNestedSessions(machine, checkout);

    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Redesign the checkout' });
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting'));
    machine.release('totals');
    await waitFor(main.api, 'sessions', session(3, (s) => s.status === 'waiting'));
    expect(promptsTo(machine, 'Redesign the checkout')).toHaveLength(1);
    machine.release('parent');

    const items = await said(main, parent.id, 'Noted.');
    await waitFor(main.api, 'sessions', session(parent.id, (s) => s.status === 'waiting'));
    expect(prompted(items)).toEqual([
      { text: 'Redesign the checkout' },
      {
        text: '',
        notifications: [
          { sessionId: 2, title: 'Cart', kind: 'finished' },
          { sessionId: 3, title: 'Totals', kind: 'finished' },
        ],
      },
    ]);
    expect(promptsTo(machine, 'Redesign the checkout')).toEqual(['Redesign the checkout', `${HEADING}\n- Your Nested session 2 “Cart” finished.\n- Your Nested session 3 “Totals” finished.`]);
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === parent.id)).not.toHaveProperty('queue');
  });

  it('arriving while the experiment is off are sent once it is on again, to an agent with the tools to act on them', async () => {
    const { machine, checkout } = parentMachine(
      { prompt: 'Redesign the checkout', chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), 'Done.'] },
      { 'Write the cart': [{ chunks: [{ hold: 'cart' }, 'Cart written.'] }] },
    );
    const { main, project } = await withNestedSessions(machine, checkout);
    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Redesign the checkout' });
    await said(main, parent.id, 'Done.');
    await waitFor(main.api, 'sessions', session(parent.id, (s) => s.status === 'waiting'));

    const opened = () => machine.acpMessages().filter((m) => OPENING.includes(m.message.method!));
    await main.api.invoke('settings.set', { nestedSessions: false });
    machine.release('cart');
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting'));

    await main.api.invoke('settings.set', { nestedSessions: true });

    const items = await waitFor(main.api, 'transcript', (all) => prompted(all).length === 2, { sessionId: parent.id });
    expect(prompted(items)[1]).toEqual({ text: '', notifications: [{ sessionId: 2, title: 'Cart', kind: 'finished' }] });
    const notifiedPrompts = () => machine.acpMessages().filter((m) => m.message.method === 'session/prompt' && textOf(m).startsWith(HEADING));
    await until(() => notifiedPrompts().length > 0);
    const notified = new Set(notifiedPrompts().map((m) => m.pid));
    expect(opened().filter((m) => notified.has(m.pid)).map(delegates)).toEqual([true]);
  });

  it('tell the Parent session when one of its Nested sessions finishes, fails, asks a question, is held on an Approval request or gets a message from the user, with what it said', async () => {
    const question = { elicit: { message: 'Which currency?', toolCallId: 'call_q', requestedSchema: { type: 'object', properties: { q0: { type: 'string', title: 'Currency' } }, required: [] } } };
    const elsewhere = { permission: { toolCallId: 'call_w', name: 'write', title: '/etc/hosts', kind: 'edit', locations: [{ path: '/etc/hosts' }], rawInput: { path: '/etc/hosts', content: 'hi\n' } } };
    const { machine, checkout } = parentMachine(
      {
        prompt: 'Redesign the checkout',
        chunks: [
          startSession({ prompt: 'Write the cart', title: 'Cart' }),
          startSession({ prompt: 'Write the totals', title: 'Totals' }),
          startSession({ prompt: 'Write the payment step', title: 'Payment' }),
          startSession({ prompt: 'Write the address form', title: 'Address' }),
          { hold: 'parent' },
          'Done.',
        ],
        then: [{ chunks: ['Noted.'] }],
      },
      {
        'Write the cart': [{ chunks: ['Cart written.'] }, { chunks: ['Euros used.'] }],
        'Write the totals': [{ chunks: [{ hold: 'totals' }], error: 'Model overloaded' }],
        'Write the payment step': [{ chunks: [{ hold: 'payment' }, question, 'Payment written.'] }],
        'Write the address form': [{ chunks: [{ hold: 'address' }, elsewhere, 'Address written.'] }],
      },
    );
    const { main, project } = await withNestedSessions(machine, checkout);

    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Redesign the checkout' });
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting'));
    machine.release('totals');
    const failed = (await waitFor(main.api, 'sessions', session(3, (s) => s.waitingReason === 'error'))).find((s) => s.id === 3)!;
    machine.release('payment');
    await waitFor(main.api, 'sessions', session(4, (s) => s.waitingReason === 'question'));
    machine.release('address');
    await waitFor(main.api, 'sessions', session(5, (s) => s.waitingReason === 'approval'));
    await main.api.invoke('sessions.send', { id: 2, prompt: 'Use euros.' });
    await said(main, 2, 'Euros used.');
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting'));
    machine.release('parent');

    const items = await said(main, parent.id, 'Noted.');
    expect(failed.error).toContain('Model overloaded');
    expect(prompted(items)[1]).toEqual({
      text: '',
      notifications: [
        { sessionId: 2, title: 'Cart', kind: 'finished' },
        { sessionId: 3, title: 'Totals', kind: 'failed', detail: failed.error },
        { sessionId: 4, title: 'Payment', kind: 'question', detail: 'Which currency?' },
        { sessionId: 5, title: 'Address', kind: 'approval', detail: '/etc/hosts' },
        { sessionId: 2, title: 'Cart', kind: 'message', detail: 'Use euros.' },
        { sessionId: 2, title: 'Cart', kind: 'finished' },
      ],
    });
    expect(promptsTo(machine, 'Redesign the checkout')[1]).toBe(
      [
        HEADING,
        '- Your Nested session 2 “Cart” finished.',
        `- Your Nested session 3 “Totals” failed: ${failed.error}`,
        '- Your Nested session 4 “Payment” asked a question, which only the user answers: Which currency?',
        '- Your Nested session 5 “Address” is held on an Approval request, which only the user answers: /etc/hosts',
        '- The user wrote to your Nested session 2 “Cart”: Use euros.',
        '- Your Nested session 2 “Cart” finished.',
      ].join('\n'),
    );
    const asked = (id: number, kind: 'question' | 'approval') => waitFor(main.api, 'transcript', () => true, { sessionId: id }).then((list) => list.find((i) => i.kind === kind)!);
    await main.api.invoke('sessions.answer', { id: 4, itemId: (await asked(4, 'question')).id, answer: { q0: 'euros' } });
    await main.api.invoke('sessions.approve', { id: 5, itemId: (await asked(5, 'approval')).id, decision: 'deny' });
    for (const id of [4, 5]) await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting' && s.waitingReason !== 'question' && s.waitingReason !== 'approval'));
  });

  it("pause after 10 turns in a row they started without a message from the user, the Parent session left Waiting saying so, until the user's next message, which they go with; the Parent session's own messages are no news", async () => {
    const again = { chunks: [loomTool('send_message', { session: 2, message: 'Once more.' }), 'Sent.'] };
    const { machine, checkout } = parentMachine(
      { prompt: 'Redesign the checkout', chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), 'Done.'], then: [...Array.from({ length: 10 }, () => again), { chunks: ['Resumed.'] }] },
      { 'Write the cart': Array.from({ length: 11 }, () => ({ chunks: ['Written.'] })) },
    );
    const { main, project } = await withNestedSessions(machine, checkout);

    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Redesign the checkout' });

    const paused = await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'notifications-paused'), { sessionId: parent.id });
    await waitFor(main.api, 'sessions', session(parent.id, (s) => s.status === 'waiting' && s.unread));
    await waitFor(main.api, 'transcript', (items) => items.filter((i) => i.kind === 'user').length === 11, { sessionId: 2 });
    expect(paused.at(-1)).toMatchObject({ kind: 'notifications-paused', turns: 10 });
    const told = prompted(paused).slice(1);
    expect(told).toHaveLength(10);
    expect(told.every((p) => p.text === '' && p.notifications?.every((n) => n.sessionId === 2 && n.kind === 'finished'))).toBe(true);
    expect(promptsTo(machine, 'Redesign the checkout')).toHaveLength(11);

    await main.api.invoke('sessions.send', { id: parent.id, prompt: 'Carry on.' });

    const items = await said(main, parent.id, 'Resumed.');
    expect(prompted(items).at(-1)).toEqual({ text: 'Carry on.', notifications: [{ sessionId: 2, title: 'Cart', kind: 'finished' }] });
    expect(promptsTo(machine, 'Redesign the checkout')).toHaveLength(12);
  });

  describe('on news from Babysit', () => {
    const MINUTE = 60_000;
    const PULL = 'https://github.com/theholocoder/loom/pull/12';
    const comment = { comments: [{ id: 2, author: 'bob', body: 'Please add a test', url: `${PULL}#c2` }] };

    async function babysatNestedSession(parentThen: AcpTurn[], sessionTurns: AcpTurn[]) {
      const machine = tempMachine();
      const issues = [{ number: 31, title: 'Fix the login bug', body: 'Signing in with SSO returns a 500.', url: 'https://github.com/theholocoder/loom/issues/31' }];
      const forge = (activity: Record<string, unknown> = {}) =>
        machine.installForgeCli('gh', { signedInHosts: ['github.com'], issues, mergeRequests: [{ number: 12, url: PULL, branch: 'loom/31-fix-login-bug', ...activity }] });
      forge();
      machine.installOpencode({
        version: 'opencode v2.1.4',
        integrations: signedIn,
        acp: { turns: [], promptTurns: { 'Follow the billing issues': [{ chunks: [startSession({ prompt: 'Fix it.', title: 'Login bug', issue: '#31' }), 'Done.'] }, ...parentThen], 'Fix it.': sessionTurns } },
      });
      const checkout = machine.gitClone(machine.gitOrigin('loom', 'main'), 'loom');
      git(checkout, 'remote', 'set-url', 'origin', 'https://github.com/theholocoder/loom.git');
      const { main, project } = await withNestedSessions(machine, checkout);
      await waitFor(main.api, 'projects', (projects) => projects.some((p) => p.forge.state === 'available'));
      const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Follow the billing issues' });
      await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting' && s.babysit?.lastPollAt !== undefined));
      await said(main, parent.id, 'Noted.');
      await waitFor(main.api, 'sessions', session(parent.id, (s) => s.status === 'waiting'));
      return { machine, main, parent, forge };
    }

    async function commentArrives(main: MainHarness, forge: (activity: Record<string, unknown>) => void) {
      forge(comment);
      await main.elapse(3 * MINUTE);
      const at = main.clock.now();
      await waitFor(main.api, 'sessions', session(2, (s) => s.babysit?.lastPollAt === at));
      await main.elapse(2 * MINUTE);
    }

    it('tell the Parent session what would have made its Session Waiting', async () => {
      const { machine, main, parent, forge } = await babysatNestedSession([{ chunks: ['Noted.'] }, { chunks: ['Reading the review.'] }], [{ chunks: ['Fixed.'] }]);

      await commentArrives(main, forge);

      const items = await said(main, parent.id, 'Reading the review.');
      expect((await main.api.invoke('sessions.list')).find((s) => s.id === 2)).toMatchObject({ waitingReason: 'feedback' });
      expect(prompted(items).at(-1)).toEqual({ text: '', notifications: [{ sessionId: 2, title: 'Login bug', kind: 'babysit', detail: 'a comment' }] });
      expect(promptsTo(machine, 'Follow the billing issues').at(-1)).toBe(`${HEADING}\n- Your Nested session 2 “Login bug” has news from Babysit on its Merge request: a comment`);
    });

    it("leave Babysit's auto-prompt to prompt the Session itself, the Parent session told only once it finishes", async () => {
      const { machine, main, parent, forge } = await babysatNestedSession([{ chunks: ['Noted.'] }, { chunks: ['Good.'] }], [{ chunks: ['Fixed.'] }, { chunks: ['Test added.'] }]);
      await main.api.invoke('sessions.setAutoPrompt', { id: 2, on: true });

      await commentArrives(main, forge);

      await said(main, 2, 'Test added.');
      const items = await said(main, parent.id, 'Good.');
      expect(prompted(items).at(-1)).toEqual({ text: '', notifications: [{ sessionId: 2, title: 'Login bug', kind: 'finished' }] });
      expect(promptsTo(machine, 'Fix it.').at(-1)).toContain('Please add a test');
    });

    async function pollEnded(main: MainHarness) {
      await main.elapse(3 * MINUTE);
      await waitFor(main.api, 'sessions', session(2, (s) => s.mergeRequestState !== 'open'));
    }

    it.each([
      ['merged', 'had its Merge request #12 merged, and Loom archived it.'],
      ['closed', 'had its Merge request #12 closed without merging, and Loom archived it.'],
    ] as const)('tell the Parent session once that its Merge request was %s, which archived it', async (state, told) => {
      const { machine, main, parent, forge } = await babysatNestedSession([{ chunks: ['Noted.'] }, { chunks: ['Next piece.'] }], [{ chunks: ['Fixed.'] }]);

      forge({ state });
      await pollEnded(main);

      const items = await said(main, parent.id, 'Next piece.');
      await waitFor(main.api, 'sessions', session(parent.id, (s) => s.status === 'waiting'));
      expect(prompted(items).slice(2)).toEqual([{ text: '', notifications: [{ sessionId: 2, title: 'Login bug', kind: state, number: 12, archive: 'done' }] }]);
      expect(promptsTo(machine, 'Follow the billing issues').at(-1)).toBe(`${HEADING}\n- Your Nested session 2 “Login bug” ${told}`);
    });

    it('tell the Parent session both that its Merge request was merged and that unsaved work kept it from being archived', async () => {
      const { machine, main, parent, forge } = await babysatNestedSession([{ chunks: ['Noted.'] }, { chunks: ['Work left.'] }], [{ chunks: ['Fixed.'] }]);
      const { workingCopy } = (await main.api.invoke('sessions.list')).find((s) => s.id === 2)!;
      writeFileSync(join(workingCopy.path, 'notes.md'), 'Not committed yet\n');

      forge({ state: 'merged' });
      await pollEnded(main);

      const items = await said(main, parent.id, 'Work left.');
      expect((await main.api.invoke('sessions.list')).find((s) => s.id === 2)).toMatchObject({ status: 'waiting', waitingReason: 'unsaved-work' });
      expect(prompted(items).slice(2)).toEqual([{ text: '', notifications: [{ sessionId: 2, title: 'Login bug', kind: 'merged', number: 12, archive: 'unsaved-work' }] }]);
      expect(promptsTo(machine, 'Follow the billing issues').at(-1)).toBe(`${HEADING}\n- Your Nested session 2 “Login bug” had its Merge request #12 merged, but Loom didn't archive it: its worktree has unsaved work.`);
    });

    it('of several merges while the Parent session works go together, in one turn', async () => {
      const machine = tempMachine();
      const pieces = [
        { id: 2, issue: 31, title: 'Login bug', branch: 'loom/31-fix-login-bug', number: 12 },
        { id: 3, issue: 32, title: 'Logout bug', branch: 'loom/32-fix-logout-bug', number: 13 },
      ];
      const issues = pieces.map(({ issue, title }) => ({ number: issue, title: `Fix ${title.toLowerCase()}`, body: '', url: `https://github.com/theholocoder/loom/issues/${issue}` }));
      const forge = (activity: Record<string, unknown> = {}) =>
        machine.installForgeCli('gh', { signedInHosts: ['github.com'], issues, mergeRequests: pieces.map(({ number, branch }) => ({ number, branch, url: `https://github.com/theholocoder/loom/pull/${number}`, ...activity })) });
      forge();
      machine.installOpencode({
        version: 'opencode v2.1.4',
        integrations: signedIn,
        acp: {
          turns: [],
          promptTurns: { 'Follow the billing issues': [{ chunks: [...pieces.map(({ issue, title }) => startSession({ prompt: `Fix ${title}.`, title, issue: `#${issue}` })), { hold: 'parent' }, 'Done.'] }, { chunks: ['Both merged.'] }], 'Fix Login bug.': [{ chunks: ['Fixed.'] }], 'Fix Logout bug.': [{ chunks: ['Fixed.'] }] },
        },
      });
      const checkout = machine.gitClone(machine.gitOrigin('loom', 'main'), 'loom');
      git(checkout, 'remote', 'set-url', 'origin', 'https://github.com/theholocoder/loom.git');
      const { main, project } = await withNestedSessions(machine, checkout);
      await waitFor(main.api, 'projects', (projects) => projects.some((p) => p.forge.state === 'available'));
      const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Follow the billing issues' });
      for (const { id } of pieces) await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting' && s.babysit?.lastPollAt !== undefined));

      forge({ state: 'merged' });
      await main.elapse(3 * MINUTE);
      for (const { id } of pieces) await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'merge-request-ended'), { sessionId: id });
      machine.release('parent');

      const items = await said(main, parent.id, 'Both merged.');
      await waitFor(main.api, 'sessions', session(parent.id, (s) => s.status === 'waiting'));
      const turns = prompted(items).slice(1);
      expect(turns).toHaveLength(1);
      expect(turns[0]!.notifications!.filter((n) => n.kind !== 'finished').sort((x, y) => x.sessionId - y.sessionId)).toEqual(pieces.map(({ id, title, number }) => ({ sessionId: id, title, kind: 'merged', number, archive: 'done' })));
    });

    it('tell the Parent session once of a merge whose archive failed, with why', async () => {
      const { machine, main, parent, forge } = await babysatNestedSession([{ chunks: ['Noted.'] }, { chunks: ['Archive failed.'] }], [{ chunks: ['Fixed.'] }]);
      const { workingCopy } = (await main.api.invoke('sessions.list')).find((s) => s.id === 2)!;
      git(workingCopy.path, 'worktree', 'lock', workingCopy.path);

      forge({ state: 'merged' });
      await pollEnded(main);

      const items = await said(main, parent.id, 'Archive failed.');
      await waitFor(main.api, 'sessions', session(parent.id, (s) => s.status === 'waiting'));
      const { error } = (await main.api.invoke('sessions.list')).find((s) => s.id === 2)!;
      expect(error).toContain('is still there');
      expect(prompted(items).slice(2)).toEqual([{ text: '', notifications: [{ sessionId: 2, title: 'Login bug', kind: 'failed', detail: `its Merge request #12 was merged, but Loom couldn't archive it: ${error}` }] }]);
      expect(promptsTo(machine, 'Follow the billing issues')).toHaveLength(3);
    });

    it('still tell the Parent session of a merge whose archive was undone while it was held, no longer saying it is archived', async () => {
      const { machine, main, parent, forge } = await babysatNestedSession([{ chunks: ['Noted.'] }, { chunks: [{ hold: 'parent' }, 'Busy.'] }, { chunks: ['Merge noted.'] }], [{ chunks: ['Fixed.'] }]);
      await main.api.invoke('sessions.send', { id: parent.id, prompt: 'Look at the invoices.' });

      forge({ state: 'merged' });
      await pollEnded(main);
      await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'merge-request-ended'), { sessionId: 2 });
      expect(await main.api.invoke('sessions.unarchive', { id: 2 })).toEqual({ reopened: true });
      machine.release('parent');

      await said(main, parent.id, 'Merge noted.');
      expect(promptsTo(machine, 'Follow the billing issues').at(-1)).toBe(`${HEADING}\n- Your Nested session 2 “Login bug” had its Merge request #12 merged.`);
    });
  });

  it("wait for the user's next message once the user stopped the Parent session, rather than start it again", async () => {
    const { machine, checkout } = parentMachine(
      { prompt: 'Redesign the checkout', chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), { hold: 'parent' }, 'Done.'], then: [{ chunks: ['Going on.'] }] },
      { 'Write the cart': [{ chunks: [{ hold: 'cart' }, 'Cart written.'] }] },
    );
    const { main, project } = await withNestedSessions(machine, checkout);
    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Redesign the checkout' });
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'working'));
    await main.api.invoke('sessions.stop', { id: parent.id });
    await waitFor(main.api, 'sessions', session(parent.id, (s) => s.waitingReason === 'stopped'));

    machine.release('cart');
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting'));
    expect(prompted(await waitFor(main.api, 'transcript', () => true, { sessionId: parent.id }))).toEqual([{ text: 'Redesign the checkout' }]);
    await main.api.invoke('sessions.send', { id: parent.id, prompt: 'Go on.' });

    const items = await said(main, parent.id, 'Going on.');
    expect(prompted(items).at(-1)).toEqual({ text: 'Go on.', notifications: [{ sessionId: 2, title: 'Cart', kind: 'finished' }] });
    machine.release('parent');
  });

  it("go with a message the user sends the Parent session while they are held, in the one turn", async () => {
    const { machine, checkout } = parentMachine(
      { prompt: 'Redesign the checkout', chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), { hold: 'parent' }, 'Done.'], then: [{ chunks: ['Both noted.'] }] },
      { 'Write the cart': [{ chunks: ['Cart written.'] }] },
    );
    const { main, project } = await withNestedSessions(machine, checkout);

    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Redesign the checkout' });
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting'));
    await main.api.invoke('sessions.send', { id: parent.id, prompt: 'Then the payment step.' });
    machine.release('parent');

    const items = await said(main, parent.id, 'Both noted.');
    await waitFor(main.api, 'sessions', session(parent.id, (s) => s.status === 'waiting'));
    expect(prompted(items).slice(1)).toEqual([{ text: 'Then the payment step.', notifications: [{ sessionId: 2, title: 'Cart', kind: 'finished' }] }]);
    expect(promptsTo(machine, 'Redesign the checkout').slice(1)).toEqual([`${HEADING}\n- Your Nested session 2 “Cart” finished.\n\nThe user's message to you:\n\nThen the payment step.`]);
  });

  it('wait for the next turn when the user sends the Parent session a slash command while they are held, so the agent still reads it as a command', async () => {
    const { machine, checkout } = parentMachine(
      { prompt: 'Redesign the checkout', chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), { hold: 'parent' }, 'Done.'], then: [{ chunks: ['Reviewed.'] }, { chunks: ['Cart noted.'] }] },
      { 'Write the cart': [{ chunks: ['Cart written.'] }] },
    );
    const { main, project } = await withNestedSessions(machine, checkout);

    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Redesign the checkout' });
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting'));
    await main.api.invoke('sessions.send', { id: parent.id, prompt: '/code-review' });
    machine.release('parent');

    const items = await said(main, parent.id, 'Cart noted.');
    await waitFor(main.api, 'sessions', session(parent.id, (s) => s.status === 'waiting'));
    expect(prompted(items).slice(1)).toEqual([{ text: '/code-review' }, { text: '', notifications: [{ sessionId: 2, title: 'Cart', kind: 'finished' }] }]);
    expect(promptsTo(machine, 'Redesign the checkout').slice(1)).toEqual(['/code-review', `${HEADING}\n- Your Nested session 2 “Cart” finished.`]);
  });

  it('go with a message the user sends the Parent session while they are held that starts with a path, not a command, in the one turn', async () => {
    const { machine, checkout } = parentMachine(
      { prompt: 'Redesign the checkout', chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), { hold: 'parent' }, 'Done.'], then: [{ chunks: ['Both noted.'] }] },
      { 'Write the cart': [{ chunks: ['Cart written.'] }] },
    );
    const { main, project } = await withNestedSessions(machine, checkout);

    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Redesign the checkout' });
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting'));
    await main.api.invoke('sessions.send', { id: parent.id, prompt: '/src/cart.ts throws on checkout' });
    machine.release('parent');

    const items = await said(main, parent.id, 'Both noted.');
    await waitFor(main.api, 'sessions', session(parent.id, (s) => s.status === 'waiting'));
    expect(prompted(items).slice(1)).toEqual([{ text: '/src/cart.ts throws on checkout', notifications: [{ sessionId: 2, title: 'Cart', kind: 'finished' }] }]);
  });

  describe('on an archive', () => {
    const HOUR = 60 * 60_000;
    const DAY = 24 * HOUR;

    async function parentOfCart(parentThen: AcpTurn[]) {
      const { machine, checkout } = parentMachine({ prompt: 'Redesign the checkout', chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), 'Done.'], then: [{ chunks: ['Noted.'] }, ...parentThen] }, { 'Write the cart': [{ chunks: ['Cart written.'] }] });
      const { main, project } = await withNestedSessions(machine, checkout);
      const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Redesign the checkout' });
      await said(main, parent.id, 'Noted.');
      await waitFor(main.api, 'sessions', session(parent.id, (s) => s.status === 'waiting'));
      return { machine, main, parent };
    }

    it('by the user tell the Parent session who archived it', async () => {
      const { machine, main, parent } = await parentOfCart([{ chunks: ['Cart gone.'] }]);

      await main.api.invoke('sessions.archive', { id: 2 });

      const items = await said(main, parent.id, 'Cart gone.');
      expect(prompted(items).slice(2)).toEqual([{ text: '', notifications: [{ sessionId: 2, title: 'Cart', kind: 'archived', by: 'user' }] }]);
      expect(promptsTo(machine, 'Redesign the checkout').at(-1)).toBe(`${HEADING}\n- Your Nested session 2 “Cart” was archived by the user.`);
    });

    it('by Loom, once left Waiting, tell the Parent session so', async () => {
      const { machine, main, parent } = await parentOfCart([]);
      await main.api.invoke('sessions.snooze', { id: parent.id, until: main.clock.now() + 7 * DAY });
      await main.api.invoke('settings.set', { autoArchive: { on: true, days: 1 } });

      await main.elapse(DAY + 2 * HOUR);

      const items = await said(main, parent.id, 'Started.');
      expect(prompted(items).slice(2)).toEqual([{ text: '', notifications: [{ sessionId: 2, title: 'Cart', kind: 'archived', by: 'loom' }] }]);
      expect(machine.acpMessages().filter((m) => m.message.method === 'session/prompt').map(textOf).at(-1)).toBe(`${HEADING}\n- Your Nested session 2 “Cart” was archived by Loom, after being left Waiting.`);
    });

    it('by Loom of a Parent session left Waiting too start no turn in it', async () => {
      const { main, parent } = await parentOfCart([]);
      await main.api.invoke('settings.set', { autoArchive: { on: true, days: 1 } });

      await main.elapse(DAY + 2 * HOUR);

      await waitFor(main.api, 'sessions', (list) => list.every((s) => s.status === 'archived'));
      await waitFor(main.api, 'cleanupNotice', (notice) => notice?.kind === 'auto-archived' && notice.sessionIds.length === 2);
      expect(prompted(await waitFor(main.api, 'transcript', () => true, { sessionId: parent.id }))).toHaveLength(2);
    });

    it('the Parent session did itself tell it nothing', async () => {
      const { machine, main, parent } = await parentOfCart([{ chunks: [loomTool('archive_session', { session: 2 }), 'Archived it.'] }, { chunks: ['Carried on.'] }]);

      await main.api.invoke('sessions.send', { id: parent.id, prompt: 'Archive the cart.' });
      await said(main, parent.id, 'Archived it.');
      await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'archived'));
      await waitFor(main.api, 'sessions', session(parent.id, (s) => s.status === 'waiting'));
      await main.api.invoke('sessions.send', { id: parent.id, prompt: 'Carry on.' });

      const items = await said(main, parent.id, 'Carried on.');
      expect(prompted(items).slice(2)).toEqual([{ text: 'Archive the cart.' }, { text: 'Carry on.' }]);
      expect(promptsTo(machine, 'Redesign the checkout').at(-1)).toBe('Carry on.');
    });

    it("along with the Parent session's own tell it nothing, once reopened either", async () => {
      const { main, parent } = await parentOfCart([{ chunks: ['Back.'] }]);

      expect(await main.api.invoke('sessions.archive', { id: parent.id })).toEqual({ archived: true });
      expect((await main.api.invoke('sessions.list')).map((s) => s.status)).toEqual(['archived', 'archived']);
      await main.api.invoke('sessions.send', { id: parent.id, prompt: 'Back to it.' });

      const items = await waitFor(main.api, 'transcript', (all) => prompted(all).length === 3, { sessionId: parent.id });
      expect(prompted(items).at(-1)).toEqual({ text: 'Back to it.' });
    });

    it('undone while they are held are dropped', async () => {
      const { machine, main, parent } = await parentOfCart([{ chunks: [{ hold: 'parent' }, 'Busy.'] }, { chunks: ['Carried on.'] }]);
      await main.api.invoke('sessions.send', { id: parent.id, prompt: 'Look at the totals.' });
      await main.api.invoke('sessions.archive', { id: 2 });
      expect(await main.api.invoke('sessions.unarchive', { id: 2 })).toEqual({ reopened: true });
      machine.release('parent');
      await said(main, parent.id, 'Busy.');
      await waitFor(main.api, 'sessions', session(parent.id, (s) => s.status === 'waiting'));

      await main.api.invoke('sessions.send', { id: parent.id, prompt: 'Carry on.' });

      const items = await said(main, parent.id, 'Carried on.');
      expect(prompted(items).slice(2)).toEqual([{ text: 'Look at the totals.' }, { text: 'Carry on.' }]);
    });
  });
});
