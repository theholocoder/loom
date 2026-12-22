import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { processEnded, startMain, tempDir, tempMachine, until, waitFor, type AcpTurn, type MainHarness, type Machine } from './harness';
import type { EnvironmentStatus, Session, TranscriptItem, UserCommandItem } from '../../src/shared/api';

const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready') === true;
const signedIn = [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }];

function machineWith(turns: AcpTurn[] = []): { machine: Machine; checkout: string } {
  const machine = tempMachine();
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns } });
  return { machine, checkout: machine.gitRepo('billing-api') };
}

const session = (id: number, check: (s: Session) => boolean) => (sessions: Session[]) => {
  const found = sessions.find((s) => s.id === id);
  return !!found && check(found);
};
const isWaiting = (s: Session) => s.status === 'waiting';
const isWorking = (s: Session) => s.status === 'working';

async function start(turns: AcpTurn[] = [{ chunks: ['One.'] }], { settled = true, userDataDir }: { settled?: boolean; userDataDir?: string } = {}) {
  const { machine, checkout } = machineWith(turns);
  const main = await startMain({ machine, userDataDir });
  await waitFor(main.api, 'environments', ready);
  const project = await main.api.invoke('projects.link', { path: checkout });
  const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'First' });
  if (settled) await waitFor(main.api, 'sessions', session(id, isWaiting));
  return { machine, checkout, main, project, id };
}

const isCommand = (item: TranscriptItem): item is UserCommandItem => item.kind === 'user-command';

const commandsIn = (items: TranscriptItem[]) => items.filter(isCommand);

async function cards(main: MainHarness, id: number, check: (commands: UserCommandItem[]) => boolean): Promise<UserCommandItem[]> {
  return commandsIn(await waitFor(main.api, 'transcript', (items) => check(commandsIn(items)), { sessionId: id }));
}

const allEnded = (count: number) => (commands: UserCommandItem[]) => commands.length === count && commands.every((c) => c.ended);

async function runToEnd(main: MainHarness, id: number, command: string): Promise<UserCommandItem> {
  const before = commandsIn(await waitFor(main.api, 'transcript', () => true, { sessionId: id })).length;
  await main.api.invoke('sessions.runUserCommand', { id, command });
  return (await cards(main, id, allEnded(before + 1))).at(-1)!;
}

const prompts = (machine: Machine) =>
  machine
    .acpMessages()
    .filter((m) => m.message.method === 'session/prompt')
    .map((m) => (m.message.params?.prompt as Array<{ text: string }>)[0]!.text);

const statusOf = async (main: MainHarness, id: number) => (await main.api.invoke('sessions.list')).find((s) => s.id === id)!;

const blockedUntil = (file: string) => `while [ ! -f "${file}" ]; do :; done`;

