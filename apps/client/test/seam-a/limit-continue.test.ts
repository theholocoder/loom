import { describe, expect, it } from 'vitest';
import type { EnvironmentStatus, Session, TranscriptItem } from '../../src/shared/api';
import { continueAfterErrorPrompt } from '../../src/main/sessions/sessions';
import { realBridgePath, startMain, tempDir, tempMachine, waitFor, type AcpTurn, type Machine } from './harness';

const windows = process.platform === 'win32';
const NOW = Date.UTC(2026, 11, 4, 14, 10);
const RESET = Date.UTC(2026, 11, 4, 16, 25);
const LIMIT_ERROR = "You've hit your limit · resets 4:25pm (UTC)";

const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.find((a) => a.name === 'Claude Code')?.state === 'ready';
const session = (id: number, check: (s: Session) => boolean) => (sessions: Session[]) => sessions.some((s) => s.id === id && check(s));

const refusedByLimit = (chunks: AcpTurn['chunks'] = []): AcpTurn => ({
  chunks,
  error: LIMIT_ERROR,
  errorData: { errorKind: 'rate_limit', rateLimit: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: RESET / 1000 } },
});

async function refusedSession(turns: AcpTurn[], resumedTurns?: AcpTurn[], userDataDir?: string) {
  const machine = tempMachine();
  machine.installClaude({ version: '2.1.332', signedIn: true, acp: { turns, resumedTurns } });
  const checkout = machine.gitRepo('billing-api');
  const main = await startMain({ machine, now: NOW, userDataDir });
  await waitFor(main.api, 'environments', ready);
  const project = await main.api.invoke('projects.link', { path: checkout });
  const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Fix the total' });
  await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
  return { main, machine, id };
}

const MARGIN = 30_000;

const prompts = (machine: Machine) =>
  machine
    .claudeAcpMessages()
    .filter((m) => m.message.method === 'session/prompt')
    .map((m) => (m.message.params?.prompt as Array<{ text: string }>)[0]!.text);

const lastItem = (items: TranscriptItem[]) => items.at(-1);

describe.skipIf(windows)('a Session whose run its Subscription limit refused', () => {
  it('says in its error when the limit resets', async () => {
    const { main, id } = await refusedSession([refusedByLimit(['Looking at the total'])]);

    const items = await waitFor(main.api, 'transcript', (all) => lastItem(all)?.kind === 'error', { sessionId: id });

    expect(lastItem(items)).toMatchObject({ kind: 'error', message: LIMIT_ERROR, limitResetsAt: RESET });
  });

  it('continues once the limit resets, a little after, when the user asks it to', async () => {
    const { main, machine, id } = await refusedSession([refusedByLimit(['Looking at the total'])], [{ chunks: ['Carrying on.'] }]);

    await main.api.invoke('sessions.continueAtReset', { id, scheduled: true });
    await waitFor(main.api, 'sessions', session(id, (s) => s.continuesAt === RESET + MARGIN));

    await main.elapse(RESET + MARGIN - NOW - 1000);
    expect(prompts(machine)).toEqual(['Fix the total']);
    await main.elapse(1000);
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting' && s.waitingReason === 'finished' && s.continuesAt === undefined));
    expect(prompts(machine)).toEqual(['Fix the total', continueAfterErrorPrompt(LIMIT_ERROR)]);
  });

  it('no longer continues once the user sends a message', async () => {
    const { main, machine, id } = await refusedSession([refusedByLimit(['Looking at the total']), { chunks: ['Done.'] }]);
    await main.api.invoke('sessions.continueAtReset', { id, scheduled: true });

    await main.api.invoke('sessions.send', { id, prompt: 'Try the other file' });
    await waitFor(main.api, 'sessions', session(id, (s) => s.waitingReason === 'finished' && s.continuesAt === undefined));

    await main.elapse(RESET + MARGIN - NOW);
    expect(prompts(machine)).toEqual(['Fix the total', 'Try the other file']);
  });

  it('no longer continues once the user cancels it', async () => {
    const { main, machine, id } = await refusedSession([refusedByLimit(['Looking at the total'])]);
    await main.api.invoke('sessions.continueAtReset', { id, scheduled: true });

    await main.api.invoke('sessions.continueAtReset', { id, scheduled: false });
    await waitFor(main.api, 'sessions', session(id, (s) => s.continuesAt === undefined));

    await main.elapse(RESET + MARGIN - NOW);
    expect(prompts(machine)).toEqual(['Fix the total']);
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)).toMatchObject({ status: 'waiting', waitingReason: 'error' });
  });

  it('is refused for a run that failed for another reason', async () => {
    const { main, id } = await refusedSession([{ chunks: ['Looking at the total'], error: 'Credit balance is too low' }]);

    await expect(main.api.invoke('sessions.continueAtReset', { id, scheduled: true })).rejects.toThrow('This Session is not waiting for a Subscription limit to reset.');
  });

  it('stays scheduled across a restart, and continues at the next start if its time came while Loom was closed', async () => {
    const userDataDir = tempDir('loom-limit-continue-');
    const { main, machine, id } = await refusedSession([refusedByLimit(['Looking at the total'])], [{ chunks: ['Carrying on.'] }], userDataDir);
    await main.api.invoke('sessions.continueAtReset', { id, scheduled: true });
    await main.close();

    const again = await startMain({ machine, userDataDir, now: NOW + 60_000 });
    expect((await again.api.invoke('sessions.list')).find((s) => s.id === id)?.continuesAt).toBe(RESET + MARGIN);
    await again.close();

    const later = await startMain({ machine, userDataDir, now: RESET + MARGIN + 3_600_000 });
    await waitFor(later.api, 'sessions', session(id, (s) => s.waitingReason === 'finished' && s.continuesAt === undefined));
    expect(prompts(machine)).toEqual(['Fix the total', continueAfterErrorPrompt(LIMIT_ERROR)]);
  });

  it("continues once its Environment is running again when it wasn't at that time", async () => {
    const userDataDir = tempDir('loom-limit-continue-');
    const { main, machine, id } = await refusedSession([refusedByLimit(['Looking at the total'])], [{ chunks: ['Carrying on.'] }], userDataDir);
    await main.api.invoke('sessions.continueAtReset', { id, scheduled: true });
    await main.close();

    const later = await startMain({ machine, userDataDir, now: RESET + MARGIN + 3_600_000, bridgePath: '/nonexistent/loom-bridge' });
    await waitFor(later.api, 'environments', (envs) => envs.find((e) => e.id === 'native')?.state === 'failed');
    expect((await later.api.invoke('sessions.list')).find((s) => s.id === id)).toMatchObject({ waitingReason: 'error', continuesAt: RESET + MARGIN });

    later.setBridgePath(realBridgePath);
    await later.api.invoke('environments.start', { id: 'native' });
    await waitFor(later.api, 'sessions', session(id, (s) => s.waitingReason === 'finished' && s.continuesAt === undefined));
    expect(prompts(machine)).toEqual(['Fix the total', continueAfterErrorPrompt(LIMIT_ERROR)]);
  });
});
