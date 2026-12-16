import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { git, tempMachine, waitFor } from './harness';
import type { SessionAskItem, TranscriptItem } from '../../src/shared/api';
import { signedIn, mcpEnv, session, loomTool, startSession, toolOutputs, leadDone, leadMachine, withLeads } from './leads';

describe("a Lead's Sessions' desktop Notifications", () => {
  it("are left to the Lead's, but for an Approval request", async () => {
    const question = { elicit: { message: 'Which currency?', toolCallId: 'call_q', requestedSchema: { type: 'object', properties: { q0: { type: 'string', title: 'Currency' } }, required: [] } } };
    const elsewhere = { permission: { toolCallId: 'call_w', name: 'write', title: '/etc/hosts', kind: 'edit', locations: [{ path: '/etc/hosts' }], rawInput: { path: '/etc/hosts', content: 'hi\n' } } };
    const { machine, checkout } = leadMachine(
      {
        prompt: 'Lead the checkout redesign',
        chunks: [startSession({ prompt: 'Write the cart', title: 'Cart' }), startSession({ prompt: 'Write the totals', title: 'Totals' }), startSession({ prompt: 'Write the payment step', title: 'Payment' }), startSession({ prompt: 'Write the address form', title: 'Address' }), { hold: 'lead' }, 'Done.'],
      },
      {
        'Write the cart': [{ chunks: ['Cart written.'] }],
        'Write the totals': [{ chunks: [], error: 'Model overloaded' }],
        'Write the payment step': [{ chunks: [question, 'Payment written.'] }],
        'Write the address form': [{ chunks: [elsewhere, 'Address written.'] }],
      },
    );
    const { main, project } = await withLeads(machine, checkout);
    for (const kind of ['finished', 'question', 'approval', 'feedback', 'stuck'] as const) await main.api.invoke('settings.set', { notifications: { [kind]: true } });

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    for (const [id, reason] of [[2, 'finished'], [3, 'error'], [4, 'question'], [5, 'approval']] as const) await waitFor(main.api, 'sessions', session(id, (s) => s.waitingReason === reason));
    machine.release('lead');
    await leadDone(main, lead.id);
    await waitFor(main.api, 'sessions', session(lead.id, (s) => s.status === 'waiting'));

    expect(main.notifications.map(({ title, body }) => ({ title, body }))).toEqual([
      { title: 'Address', body: 'billing-api: Needs your approval' },
      { title: 'Lead the checkout redesign', body: 'billing-api: Finished' },
    ]);
  });
});

describe("a Lead's Sessions' questions and Approval requests", () => {
  const asksIn = (items: TranscriptItem[]) => items.filter((i): i is SessionAskItem => i.kind === 'session-ask');
  const askOf = (items: TranscriptItem[], sessionId: number) => asksIn(items).find((i) => i.sessionId === sessionId);

  it("show in the Lead's conversation too, naming the Session, answered once from either place, never by the Lead's tools", async () => {
    const question = { elicit: { message: 'Which currency?', toolCallId: 'call_q', requestedSchema: { type: 'object', properties: { q0: { type: 'string', title: 'Currency' } }, required: [] } } };
    const elsewhere = { permission: { toolCallId: 'call_w', name: 'write', title: '/etc/hosts', kind: 'edit', locations: [{ path: '/etc/hosts' }], rawInput: { path: '/etc/hosts', content: 'hi\n' } } };
    const { machine, checkout } = leadMachine(
      {
        prompt: 'Lead the checkout redesign',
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
    const { main, project } = await withLeads(machine, checkout);

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });
    await waitFor(main.api, 'sessions', session(2, (s) => s.waitingReason === 'question'));
    await waitFor(main.api, 'sessions', session(3, (s) => s.waitingReason === 'approval'));
    const mirrored = await waitFor(main.api, 'transcript', (items) => asksIn(items).length === 2, { sessionId: lead.id });
    machine.release('asked');
    const [refused] = toolOutputs((await leadDone(main, lead.id)).filter((i) => i.kind !== 'tool' || i.title === 'loom_answer_question'));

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

    const settled = await waitFor(main.api, 'transcript', (items) => asksIn(items).every((i) => i.ask.state !== 'asked'), { sessionId: lead.id });
    expect(asksIn(settled)).toHaveLength(2);
    expect(askOf(settled, 2)!.ask).toEqual(await own(2, 'question'));
    expect(askOf(settled, 2)!.ask).toMatchObject({ state: 'answered', answer: { q0: 'euros' } });
    expect(askOf(settled, 3)!.ask).toMatchObject({ state: 'denied' });
    expect(askOf(settled, 3)!.ask).toEqual(await own(3, 'approval'));
  });
});

