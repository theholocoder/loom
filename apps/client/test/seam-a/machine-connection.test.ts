import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { createServer } from 'node:tls';
import { describe, expect, it, vi } from 'vitest';
import type { LoomApi, Session, TerminalOutput, TranscriptItem } from '../../src/shared/api';
import { UserError } from '../../src/shared/errors';
import * as linkAccess from '../../src/shared/link-access';
import { tlsOptions } from '../../src/main/machines/dial';
import { loadIdentity } from '../../src/main/machines/identity';
import { encodeLinkFrame } from '../../src/main/machines/link-frames';
import type { LinkedLoom } from '../../src/main/machines/linked-looms';
import { ManualClock } from './harness';
import { cableTo, linkIs, linkTwo, reachedBack, reachedLoom, showCode, startMachine, stranger, type TestMachine, type TestMachineOptions } from './loopback-links';

async function linked(options: { laptop?: TestMachineOptions; workstation?: TestMachineOptions } = {}) {
  const clock = new ManualClock();
  const laptop = await startMachine(clock, { name: 'laptop', ...options.laptop });
  const workstation = await startMachine(clock, options.workstation);
  await showCode(workstation);
  const cable = await cableTo(workstation.access().port);
  const api = await linkTwo(laptop, workstation, { address: cable.address });
  return { clock, laptop, workstation, cable, api };
}

function heard<T>(subscribe: (listener: (value: T) => void) => unknown) {
  const values: T[] = [];
  const waiting = new Set<() => void>();
  subscribe((value) => {
    values.push(value);
    for (const check of [...waiting]) check();
  });
  const until = (predicate: (value: T) => boolean) =>
    new Promise<T>((resolve) => {
      const check = () => {
        const found = values.find(predicate);
        if (found === undefined) return;
        waiting.delete(check);
        resolve(found);
      };
      waiting.add(check);
      check();
    });
  return { values, until };
}

function held<T>() {
  let release!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (release = resolve));
  return { promise, release };
}

async function reconnected(clock: ManualClock, laptop: TestMachine) {
  await laptop.until(linkIs('connecting'));
  const back = laptop.until(linkIs('connected'));
  clock.advance(1_000);
  await back;
}

const session = (id: number, title: string) => ({ id, title }) as Session;

