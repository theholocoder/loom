import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { git, tempMachine, waitFor } from './harness';
import type { SessionAskItem, TranscriptItem } from '../../src/shared/api';
import { signedIn, mcpEnv, session, loomTool, startSession, toolOutputs, turnDone, parentMachine, withNestedSessions } from './nested-sessions';

describe("Nested sessions' desktop Notifications", () => {
  it("are never shown for a Nested session, not even for an Approval request: only for the Session the user started", async () => {
    const question = { elicit: { message: 'Which currency?', toolCallId: 'call_q', requestedSchema: { type: 'object', properties: { q0: { type: 'string', title: 'Currency' } }, required: [] } } };
    const elsewhere = { permission: { toolCallId: 'call_w', name: 'write', title: '/etc/hosts', kind: 'edit', locations: [{ path: '/etc/hosts' }], rawInput: { path: '/etc/hosts', content: 'hi\n' } } };
    const { machine, checkout } = parentMachine(
      {
        prompt: 'Redesign the checkout',
        chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), startSession({ prompt: 'Write the totals', title: 'Totals' }), startSession({ prompt: 'Write the payment step', title: 'Payment' }), startSession({ prompt: 'Write the address form', title: 'Address' }), { hold: 'parent' }, 'Done.'],
      },
      {
        'Write the cart': [{ chunks: ['Cart written.'] }],
        'Write the totals': [{ chunks: [], error: 'Model overloaded' }],
        'Write the payment step': [{ chunks: [question, 'Payment written.'] }],
        'Write the address form': [{ chunks: [elsewhere, 'Address written.'] }],
      },
    );
    const { main, project } = await withNestedSessions(machine, checkout);
    for (const kind of ['finished', 'question', 'approval', 'feedback', 'stuck'] as const) await main.api.invoke('settings.set', { notifications: { [kind]: true } });

    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Redesign the checkout' });
    for (const [id, reason] of [[2, 'finished'], [3, 'error'], [4, 'question'], [5, 'approval']] as const) await waitFor(main.api, 'sessions', session(id, (s) => s.waitingReason === reason));
    machine.release('parent');
    await turnDone(main, parent.id);
    await waitFor(main.api, 'sessions', session(parent.id, (s) => s.status === 'waiting'));

    expect(main.notifications.map(({ title, body }) => ({ title, body }))).toEqual([{ title: 'Redesign the checkout', body: 'billing-api: Finished' }]);
  });
});

const asksIn = (items: TranscriptItem[]) => items.filter((i): i is SessionAskItem => i.kind === 'session-ask');

