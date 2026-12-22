// Claude Code's Subagents. claude-agent-acp 0.113.0, to a client that
// declares `clientCapabilities.subagents`, runs each Agent or Task subagent
// as an ACP session of its own (ACP's subagents RFD): `subagent_update` on
// the parent announces it and reports its state, the Agent call that launched
// it is replaced by the `session_message` of its prompt, under that call's id,
// and its own traffic comes under its session id. The shapes here are as
// recorded from it.
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { BACKGROUND_RUN_QUIET_MS } from '../../src/main/agents/acp-adapter';
import { IDLE_STOP_MS } from '../../src/main/sessions/sessions';
import { openDatabase } from '../../src/main/storage/database';
import { migrations } from '../../src/main/storage/migrations';
import type { EnvironmentStatus, Session, Subagent, TranscriptItem } from '../../src/shared/api';
import { eventually, processEnded, startMain, tempDir, tempMachine, waitFor, type AcpTurn, type MainHarness } from './harness';

const SUBAGENT_PROMPTS_MIGRATION = 28;
const windows = process.platform === 'win32';

type Chunk = NonNullable<AcpTurn['after']>[number];

const MODELS = [
  { value: 'default', name: 'Default (recommended)' },
  { value: 'haiku', name: 'Haiku 5.5' },
];

const claudeReady = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.find((a) => a.name === 'Claude Code')?.state === 'ready';

async function started(turns: AcpTurn[], resumedTurns?: AcpTurn[], holdConfig?: string) {
  const machine = tempMachine();
  machine.installClaude({ version: '2.1.332', signedIn: true, acp: { models: MODELS, turns, ...(resumedTurns ? { resumedTurns } : {}), ...(holdConfig ? { holdConfig } : {}) } });
  const main = await startMain({ machine });
  await waitFor(main.api, 'environments', claudeReady);
  await main.api.invoke('settings.set', { notifications: { finished: true } });
  const project = await main.api.invoke('projects.link', { path: machine.gitRepo('billing-api') });
  const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Fix the login bug' });
  return { machine, main, id };
}

const ROOT = '$ROOT';

function launches(child: string, callId: string, { title, prompt = `Do: ${title}`, agent = 'general-purpose', parent = ROOT }: { title: string; prompt?: string; agent?: string; parent?: string }): Chunk[] {
  const message = { sessionUpdate: 'session_message', messageId: callId, senderSessionId: parent, recipientSessionId: child, content: [{ type: 'text', text: prompt }] };
  return [
    { session: parent, update: { sessionUpdate: 'subagent_update', sessionId: child, title, description: agent, capabilities: { cancel: {} }, state: { state: 'running' } } },
    { session: parent, update: { ...message, recipientMessageId: callId } },
    { session: child, update: { ...message, senderMessageId: callId } },
    { session: child, update: { sessionUpdate: 'config_option_update', configOptions: [{ id: 'agent', name: 'Agent', description: 'Subagent type', type: 'select', currentValue: agent, options: [{ value: agent, name: agent }] }] } },
  ];
}

const runsOn = (child: string, callId: string, model: { value: string; name: string }, agent = 'general-purpose'): Chunk => ({
  session: child,
  update: {
    sessionUpdate: 'config_option_update',
    configOptions: [
      { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model.value, options: [model] },
      { id: 'agent', name: 'Agent', description: 'Subagent type', type: 'select', currentValue: agent, options: [{ value: agent, name: agent }] },
    ],
    _meta: { claudeCode: { parentToolUseId: callId } },
  },
});

function answers(child: string, messageId: string, text: string, parent = ROOT): Chunk[] {
  const message = { sessionUpdate: 'session_message', messageId, senderSessionId: child, recipientSessionId: parent, content: [{ type: 'text', text }] };
  return [
    { session: child, update: { ...message, recipientMessageId: messageId } },
    { session: parent, update: { ...message, senderMessageId: messageId } },
  ];
}

const ends = (child: string, stopReason = 'end_turn', parent = ROOT): Chunk => ({ session: parent, update: { sessionUpdate: 'subagent_update', sessionId: child, state: { state: 'idle', stopReason } } });

const inSubagent = (subagent: string, callId: string, { _meta, ...update }: Record<string, unknown> & { _meta?: { claudeCode?: Record<string, unknown> } }): Chunk => ({
  session: subagent,
  update: { ...update, _meta: { ..._meta, claudeCode: { ..._meta?.claudeCode, toolName: update.name ?? 'Bash', parentToolUseId: callId } } },
});

const session = (id: number, check: (s: Session) => boolean) => (sessions: Session[]) => {
  const found = sessions.find((s) => s.id === id);
  return !!found && check(found);
};

const subagentsOf = (main: MainHarness, id: number, check: (subagents: Subagent[]) => boolean) => waitFor(main.api, 'subagents', check, { sessionId: id });
const transcriptOf = (main: MainHarness, id: number, subagentId: string, check: (items: TranscriptItem[]) => boolean) =>
  waitFor(main.api, 'subagentTranscript', check, { sessionId: id, subagentId });

