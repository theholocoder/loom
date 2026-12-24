import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { quitQuestion } from '../../src/main/quit';
import { loadIdentity } from '../../src/main/machines/identity';
import type { TranscriptItem } from '../../src/shared/api';
import { idOnMachine } from '../../src/shared/machine-ids';
import { now, ready, said, signedIn, waiting } from './looms-at-work';
import { startMain, tempDir, tempMachine, waitFor, type AcpTurn } from './harness';
import { cableTo, stranger } from './loopback-links';

const push = { permission: { toolCallId: 'call_sh', name: 'shell', title: 'git push --force', kind: 'execute', locations: [], rawInput: { command: 'git push --force' } } };

type RunningLoom = Awaited<ReturnType<typeof loom>>;

async function loom(name: string, turns: AcpTurn[] = []) {
  const machine = tempMachine();
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns } });
  const checkout = machine.gitRepo('billing-api');
  const main = await startMain({ machine, linking: { port: 0 } });
  await waitFor(main.ownApi, 'environments', ready);
  await main.api.invoke('machines.renameThis', { name });
  return { ...main, checkout, project: await main.ownApi.invoke('projects.link', { path: checkout }) };
}

async function link(from: RunningLoom, to: RunningLoom) {
  await to.api.invoke('machines.setAccess', { on: true });
  await to.api.invoke('machines.newCode');
  const { access } = await waitFor(to.api, 'machines', ({ access }) => access.code !== null);
  const cable = await cableTo(access.port);
  await from.api.invoke('machines.link', { address: cable.address, code: access.code!.code, reachesThis: false });
  const { linked } = await waitFor(from.api, 'machines', ({ linked }) => linked.at(-1)?.link?.state === 'connected');
  await waitFor(from.api, 'projects', (list) => list.length > 1);
  return { number: linked.at(-1)!.number, port: access.port, cable };
}