describe.skipIf(process.platform === 'win32')('a User command', () => {
  it("runs in the Session's working copy, shows its output and exit code, and starts no turn", async () => {
    const { machine, checkout, main, id } = await start();

    const card = await runToEnd(main, id, 'pwd; echo oops >&2; exit 3');

    expect(card).toMatchObject({ command: 'pwd; echo oops >&2; exit 3', ended: { outcome: { kind: 'exited', exitCode: 3 }, delivery: 'held' } });
    expect(card.output).toContain(checkout);
    expect(card.output).toContain('oops');
    expect(prompts(machine)).toHaveLength(1);
  });

  it('runs several lines as one script, without input, and refuses an empty one', async () => {
    const { main, id } = await start();

    expect((await runToEnd(main, id, 'word=hi\necho "$word there"\nread -r typed || echo "no input"')).output).toBe('hi there\nno input\n');
    await expect(main.api.invoke('sessions.runUserCommand', { id, command: '  ' })).rejects.toThrow('Type a command to run.');
  });

  it('gives its result to the agent with the next message, once', async () => {
    const { machine, main, id } = await start([{ chunks: ['One.'] }, { chunks: ['Two.'] }, { chunks: ['Three.'] }]);
    const card = await runToEnd(main, id, 'echo 4 tests failed; exit 1');

    await main.api.invoke('sessions.send', { id, prompt: 'Fix them' });
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Two.'), { sessionId: id });
    await waitFor(main.api, 'sessions', session(id, isWaiting));
    await main.api.invoke('sessions.send', { id, prompt: 'And now?' });
    const items = await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'agent' && i.text === 'Three.'), { sessionId: id });

    const [, second, third] = prompts(machine);
    expect(second).toContain('$ echo 4 tests failed; exit 1');
    expect(second).toContain('4 tests failed\n');
    expect(second).toContain('exit code 1');
    expect(second!.endsWith('Fix them')).toBe(true);
    expect(third).toBe('And now?');
    expect(commandsIn(items)[0]!.ended!.delivery).toBe('sent');
    expect(items.find((i) => i.kind === 'user' && i.text === 'Fix them')).toMatchObject({ userCommands: [card.id] });
  });

  it('never gives the agent an excluded result, unless it is included again', async () => {
    const { machine, main, id } = await start([{ chunks: ['One.'] }, { chunks: ['Two.'] }, { chunks: ['Three.'] }]);
    const card = await runToEnd(main, id, 'echo token-123');

    await main.api.invoke('sessions.holdUserCommand', { id, itemId: card.id, held: false });
    await main.api.invoke('sessions.send', { id, prompt: 'Go' });
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Two.'), { sessionId: id });
    expect(prompts(machine)[1]).toBe('Go');

    await main.api.invoke('sessions.holdUserCommand', { id, itemId: card.id, held: true });
    await main.api.invoke('sessions.send', { id, prompt: 'With it' });
    await until(() => prompts(machine).length === 3);
    expect(prompts(machine)[2]).toContain('token-123');
    await expect(main.api.invoke('sessions.holdUserCommand', { id, itemId: card.id, held: false })).rejects.toThrow('The agent already has this result.');
  });

  it('sends the held results alone when asked to', async () => {
    const { machine, main, id } = await start([{ chunks: ['One.'] }, { chunks: ['Two.'] }]);
    await expect(main.api.invoke('sessions.sendUserCommands', { id })).rejects.toThrow('There is no result to send.');
    await runToEnd(main, id, 'echo first');
    await runToEnd(main, id, 'echo second');

    await main.api.invoke('sessions.sendUserCommands', { id });

    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Two.'), { sessionId: id });
    expect(prompts(machine)[1]).toMatch(/\$ echo first[\s\S]*\$ echo second/);
  });

  it('sends held results only once when asked twice at the same time', async () => {
    const { machine, main, id } = await start([{ chunks: ['One.'] }, { chunks: ['Two.'] }]);
    await runToEnd(main, id, 'echo hi');

    const asked = await Promise.allSettled([main.api.invoke('sessions.sendUserCommands', { id }), main.api.invoke('sessions.sendUserCommands', { id })]);

    expect(asked.map(({ status }) => status)).toEqual(['fulfilled', 'rejected']);
    await waitFor(main.api, 'sessions', session(id, isWaiting));
    expect(prompts(machine)).toHaveLength(2);
  });

  it('leaves a slash command as typed, and stays held', async () => {
    const { machine, main, id } = await start([{ chunks: ['One.'] }, { chunks: ['Two.'] }]);
    await runToEnd(main, id, 'echo hi');

    await main.api.invoke('sessions.send', { id, prompt: '/compact' });

    await until(() => prompts(machine).length === 2);
    expect(prompts(machine)[1]).toBe('/compact');
    expect((await cards(main, id, () => true))[0]!.ended!.delivery).toBe('held');
  });

  it('goes with a queued message, across a restart, and is held again when that message is removed', async () => {
    const userDataDir = tempDir('loom-user-commands-');
    const { machine, main, id } = await start([{ chunks: ['One.'], hold: 'first' }, { chunks: ['Two.'] }], { settled: false, userDataDir });
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent'), { sessionId: id });
    await main.api.invoke('sessions.send', { id, prompt: 'Queued before' });
    const card = await runToEnd(main, id, 'echo hi');

    await main.api.invoke('sessions.send', { id, prompt: 'Queued after' });

    const [before, after] = (await statusOf(main, id)).queue!;
    expect(before).not.toHaveProperty('userCommands');
    expect(after).toMatchObject({ text: 'Queued after', userCommands: [card.id] });
    await main.close();
    const again = await startMain({ machine, userDataDir });
    expect((await statusOf(again, id)).queue![1]).toMatchObject({ userCommands: [card.id] });
    await again.api.invoke('sessions.removeQueued', { id, queuedId: after!.id });
    expect((await cards(again, id, () => true))[0]!.ended!.delivery).toBe('held');
  });

  it('is held again when its queued message becomes a slash command', async () => {
    const { main, id } = await start([{ chunks: ['One.'], hold: 'first' }], { settled: false });
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent'), { sessionId: id });
    await runToEnd(main, id, 'echo hi');
    await main.api.invoke('sessions.send', { id, prompt: 'Later' });
    const [message] = (await statusOf(main, id)).queue!;

    await main.api.invoke('sessions.editQueued', { id, queuedId: message!.id, text: '/compact' });

    expect((await statusOf(main, id)).queue![0]).not.toHaveProperty('userCommands');
    expect((await cards(main, id, () => true))[0]!.ended!.delivery).toBe('held');
  });

  it('keeps the start and the end of a long output', async () => {
    const { main, id } = await start();

    const { output } = await runToEnd(main, id, 'echo START; i=0; while [ $i -lt 5000 ]; do echo "line number $i"; i=$((i+1)); done; echo END');

    expect(output.startsWith('START\nline number 0\n')).toBe(true);
    expect(output.endsWith('line number 4999\nEND\n')).toBe(true);
    expect(output).toMatch(/\n… [\d,]+ characters cut …\n/);
    expect(output.length).toBeLessThan(30_100);
  });

  it('shows its output while it runs, and makes a finished Session Working until it ends', async () => {
    const { main, id } = await start();
    await main.api.invoke('sessions.runUserCommand', { id, command: `echo building; ${blockedUntil('done.txt')}` });

    await cards(main, id, ([card]) => card?.output === 'building\n' && !card.ended);
    expect(await statusOf(main, id)).toMatchObject({ status: 'working', backgroundOnly: true, runningUserCommands: 1 });
    expect(await statusOf(main, id)).not.toHaveProperty('waitingReason');

    await main.api.invoke('sessions.runUserCommand', { id, command: ': > done.txt' });
    await cards(main, id, allEnded(2));
    const [after] = await waitFor(main.api, 'sessions', session(id, isWaiting));
    expect(after).toMatchObject({ waitingReason: 'finished', unread: true });
    expect(after).not.toHaveProperty('runningUserCommands');
  });

  it("doesn't hold back a message, whose agent gets the running command's result with a later one", async () => {
    const { machine, main, id } = await start([{ chunks: ['One.'] }, { chunks: ['Two.'] }, { chunks: ['Three.'] }]);
    await main.api.invoke('sessions.runUserCommand', { id, command: `${blockedUntil('done.txt')}; echo built` });

    await main.api.invoke('sessions.send', { id, prompt: 'Meanwhile' });
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Two.'), { sessionId: id });
    expect(prompts(machine)[1]).toBe('Meanwhile');

    await runCommandToRelease(main, id);
    await main.api.invoke('sessions.send', { id, prompt: 'Now' });
    await until(() => prompts(machine).length === 3);
    expect(prompts(machine)[2]).toContain('built');
  });

  it('runs beside a working agent, without cutting its message, and its Stop leaves the agent running', async () => {
    const { machine, main, id } = await start([{ chunks: ['Hel', { hold: 'first' }, 'lo.'] }], { settled: false });
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent'), { sessionId: id });
    await main.api.invoke('sessions.runUserCommand', { id, command: blockedUntil('never') });
    const [card] = await cards(main, id, (all) => all.length === 1);

    await main.api.invoke('sessions.stopUserCommand', { id, itemId: card!.id });

    expect((await cards(main, id, allEnded(1)))[0]!.ended!.outcome).toEqual({ kind: 'stopped' });
    expect(await statusOf(main, id)).toMatchObject({ status: 'working' });
    expect(await statusOf(main, id)).not.toHaveProperty('backgroundOnly');
    machine.release('first');
    await waitFor(main.api, 'sessions', session(id, isWaiting));
    const items = await waitFor(main.api, 'transcript', () => true, { sessionId: id });
    expect(items.map((i) => (i.kind === 'agent' ? i.text : i.kind))).toEqual(['user', 'Hello.', 'user-command']);
    expect(items[1]).toMatchObject({ streaming: false });
  });

  it("is ended by the Session's Stop only when the agent isn't running", async () => {
    const { machine, main, id } = await start([{ chunks: ['One.'], hold: 'first' }], { settled: false });
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent'), { sessionId: id });
    await main.api.invoke('sessions.runUserCommand', { id, command: blockedUntil('never') });

    await main.api.invoke('sessions.stop', { id });
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'interruption'), { sessionId: id });
    expect(await statusOf(main, id)).toMatchObject({ status: 'working', backgroundOnly: true });
    expect((await cards(main, id, () => true))[0]!.ended).toBeUndefined();

    await main.api.invoke('sessions.stop', { id });
    expect((await cards(main, id, allEnded(1)))[0]!.ended!.outcome).toEqual({ kind: 'stopped' });
    expect(await statusOf(main, id)).toMatchObject({ status: 'waiting', waitingReason: 'stopped' });
    machine.release('first');
  });

  it('is ended after 10 minutes, with all it started', async () => {
    const { checkout, main, id } = await start();
    await main.api.invoke('sessions.runUserCommand', { id, command: `/bin/sh -c 'echo $$ > child.txt; ${blockedUntil('never')}' &\nwait` });
    const child = join(checkout, 'child.txt');
    await until(() => existsSync(child) && readFileSync(child, 'utf8').endsWith('\n'));

    await main.elapse(10 * 60_000);

    expect((await cards(main, id, allEnded(1)))[0]!.ended).toEqual({ outcome: { kind: 'timed-out' }, delivery: 'held' });
    await processEnded(Number(readFileSync(child, 'utf8')));
  });

  it('leaves a Session that failed Waiting on its error, which can still be retried', async () => {
    const { machine, main, id } = await start([{ chunks: ['One.'] }, { error: 'overloaded' }, { chunks: ['Three.'] }]);
    await runToEnd(main, id, 'echo kept');
    await main.api.invoke('sessions.send', { id, prompt: 'Fix it' });
    await waitFor(main.api, 'sessions', session(id, (s) => s.waitingReason === 'error'));

    await main.api.invoke('sessions.runUserCommand', { id, command: blockedUntil('go.txt') });
    expect(await statusOf(main, id)).toMatchObject({ status: 'waiting', waitingReason: 'error' });
    const running = (await cards(main, id, (all) => all.length === 2))[1]!;
    await main.api.invoke('sessions.stopUserCommand', { id, itemId: running.id });
    await main.api.invoke('sessions.retry', { id });

    await until(() => prompts(machine).length === 3);
    expect(prompts(machine)[2]).toBe(prompts(machine)[1]);
    expect(prompts(machine)[2]).toContain('kept');
  });

  it("notifies as a finished run does when it ends, and holds the run's own notification until then", async () => {
    const { machine, main, id } = await start([{ chunks: ['One.'], hold: 'first' }], { settled: false });
    await main.api.invoke('settings.set', { notifications: { finished: true } });
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent'), { sessionId: id });
    await main.api.invoke('sessions.runUserCommand', { id, command: blockedUntil('done.txt') });
    machine.release('first');
    await waitFor(main.api, 'sessions', session(id, (s) => s.backgroundOnly === true));
    expect(main.notifications).toEqual([]);

    await runCommandToRelease(main, id);

    await waitFor(main.api, 'sessions', session(id, isWaiting));
    expect(main.notifications.map(({ body }) => body)).toEqual(['billing-api: Finished']);
    await main.api.invoke('sessions.runUserCommand', { id, command: blockedUntil('never') });
    await main.api.invoke('sessions.stop', { id });
    await cards(main, id, allEnded(3));
    expect(main.notifications).toHaveLength(1);
  });

  it('is ended by archiving, and refused in an archived Session', async () => {
    const { main, id } = await start();
    await main.api.invoke('sessions.runUserCommand', { id, command: blockedUntil('never') });

    await main.api.invoke('sessions.archive', { id });

    expect((await cards(main, id, allEnded(1)))[0]!.ended!.outcome).toEqual({ kind: 'stopped' });
    expect((await statusOf(main, id)).status).toBe('archived');
    await expect(main.api.invoke('sessions.runUserCommand', { id, command: 'ls' })).rejects.toThrow('This Session is archived.');
  });

  it('keeps its result across a restart, and says when quitting cut it short', async () => {
    const userDataDir = tempDir('loom-user-commands-');
    const { machine, main, id } = await start([{ chunks: ['One.'] }, { chunks: ['Two.'] }], { userDataDir });
    await runToEnd(main, id, 'echo kept');
    await main.api.invoke('sessions.runUserCommand', { id, command: `echo partial; ${blockedUntil('never')}` });
    await cards(main, id, (all) => all[1]?.output === 'partial\n');

    await main.close();
    const again = await startMain({ machine, userDataDir });

    expect(await statusOf(again, id)).toMatchObject({ status: 'waiting', waitingReason: 'finished' });
    const [kept, cut] = await cards(again, id, allEnded(2));
    expect(kept!.ended!.delivery).toBe('held');
    expect(cut).toMatchObject({ output: 'partial\n', ended: { outcome: { kind: 'quit' }, delivery: 'held' } });
  });

  it('copies its card to a Fork, its held result staying behind', async () => {
    const { machine, main, project, id } = await start([{ chunks: ['One.'] }, { chunks: ['Two.'] }, { chunks: ['Three.'] }]);
    await runToEnd(main, id, 'echo sent-one');
    await main.api.invoke('sessions.send', { id, prompt: 'Second' });
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Two.'), { sessionId: id });
    await waitFor(main.api, 'sessions', session(id, isWaiting));
    const second = (await waitFor(main.api, 'transcript', () => true, { sessionId: id })).find((i) => i.kind === 'user' && i.text === 'Second')!;

    const fork = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Another way', fork: { sessionId: id, itemId: second.id } });

    expect((await cards(main, fork.id, (all) => all.length === 1))[0]!.ended!.delivery).toBe('excluded');
    await until(() => prompts(machine).length === 3);
    expect(prompts(machine)[2]).not.toContain('sent-one');
  });
});

async function runCommandToRelease(main: MainHarness, id: number) {
  await main.api.invoke('sessions.runUserCommand', { id, command: ': > done.txt' });
  await cards(main, id, allEnded(2));
}
