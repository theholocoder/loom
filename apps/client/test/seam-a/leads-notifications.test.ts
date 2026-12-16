import { describe, expect, it } from 'vitest';
import { git, tempMachine, waitFor, type AcpMessage, type AcpTurn, type MainHarness, type Machine } from './harness';
import type { TranscriptItem } from '../../src/shared/api';
import { signedIn, session, loomTool, startSession, leadMachine, withLeads } from './leads';

describe('Lead notifications', () => {
  const textOf = (m: AcpMessage) => (m.message.params!.prompt as Array<{ text?: string }>).map((block) => block.text ?? '').join('');
  const promptsTo = (machine: Machine, first: string) => {
    const prompts = machine.acpMessages().filter((m) => m.message.method === 'session/prompt');
    const pid = prompts.find((m) => textOf(m).includes(first))!.pid;
    return prompts.filter((m) => m.pid === pid).map(textOf);
  };
  const said = (main: MainHarness, id: number, text: string) => waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === text), { sessionId: id });
  const prompted = (items: TranscriptItem[]) => items.flatMap((i) => (i.kind === 'user' ? [{ text: i.text, ...(i.notifications && { notifications: i.notifications }) }] : []));
  const HEADING = 'Lead notification from Loom, not a message from the user:';

  it("are held while the Lead works and sent together once its run ends, as Loom's prompt, out of its conversation and queue but for a label", async () => {
    const { machine, checkout } = leadMachine(
      {
        prompt: 'Lead the checkout redesign',
        chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), startSession({ prompt: 'Write the totals', title: 'Totals' }), { hold: 'lead' }, 'Done.'],
        then: [{ chunks: ['Noted.'] }],
      },
      { 'Write the cart': [{ chunks: ['Cart written.'] }], 'Write the totals': [{ chunks: [{ hold: 'totals' }, 'Totals written.'] }] },
    );
    const { main, project } = await withLeads(machine, checkout);

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting'));
    machine.release('totals');
    await waitFor(main.api, 'sessions', session(3, (s) => s.status === 'waiting'));
    expect(promptsTo(machine, 'Lead the checkout redesign')).toHaveLength(1);
    machine.release('lead');

    const items = await said(main, lead.id, 'Noted.');
    await waitFor(main.api, 'sessions', session(lead.id, (s) => s.status === 'waiting'));
    expect(prompted(items)).toEqual([
      { text: 'Lead the checkout redesign' },
      {
        text: '',
        notifications: [
          { sessionId: 2, title: 'Cart', kind: 'finished' },
          { sessionId: 3, title: 'Totals', kind: 'finished' },
        ],
      },
    ]);
    expect(promptsTo(machine, 'Lead the checkout redesign')).toEqual(['Lead the checkout redesign', `${HEADING}\n- Your Session 2 “Cart” finished.\n- Your Session 3 “Totals” finished.`]);
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === lead.id)).not.toHaveProperty('queue');
  });

  it('tell the Lead when one of its Sessions finishes, fails, asks a question, is held on an Approval request or gets a message from the user, with what it said', async () => {
    const question = { elicit: { message: 'Which currency?', toolCallId: 'call_q', requestedSchema: { type: 'object', properties: { q0: { type: 'string', title: 'Currency' } }, required: [] } } };
    const elsewhere = { permission: { toolCallId: 'call_w', name: 'write', title: '/etc/hosts', kind: 'edit', locations: [{ path: '/etc/hosts' }], rawInput: { path: '/etc/hosts', content: 'hi\n' } } };
    const { machine, checkout } = leadMachine(
      {
        prompt: 'Lead the checkout redesign',
        chunks: [
          startSession({ prompt: 'Write the cart', title: 'Cart' }),
          startSession({ prompt: 'Write the totals', title: 'Totals' }),
          startSession({ prompt: 'Write the payment step', title: 'Payment' }),
          startSession({ prompt: 'Write the address form', title: 'Address' }),
          { hold: 'lead' },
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
    const { main, project } = await withLeads(machine, checkout);

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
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
    machine.release('lead');

    const items = await said(main, lead.id, 'Noted.');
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
    expect(promptsTo(machine, 'Lead the checkout redesign')[1]).toBe(
      [
        HEADING,
        '- Your Session 2 “Cart” finished.',
        `- Your Session 3 “Totals” failed: ${failed.error}`,
        '- Your Session 4 “Payment” asked a question, which only the user answers: Which currency?',
        '- Your Session 5 “Address” is held on an Approval request, which only the user answers: /etc/hosts',
        '- The user wrote to your Session 2 “Cart”: Use euros.',
        '- Your Session 2 “Cart” finished.',
      ].join('\n'),
    );
    const asked = (id: number, kind: 'question' | 'approval') => waitFor(main.api, 'transcript', () => true, { sessionId: id }).then((list) => list.find((i) => i.kind === kind)!);
    await main.api.invoke('sessions.answer', { id: 4, itemId: (await asked(4, 'question')).id, answer: { q0: 'euros' } });
    await main.api.invoke('sessions.approve', { id: 5, itemId: (await asked(5, 'approval')).id, decision: 'deny' });
    for (const id of [4, 5]) await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting' && s.waitingReason !== 'question' && s.waitingReason !== 'approval'));
  });

  it("pause after 10 turns in a row they started without a message from the user, the Lead left Waiting saying so, until the user's next message, which they go with; the Lead's own messages are no news", async () => {
    const again = { chunks: [loomTool('send_message', { session: 2, message: 'Once more.' }), 'Sent.'] };
    const { machine, checkout } = leadMachine(
      { prompt: 'Lead the checkout redesign', chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), 'Done.'], then: [...Array.from({ length: 10 }, () => again), { chunks: ['Resumed.'] }] },
      { 'Write the cart': Array.from({ length: 11 }, () => ({ chunks: ['Written.'] })) },
    );
    const { main, project } = await withLeads(machine, checkout);

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });

    const paused = await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'notifications-paused'), { sessionId: lead.id });
    await waitFor(main.api, 'sessions', session(lead.id, (s) => s.status === 'waiting' && s.unread));
    await waitFor(main.api, 'transcript', (items) => items.filter((i) => i.kind === 'user').length === 11, { sessionId: 2 });
    expect(paused.at(-1)).toMatchObject({ kind: 'notifications-paused', turns: 10 });
    const told = prompted(paused).slice(1);
    expect(told).toHaveLength(10);
    expect(told.every((p) => p.text === '' && p.notifications?.every((n) => n.sessionId === 2 && n.kind === 'finished'))).toBe(true);
    expect(promptsTo(machine, 'Lead the checkout redesign')).toHaveLength(11);

    await main.api.invoke('sessions.send', { id: lead.id, prompt: 'Carry on.' });

    const items = await said(main, lead.id, 'Resumed.');
    expect(prompted(items).at(-1)).toEqual({ text: 'Carry on.', notifications: [{ sessionId: 2, title: 'Cart', kind: 'finished' }] });
    expect(promptsTo(machine, 'Lead the checkout redesign')).toHaveLength(12);
  });

  describe('on news from Babysit', () => {
    const MINUTE = 60_000;
    const PULL = 'https://github.com/theholocoder/loom/pull/12';
    const comment = { comments: [{ id: 2, author: 'bob', body: 'Please add a test', url: `${PULL}#c2` }] };

    async function babysatLeadsSession(leadThen: AcpTurn[], sessionTurns: AcpTurn[]) {
      const machine = tempMachine();
      const issues = [{ number: 31, title: 'Fix the login bug', body: 'Signing in with SSO returns a 500.', url: 'https://github.com/theholocoder/loom/issues/31' }];
      const forge = (activity: Record<string, unknown> = {}) =>
        machine.installForgeCli('gh', { signedInHosts: ['github.com'], issues, mergeRequests: [{ number: 12, url: PULL, branch: 'loom/31-fix-login-bug', ...activity }] });
      forge();
      machine.installOpencode({
        version: 'opencode v2.1.4',
        integrations: signedIn,
        acp: { turns: [], promptTurns: { 'Follow the billing issues': [{ chunks: [startSession({ prompt: 'Fix it.', title: 'Login bug', issue: '#31' }), 'Done.'] }, ...leadThen], 'Fix it.': sessionTurns } },
      });
      const checkout = machine.gitClone(machine.gitOrigin('loom', 'main'), 'loom');
      git(checkout, 'remote', 'set-url', 'origin', 'https://github.com/theholocoder/loom.git');
      const { main, project } = await withLeads(machine, checkout);
      await waitFor(main.api, 'projects', (projects) => projects.some((p) => p.forge.state === 'available'));
      const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Follow the billing issues', lead: true });
      await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting' && s.babysit?.lastPollAt !== undefined));
      await said(main, lead.id, 'Noted.');
      await waitFor(main.api, 'sessions', session(lead.id, (s) => s.status === 'waiting'));
      return { machine, main, lead, forge };
    }

    async function commentArrives(main: MainHarness, forge: (activity: Record<string, unknown>) => void) {
      forge(comment);
      await main.elapse(3 * MINUTE);
      const at = main.clock.now();
      await waitFor(main.api, 'sessions', session(2, (s) => s.babysit?.lastPollAt === at));
      await main.elapse(2 * MINUTE);
    }

    it('tell the Lead what would have made its Session Waiting', async () => {
      const { machine, main, lead, forge } = await babysatLeadsSession([{ chunks: ['Noted.'] }, { chunks: ['Reading the review.'] }], [{ chunks: ['Fixed.'] }]);

      await commentArrives(main, forge);

      const items = await said(main, lead.id, 'Reading the review.');
      expect((await main.api.invoke('sessions.list')).find((s) => s.id === 2)).toMatchObject({ waitingReason: 'feedback' });
      expect(prompted(items).at(-1)).toEqual({ text: '', notifications: [{ sessionId: 2, title: 'Login bug', kind: 'babysit', detail: 'a comment' }] });
      expect(promptsTo(machine, 'Follow the billing issues').at(-1)).toBe(`${HEADING}\n- Your Session 2 “Login bug” has news from Babysit on its Merge request: a comment`);
    });

    it("leave Babysit's auto-prompt to prompt the Session itself, the Lead told only once it finishes", async () => {
      const { machine, main, lead, forge } = await babysatLeadsSession([{ chunks: ['Noted.'] }, { chunks: ['Good.'] }], [{ chunks: ['Fixed.'] }, { chunks: ['Test added.'] }]);
      await main.api.invoke('sessions.setAutoPrompt', { id: 2, on: true });

      await commentArrives(main, forge);

      await said(main, 2, 'Test added.');
      const items = await said(main, lead.id, 'Good.');
      expect(prompted(items).at(-1)).toEqual({ text: '', notifications: [{ sessionId: 2, title: 'Login bug', kind: 'finished' }] });
      expect(promptsTo(machine, 'Fix it.').at(-1)).toContain('Please add a test');
    });
  });

  it("wait for the user's next message once the user stopped the Lead, rather than start it again", async () => {
    const { machine, checkout } = leadMachine(
      { prompt: 'Lead the checkout redesign', chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), { hold: 'lead' }, 'Done.'], then: [{ chunks: ['Going on.'] }] },
      { 'Write the cart': [{ chunks: [{ hold: 'cart' }, 'Cart written.'] }] },
    );
    const { main, project } = await withLeads(machine, checkout);
    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'working'));
    await main.api.invoke('sessions.stop', { id: lead.id });
    await waitFor(main.api, 'sessions', session(lead.id, (s) => s.waitingReason === 'stopped'));

    machine.release('cart');
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting'));
    expect(prompted(await waitFor(main.api, 'transcript', () => true, { sessionId: lead.id }))).toEqual([{ text: 'Lead the checkout redesign' }]);
    await main.api.invoke('sessions.send', { id: lead.id, prompt: 'Go on.' });

    const items = await said(main, lead.id, 'Going on.');
    expect(prompted(items).at(-1)).toEqual({ text: 'Go on.', notifications: [{ sessionId: 2, title: 'Cart', kind: 'finished' }] });
    machine.release('lead');
  });

  it("go with a message the user sends the Lead while they are held, in the one turn", async () => {
    const { machine, checkout } = leadMachine(
      { prompt: 'Lead the checkout redesign', chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), { hold: 'lead' }, 'Done.'], then: [{ chunks: ['Both noted.'] }] },
      { 'Write the cart': [{ chunks: ['Cart written.'] }] },
    );
    const { main, project } = await withLeads(machine, checkout);

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting'));
    await main.api.invoke('sessions.send', { id: lead.id, prompt: 'Then the payment step.' });
    machine.release('lead');

    const items = await said(main, lead.id, 'Both noted.');
    await waitFor(main.api, 'sessions', session(lead.id, (s) => s.status === 'waiting'));
    expect(prompted(items).slice(1)).toEqual([{ text: 'Then the payment step.', notifications: [{ sessionId: 2, title: 'Cart', kind: 'finished' }] }]);
    expect(promptsTo(machine, 'Lead the checkout redesign').slice(1)).toEqual([`${HEADING}\n- Your Session 2 “Cart” finished.\n\nThe user's message to you:\n\nThen the payment step.`]);
  });

  it('wait for the next turn when the user sends the Lead a slash command while they are held, so the agent still reads it as a command', async () => {
    const { machine, checkout } = leadMachine(
      { prompt: 'Lead the checkout redesign', chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), { hold: 'lead' }, 'Done.'], then: [{ chunks: ['Reviewed.'] }, { chunks: ['Cart noted.'] }] },
      { 'Write the cart': [{ chunks: ['Cart written.'] }] },
    );
    const { main, project } = await withLeads(machine, checkout);

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting'));
    await main.api.invoke('sessions.send', { id: lead.id, prompt: '/code-review' });
    machine.release('lead');

    const items = await said(main, lead.id, 'Cart noted.');
    await waitFor(main.api, 'sessions', session(lead.id, (s) => s.status === 'waiting'));
    expect(prompted(items).slice(1)).toEqual([{ text: '/code-review' }, { text: '', notifications: [{ sessionId: 2, title: 'Cart', kind: 'finished' }] }]);
    expect(promptsTo(machine, 'Lead the checkout redesign').slice(1)).toEqual(['/code-review', `${HEADING}\n- Your Session 2 “Cart” finished.`]);
  });

  it('go with a message the user sends the Lead while they are held that starts with a path, not a command, in the one turn', async () => {
    const { machine, checkout } = leadMachine(
      { prompt: 'Lead the checkout redesign', chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), { hold: 'lead' }, 'Done.'], then: [{ chunks: ['Both noted.'] }] },
      { 'Write the cart': [{ chunks: ['Cart written.'] }] },
    );
    const { main, project } = await withLeads(machine, checkout);

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    await waitFor(main.api, 'sessions', session(2, (s) => s.status === 'waiting'));
    await main.api.invoke('sessions.send', { id: lead.id, prompt: '/src/cart.ts throws on checkout' });
    machine.release('lead');

    const items = await said(main, lead.id, 'Both noted.');
    await waitFor(main.api, 'sessions', session(lead.id, (s) => s.status === 'waiting'));
    expect(prompted(items).slice(1)).toEqual([{ text: '/src/cart.ts throws on checkout', notifications: [{ sessionId: 2, title: 'Cart', kind: 'finished' }] }]);
  });
});
