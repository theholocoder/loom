import { describe, expect, it } from 'vitest';
import type { EnvironmentStatus, Session, TranscriptItem } from '../../src/shared/api';
import { startMain, tempMachine, waitFor, type AcpTurn, type Machine } from './harness';

const windows = process.platform === 'win32';

const signedIn = [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }];
const agentReady = (name: string) => (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.find((a) => a.name === name)?.state === 'ready';

const finished = (id: number) => (sessions: Session[]) => sessions.some((s) => s.id === id && s.status === 'waiting' && s.waitingReason === 'finished');
const compactions = (items: TranscriptItem[]) => items.filter((i): i is Extract<TranscriptItem, { kind: 'compaction' }> => i.kind === 'compaction');

const usage = (used: number) => ({ update: { sessionUpdate: 'usage_update', used, size: 200000 } });
const compaction = (status: string, more: Record<string, unknown> = {}, compactionId = 'cmp_1') => ({ update: { sessionUpdate: 'compaction_update', compactionId, status, ...more } });
const summaryChunk = (text: string) => ({ update: { sessionUpdate: 'compaction_summary_chunk', compactionId: 'cmp_1', content: { type: 'text', text } } });

async function withOpencode(turns: AcpTurn[]) {
  const machine = tempMachine();
  machine.installOpencode({ version: 'opencode v2.4.3', integrations: signedIn, acp: { turns } });
  return started(machine, 'OpenCode');
}

async function withClaudeCode(turns: AcpTurn[]) {
  const machine = tempMachine();
  machine.installClaude({ version: '2.1.332', signedIn: true, acp: { turns } });
  return started(machine, 'Claude Code');
}

async function started(machine: Machine, agent: string) {
  const checkout = machine.gitRepo('billing-api');
  const main = await startMain({ machine });
  await waitFor(main.api, 'environments', agentReady(agent));
  const project = await main.api.invoke('projects.link', { path: checkout });
  const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent, prompt: 'Fix the total' });
  await waitFor(main.api, 'sessions', finished(id));
  return { main, machine, id };
}

async function transcriptAfter(main: Awaited<ReturnType<typeof started>>['main'], id: number, prompt: string) {
  await main.api.invoke('sessions.send', { id, prompt });
  await waitFor(main.api, 'sessions', finished(id));
  return waitFor(main.api, 'transcript', (items) => compactions(items).some((c) => c.status !== 'running'), { sessionId: id });
}

describe('a compaction in an OpenCode Session', () => {
  it('asks OpenCode for compaction updates', async () => {
    const { machine } = await withOpencode([{ chunks: ['Fixed.'] }]);

    const initialize = machine.acpMessages().find((m) => m.message.method === 'initialize')!;
    expect(initialize.message.params?.clientCapabilities).toMatchObject({ session: { compaction: {} } });
  });

  it('is a divider of a /compact, from the context used before it to the context used after, with the summary OpenCode kept', async () => {
    const { main, id } = await withOpencode([
      { chunks: ['Fixed.', usage(120000)] },
      { chunks: [compaction('in_progress'), compaction('completed', { summary: [{ type: 'text', text: 'Fixed the cart total.' }] }), usage(18000)] },
    ]);

    const items = await transcriptAfter(main, id, '/compact');

    expect(compactions(items)).toEqual([{ kind: 'compaction', id: expect.any(Number), compactionId: 'cmp_1', status: 'completed', manual: true, before: 120000, after: 18000, summary: 'Fixed the cart total.' }]);
  });

  it('is from /compact only for the first compaction of its run', async () => {
    const { main, id } = await withOpencode([
      { chunks: ['Fixed.'] },
      { chunks: [compaction('in_progress'), compaction('completed'), compaction('in_progress', {}, 'cmp_2'), compaction('completed', {}, 'cmp_2')] },
    ]);

    const items = await transcriptAfter(main, id, '/compact');

    expect(compactions(items).map((c) => ({ compactionId: c.compactionId, manual: c.manual }))).toEqual([
      { compactionId: 'cmp_1', manual: true },
      { compactionId: 'cmp_2', manual: undefined },
    ]);
  });

  it("leaves the context after unknown when its run reports none, rather than taking the next run's", async () => {
    const { main, id } = await withOpencode([{ chunks: ['Fixed.', usage(120000)] }, { chunks: [compaction('in_progress'), compaction('completed')] }, { chunks: ['Done.', usage(90000)] }]);
    await transcriptAfter(main, id, '/compact');

    await main.api.invoke('sessions.send', { id, prompt: 'Go on' });
    await waitFor(main.api, 'sessions', finished(id));
    const items = await waitFor(main.api, 'transcript', (all) => all.filter((i) => i.kind === 'agent').length === 2, { sessionId: id });

    expect(compactions(items)).toMatchObject([{ status: 'completed', before: 120000 }]);
    expect(compactions(items)[0]!.after).toBeUndefined();
  });

  it('keeps how a compaction failed', async () => {
    const { main, id } = await withOpencode([{ chunks: ['Fixed.'] }, { chunks: [compaction('in_progress'), compaction('failed', { error: 'Prompt is too long' })] }]);

    const items = await transcriptAfter(main, id, '/compact');

    expect(compactions(items)).toMatchObject([{ status: 'failed', error: 'Prompt is too long' }]);
  });
});

describe.skipIf(windows)('a compaction in a Claude Code Session', () => {
  it('asks Claude Code for compaction updates rather than its "Compact conversation" tool call', async () => {
    const { machine } = await withClaudeCode([{ chunks: ['Fixed.'] }]);

    const initialize = machine.claudeAcpMessages().find((m) => m.message.method === 'initialize')!.message.params as { clientCapabilities: Record<string, unknown> };
    expect(initialize.clientCapabilities).toMatchObject({ session: { compaction: {} } });
  });

  it('is an automatic one in the middle of a run, with the summary Claude Code streamed, past a context of 0 from an older SDK', async () => {
    const { main, id } = await withClaudeCode([
      { chunks: ['Fixed.', usage(150000)] },
      { chunks: [compaction('in_progress'), summaryChunk('Fixed the '), summaryChunk('cart total.'), compaction('completed'), usage(0), usage(21000), 'Updated the changelog.'] },
    ]);

    const items = await transcriptAfter(main, id, 'Update the changelog');

    expect(compactions(items)).toEqual([{ kind: 'compaction', id: expect.any(Number), compactionId: 'cmp_1', status: 'completed', before: 150000, after: 21000, summary: 'Fixed the cart total.' }]);
    expect(items.filter((i) => i.kind !== 'user').map((i) => i.kind)).toEqual(['agent', 'compaction', 'agent']);
  });

  it('is stopped when its run ends before Claude Code says how it went', async () => {
    const { main, id } = await withClaudeCode([{ chunks: ['Fixed.'] }, { chunks: [compaction('in_progress')] }]);

    const items = await transcriptAfter(main, id, '/compact');

    expect(compactions(items)).toMatchObject([{ status: 'cancelled', manual: true }]);
  });
});