describe("Nested sessions' questions and Approval requests", () => {
  const askOf = (items: TranscriptItem[], sessionId: number) => asksIn(items).find((i) => i.sessionId === sessionId);

  it("show in the Parent session's conversation too, naming the Session, answered once from either place, never by the Parent session's tools", async () => {
    const question = { elicit: { message: 'Which currency?', toolCallId: 'call_q', requestedSchema: { type: 'object', properties: { q0: { type: 'string', title: 'Currency' } }, required: [] } } };
    const elsewhere = { permission: { toolCallId: 'call_w', name: 'write', title: '/etc/hosts', kind: 'edit', locations: [{ path: '/etc/hosts' }], rawInput: { path: '/etc/hosts', content: 'hi\n' } } };
    const { machine, checkout } = parentMachine(
      {
        prompt: 'Redesign the checkout',
        chunks: [
          startSession({ prompt: 'Write the payment step', title: 'Payment' }),
          startSession({ prompt: 'Write the address form', title: 'Address' }),
          { hold: 'asked' },
          loomTool('answer_question', { session: 2, answer: 'euros' }),
          'Done.',
        ],
        then: [{ chunks: ['Noted.'] }],
      },
      {
        'Write the payment step': [{ chunks: [question, 'Payment written.'] }],
        'Write the address form': [{ chunks: [elsewhere, 'Address written.'] }],
      },
    );
    const { main, project } = await withNestedSessions(machine, checkout);

    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Redesign the checkout' });
    await waitFor(main.api, 'sessions', session(2, (s) => s.waitingReason === 'question'));
    await waitFor(main.api, 'sessions', session(3, (s) => s.waitingReason === 'approval'));
    const mirrored = await waitFor(main.api, 'transcript', (items) => asksIn(items).length === 2, { sessionId: parent.id });
    machine.release('asked');
    const [refused] = toolOutputs((await turnDone(main, parent.id)).filter((i) => i.kind !== 'tool' || i.title === 'loom_answer_question'));

    expect(refused!.status).toBe('failed');
    expect(askOf(mirrored, 2)).toMatchObject({ title: 'Payment', ask: { kind: 'question', message: 'Which currency?', state: 'asked' } });
    expect(askOf(mirrored, 3)).toMatchObject({ title: 'Address', ask: { kind: 'approval', detail: '/etc/hosts', state: 'asked' } });
    const own = (id: number, kind: 'question' | 'approval') => waitFor(main.api, 'transcript', () => true, { sessionId: id }).then((list) => list.find((i) => i.kind === kind)!);
    expect(askOf(mirrored, 2)!.ask).toEqual(await own(2, 'question'));
    expect(askOf(mirrored, 3)!.ask).toEqual(await own(3, 'approval'));

    await main.api.invoke('sessions.answer', { id: 2, itemId: askOf(mirrored, 2)!.ask.id, answer: { q0: 'euros' } });
    await expect(main.api.invoke('sessions.answer', { id: 2, itemId: (await own(2, 'question')).id, answer: { q0: 'dollars' } })).rejects.toThrow('no longer asking');
    await main.api.invoke('sessions.approve', { id: 3, itemId: (await own(3, 'approval')).id, decision: 'deny' });
    await expect(main.api.invoke('sessions.approve', { id: 3, itemId: askOf(mirrored, 3)!.ask.id, decision: 'once' })).rejects.toThrow('no longer asking');

    const settled = await waitFor(main.api, 'transcript', (items) => asksIn(items).every((i) => i.ask.state !== 'asked'), { sessionId: parent.id });
    expect(asksIn(settled)).toHaveLength(2);
    expect(askOf(settled, 2)!.ask).toEqual(await own(2, 'question'));
    expect(askOf(settled, 2)!.ask).toMatchObject({ state: 'answered', answer: { q0: 'euros' } });
    expect(askOf(settled, 3)!.ask).toMatchObject({ state: 'denied' });
    expect(askOf(settled, 3)!.ask).toEqual(await own(3, 'approval'));
  });
});

describe('a Nested session of a Nested session', () => {
  it("shows its question in the conversation of its tree's first Session, not its parent's, and tells only its parent when it asks", async () => {
    const question = { elicit: { message: 'Which tax rate?', toolCallId: 'call_q', requestedSchema: { type: 'object', properties: { q0: { type: 'string', title: 'Rate' } }, required: [] } } };
    const { machine, checkout } = parentMachine(
      { prompt: 'Redesign the checkout', chunks: [startSession({ prompt: 'Build the cart', title: 'Cart' }), 'Started.'], then: [{ chunks: ['Noted.'] }] },
      {
        'Build the cart': [{ chunks: [startSession({ prompt: 'Total the cart', title: 'Cart totals' }), 'Totals started.'] }, { chunks: ['Told.'] }],
        'Total the cart': [{ chunks: [question, 'Totals built.'] }],
      },
    );
    const { main, project } = await withNestedSessions(machine, checkout);

    const root = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Redesign the checkout' });
    const totals = (await waitFor(main.api, 'sessions', (list) => list.some((s) => s.title === 'Cart totals' && s.waitingReason === 'question'))).find((s) => s.title === 'Cart totals')!;
    const cart = (await main.api.invoke('sessions.list')).find((s) => s.title === 'Cart')!;

    const atRoot = await waitFor(main.api, 'transcript', (items) => asksIn(items).length === 1, { sessionId: root.id });
    expect(asksIn(atRoot)).toMatchObject([{ sessionId: totals.id, title: 'Cart totals', ask: { kind: 'question', message: 'Which tax rate?' } }]);
    const told = await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'user' && i.notifications?.some((n) => n.sessionId === totals.id)), { sessionId: cart.id });
    expect(asksIn(told)).toEqual([]);
    const rootsPrompts = (await waitFor(main.api, 'transcript', () => true, { sessionId: root.id })).filter((i) => i.kind === 'user');
    expect(rootsPrompts.flatMap((i) => (i.kind === 'user' ? (i.notifications ?? []) : [])).some((n) => n.sessionId === totals.id)).toBe(false);
  });
});