describe('two Looms linked over the network', () => {
  it('show a Session of the other machine, and prompt it, approve it and attach a file to it', async () => {
    const laptop = await loom('laptop');
    const workstation = await loom('workstation', [{ chunks: ['Ready'] }, { chunks: [push, 'Pushed.'] }, { chunks: ['Read'] }]);
    const own = await workstation.ownApi.invoke('sessions.create', { projectId: workstation.project.id, workingCopy: 'checkout', prompt: 'Fix it' });
    const { number } = await link(laptop, workstation);
    const { api } = laptop;
    const id = idOnMachine(number, own.id);
    await waitFor(api, 'sessions', waiting(id, 'finished'));
    expect(now(api, 'machinesInView')).toEqual([{ number, name: 'workstation', reconnecting: false }]);
    await waitFor(api, 'transcript', said('Ready'), { sessionId: id });

    await api.invoke('sessions.send', { id, prompt: 'Push it' });
    const asked = await waitFor(api, 'transcript', (list) => list.some((i) => i.kind === 'approval' && i.state === 'asked'), { sessionId: id });
    await api.invoke('sessions.approve', { id, itemId: asked.find((i) => i.kind === 'approval')!.id, decision: 'once' });
    await waitFor(api, 'transcript', said('Pushed.'), { sessionId: id });
    await waitFor(api, 'sessions', waiting(id, 'finished'));

    const path = join(tempDir('loom-attached-'), 'config.yaml');
    const long = 'timeout: 30s\n'.repeat(400_000);
    writeFileSync(path, long);
    await api.invoke('sessions.send', { id, prompt: 'Read this', attachments: [{ name: 'config.yaml', path }] });
    const read = await waitFor(api, 'transcript', said('Read'), { sessionId: id });
    const sent = read.filter((i) => i.kind === 'user').at(-1)!;
    expect(new TextDecoder().decode(await api.invoke('sessions.attachment', { id, ...sent.attachments![0]! })) === long).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('run a Terminal on the machine that owns the Session', async () => {
    const [laptop, workstation] = [await loom('laptop'), await loom('workstation', [{ chunks: ['Ready'] }])];
    const { number } = await link(laptop, workstation);
    const { api } = laptop;
    const session = await api.invoke('sessions.create', { projectId: idOnMachine(number, workstation.project.id), workingCopy: 'checkout', prompt: 'Fix it' });
    const terminal = await api.invoke('terminals.open', { sessionId: session.id, cols: 80, rows: 24 });
    await api.invoke('terminals.write', { id: terminal.id, data: 'echo "[$PWD]"\r' });
    let text = '';
    await waitFor(api, 'terminalOutput', ({ data }) => (text += new TextDecoder().decode(data)).includes(`[${workstation.checkout}]`), { id: terminal.id });
    await api.invoke('terminals.close', { id: terminal.id });
    await waitFor(api, 'terminals', (list) => list.length === 0, { sessionId: session.id });
  });

  it("count a Session started from the other machine in the owner's question before quitting, and nowhere else", async () => {
    const [laptop, workstation] = [await loom('laptop'), await loom('workstation', [{ chunks: ['Working on it'], hold: 'work' }])];
    const { number } = await link(laptop, workstation);
    const { id } = await laptop.api.invoke('sessions.start', { projectId: idOnMachine(number, workstation.project.id), workingCopy: 'checkout', prompt: 'Fix it' });
    await waitFor(laptop.api, 'transcript', said('Working on it'), { sessionId: id });
    expect(quitQuestion(now(workstation.ownApi, 'sessions'))).toBe('1 Session is working: quit and stop it?');
    expect(quitQuestion(now(laptop.ownApi, 'sessions'))).toBeNull();
    workstation.machine.release('work');
    await waitFor(laptop.api, 'sessions', waiting(id, 'finished'));
    expect(quitQuestion(now(workstation.ownApi, 'sessions'))).toBeNull();
  });

  it('catch up once the connection is back', async () => {
    const [laptop, workstation] = [await loom('laptop'), await loom('workstation', [{ chunks: ['Ready'] }, { chunks: ['Done meanwhile'] }])];
    const { number, cable, port } = await link(laptop, workstation);
    const { api } = laptop;
    const session = await api.invoke('sessions.create', { projectId: idOnMachine(number, workstation.project.id), workingCopy: 'checkout', prompt: 'Fix it' });
    let conversation: TranscriptItem[] = [];
    api.subscribe('transcript', (list) => (conversation = list), { sessionId: session.id });
    await waitFor(api, 'sessions', waiting(session.id, 'finished'));

    cable.leadTo(1);
    cable.cut();
    await waitFor(api, 'machinesInView', ([seen]) => seen?.reconnecting === true);
    await expect(api.invoke('sessions.send', { id: session.id, prompt: 'Lost' })).rejects.toThrow("workstation isn't connected");
    const [own] = await workstation.ownApi.invoke('sessions.list');
    await workstation.ownApi.invoke('sessions.send', { id: own!.id, prompt: 'Go on' });
    await waitFor(workstation.ownApi, 'transcript', said('Done meanwhile'), { sessionId: own!.id });
    expect(said('Done meanwhile')(conversation)).toBe(false);

    cable.leadTo(port);
    laptop.clock.advance(30_000);
    await waitFor(api, 'machinesInView', ([seen]) => seen?.reconnecting === false);
    await waitFor(api, 'transcript', said('Done meanwhile'), { sessionId: session.id });
    expect(said('Done meanwhile')(conversation)).toBe(true);
  });

  it("never reach the machines the other one is linked to", async () => {
    const [laptop, workstation, tablet] = [await loom('laptop'), await loom('workstation'), await loom('tablet', [{ chunks: ['Ready'] }])];
    const beyond = await link(workstation, tablet);
    const farther = await workstation.api.invoke('sessions.create', { projectId: idOnMachine(beyond.number, tablet.project.id), workingCopy: 'checkout', prompt: 'On the tablet' });
    await waitFor(workstation.api, 'sessions', waiting(farther.id, 'finished'));

    const { number, port } = await link(laptop, workstation);
    expect(await laptop.api.invoke('sessions.list')).toEqual([]);
    expect((await laptop.api.invoke('projects.list')).map(({ id }) => id)).toEqual([laptop.project.id, idOnMachine(number, workstation.project.id)]);

    const identity = await loadIdentity(laptop.userDataDir);
    const caller = await stranger({ access: () => ({ port }) }, laptop.clock, identity);
    caller.send({ type: 'hello', hello: { protocol: { version: 1, oldest: 1 }, app: '1.0.0', name: 'laptop', features: [], run: randomUUID() } });
    expect(await caller.next()).toMatchObject({ type: 'hello' });
    caller.send({ type: 'command', id: randomUUID(), command: 'sessions.send', params: { id: farther.id, prompt: 'Through' } });
    expect(await caller.next()).toMatchObject({ type: 'answer', answer: { error: expect.any(String) } });
    caller.send({ type: 'subscribe', id: 1, topic: 'machinesInView' });
    expect(await caller.next()).toEqual({ type: 'ended', id: 1 });
    expect(now(tablet.ownApi, 'transcript', { sessionId: (await tablet.ownApi.invoke('sessions.list'))[0]!.id }).filter((i) => i.kind === 'user')).toHaveLength(1);
  });
});