describe('what a linked machine may use', () => {
  it('runs a command on the owning Loom and gives its answer, bytes included', async () => {
    const { workstation, api } = await linked();
    workstation.loom.commands['sessions.attachment'] = () => new Uint8Array([0, 200, 255]);
    workstation.loom.commands['sessions.pin'] = () => undefined;
    expect(await api.invoke('sessions.attachment', { id: 4, name: 'a.png', hash: 'b' })).toEqual(new Uint8Array([0, 200, 255]));
    expect(await api.invoke('sessions.pin', { id: 4, pinned: true })).toBeUndefined();
    expect(workstation.loom.invoked[0]).toEqual({ command: 'sessions.attachment', params: { id: 4, name: 'a.png', hash: 'b' } });
  });

  it('keeps an error the user can act on, with its message, apart from the others', async () => {
    const { workstation, api } = await linked();
    workstation.loom.commands['sessions.approve'] = () => {
      throw new UserError('That request is already answered.');
    };
    const refused = await api.invoke('sessions.approve', { id: 1, itemId: 2, decision: 'once' as never }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(UserError);
    expect((refused as Error).message).toBe('That request is already answered.');
  });

  it("refuses on the owning Loom what isn't open to links, whatever the other side asks", async () => {
    const { clock, laptop, workstation } = await linked();
    await laptop.stop();
    const caller = await stranger(workstation, clock, await loadIdentity(laptop.userDataDir));
    const run = '123e4567-e89b-42d3-a456-426614174000';
    caller.send({ type: 'hello', hello: { protocol: { version: 1, oldest: 1 }, app: '1.0.0', name: 'laptop', features: [], run } });
    expect(await caller.next()).toMatchObject({ type: 'hello' });
    expect(await caller.next()).toMatchObject({ type: 'update' });
    for (const command of ['dialogs.chooseFolder', 'settings.set', 'sessions.openInTerminal', 'machines.newCode', 'database.restoreLatestSnapshot']) {
      caller.send({ type: 'command', id: crypto.randomUUID(), command, params: {} });
      expect(await caller.next()).toMatchObject({ type: 'answer', answer: { error: "This isn't available from another machine.", expected: true } });
    }
    caller.send({ type: 'command', id: crypto.randomUUID(), command: 'toString', params: {} });
    expect(await caller.next()).toMatchObject({ type: 'answer', answer: { expected: true, unknown: true } });
    caller.send({ type: 'subscribe', id: 9, topic: 'constructor' });
    expect(await caller.next()).toEqual({ type: 'ended', id: 9, unknown: true });
    for (const [id, topic] of ['settings', 'machines', 'usage'].entries()) {
      caller.send({ type: 'subscribe', id, topic });
      expect(await caller.next()).toEqual({ type: 'ended', id });
    }
    caller.send({ type: 'command', id: crypto.randomUUID(), command: 'sessions.send', params: { id: 1, prompt: 'x', attachments: [{ name: 'passwd', path: '/etc/passwd' }] } });
    expect(await caller.next()).toMatchObject({ type: 'answer', answer: { expected: true } });
    expect(workstation.loom.invoked).toEqual([]);
    expect(workstation.loom.subscribed).toEqual([]);
  });

  it('refuses the same on the linked Loom, without asking', async () => {
    const { api } = await linked();
    await expect(api.invoke('settings.systemLocale')).rejects.toThrow("isn't available on another machine");
    expect(() => api.subscribe('machines', () => {})).toThrow("isn't available on another machine");
  });
});

describe('topics of a linked machine', () => {
  it('push each value, and stop once left', async () => {
    const { workstation, api } = await linked();
    const topic = workstation.loom.topic('sessions');
    topic.set([session(1, 'Fix login')]);
    let leave = () => {};
    const sessions = heard<Session[]>((listener) => (leave = api.subscribe('sessions', listener)));
    await sessions.until((list) => list[0]?.title === 'Fix login');
    topic.set([session(1, 'Fix the login')]);
    await sessions.until((list) => list[0]?.title === 'Fix the login');
    leave();
    workstation.loom.commands['sessions.list'] = () => [];
    await api.invoke('sessions.list');
    topic.set([session(1, 'Gone')]);
    await api.invoke('sessions.list');
    expect(sessions.values.at(-1)![0]!.title).toBe('Fix the login');
  });

  it('send a conversation as changes, and give the whole list', async () => {
    const { workstation, api } = await linked();
    const topic = workstation.loom.topic('transcript', { sessionId: 3 });
    const item = (id: number, text: string) => ({ kind: 'user', id, text }) as TranscriptItem;
    const [first, second] = [item(1, 'Fix it'), item(2, 'And test it')];
    topic.set([first]);
    const transcript = heard<TranscriptItem[]>((listener) => api.subscribe('transcript', listener, { sessionId: 3 }));
    await transcript.until((list) => list.length === 1);
    topic.set([first, second]);
    expect(await transcript.until((list) => list.length === 2)).toEqual([first, second]);
    topic.set([second]);
    expect(await transcript.until((list) => list.length === 1 && list[0]!.id === 2)).toEqual([second]);
  });

  it('carry terminal output byte for byte', async () => {
    const { workstation, api } = await linked();
    workstation.loom.topic('terminalOutput', { id: 1 }).set({ data: Buffer.from([27, 91, 200]), replay: true });
    const output = heard<TerminalOutput>((listener) => api.subscribe('terminalOutput', listener, { id: 1 }));
    expect(await output.until(() => true)).toEqual({ data: new Uint8Array([27, 91, 200]), replay: true });
  });
});

describe('a connection that drops', () => {
  it('comes back, and gives every topic its current value', async () => {
    const { clock, laptop, workstation, cable, api } = await linked();
    const topic = workstation.loom.topic('transcript', { sessionId: 3 });
    const items = [1, 2, 3].map((id) => ({ kind: 'user', id, text: `${id}` }) as TranscriptItem);
    topic.set(items.slice(0, 2));
    const transcript = heard<TranscriptItem[]>((listener) => api.subscribe('transcript', listener, { sessionId: 3 }));
    await transcript.until((list) => list.length === 2);

    const lost = laptop.until(linkIs('connecting'));
    cable.cut();
    await lost;
    topic.set(items);
    await reconnected(clock, laptop);
    expect(await transcript.until((list) => list.length === 3)).toEqual(items);
  });

  it('runs a command once, and gives the answer it missed', async () => {
    const { clock, laptop, workstation, cable, api } = await linked();
    const answer = held<string>();
    const started = held<void>();
    workstation.loom.commands['sessions.page'] = () => {
      started.release();
      return answer.promise;
    };
    const asked = api.invoke('sessions.page', { id: 1, itemId: 2, key: 'k' } as never);
    await started.promise;
    const lost = laptop.until(linkIs('connecting'));
    cable.cut();
    await lost;
    answer.release('the page');
    await reconnected(clock, laptop);
    expect(await asked).toBe('the page');
    expect(workstation.loom.invoked).toHaveLength(1);
  });

  it('sends what was asked meanwhile once it is back', async () => {
    const { clock, laptop, workstation, cable, api } = await linked();
    workstation.loom.commands['sessions.rename'] = () => undefined;
    const lost = laptop.until(linkIs('connecting'));
    cable.cut();
    await lost;
    const renamed = api.invoke('sessions.rename', { id: 1, title: 'New' });
    await reconnected(clock, laptop);
    await renamed;
    expect(workstation.loom.invoked).toEqual([{ command: 'sessions.rename', params: { id: 1, title: 'New' } }]);
  });

  it("doesn't send a command again to a Loom that restarted, since it may have run", async () => {
    const { clock, laptop, workstation, cable, api } = await linked();
    const started = held<void>();
    workstation.loom.commands['sessions.send'] = () => {
      started.release();
      return new Promise(() => {});
    };
    const asked = api.invoke('sessions.send', { id: 1, prompt: 'Go' }).catch((error: unknown) => error);
    await started.promise;
    const lost = laptop.until(linkIs('connecting'));
    await workstation.stop();
    await lost;
    const again = await startMachine(clock, { userDataDir: workstation.userDataDir });
    cable.leadTo(again.access().port);
    await reconnected(clock, laptop);
    expect(((await asked) as Error).message).toContain('restarted before it answered');
    expect(again.loom.invoked).toEqual([]);
  });

  it('is noticed when the cable is pulled, and shows the machine offline after a minute', async () => {
    const { clock, laptop, workstation, cable, api } = await linked();
    workstation.loom.commands['sessions.send'] = () => new Promise(() => {});
    const sent = api.invoke('sessions.send', { id: 1, prompt: 'Go' }).catch((error: unknown) => error);
    const since = clock.now();
    cable.pull();
    const lost = laptop.until(linkIs('connecting'));
    clock.advance(40_000);
    await lost;
    const waiting = api.invoke('sessions.pin', { id: 1, pinned: true }).catch((error: unknown) => error);
    clock.advance(60_000);
    expect(laptop.linked()[0]!.link).toEqual({ state: 'offline', since });
    expect(((await sent) as Error).message).toContain('Check whether it was done');
    expect(((await waiting) as Error).message).toContain('Nothing was sent');
    await expect(api.invoke('sessions.list')).rejects.toThrow('workstation is offline');

    cable.plugIn();
    const back = laptop.until(linkIs('connected'));
    await laptop.machines.commands['machines.setAddress']({ number: 1, address: cable.address });
    await back;
  });

  it("doesn't resend a command after the laptop slept through the drop", async () => {
    const { clock, laptop, workstation, cable, api } = await linked();
    const started = held<void>();
    workstation.loom.commands['sessions.send'] = () => {
      started.release();
      return new Promise(() => {});
    };
    const sent = api.invoke('sessions.send', { id: 1, prompt: 'Go' }).catch((error: unknown) => error);
    await started.promise;
    clock.jumpTo(clock.now() + 60 * 60_000);
    const lost = laptop.until(linkIs('connecting'));
    cable.cut();
    await lost;
    expect(((await sent) as Error).message).toContain('Check whether it was done');
    await reconnected(clock, laptop);
    expect(workstation.loom.invoked).toHaveLength(1);
  });

  it("doesn't resend a command when the laptop slept after the drop", async () => {
    const { clock, laptop, workstation, cable, api } = await linked();
    const started = held<void>();
    workstation.loom.commands['sessions.send'] = () => {
      started.release();
      return Promise.resolve();
    };
    cable.pullBack();
    const sent = api.invoke('sessions.send', { id: 1, prompt: 'Go' }).catch((error: unknown) => error);
    await started.promise;
    const lost = laptop.until(linkIs('connecting'));
    cable.cut();
    await lost;
    cable.plugIn();
    clock.jumpTo(clock.now() + 60 * 60_000);
    await reconnected(clock, laptop);
    expect(((await sent) as Error).message).toContain('Check whether it was done');
    expect(workstation.loom.invoked).toHaveLength(1);
  });
});

describe('a machine not reached since Loom started', () => {
  it("is offline, with no date Loom can't know", async () => {
    const { clock, laptop, workstation } = await linked();
    await workstation.stop();
    await laptop.stop();
    const again = await startMachine(clock, { userDataDir: laptop.userDataDir });
    clock.advance(60_000);
    expect(again.linked()[0]!.link).toEqual({ state: 'offline' });
  });
});

describe('removing a link', () => {
  it('cuts the other machine off at once', async () => {
    const { clock, laptop, workstation, api } = await linked();
    const topic = workstation.loom.topic('sessions');
    const sessions = heard<Session[]>((listener) => api.subscribe('sessions', listener));
    await sessions.until(() => true);
    const lost = laptop.until(linkIs('connecting'));
    await workstation.machines.commands['machines.remove']({ number: 1 });
    expect(workstation.linked()).toEqual([]);
    topic.set([session(1, 'Secret')]);
    await lost;
    const refused = laptop.until(({ linked: [link] }) => link?.link?.state === 'offline' && link.link.reason === 'refused');
    clock.advance(1_000);
    await refused;
    expect(JSON.stringify(sessions.values)).not.toContain('Secret');
  });

  it('is kept across a restart, and ends what waited for the machine', async () => {
    const { clock, laptop, workstation, api } = await linked();
    workstation.loom.commands['sessions.send'] = () => new Promise(() => {});
    const sent = api.invoke('sessions.send', { id: 1, prompt: 'Go' }).catch((error: unknown) => error);
    await laptop.machines.commands['machines.remove']({ number: 1 });
    expect(((await sent) as Error).message).toContain('no longer linked');
    await expect(api.invoke('sessions.list')).rejects.toThrow('no longer linked');
    await laptop.stop();
    expect((await startMachine(clock, { userDataDir: laptop.userDataDir })).linked()).toEqual([]);
  });

  it('cuts both directions this machine controls', async () => {
    const clock = new ManualClock();
    const [laptop, workstation] = [await startMachine(clock, { name: 'laptop' }), await startMachine(clock)];
    await linkTwo(laptop, workstation, { reachesThis: true });
    await reachedBack(clock, workstation);
    const lost = workstation.until(linkIs('connecting'));
    await laptop.machines.commands['machines.remove']({ number: 1 });
    await lost;
    const refused = workstation.until(linkIs('offline'));
    clock.advance(2_000);
    await refused;
    expect(reachedLoom(laptop, 1)).toBeUndefined();
  });

  it('is not needed to close access: turning it off cuts every machine off', async () => {
    const { laptop, workstation } = await linked();
    const lost = laptop.until(linkIs('connecting'));
    await workstation.machines.commands['machines.setAccess']({ on: false });
    await lost;
    expect(workstation.linked()).toHaveLength(1);
  });
});

describe('a machine with another key at the same address', () => {
  it('is not used, and Settings can say so', async () => {
    const { clock, laptop, workstation, api } = await linked();
    const impostor = await startMachine(clock, { name: 'impostor' });
    await showCode(impostor);
    const other = laptop.until(({ linked: [link] }) => link?.link?.state === 'offline' && link.link.reason === 'other-machine');
    await laptop.machines.commands['machines.setAddress']({ number: 1, address: impostor.address() });
    await other;
    await expect(api.invoke('sessions.list')).rejects.toThrow('offline');
    expect(impostor.linked()).toEqual([]);

    const back = laptop.until(linkIs('connected'));
    await laptop.machines.commands['machines.setAddress']({ number: 1, address: workstation.address() });
    await back;
  });
});

describe('a linked machine that misbehaves', () => {
  it('is left at once when it sends nonsense with its first words', async () => {
    const { clock, laptop, workstation, cable, api } = await linked();
    api.subscribe('transcript', () => {}, { sessionId: 1 });
    const identity = await loadIdentity(workstation.userDataDir);
    await workstation.stop();
    await laptop.until(linkIs('connecting'));

    const closed = held<void>();
    const hello = { protocol: { version: 1, oldest: 1 }, app: '1.0.0', name: 'workstation', features: [], run: crypto.randomUUID() };
    const impostor = createServer({ ...tlsOptions(identity), requestCert: true }, (socket) => {
      socket.on('error', () => {});
      socket.on('close', () => closed.release());
      socket.once('data', () => socket.write(Buffer.concat([{ type: 'hello', hello }, { type: 'value', id: 1, value: 'nonsense' }].map((message) => encodeLinkFrame(message, 4096)))));
    });
    await new Promise<void>((resolve) => impostor.listen(0, resolve));
    cable.leadTo((impostor.address() as AddressInfo).port);
    clock.advance(1_000);
    await closed.promise;
    await laptop.machines.commands['machines.remove']({ number: 1 });
    expect(await new Promise((resolve) => impostor.getConnections((_error, count) => resolve(count)))).toBe(0);
    await new Promise((resolve) => impostor.close(resolve));
  });
});

describe('two versions of Loom', () => {
  const linkedAs = async (laptop: TestMachineOptions, workstation: TestMachineOptions) => {
    const clock = new ManualClock();
    const machines = [await startMachine(clock, { name: 'laptop', ...laptop }), await startMachine(clock, workstation)] as const;
    const code = await showCode(machines[1]);
    await machines[0].machines.commands['machines.link']({ address: machines[1].address(), code, reachesThis: false });
    return machines;
  };

  it('work together when close enough, each saying what it has', async () => {
    const [laptop] = await linkedAs({ protocol: { version: 3, oldest: 2 }, features: ['clone', 'update'] }, { protocol: { version: 2, oldest: 1 }, features: ['clone'] });
    await laptop.until(linkIs('connected'));
    expect([...reachedLoom(laptop, 1)!.features]).toEqual(['clone']);
    expect(laptop.linked()[0]!.features).toEqual(['clone']);
  });

  it.each([
    ['this', { version: 1, oldest: 1 }, { version: 3, oldest: 2 }, 'Update Loom on this machine to use workstation.'],
    ['other', { version: 3, oldest: 3 }, { version: 2, oldest: 1 }, 'Update Loom on workstation to use it from here.'],
  ] as const)('say to update %s one when too far apart', async (update, own, other, message) => {
    const [laptop, workstation] = await linkedAs({ protocol: own }, { protocol: other, appVersion: '9.0.0' });
    await laptop.until(linkIs('incompatible'));
    expect(laptop.linked()[0]).toMatchObject({ link: { state: 'incompatible', update }, version: '9.0.0' });
    await expect(reachedLoom(laptop, 1)!.api.invoke('sessions.list')).rejects.toThrow(message);
    expect(workstation.loom.invoked).toEqual([]);
  });
});

describe('what an older Loom does not know', () => {
  const askWhatIsNew = async () => {
    const caller = await linked();
    const { laptop, workstation, clock } = caller;
    const old = await stranger(workstation, clock, await loadIdentity(laptop.userDataDir));
    old.send({ type: 'hello', hello: { protocol: { version: 1, oldest: 1 }, app: '9.0.0', name: 'laptop', features: [], run: randomUUID() } });
    expect(await old.next()).toMatchObject({ type: 'hello' });
    expect(await old.next()).toMatchObject({ type: 'update' });
    return old;
  };

  it('is told apart from what it refuses, for a command and for a topic', async () => {
    const newer = await askWhatIsNew();
    newer.send({ type: 'command', id: randomUUID(), command: 'sessions.teleport' });
    expect(await newer.next()).toMatchObject({ type: 'answer', answer: { expected: true, unknown: true } });
    newer.send({ type: 'command', id: randomUUID(), command: 'settings.set' });
    expect((await newer.next()) as object).not.toHaveProperty('answer.unknown');
    newer.send({ type: 'subscribe', id: 1, topic: 'teleports' });
    expect(await newer.next()).toEqual({ type: 'ended', id: 1, unknown: true });
    newer.send({ type: 'subscribe', id: 2, topic: 'settings' });
    expect(await newer.next()).toEqual({ type: 'ended', id: 2 });
  });

  it.each(['command', 'topic'] as const)('is said in plain words, and shown in Settings, for a %s', async (kind) => {
    const { laptop, api } = await linked();
    expect(laptop.linked()[0]).not.toHaveProperty('lacksSome');
    const known = vi.spyOn(linkAccess, kind === 'command' ? 'knowsCommand' : 'knowsTopic').mockReturnValue(false);
    const told = laptop.until(({ linked }) => linked[0]?.lacksSome === true);
    const values: unknown[] = [];
    if (kind === 'command') await expect(api.invoke('sessions.list')).rejects.toMatchObject({ message: 'Loom on workstation is too old for this. Update it there.', expected: true });
    else api.subscribe('sessions', (list) => values.push(list));
    await told;
    known.mockRestore();
    expect(values).toEqual([]);
    expect(laptop.linked()[0]!.link).toEqual({ state: 'connected' });
  });
});

describe('attachments named by their path', () => {
  const attach = (api: LoomApi, path: string) => api.invoke('sessions.send', { id: 1, prompt: 'See this', attachments: [{ name: 'a.txt', path }] });

  it("are taken when Loom keeps them on the owning machine", async () => {
    const { workstation, api } = await linked();
    workstation.loom.commands['sessions.send'] = () => 'sent';
    for (const kept of [join('uploads', 'a'), join('attachments', '1', 'a.txt')]) expect(await attach(api, join(workstation.userDataDir, kept))).toBe('sent');
  });

  it.each([['uploads', '..', 'machine-key.pem'], ['machine-key.pem'], ['uploads'], ['uploads-elsewhere', 'a']])('are refused when they are any other file of it: %s/%s', async (...parts) => {
    const { workstation, api } = await linked();
    await expect(attach(api, [workstation.userDataDir, ...parts].join('/'))).rejects.toThrow('refused to attach a file');
    expect(workstation.loom.invoked).toEqual([]);
  });
});

describe('the list of linked Looms', () => {
  it('follows each link, for the machines this one can use', async () => {
    const { laptop, workstation, cable } = await linked();
    const lists: (readonly LinkedLoom[])[] = [];
    const states: unknown[] = [];
    laptop.links.subscribe((looms) => {
      lists.push(looms);
      states.push(looms[0]?.machine.link?.state);
    });
    expect(states).toEqual(['connected']);
    const lost = laptop.until(linkIs('connecting'));
    cable.cut();
    await lost;
    expect(states.at(-1)).toBe('connecting');
    await laptop.machines.commands['machines.remove']({ number: 1 });
    expect(lists.at(-1)).toEqual([]);
    workstation.links.subscribe((looms) => expect(looms).toEqual([]));
  });
});