describe('a Session starting Nested sessions', () => {
  it("starts one with the Session as its Parent session, on a new branch from a worktree Session's, with the Project's Agent, model and Effort and its parent's Approval mode, and the tools of its own", async () => {
    const { machine, checkout } = parentMachine({
      prompt: 'Redesign the checkout',
      chunks: [{ hold: 'dirty' }, startSession({ prompt: 'Spec the checkout steps', title: 'Checkout spec' }), { loomTool: { name: 'list_sessions' } }, 'Done.'],
    });
    const { main, project } = await withNestedSessions(machine, checkout);
    await main.api.invoke('projects.edit', { id: project.id, defaultAgent: 'OpenCode', defaultModel: { model: 'anthropic/claude-fable-5-2', effort: 'max' } });

    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Redesign the checkout', approvalMode: 'full' });
    writeFileSync(join(parent.workingCopy.path, 'notes.md'), 'Not committed yet\n');
    machine.release('dirty');

    const [startedOne, listed] = toolOutputs(await turnDone(main, parent.id));
    const task = (await main.api.invoke('sessions.list')).find((s) => s.parentId === parent.id)!;
    expect(task).toMatchObject({ title: 'Checkout spec', agent: 'OpenCode', model: 'anthropic/claude-fable-5-2', effort: 'max', fullAccess: true, workingCopy: { kind: 'worktree' } });
    expect(task).toMatchObject({ parentId: parent.id, treeId: parent.id });
    expect(task.branch).not.toBe('loom/checkout-redesign');
    expect(git(checkout, 'config', '--get', `branch.${task.branch}.loomBase`)).toBe('loom/checkout-redesign');
    expect(startedOne!.status).toBe('completed');
    expect(JSON.parse(startedOne!.output)).toMatchObject({
      id: task.id,
      title: 'Checkout spec',
      branch: task.branch,
      warning: expect.stringContaining("Your working copy has uncommitted changes, which this Session's new branch doesn't have"),
    });
    expect(JSON.parse(listed!.output)).toEqual([expect.objectContaining({ id: task.id, title: 'Checkout spec', status: expect.any(String), branch: task.branch })]);
    await waitFor(main.api, 'sessions', session(task.id, (s) => s.status === 'waiting'));
    const envs = machine
      .acpMessages()
      .filter((m) => m.message.method === 'session/new')
      .map((m) => mcpEnv(m).map((v) => v.name));
    expect(envs).toHaveLength(2);
    expect(envs.every((names) => names.includes('LOOM_NESTED_SESSIONS'))).toBe(true);
  });

  it("starts one in the Parent session's own working copy, or from the default branch for a checkout Session, on the Agent, model and Effort asked, in the Parent session's Approval mode whatever was asked", async () => {
    const { machine, checkout } = parentMachine({
      prompt: 'Follow the billing issues',
      chunks: [
        startSession({ prompt: 'Fix the invoice totals', title: 'Invoice totals', branch: 'here', agent: 'OpenCode', model: 'anthropic/claude-haiku-5-5', effort: 'low', approvalMode: 'full' }),
        startSession({ prompt: 'Fix the refund emails', title: 'Refund emails' }),
        'Done.',
      ],
    });
    const { main, project } = await withNestedSessions(machine, checkout);
    writeFileSync(join(checkout, 'notes.md'), 'Not committed yet\n');

    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Follow the billing issues' });

    const outputs = toolOutputs(await turnDone(main, parent.id));
    const tasks = (await main.api.invoke('sessions.list')).filter((s) => s.parentId === parent.id);
    const inParents = tasks.find((s) => s.title === 'Invoice totals')!;
    const onNew = tasks.find((s) => s.title === 'Refund emails')!;
    expect(inParents).toMatchObject({ workingCopy: { kind: 'checkout', path: checkout }, branch: 'main', model: 'anthropic/claude-haiku-5-5', effort: 'low' });
    expect(inParents).not.toHaveProperty('fullAccess');
    expect(onNew).toMatchObject({ workingCopy: { kind: 'worktree' } });
    expect(onNew).not.toHaveProperty('model');
    expect(git(checkout, 'config', '--get', `branch.${onNew.branch}.loomBase`)).toBe('origin/main');
    expect(outputs.map((o) => o.status)).toEqual(['completed', 'completed']);
    expect(outputs.map((o) => JSON.parse(o.output) as object).filter((o) => 'warning' in o)).toEqual([]);
    for (const { id } of tasks) await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
  });

  it("refuses one on the Parent session's branch while another of its Nested sessions is Working in its working copy, saying why", async () => {
    const { machine, checkout } = parentMachine(
      {
        prompt: 'Redesign the checkout',
        chunks: [startSession({ prompt: 'Write the cart', title: 'Cart', branch: 'here' }), startSession({ prompt: 'Write the payment step', title: 'Payment', branch: 'here' }), 'Done.'],
      },
      { 'Write the cart': [{ chunks: [{ hold: 'cart' }, 'Cart written.'] }] },
    );
    const { main, project } = await withNestedSessions(machine, checkout);

    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Redesign the checkout' });

    const [first, second] = toolOutputs(await turnDone(main, parent.id));
    const cart = (await main.api.invoke('sessions.list')).find((s) => s.parentId === parent.id)!;
    expect(cart).toMatchObject({ title: 'Cart', status: 'working', workingCopy: parent.workingCopy, branch: 'loom/checkout-redesign' });
    expect(first!.status).toBe('completed');
    expect(second).toEqual({ status: 'failed', output: `Loom refused to start this Session: your Nested session ${cart.id} (“Cart”) is Working in your working copy. Start it on a new branch, or once that one is done.` });
    expect((await main.api.invoke('sessions.list')).filter((s) => s.parentId === parent.id)).toHaveLength(1);
    machine.release('cart');
  });

  it("links one to the issue it names, with the issue's text in its prompt and a branch named after it", async () => {
    const machine = tempMachine();
    machine.installOpencode({
      version: 'opencode v2.1.4',
      integrations: signedIn,
      acp: {
        turns: [{ chunks: ['Started.'] }],
        promptTurns: {
          'Follow the billing issues': [
            { chunks: [startSession({ prompt: 'Fix it, test first.', title: 'Login bug', issue: '#31' }), startSession({ prompt: 'Fix it.', title: 'Elsewhere', issue: 'https://github.com/someone/else/issues/31' }), 'Done.'] },
          ],
        },
      },
    });
    machine.installForgeCli('gh', { signedInHosts: ['github.com'], issues: [{ number: 31, title: 'Fix the login bug', body: 'Signing in with SSO returns a 500.', url: 'https://github.com/theholocoder/loom/issues/31' }] });
    const checkout = machine.gitClone(machine.gitOrigin('loom', 'main'), 'loom');
    git(checkout, 'remote', 'set-url', 'origin', 'https://github.com/theholocoder/loom.git');
    const { main, project } = await withNestedSessions(machine, checkout);
    await waitFor(main.api, 'projects', (projects) => projects.some((p) => p.forge.state === 'available'));

    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Follow the billing issues' });

    const [, elsewhere] = toolOutputs(await turnDone(main, parent.id));
    const task = (await main.api.invoke('sessions.list')).find((s) => s.parentId === parent.id)!;
    expect(task).toMatchObject({ title: 'Login bug', issue: { number: 31, url: 'https://github.com/theholocoder/loom/issues/31' }, branch: 'loom/31-fix-login-bug' });
    const [prompt] = await waitFor(main.api, 'transcript', (items) => items.length > 0, { sessionId: task.id });
    expect(prompt).toMatchObject({ kind: 'user', text: expect.stringMatching(/Fix the login bug[\s\S]*Signing in with SSO returns a 500\.[\s\S]*Fix it, test first\./) });
    expect(elsewhere).toEqual({ status: 'failed', output: "Loom couldn't start this Session: https://github.com/someone/else/issues/31 isn't an issue of this Project's repository." });
    await waitFor(main.api, 'sessions', session(task.id, (s) => s.status === 'waiting'));
  });

  it('starts as many as it asks, with no limit on how many run at once', async () => {
    const titles = ['Invoice totals', 'Refund emails', 'Tax rates', 'Credit notes', 'Receipts'];
    const { machine, checkout } = parentMachine(
      { prompt: 'Follow the billing issues', chunks: [...titles.map((title) => startSession({ prompt: `Fix the ${title}`, title })), 'Done.'] },
      Object.fromEntries(titles.map((title) => [`Fix the ${title}`, [{ chunks: [{ hold: 'billing' }, 'Fixed.'] }]])),
    );
    const { main, project } = await withNestedSessions(machine, checkout);

    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Follow the billing issues' });

    const outputs = toolOutputs(await turnDone(main, parent.id));
    expect(outputs.map((o) => o.status)).toEqual(titles.map(() => 'completed'));
    const nested = (await main.api.invoke('sessions.list')).filter((s) => s.parentId === parent.id);
    expect(nested.map((s) => s.title).sort()).toEqual([...titles].sort());
    for (const { id } of nested) await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'working'));
    machine.release('billing');
  });
});