describe.skipIf(windows)("a Claude Code Session's Subagents", () => {
  it('lists each, nested ones with their parent, with its description, type and model, linked to the call that launched it, its conversation its own', async () => {
    const { machine, main, id } = await started([
      {
        chunks: [
          'Handing off.',
          ...launches('a_outer', 'toolu_outer', { title: 'Explore auth', agent: 'Explore' }),
          runsOn('a_outer', 'toolu_outer', { value: 'haiku', name: 'Haiku 5.5' }, 'Explore'),
          inSubagent('a_outer', 'toolu_outer', { sessionUpdate: 'tool_call', toolCallId: 'toolu_grep', name: 'Grep', title: 'grep checkSession', kind: 'search', status: 'pending', rawInput: { pattern: 'checkSession' } }),
          inSubagent('a_outer', 'toolu_outer', { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_grep', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'src/auth.ts:12' } }] }),
          ...launches('a_inner', 'toolu_inner', { title: 'Read the tests', parent: 'a_outer' }),
          ...answers('a_inner', 'toolu_inner_reply', 'The tests cover it.', 'a_outer'),
          ends('a_inner', 'end_turn', 'a_outer'),
          ...answers('a_outer', 'toolu_outer_reply', 'Sessions are checked in auth.ts.'),
          ends('a_outer'),
          { session: 'a_outer', update: { sessionUpdate: 'session_message', messageId: 'toolu_more', senderSessionId: ROOT, recipientSessionId: 'a_outer', content: [{ type: 'text', text: 'Once more.' }], senderMessageId: 'toolu_more' } },
        ],
      },
    ]);

    const subagents = await subagentsOf(main, id, (list) => list.length === 2 && list.every((s) => s.status === 'completed'));
    expect(subagents.map(({ startedAt: _s, endedAt: _e, ...rest }) => rest)).toEqual([
      { id: 'a_outer', depth: 1, toolCallId: 'toolu_outer', agent: 'Explore', description: 'Explore auth', prompt: 'Do: Explore auth', model: 'haiku', status: 'completed' },
      { id: 'a_inner', parentId: 'a_outer', depth: 2, toolCallId: 'toolu_inner', agent: 'general-purpose', description: 'Read the tests', prompt: 'Do: Read the tests', status: 'completed' },
    ]);

    const outer = await transcriptOf(main, id, 'a_outer', (items) => items.some((i) => i.kind === 'agent'));
    expect(outer.map(({ id: _id, ...rest }) => rest)).toEqual([
      expect.objectContaining({ kind: 'tool', toolCallId: 'toolu_grep', name: 'Grep', status: 'completed', subject: 'checkSession', output: 'src/auth.ts:12' }),
      expect.objectContaining({ kind: 'tool', toolCallId: 'toolu_inner', status: 'completed', subagentId: 'a_inner' }),
      { kind: 'agent', at: expect.any(Number), text: 'Sessions are checked in auth.ts.', streaming: false },
    ]);
    const inner = await transcriptOf(main, id, 'a_inner', (items) => items.length > 0);
    expect(inner.map(({ id: _id, ...rest }) => rest)).toEqual([{ kind: 'agent', at: expect.any(Number), text: 'The tests cover it.', streaming: false }]);

    const own = await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'tool' && i.status === 'completed'), { sessionId: id });
    expect(own.filter((i) => i.kind === 'agent').map((i) => (i as { text: string }).text)).toEqual(['Handing off.']);
    expect(own.filter((i) => i.kind === 'tool')).toEqual([expect.objectContaining({ toolCallId: 'toolu_outer', status: 'completed', subagentId: 'a_outer' })]);

    const initialize = machine.claudeAcpMessages().find((m) => m.message.method === 'initialize')!.message.params as { clientCapabilities: Record<string, unknown> };
    expect(initialize.clientCapabilities).toMatchObject({ subagents: {} });
    expect(initialize.clientCapabilities._meta).toEqual({ terminal_output: true });
  });

  it('stays Working while a Subagent outlives the prompt, with no idle stop, and goes Waiting once it and the run its result starts have ended', async () => {
    const { machine, main, id } = await started([
      {
        chunks: ['Starting a Subagent.', ...launches('a_bg', 'toolu_bg', { title: 'Explore auth' }), ' It runs in the background.'],
        after: [{ hold: 'subagent-done' }, ...answers('a_bg', 'toolu_bg_reply', 'Found it.'), ends('a_bg'), { hold: 'result' }, 'The Subagent found it in auth.ts.'],
      },
    ]);
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text.endsWith('background.')), { sessionId: id });
    await waitFor(main.api, 'sessions', session(id, (s) => s.backgroundOnly === true));

    await main.elapse(IDLE_STOP_MS + 60_000);
    const inBackground = (await main.api.invoke('sessions.list')).find((s) => s.id === id)!;
    expect(inBackground).toMatchObject({ status: 'working', runningSubagents: 1, backgroundOnly: true });
    expect(await waitFor(main.api, 'agentRun', () => true, { sessionId: id })).toBeNull();
    expect(main.notifications).toEqual([]);
    expect(new Set(machine.claudeAcpMessages().map((m) => m.pid)).size).toBe(1);

    machine.release('subagent-done');
    await subagentsOf(main, id, (list) => list[0]?.status === 'completed');
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)).toMatchObject({ status: 'working' });

    machine.release('result');
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'The Subagent found it in auth.ts.'), { sessionId: id });
    const run = await waitFor(main.api, 'agentRun', (r) => r !== null, { sessionId: id });
    expect(run!.workingSince - inBackground.updatedAt).toBeGreaterThanOrEqual(IDLE_STOP_MS + 60_000);
    await main.elapse(BACKGROUND_RUN_QUIET_MS);
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting' && s.waitingReason === 'finished'));
    expect(main.notifications.map((n) => n.body)).toEqual(['billing-api: Finished']);
  });

  it("stops one Subagent alone, leaving the Session's run and the other Subagent going", async () => {
    const { machine, main, id } = await started([
      {
        chunks: [...launches('a_one', 'toolu_one', { title: 'Explore auth' }), ...launches('a_two', 'toolu_two', { title: 'Explore billing' }), 'Two at work.'],
        hold: 'turn',
      },
    ]);
    await subagentsOf(main, id, (list) => list.length === 2 && list.every((s) => s.status === 'running'));
    await waitFor(main.api, 'sessions', session(id, (s) => s.canStopSubagents === true));

    await main.api.invoke('sessions.stopSubagent', { id, subagentId: 'a_one' });

    const list = await subagentsOf(main, id, (l) => l[0]!.status === 'interrupted');
    expect(list[1]!.status).toBe('running');
    const cancels = machine.claudeAcpMessages().filter((m) => m.message.method === 'session/cancel' || m.message.method === '_session/async_task/stop');
    expect(cancels.map((m) => m.message)).toEqual([expect.objectContaining({ method: 'session/cancel', params: { sessionId: 'a_one' } })]);
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)).toMatchObject({ status: 'working', runningSubagents: 1 });
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)!.backgroundOnly).toBeUndefined();
    await expect(main.api.invoke('sessions.stopSubagent', { id, subagentId: 'a_one' })).rejects.toThrow('not running');
    machine.release('turn');
  });

  it("puts a Subagent's Approval request in the Session, named for the Subagent, and goes back to Working on the answer", async () => {
    const write = { toolCallId: 'toolu_w', name: 'Write', title: 'Write /home/elsewhere/a.txt', kind: 'edit', locations: [{ path: '/home/elsewhere/a.txt' }], rawInput: { file_path: '/home/elsewhere/a.txt', content: 'hi\n' }, _meta: { claudeCode: { toolName: 'Write' } } };
    const { machine, main, id } = await started([
      { chunks: [...launches('a_sub', 'toolu_sub', { title: 'Explore auth' }), 'Waiting on it.'], after: [{ permission: write, from: 'a_sub' }, ...answers('a_sub', 'toolu_sub_reply', 'Written.'), { hold: 'never' }] },
    ]);
    const items = await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'approval'), { sessionId: id });
    const card = items.find((i) => i.kind === 'approval')!;
    expect(card).toMatchObject({ kind: 'approval', title: 'Write /home/elsewhere/a.txt', state: 'asked', subagent: { id: 'a_sub', description: 'Explore auth' } });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting' && s.waitingReason === 'approval'));

    await main.api.invoke('sessions.approve', { id, itemId: card.id, decision: 'once' });
    await transcriptOf(main, id, 'a_sub', (all) => all.some((i) => i.kind === 'agent' && i.text === 'Written.'));
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)).toMatchObject({ status: 'working', backgroundOnly: true });
    const answered = machine.claudeAcpMessages().filter((m) => m.message.result?.outcome);
    expect(answered.map((m) => m.message.result)).toEqual([{ outcome: { outcome: 'selected', optionId: 'allow' } }]);
  });

  it("puts a Subagent's question in the Session, named for the Subagent, and sends the answer back", async () => {
    const form = { message: 'Which color?', requestedSchema: { type: 'object', properties: { q0: { type: 'string', title: 'Color' } }, required: [] } };
    const { machine, main, id } = await started([
      { chunks: [...launches('a_sub', 'toolu_sub', { title: 'Explore auth' }), 'Waiting on it.'], after: [{ elicit: form, from: 'a_sub' }, ...answers('a_sub', 'toolu_sub_reply', 'Blue it is.'), { hold: 'never' }] },
    ]);
    const items = await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'question'), { sessionId: id });
    const card = items.find((i) => i.kind === 'question')!;
    expect(card).toMatchObject({ kind: 'question', message: 'Which color?', state: 'asked', subagent: { id: 'a_sub', description: 'Explore auth' } });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting' && s.waitingReason === 'question'));

    await main.api.invoke('sessions.answer', { id, itemId: card.id, answer: { q0: 'blue' } });
    await transcriptOf(main, id, 'a_sub', (all) => all.some((i) => i.kind === 'agent' && i.text === 'Blue it is.'));
    const answered = machine.claudeAcpMessages().filter((m) => m.message.result?.action);
    expect(answered.map((m) => m.message.result)).toEqual([{ action: 'accept', content: { q0: 'blue' } }]);
  });

  describe('asking the user', () => {
    const write = { toolCallId: 'toolu_w', name: 'Write', title: 'Write /home/elsewhere/a.txt', kind: 'edit', locations: [{ path: '/home/elsewhere/a.txt' }], rawInput: { file_path: '/home/elsewhere/a.txt', content: 'hi\n' }, _meta: { claudeCode: { toolName: 'Write' } } };
    const form = { message: 'Which color?', requestedSchema: { type: 'object', properties: { q0: { type: 'string', title: 'Color' } }, required: [] } };
    const settle = {
      approval: (main: MainHarness, id: number, itemId: number) => main.api.invoke('sessions.approve', { id, itemId, decision: 'once' }),
      question: (main: MainHarness, id: number, itemId: number) => main.api.invoke('sessions.answer', { id, itemId, answer: { q0: 'blue' } }),
    };
    const asks = [
      { kind: 'approval', chunk: { permission: write, from: 'a_sub' } },
      { kind: 'question', chunk: { elicit: form, from: 'a_sub' } },
    ] as const;

    const transcriptNow = (main: MainHarness, id: number) => waitFor(main.api, 'transcript', () => true, { sessionId: id });

    async function asking(kind: 'approval' | 'question', turn: AcpTurn) {
      const { machine, main, id } = await started([{ ...turn, chunks: [...launches('a_sub', 'toolu_sub', { title: 'Explore auth' }), ...(turn.chunks ?? [])] }]);
      await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting' && s.waitingReason === kind));
      const card = (await transcriptNow(main, id)).find((i) => i.kind === kind)!;
      return { machine, main, id, card };
    }

    const losses = [
      { lost: "agent's process dies", askedIn: 'after', error: 'the agent was killed', lose: (_main: MainHarness, agent: number) => process.kill(agent, 'SIGKILL') },
      { lost: "agent's process dies during its run", askedIn: 'chunks', error: 'the agent was killed', lose: (_main: MainHarness, agent: number) => process.kill(agent, 'SIGKILL') },
      { lost: 'Environment restarts', askedIn: 'after', error: 'Environment restarted', lose: (main: MainHarness) => main.bridge().kill() },
    ];

    it.each(losses.flatMap((loss) => asks.map((ask) => ({ ...loss, ...ask }))))('has its $kind expire when the $lost, the Session Waiting on the error', async ({ kind, chunk, askedIn, lose, error }) => {
      const { machine, main, id, card } = await asking(kind, { [askedIn]: [chunk] });

      lose(main, machine.claudeAcpMessages()[0]!.pid);
      await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting' && s.waitingReason === 'error'));

      await expect(settle[kind](main, id, card.id)).rejects.toThrow('The agent is no longer asking');
      const items = await transcriptNow(main, id);
      expect(items.find((i) => i.id === card.id)).toMatchObject({ state: 'expired' });
      expect(items.filter((i) => i.kind === 'error')).toHaveLength(1);
      expect((await subagentsOf(main, id, () => true))[0]).toMatchObject({ status: 'interrupted' });
      const [dead] = await waitFor(main.api, 'sessions', () => true);
      expect(dead).toMatchObject({ status: 'waiting', waitingReason: 'error', error });
      expect(dead).not.toHaveProperty('runningSubagents');
    });

    it("has the main agent's own approval expire too when the agent's process dies", async () => {
      const { machine, main, id, card } = await asking('approval', { chunks: [{ permission: write }] });

      process.kill(machine.claudeAcpMessages()[0]!.pid, 'SIGKILL');
      await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting' && s.waitingReason === 'error'));

      await expect(settle.approval(main, id, card.id)).rejects.toThrow('The agent is no longer asking');
      expect((await transcriptNow(main, id)).find((i) => i.id === card.id)).toMatchObject({ state: 'expired' });
    });

    it.each(asks)('keeps its $kind open when the run ends', async ({ kind, chunk }) => {
      const { machine, main, id, card } = await asking(kind, { chunks: [{ ...chunk, unawaited: true }], hold: 'turn' });

      machine.release('turn');
      await waitFor(main.api, 'sessions', session(id, (s) => s.backgroundOnly === true));
      expect((await transcriptNow(main, id)).find((i) => i.id === card.id)).toMatchObject({ state: 'asked' });
      expect(await waitFor(main.api, 'sessions', () => true)).toMatchObject([{ status: 'waiting', waitingReason: kind }]);

      await settle[kind](main, id, card.id);
      await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'working' && s.backgroundOnly === true));
      await eventually(() => machine.claudeAcpMessages().find((m) => m.message.result?.outcome ?? m.message.result?.action));
    });

    describe('after the run failed', () => {
      const RESET = Date.UTC(2099, 0, 1);
      const refused = { error: 'Rate limited', errorData: { errorKind: 'rate_limit', rateLimit: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: RESET / 1000 } } };
      const settlements = [
        { ...asks[0], settled: 'approved', settling: settle.approval },
        { ...asks[0], settled: 'denied', settling: (main: MainHarness, id: number, itemId: number) => main.api.invoke('sessions.approve', { id, itemId, decision: 'deny' }) },
        { ...asks[1], settled: 'answered', settling: settle.question },
        { ...asks[1], settled: 'dismissed', settling: (main: MainHarness, id: number, itemId: number) => main.api.invoke('sessions.answer', { id, itemId, answer: null }) },
      ];
      const sessionNow = async (main: MainHarness, id: number) => (await main.api.invoke('sessions.list')).find((s) => s.id === id)!;
      const errorsOf = async (main: MainHarness, id: number) => (await transcriptNow(main, id)).flatMap((i) => (i.kind === 'error' ? [i.message] : []));
      const onError = (id: number, error = 'Rate limited') => session(id, (s) => s.status === 'waiting' && s.waitingReason === 'error' && s.error === error);

      async function askingAfterFailure(kind: 'approval' | 'question', chunk: (typeof asks)[number]['chunk']) {
        const asked = await asking(kind, { chunks: [{ ...chunk, unawaited: true }], hold: 'turn', ...refused, after: [{ hold: 'subagent-done' }, ends('a_sub')] });
        asked.machine.release('turn');
        await waitFor(asked.main.api, 'sessions', onError(asked.id));
        return asked;
      }

      async function failedWithSubagent(after: AcpTurn['after']) {
        const failed = await started([{ chunks: launches('a_sub', 'toolu_sub', { title: 'Explore auth' }), ...refused, after }]);
        await waitFor(failed.main.api, 'sessions', onError(failed.id));
        return failed;
      }

      function statusesOf(main: MainHarness, id: number) {
        const seen: string[] = [];
        main.api.subscribe('sessions', (sessions: Session[]) => {
          const found = sessions.find((s) => s.id === id);
          if (found) seen.push([found.status, found.waitingReason].filter(Boolean).join(' '));
        });
        return seen;
      }

      it.each(settlements)('goes back to Waiting on the error once the Subagent ends, its $kind $settled', async ({ kind, chunk, settled, settling }) => {
        const { machine, main, id, card } = await askingAfterFailure(kind, chunk);
        expect((await transcriptNow(main, id)).find((i) => i.id === card.id)).toMatchObject({ state: 'asked' });

        await settling(main, id, card.id);
        await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'working'));
        machine.release('subagent-done');
        await subagentsOf(main, id, ([subagent]) => subagent!.status !== 'running');

        expect(await sessionNow(main, id)).toMatchObject({ status: 'waiting', waitingReason: 'error', error: 'Rate limited' });
        await main.elapse(BACKGROUND_RUN_QUIET_MS);
        const after = await sessionNow(main, id);
        expect(after).toMatchObject({ status: 'waiting', waitingReason: 'error', error: 'Rate limited', unread: true });
        expect(after).not.toHaveProperty('backgroundOnly');
        expect((await transcriptNow(main, id)).find((i) => i.id === card.id)).toMatchObject({ state: settled });
        expect(await errorsOf(main, id)).toEqual(['Rate limited']);
        await main.api.invoke('sessions.continueAtReset', { id, scheduled: true });
        expect((await sessionNow(main, id)).continuesAt).toBeGreaterThan(RESET);
      });

      it.each(asks)('stays Waiting on the error when the Subagent ends with its $kind unanswered', async ({ kind, chunk }) => {
        const { machine, main, id, card } = await askingAfterFailure(kind, chunk);
        const statuses = statusesOf(main, id);

        machine.release('subagent-done');
        await subagentsOf(main, id, ([subagent]) => subagent!.status !== 'running');

        expect((await transcriptNow(main, id)).find((i) => i.id === card.id)).toMatchObject({ state: 'expired' });
        expect(await sessionNow(main, id)).toMatchObject({ status: 'waiting', waitingReason: 'error', error: 'Rate limited' });
        expect(new Set(statuses)).toEqual(new Set(['waiting error']));
      });

      it.each(asks)('goes back to Waiting on the error when the $kind came only after the failure', async ({ kind, chunk }) => {
        const { machine, main, id } = await failedWithSubagent([{ hold: 'ask' }, chunk, { hold: 'subagent-done' }, ends('a_sub')]);
        machine.release('ask');
        await waitFor(main.api, 'sessions', session(id, (s) => s.waitingReason === kind));

        await settle[kind](main, id, (await transcriptNow(main, id)).find((i) => i.kind === kind)!.id);
        await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'working'));
        machine.release('subagent-done');
        await subagentsOf(main, id, ([subagent]) => subagent!.status !== 'running');

        expect(await sessionNow(main, id)).toMatchObject({ status: 'waiting', waitingReason: 'error', error: 'Rate limited' });
      });

      it('stays Waiting on the error while a Subagent that asks nothing runs, and once it ends', async () => {
        const { machine, main, id } = await failedWithSubagent([{ hold: 'subagent-done' }, ends('a_sub')]);
        const statuses = statusesOf(main, id);
        await main.api.invoke('sessions.continueAtReset', { id, scheduled: true });

        machine.release('subagent-done');
        await subagentsOf(main, id, ([subagent]) => subagent!.status !== 'running');
        await main.elapse(BACKGROUND_RUN_QUIET_MS);

        const after = await sessionNow(main, id);
        expect(after).toMatchObject({ status: 'waiting', waitingReason: 'error', error: 'Rate limited' });
        expect(after.continuesAt).toBeGreaterThan(RESET);
        expect(new Set(statuses)).toEqual(new Set(['waiting error']));
        expect(await errorsOf(main, id)).toEqual(['Rate limited']);
        expect(main.notifications.map((n) => n.body)).not.toContain('billing-api: Finished');
      });

      it("goes back to Waiting on the error once a nested Subagent that outlived its parent's end ends", async () => {
        const { machine, main, id } = await started([
          {
            chunks: [...launches('a_sub', 'toolu_sub', { title: 'Explore auth' }), ...launches('a_nested', 'toolu_nested', { title: 'Read auth.ts', parent: 'a_sub' }), ends('a_sub'), { permission: write, from: 'a_nested', unawaited: true }],
            hold: 'turn',
            ...refused,
            after: [{ hold: 'subagent-done' }, ends('a_nested', 'end_turn', 'a_sub')],
          },
        ]);
        await waitFor(main.api, 'sessions', session(id, (s) => s.waitingReason === 'approval'));
        machine.release('turn');
        await waitFor(main.api, 'sessions', onError(id));
        await settle.approval(main, id, (await transcriptNow(main, id)).find((i) => i.kind === 'approval')!.id);
        await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'working'));

        machine.release('subagent-done');
        await subagentsOf(main, id, (all) => all.every((subagent) => subagent.status !== 'running'));
        await main.elapse(BACKGROUND_RUN_QUIET_MS);

        expect(await sessionNow(main, id)).toMatchObject({ status: 'waiting', waitingReason: 'error', error: 'Rate limited' });
      });

      it.each([
        { act: 'an answer', work: 'The Subagent found it.', ask: undefined },
        { act: 'an approval', work: { permission: write }, ask: 'approval' },
        { act: 'a question', work: { elicit: form }, ask: 'question' },
      ] as const)("goes Working when the main agent takes up the Subagent's result with $act", async ({ work, ask }) => {
        const { machine, main, id } = await failedWithSubagent([{ hold: 'subagent-done' }, ends('a_sub'), { hold: 'result' }, work]);
        machine.release('subagent-done');
        await subagentsOf(main, id, ([subagent]) => subagent!.status !== 'running');
        expect(await sessionNow(main, id)).toMatchObject({ status: 'waiting', waitingReason: 'error' });

        machine.release('result');
        if (ask) {
          const items = await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === ask), { sessionId: id });
          await settle[ask](main, id, items.find((i) => i.kind === ask)!.id);
        }
        await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'working'));

        await main.elapse(BACKGROUND_RUN_QUIET_MS);
        await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting' && s.waitingReason === 'finished'));
      });

      it.each(asks)("adds one error of its own when the agent's process dies once the $kind is settled", async ({ kind, chunk }) => {
        const { machine, main, id, card } = await askingAfterFailure(kind, chunk);
        await settle[kind](main, id, card.id);

        process.kill(machine.claudeAcpMessages()[0]!.pid, 'SIGKILL');
        await waitFor(main.api, 'sessions', onError(id, 'the agent was killed'));

        expect(await errorsOf(main, id)).toEqual(['Rate limited', 'the agent was killed']);
        expect(await sessionNow(main, id)).not.toHaveProperty('backgroundOnly');
      });

      it("adds no error when the agent's process dies with nothing asked", async () => {
        const { machine, main, id } = await failedWithSubagent([{ hold: 'never' }]);

        process.kill(machine.claudeAcpMessages()[0]!.pid, 'SIGKILL');
        await subagentsOf(main, id, ([subagent]) => subagent!.status === 'interrupted');

        expect(await errorsOf(main, id)).toEqual(['Rate limited']);
        expect(await sessionNow(main, id)).toMatchObject({ status: 'waiting', waitingReason: 'error', error: 'Rate limited' });
      });

      async function twoAskingAfterFailure() {
        const failed = await started([
          {
            chunks: [
              ...launches('a_sub', 'toolu_sub', { title: 'Explore auth' }),
              ...launches('a_other', 'toolu_other', { title: 'Explore billing' }),
              { permission: write, from: 'a_sub', unawaited: true },
              { elicit: form, from: 'a_other', unawaited: true },
            ],
            hold: 'turn',
            ...refused,
            after: [{ hold: 'other-done' }, ends('a_other'), { hold: 'subagent-done' }, ends('a_sub')],
          },
        ]);
        const asked = await waitFor(failed.main.api, 'transcript', (all) => all.some((i) => i.kind === 'approval') && all.some((i) => i.kind === 'question'), { sessionId: failed.id });
        failed.machine.release('turn');
        await waitFor(failed.main.api, 'sessions', onError(failed.id));
        return { ...failed, approval: asked.find((i) => i.kind === 'approval')!.id, question: asked.find((i) => i.kind === 'question')!.id };
      }

      it('shows the request still open once the user settles the other, then goes back to the error', async () => {
        const { machine, main, id, approval, question } = await twoAskingAfterFailure();
        await main.api.invoke('sessions.continueAtReset', { id, scheduled: true });

        await settle.question(main, id, question);
        const remaining = await sessionNow(main, id);
        expect(remaining).toMatchObject({ status: 'waiting', waitingReason: 'approval', asks: expect.stringMatching(/./) });
        expect(remaining).not.toHaveProperty('error');
        expect(remaining).not.toHaveProperty('continuesAt');

        await settle.approval(main, id, approval);
        await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'working' && s.asks === undefined));
        machine.release('other-done');
        machine.release('subagent-done');
        await subagentsOf(main, id, (all) => all.every((subagent) => subagent.status !== 'running'));

        const after = await sessionNow(main, id);
        expect(after).toMatchObject({ status: 'waiting', waitingReason: 'error', error: 'Rate limited' });
        expect(after).not.toHaveProperty('asks');
        expect(await errorsOf(main, id)).toEqual(['Rate limited']);
      });

      it("stays Waiting on the error when one Subagent ends with its request unanswered and another's is still open", async () => {
        const { machine, main, id } = await twoAskingAfterFailure();
        const statuses = statusesOf(main, id);

        machine.release('other-done');
        await subagentsOf(main, id, (all) => all.some((subagent) => subagent.status !== 'running'));

        expect(await sessionNow(main, id)).toMatchObject({ status: 'waiting', waitingReason: 'error', error: 'Rate limited' });
        expect(new Set(statuses)).toEqual(new Set(['waiting error']));
      });

      it.each(['its own', "another Subagent's, left unanswered"])('sends the message of a denial once the last Subagent ends, after %s request', async (last) => {
        const { machine, main, id } = await started([
          {
            chunks: [
              ...launches('a_sub', 'toolu_sub', { title: 'Explore auth' }),
              ...launches('a_other', 'toolu_other', { title: 'Explore billing' }),
              { permission: write, from: 'a_sub', unawaited: true },
              ...(last === 'its own' ? [] : [{ elicit: form, from: 'a_other', unawaited: true }]),
            ],
            hold: 'turn',
            ...refused,
            after: [{ hold: 'subagent-done' }, ends('a_sub'), { hold: 'other-done' }, ends('a_other')],
          },
          { chunks: ['Written in docs.'] },
        ]);
        const asked = await waitFor(main.api, 'transcript', (all) => all.filter((i) => i.kind === 'approval' || i.kind === 'question').length === (last === 'its own' ? 1 : 2), { sessionId: id });
        machine.release('turn');
        await waitFor(main.api, 'sessions', onError(id));
        await main.api.invoke('sessions.approve', { id, itemId: asked.find((i) => i.kind === 'approval')!.id, decision: 'deny', message: 'Write it in docs instead' });

        machine.release('subagent-done');
        await subagentsOf(main, id, (all) => all[0]!.status !== 'running');
        expect((await transcriptNow(main, id)).filter((i) => i.kind === 'user')).toHaveLength(1);
        machine.release('other-done');

        const items = await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'agent' && i.text === 'Written in docs.'), { sessionId: id });
        expect(items.flatMap((i) => (i.kind === 'user' ? [i.text] : []))).toEqual(['Fix the login bug', 'Write it in docs instead']);
        await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting' && s.waitingReason === 'finished'));
      });

      it("keeps the run a denial's message starts going when its prompt takes longer than the wait for the Subagent's result", async () => {
        const { machine, main, id } = await started(
          [{ chunks: [...launches('a_sub', 'toolu_sub', { title: 'Explore auth' }), { permission: write, from: 'a_sub', unawaited: true }], hold: 'turn', ...refused, after: [{ hold: 'subagent-done' }, ends('a_sub')] }, { chunks: ['Written in docs.'], hold: 'never' }],
          undefined,
          'switch',
        );
        const asked = await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'approval'), { sessionId: id });
        machine.release('turn');
        await waitFor(main.api, 'sessions', onError(id));
        await main.api.invoke('sessions.approve', { id, itemId: asked.find((i) => i.kind === 'approval')!.id, decision: 'deny', message: 'Write it in docs instead' });
        const switching = main.api.invoke('sessions.setModel', { id, model: 'haiku' });
        machine.release('subagent-done');
        await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'user' && i.text === 'Write it in docs instead'), { sessionId: id });

        await main.elapse(BACKGROUND_RUN_QUIET_MS);
        expect(await sessionNow(main, id)).toMatchObject({ status: 'working' });

        machine.release('switch');
        await switching;
        await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'agent' && i.text === 'Written in docs.'), { sessionId: id });
        expect(await sessionNow(main, id)).toMatchObject({ status: 'working' });
      });

      it('takes a message at once while only the Subagent runs', async () => {
        const { machine, main, id, card } = await askingAfterFailure('approval', asks[0].chunk);
        await settle.approval(main, id, card.id);

        await main.api.invoke('sessions.send', { id, prompt: 'Try again' });

        await eventually(() => machine.claudeAcpMessages().filter((m) => m.message.method === 'session/prompt')[1]);
        expect((await sessionNow(main, id)).queue ?? []).toEqual([]);
      });
    });
  });

  it('says on the Session what its latest open ask is about, going back to the one before once that is settled', async () => {
    const run = { toolCallId: 'toolu_r', name: 'Bash', title: 'rm -rf /srv/old', kind: 'execute', locations: [], rawInput: { command: 'rm -rf /srv/old' }, _meta: { claudeCode: { toolName: 'Bash' } } };
    const form = { message: 'Which color?', requestedSchema: { type: 'object', properties: { q0: { type: 'string', title: 'Color' } }, required: [] } };
    const { main, id } = await started([
      {
        chunks: [...launches('a_one', 'toolu_one', { title: 'Clean up' }), ...launches('a_two', 'toolu_two', { title: 'Pick a color' }), 'Waiting on them.'],
        after: [{ together: [{ permission: run, from: 'a_one' }, { elicit: form, from: 'a_two' }] }, { hold: 'never' }],
      },
    ]);
    await waitFor(main.api, 'sessions', session(id, (s) => s.waitingReason === 'question' && s.asks === 'Which color?'));
    const items = await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'question'), { sessionId: id });

    await main.api.invoke('sessions.answer', { id, itemId: items.find((i) => i.kind === 'question')!.id, answer: { q0: 'blue' } });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting' && s.waitingReason === 'approval' && s.asks === 'rm -rf /srv/old'));

    await main.api.invoke('sessions.approve', { id, itemId: items.find((i) => i.kind === 'approval')!.id, decision: 'once' });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'working' && s.asks === undefined));
  });

  it('stays Working while a background command outlives the prompt, takes a message at once, and goes Waiting once it and the run its end starts have ended', async () => {
    const loop = 'for i in $(seq 1 12); do echo tick $i; sleep 1; done';
    const { machine, main, id } = await started([
      {
        chunks: [
          { update: { sessionUpdate: 'tool_call', toolCallId: 'toolu_bg', name: 'Bash', title: 'Terminal', kind: 'execute', status: 'pending', rawInput: {}, content: [{ type: 'terminal', terminalId: 'toolu_bg' }], _meta: { terminal_info: { terminal_id: 'toolu_bg' } } } },
          { update: { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_bg', title: loop, rawInput: { command: loop, run_in_background: true } } },
          { update: { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_bg', _meta: { claudeCode: { toolName: 'Bash', toolResponse: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bt93naduk' } } } } },
          { update: { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_bg', _meta: { terminal_output: { terminal_id: 'toolu_bg', data: 'Command running in background with ID: bt93naduk.' } } } },
          { update: { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_bg', status: 'completed', _meta: { claudeCode: { toolName: 'Bash' } } } },
          'Started.',
        ],
        after: [{ hold: 'command-done' }, { update: { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_bg', _meta: { terminal_exit: { terminal_id: 'toolu_bg', exit_code: null, signal: null } } } }, { hold: 'result' }, 'The command finished.'],
      },
      { chunks: ['Noted.'] },
    ]);
    const items = await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'agent' && i.text === 'Started.' && !i.streaming), { sessionId: id });
    expect(items.find((i) => i.kind === 'tool')).toMatchObject({ toolCallId: 'toolu_bg', command: loop, status: 'completed', output: 'Command running in background with ID: bt93naduk.' });
    await waitFor(main.api, 'sessions', session(id, (s) => s.backgroundOnly === true));

    await main.elapse(IDLE_STOP_MS + 60 * 60_000);
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)).toMatchObject({ status: 'working', backgroundOnly: true });
    expect(main.notifications).toEqual([]);
    expect(new Set(machine.claudeAcpMessages().map((m) => m.pid)).size).toBe(1);

    await main.api.invoke('sessions.send', { id, prompt: 'Meanwhile, note this' });
    await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'agent' && i.text === 'Noted.'), { sessionId: id });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'working' && s.backgroundOnly === true));

    machine.release('command-done');
    machine.release('result');
    await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'agent' && i.text === 'The command finished.'), { sessionId: id });
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)).toMatchObject({ status: 'working' });
    await main.elapse(BACKGROUND_RUN_QUIET_MS);
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting' && s.waitingReason === 'finished'));
  });

  it('counts no background command that ended as soon as it went to the background, whichever of its result and its end came first', async () => {
    const backgrounded = (toolCallId: string) => ({ claudeCode: { toolName: 'Bash', toolResponse: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: `bt_${toolCallId}` } } });
    const exit = (toolCallId: string) => ({ terminal_exit: { terminal_id: toolCallId, exit_code: 0, signal: null } });
    const { main, id } = await started([
      {
        chunks: [
          { update: { sessionUpdate: 'tool_call', toolCallId: 'toolu_same', name: 'Bash', title: 'true', kind: 'execute', status: 'pending', rawInput: { command: 'true', run_in_background: true } } },
          { update: { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_same', status: 'completed', _meta: { ...backgrounded('toolu_same'), ...exit('toolu_same') } } },
          { update: { sessionUpdate: 'tool_call', toolCallId: 'toolu_early', name: 'Bash', title: 'true', kind: 'execute', status: 'pending', rawInput: { command: 'true', run_in_background: true } } },
          { update: { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_early', _meta: exit('toolu_early') } },
          { update: { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_early', status: 'completed', _meta: backgrounded('toolu_early') } },
          'Both done.',
        ],
      },
    ]);
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting' && s.waitingReason === 'finished'));
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)!.backgroundOnly).toBeUndefined();
  });

  it("stays Working on a command a Subagent left in the background after the Subagent ended, until the command ends", async () => {
    const { machine, main, id } = await started([
      {
        chunks: [
          ...launches('a_sub', 'toolu_sub', { title: 'Start the server' }),
          inSubagent('a_sub', 'toolu_sub', { sessionUpdate: 'tool_call', toolCallId: 'toolu_srv', name: 'Bash', title: 'npm run build', kind: 'execute', status: 'pending', rawInput: { command: 'npm run build', run_in_background: true } }),
          inSubagent('a_sub', 'toolu_sub', { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_srv', status: 'completed', _meta: { claudeCode: { toolName: 'Bash', parentToolUseId: 'toolu_sub', toolResponse: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bt_srv' } } } }),
          ...answers('a_sub', 'toolu_sub_reply', 'Started it.'),
          ends('a_sub'),
          'It builds in the background.',
        ],
        after: [{ hold: 'built' }, { session: 'a_sub', update: { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_srv', _meta: { terminal_exit: { terminal_id: 'toolu_srv', exit_code: 0, signal: null } } } }],
      },
    ]);
    await subagentsOf(main, id, (list) => list[0]?.status === 'completed');
    await main.elapse(BACKGROUND_RUN_QUIET_MS);
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'working' && s.backgroundOnly === true));
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)!.runningSubagents).toBeUndefined();

    machine.release('built');
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting' && s.waitingReason === 'finished'));
  });

  it("ends its Background commands with a second Stop, by stopping its agent's process, and takes the conversation up again on the next message", async () => {
    const { machine, main, id } = await started(
      [
        {
          chunks: [
            { update: { sessionUpdate: 'tool_call', toolCallId: 'toolu_bg', name: 'Bash', title: 'npm run dev', kind: 'execute', status: 'pending', rawInput: { command: 'npm run dev', run_in_background: true } } },
            { update: { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_bg', status: 'completed', _meta: { claudeCode: { toolName: 'Bash', toolResponse: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bt_dev' } } } } },
            'Serving.',
          ],
          hold: 'turn',
        },
      ],
      [{ chunks: ['Back at it.'] }],
    );
    await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'agent' && i.text === 'Serving.'), { sessionId: id });

    await main.api.invoke('sessions.stop', { id });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'working' && s.backgroundOnly === true && s.backgroundCommands === 1));
    const [pid] = new Set(machine.claudeAcpMessages().map((m) => m.pid));

    await main.api.invoke('sessions.stop', { id });
    const [stopped] = await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting' && s.waitingReason === 'stopped'));
    expect(stopped).not.toHaveProperty('backgroundOnly');
    expect(stopped).not.toHaveProperty('backgroundCommands');
    await waitFor(main.api, 'transcript', (all) => all.filter((i) => i.kind === 'interruption').length === 2, { sessionId: id });
    await processEnded(pid!);
    expect(main.notifications).toEqual([]);
    await expect(main.api.invoke('sessions.stop', { id })).rejects.toThrow('not working');

    await main.api.invoke('sessions.send', { id, prompt: 'Carry on' });
    await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'agent' && i.text === 'Back at it.'), { sessionId: id });
    expect(machine.claudeAcpMessages().filter((m) => m.message.method === 'session/resume')).toHaveLength(1);
  });

  it('links a Subagent to its Agent call when an Approval request showed that call first, with one card for both', async () => {
    const input = { description: 'Explore auth', prompt: 'Find where sessions are checked.', subagent_type: 'Explore' };
    const agentCall = { toolCallId: 'toolu_ag', name: 'Agent', title: 'Explore auth', kind: 'think', locations: [], rawInput: input, _meta: { claudeCode: { toolName: 'Agent' } } };
    const { main, id } = await started([
      {
        chunks: [
          { update: { sessionUpdate: 'tool_call', ...agentCall, status: 'pending' } },
          { permission: agentCall },
          { update: { sessionUpdate: 'subagent_update', sessionId: 'a_x', title: 'Explore auth', description: 'Explore', capabilities: { cancel: {} }, state: { state: 'running' } } },
          { session: 'a_x', update: { sessionUpdate: 'session_message', messageId: 'toolu_ag', senderSessionId: '$ROOT', recipientSessionId: 'a_x', content: [{ type: 'text', text: input.prompt }], senderMessageId: 'toolu_ag' } },
          { update: { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_ag', status: 'in_progress', content: [{ type: 'session', sessionId: 'a_x' }] } },
          ...answers('a_x', 'toolu_x_reply', 'In auth.ts.'),
          ends('a_x'),
          { update: { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_ag', status: 'completed' } },
          'Done.',
        ],
      },
    ]);
    const approval = (await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'approval'), { sessionId: id })).find((i) => i.kind === 'approval')!;
    await main.api.invoke('sessions.approve', { id, itemId: approval.id, decision: 'once' });

    const [subagent] = await subagentsOf(main, id, (list) => list[0]?.status === 'completed');
    expect(subagent).toMatchObject({ id: 'a_x', toolCallId: 'toolu_ag', agent: 'Explore', description: 'Explore auth', prompt: 'Find where sessions are checked.' });
    const own = await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'agent' && i.text === 'Done.'), { sessionId: id });
    expect(own.filter((i) => i.kind === 'tool')).toEqual([expect.objectContaining({ toolCallId: 'toolu_ag', name: 'Agent', status: 'completed', subagentId: 'a_x' })]);
    expect(own.find((i) => i.kind === 'tool')).not.toHaveProperty('output');
  });

  it('links each of two shown Agent calls with the same description to the Subagent its own call names', async () => {
    const input = { description: 'Explore', prompt: 'Look around.', subagent_type: 'Explore' };
    const call = (toolCallId: string) => ({ toolCallId, name: 'Agent', title: 'Explore', kind: 'think', locations: [], rawInput: input, _meta: { claudeCode: { toolName: 'Agent' } } });
    const announce = (subagent: string): Chunk => ({ update: { sessionUpdate: 'subagent_update', sessionId: subagent, title: 'Explore', description: 'Explore', capabilities: { cancel: {} }, state: { state: 'running' } } });
    const names = (toolCallId: string, subagent: string): Chunk => ({ update: { sessionUpdate: 'tool_call_update', toolCallId, status: 'in_progress', content: [{ type: 'session', sessionId: subagent }] } });
    const { main, id } = await started([
      {
        chunks: [
          { update: { sessionUpdate: 'tool_call', ...call('toolu_one'), status: 'pending' } },
          { update: { sessionUpdate: 'tool_call', ...call('toolu_two'), status: 'pending' } },
          announce('a_two'),
          names('toolu_two', 'a_two'),
          announce('a_one'),
          names('toolu_one', 'a_one'),
          'Both at work.',
        ],
      },
    ]);
    const list = await subagentsOf(main, id, (all) => all.length === 2 && all.every((s) => s.toolCallId !== undefined));
    expect(Object.fromEntries(list.map((s) => [s.id, s.toolCallId]))).toEqual({ a_one: 'toolu_one', a_two: 'toolu_two' });
  });

  it("draws the card of a hidden launch even after a shown Agent call with the same description whose Subagent was never reported", async () => {
    const shown = { toolCallId: 'toolu_shown', name: 'Agent', title: 'Explore auth', kind: 'think', rawInput: { description: 'Explore auth', prompt: 'Look.', subagent_type: 'Explore' }, _meta: { claudeCode: { toolName: 'Agent' } } };
    const { main, id } = await started([
      {
        chunks: [
          { update: { sessionUpdate: 'tool_call', ...shown, status: 'pending' } },
          { update: { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_shown', status: 'failed' } },
          ...launches('a_hidden', 'toolu_hidden', { title: 'Explore auth', agent: 'Explore' }),
          'Retried.',
        ],
      },
    ]);
    const [subagent] = await subagentsOf(main, id, (list) => list[0]?.toolCallId !== undefined);
    expect(subagent).toMatchObject({ id: 'a_hidden', toolCallId: 'toolu_hidden' });
    const own = await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'tool' && i.toolCallId === 'toolu_hidden'), { sessionId: id });
    expect(own.find((i) => i.kind === 'tool' && i.toolCallId === 'toolu_hidden')).toMatchObject({ subagentId: 'a_hidden', status: 'running' });
    expect(own.find((i) => i.kind === 'tool' && i.toolCallId === 'toolu_shown')).not.toHaveProperty('subagentId');
  });

  it("keeps the tokens of one from before an upgrade that knew no prompts, and takes no follow-up for its prompt", async () => {
    const userDataDir = tempDir('loom-old-subagents-');
    const machine = tempMachine();
    const checkout = machine.gitRepo('billing-api');
    machine.installClaude({ version: '2.1.332', signedIn: true, acp: { models: MODELS, turns: [], resumedTurns: [{ chunks: [...launches('a_old', 'toolu_more', { title: 'Explore auth', prompt: 'Once more.' }), ends('a_old')] }] } });
    await (await openDatabase(userDataDir, { migrations: migrations.slice(0, SUBAGENT_PROMPTS_MIGRATION - 1) })).destroy();
    const db = new Database(join(userDataDir, 'loom.db'));
    db.prepare("insert into projects (id, name, branch_prefix, created_at) values (1, 'billing-api', 'loom', 0)").run();
    db.prepare("insert into checkouts (project_id, environment_id, path) values (1, 'native', ?)").run(checkout);
    db.prepare(
      "insert into sessions (id, project_id, title, working_copy_kind, working_copy_path, agent, agent_session_id, status, waiting_reason, created_at, updated_at) values (1, 1, 'Old work', 'checkout', ?, 'Claude Code', 'old', 'waiting', 'finished', 0, 0)",
    ).run(checkout);
    db.prepare("insert into subagents (session_id, id, depth, tool_call_id, description, status, started_at, ended_at) values (1, 'a_old', 1, 'toolu_old', 'Explore auth', 'completed', 1, 2)").run();
    db.prepare(
      "insert into agent_conversations (agent, environment_id, id, owner, session_id, seen_through, counted_through, counted_step, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens) values ('Claude Code', 'native', 'agent-a_old', 'session', 1, 9, 9, 'm', 500, 50, 3000, 4, 5)",
    ).run();
    db.close();

    const main = await startMain({ machine, userDataDir });
    await waitFor(main.api, 'environments', claudeReady);
    await main.api.invoke('sessions.send', { id: 1, prompt: 'Ask it again' });

    const [old] = await subagentsOf(main, 1, (list) => list[0]!.status === 'completed' && list[0]!.endedAt !== 2);
    expect(old).toMatchObject({ id: 'a_old', tokens: 3559 });
    expect(old!.prompt).toBeFalsy();
  });

  it("interrupts the run of a message given during a model change, when Stop comes after it, rather than failing", async () => {
    const backgrounded = [
      { update: { sessionUpdate: 'tool_call', toolCallId: 'toolu_bg', name: 'Bash', title: 'npm run dev', kind: 'execute', status: 'pending', rawInput: { command: 'npm run dev', run_in_background: true } } },
      { update: { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_bg', status: 'completed', _meta: { claudeCode: { toolName: 'Bash', toolResponse: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bt_dev' } } } } },
      'Serving.',
    ];
    const { machine, main, id } = await started([{ chunks: backgrounded }, { chunks: ['Looking.'], hold: 'never' }], undefined, 'switch');
    await waitFor(main.api, 'sessions', session(id, (s) => s.backgroundOnly === true && s.backgroundCommands === 1));

    const switching = main.api.invoke('sessions.setModel', { id, model: 'haiku' });
    const sending = main.api.invoke('sessions.send', { id, prompt: 'Look at the logs' });
    await new Promise((resolve) => setImmediate(resolve));
    const stopping = main.api.invoke('sessions.stop', { id });
    machine.release('switch');
    await Promise.all([switching, sending, stopping]);

    const items = await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'interruption'), { sessionId: id });
    expect(items.some((i) => i.kind === 'user' && i.text === 'Look at the logs')).toBe(true);
    expect(items.filter((i) => i.kind === 'error')).toEqual([]);
  });
});