describe('a Lead starting Sessions', () => {
  it("starts one belonging to the Lead, on a new branch from a worktree Lead's, with the Project's Agent, model and Effort and the Lead's Approval mode, never a Lead and with no Lead tools", async () => {
    const { machine, checkout } = leadMachine({
      prompt: 'Lead the checkout redesign',
      chunks: [{ hold: 'dirty' }, startSession({ prompt: 'Spec the checkout steps', title: 'Checkout spec' }), { loomTool: { name: 'list_sessions' } }, 'Done.'],
    });
    const { main, project } = await withLeads(machine, checkout);
    await main.api.invoke('projects.edit', { id: project.id, defaultAgent: 'OpenCode', defaultModel: { model: 'anthropic/claude-fable-5-2', effort: 'max' } });

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true, approvalMode: 'full' });
    writeFileSync(join(lead.workingCopy.path, 'notes.md'), 'Not committed yet\n');
    machine.release('dirty');

    const [startedOne, listed] = toolOutputs(await leadDone(main, lead.id));
    const task = (await main.api.invoke('sessions.list')).find((s) => s.leadId === lead.id)!;
    expect(task).toMatchObject({ title: 'Checkout spec', agent: 'OpenCode', model: 'anthropic/claude-fable-5-2', effort: 'max', fullAccess: true, workingCopy: { kind: 'worktree' } });
    expect(task).not.toHaveProperty('lead');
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
    expect(envs.filter((names) => names.includes('LOOM_LEAD'))).toHaveLength(1);
    expect(envs).toHaveLength(2);
  });

  it("starts one in the Lead's own working copy, or from the default branch for a checkout Lead, on the Agent, model and Effort asked, in the Lead's Approval mode whatever was asked", async () => {
    const { machine, checkout } = leadMachine({
      prompt: 'Follow the billing issues',
      chunks: [
        startSession({ prompt: 'Fix the invoice totals', title: 'Invoice totals', branch: 'lead', agent: 'OpenCode', model: 'anthropic/claude-haiku-5-5', effort: 'low', approvalMode: 'full' }),
        startSession({ prompt: 'Fix the refund emails', title: 'Refund emails' }),
        'Done.',
      ],
    });
    const { main, project } = await withLeads(machine, checkout);
    writeFileSync(join(checkout, 'notes.md'), 'Not committed yet\n');

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Follow the billing issues', lead: true });

    const outputs = toolOutputs(await leadDone(main, lead.id));
    const tasks = (await main.api.invoke('sessions.list')).filter((s) => s.leadId === lead.id);
    const inLeads = tasks.find((s) => s.title === 'Invoice totals')!;
    const onNew = tasks.find((s) => s.title === 'Refund emails')!;
    expect(inLeads).toMatchObject({ workingCopy: { kind: 'checkout', path: checkout }, branch: 'main', model: 'anthropic/claude-haiku-5-5', effort: 'low' });
    expect(inLeads).not.toHaveProperty('fullAccess');
    expect(onNew).toMatchObject({ workingCopy: { kind: 'worktree' } });
    expect(onNew).not.toHaveProperty('model');
    expect(git(checkout, 'config', '--get', `branch.${onNew.branch}.loomBase`)).toBe('origin/main');
    expect(outputs.map((o) => o.status)).toEqual(['completed', 'completed']);
    expect(outputs.map((o) => JSON.parse(o.output) as object).filter((o) => 'warning' in o)).toEqual([]);
    for (const { id } of tasks) await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
  });

  it("refuses one on the Lead's branch while another of its Sessions is Working in its working copy, saying why", async () => {
    const { machine, checkout } = leadMachine(
      {
        prompt: 'Lead the checkout redesign',
        chunks: [startSession({ prompt: 'Write the cart', title: 'Cart', branch: 'lead' }), startSession({ prompt: 'Write the payment step', title: 'Payment', branch: 'lead' }), 'Done.'],
      },
      { 'Write the cart': [{ chunks: [{ hold: 'cart' }, 'Cart written.'] }] },
    );
    const { main, project } = await withLeads(machine, checkout);

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/checkout-redesign', prompt: 'Lead the checkout redesign', lead: true });

    const [first, second] = toolOutputs(await leadDone(main, lead.id));
    const cart = (await main.api.invoke('sessions.list')).find((s) => s.leadId === lead.id)!;
    expect(cart).toMatchObject({ title: 'Cart', status: 'working', workingCopy: lead.workingCopy, branch: 'loom/checkout-redesign' });
    expect(first!.status).toBe('completed');
    expect(second).toEqual({ status: 'failed', output: `Loom refused to start this Session: your Session ${cart.id} (“Cart”) is Working in your working copy. Start it on a new branch, or once that one is done.` });
    expect((await main.api.invoke('sessions.list')).filter((s) => s.leadId === lead.id)).toHaveLength(1);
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
    const { main, project } = await withLeads(machine, checkout);
    await waitFor(main.api, 'projects', (projects) => projects.some((p) => p.forge.state === 'available'));

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Follow the billing issues', lead: true });

    const [, elsewhere] = toolOutputs(await leadDone(main, lead.id));
    const task = (await main.api.invoke('sessions.list')).find((s) => s.leadId === lead.id)!;
    expect(task).toMatchObject({ title: 'Login bug', issue: { number: 31, url: 'https://github.com/theholocoder/loom/issues/31' }, branch: 'loom/31-fix-login-bug' });
    const [prompt] = await waitFor(main.api, 'transcript', (items) => items.length > 0, { sessionId: task.id });
    expect(prompt).toMatchObject({ kind: 'user', text: expect.stringMatching(/Fix the login bug[\s\S]*Signing in with SSO returns a 500\.[\s\S]*Fix it, test first\./) });
    expect(elsewhere).toEqual({ status: 'failed', output: "Loom couldn't start this Session: https://github.com/someone/else/issues/31 isn't an issue of this Project's repository." });
    await waitFor(main.api, 'sessions', session(task.id, (s) => s.status === 'waiting'));
  });

  it('refuses one past the running limit set in Settings, saying why', async () => {
    const { machine, checkout } = leadMachine(
      {
        prompt: 'Follow the billing issues',
        chunks: [startSession({ prompt: 'Fix the invoice totals', title: 'Invoice totals' }), startSession({ prompt: 'Fix the refund emails', title: 'Refund emails' }), 'Done.'],
      },
      { 'Fix the invoice totals': [{ chunks: [{ hold: 'invoices' }, 'Fixed.'] }] },
    );
    const { main, project } = await withLeads(machine, checkout);
    await expect(main.api.invoke('settings.set', { leadRunningLimit: 0 })).rejects.toThrow('A Lead runs a whole number of Sessions at once, at least 1.');
    expect((await main.api.invoke('settings.set', { leadRunningLimit: 1 })).leadRunningLimit).toBe(1);

    const lead = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Follow the billing issues', lead: true });

    const [, second] = toolOutputs(await leadDone(main, lead.id));
    expect(second).toEqual({
      status: 'failed',
      output: 'Loom refused to start this Session: 1 of your Sessions is running, as many as Settings allow at once. Start it once one of them is done.',
    });
    expect((await main.api.invoke('sessions.list')).filter((s) => s.leadId === lead.id).map((s) => s.title)).toEqual(['Invoice totals']);
    machine.release('invoices');
  });
});
