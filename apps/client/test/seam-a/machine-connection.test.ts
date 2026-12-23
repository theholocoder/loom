import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { createServer } from 'node:tls';
import { describe, expect, it } from 'vitest';
import type { LoomApi, NewAttachment, Session, TerminalOutput, TranscriptItem } from '../../src/shared/api';
import { UserError } from '../../src/shared/errors';
import { tlsOptions } from '../../src/main/machines/dial';
import { loadIdentity } from '../../src/main/machines/identity';
import { encodeLinkFrame } from '../../src/main/machines/link-frames';
import { Uploads } from '../../src/main/machines/link-uploads';
import type { LinkedLoom } from '../../src/main/machines/linked-looms';
import { ManualClock, tempDir } from './harness';
import { cableTo, linkIs, linkTwo, reachedBack, showCode, startMachine, stranger, type TestMachine, type TestMachineOptions } from './linked-machines';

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
    for (const command of ['dialogs.chooseFolder', 'settings.set', 'sessions.openInTerminal', 'machines.newCode', 'database.restoreLatestSnapshot', 'toString']) {
      caller.send({ type: 'command', id: crypto.randomUUID(), command, params: {} });
      expect(await caller.next()).toMatchObject({ type: 'answer', answer: { error: "This isn't available from another machine.", expected: true } });
    }
    for (const [id, topic] of ['settings', 'machines', 'usage', 'constructor'].entries()) {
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
    expect(laptop.machines.get(1)).toBeUndefined();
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
    expect([...laptop.machines.get(1)!.features]).toEqual(['clone']);
  });

  it.each([
    ['this', { version: 1, oldest: 1 }, { version: 3, oldest: 2 }, 'Update Loom on this machine to use workstation.'],
    ['other', { version: 3, oldest: 3 }, { version: 2, oldest: 1 }, 'Update Loom on workstation to use it from here.'],
  ] as const)('say to update %s one when too far apart', async (update, own, other, message) => {
    const [laptop, workstation] = await linkedAs({ protocol: own }, { protocol: other, appVersion: '9.0.0' });
    await laptop.until(linkIs('incompatible'));
    expect(laptop.linked()[0]).toMatchObject({ link: { state: 'incompatible', update }, version: '9.0.0' });
    await expect(laptop.machines.get(1)!.api.invoke('sessions.list')).rejects.toThrow(message);
    expect(workstation.loom.invoked).toEqual([]);
  });
});

describe('attachments sent to a linked machine', () => {
  async function sendTo(api: LoomApi, workstation: TestMachine, attachments: NewAttachment[]) {
    const received: { name: string; mimeType?: string; bytes: Buffer; path?: string }[] = [];
    workstation.loom.commands['sessions.send'] = (params) => {
      for (const attachment of (params as { attachments: NewAttachment[] }).attachments) {
        const { name, mimeType } = attachment;
        received.push('path' in attachment ? { name, mimeType, bytes: readFileSync(attachment.path), path: attachment.path } : { name, mimeType, bytes: Buffer.from(attachment.data) });
      }
    };
    await api.invoke('sessions.send', { id: 1, prompt: 'See this', attachments });
    return received;
  }

  it('arrive whole, whatever their size, and leave no copy behind', async () => {
    const { workstation, api } = await linked();
    const folder = tempDir('loom-attached-');
    const big = randomBytes(2 * 1024 * 1024 + 17);
    writeFileSync(join(folder, 'video.mp4'), big);
    writeFileSync(join(folder, 'empty.txt'), '');
    const pasted = randomBytes(1024 * 1024 + 1);
    const received = await sendTo(api, workstation, [
      { name: 'video.mp4', path: join(folder, 'video.mp4') },
      { name: 'empty.txt', path: join(folder, 'empty.txt') },
      { name: 'pasted.png', mimeType: 'image/png', data: pasted },
      { name: 'small.png', mimeType: 'image/png', data: new Uint8Array([1, 2]) },
    ]);
    expect(received.map(({ name, mimeType, bytes }) => [name, mimeType, bytes.length])).toEqual([
      ['video.mp4', undefined, big.length],
      ['empty.txt', undefined, 0],
      ['pasted.png', 'image/png', pasted.length],
      ['small.png', 'image/png', 2],
    ]);
    expect(received[0]!.bytes.equals(big)).toBe(true);
    expect(received[2]!.bytes.equals(pasted)).toBe(true);
    for (const { path } of received) if (path) expect(existsSync(path)).toBe(false);
    expect(readdirSync(join(workstation.userDataDir, 'link-uploads'))).toEqual([]);
  });

  it('stay until the command that uses them ends, even when the linked Loom gave up on it', async () => {
    const uploads = new Uploads(tempDir('loom-uploads-'), new ManualClock());
    const upload = crypto.randomUUID();
    await uploads.write({ upload, size: 2, offset: 0, data: new Uint8Array(2) });
    const { params, done } = await uploads.attached({ attachments: [{ name: 'a.png', upload }] });
    const [{ path }] = (params as { attachments: [{ path: string }] }).attachments;
    await uploads.discard(upload);
    expect(existsSync(path)).toBe(true);
    await done();
    expect(existsSync(path)).toBe(false);
  });

  it("aren't held by a command that was refused", async () => {
    const folder = tempDir('loom-uploads-');
    const uploads = new Uploads(folder, new ManualClock());
    const upload = crypto.randomUUID();
    await uploads.write({ upload, size: 2, offset: 0, data: new Uint8Array(2) });
    await expect(uploads.attached({ attachments: [{ name: 'a.png', upload }, { name: 'b.png', upload: crypto.randomUUID() }] })).rejects.toThrow('Attach it again');
    await uploads.discard(upload);
    expect(readdirSync(folder)).toEqual([]);
  });

  it('are all gone once the machine is removed, one just begun included', async () => {
    const folder = tempDir('loom-uploads-');
    const uploads = new Uploads(folder, new ManualClock());
    const chunk = () => uploads.write({ upload: crypto.randomUUID(), size: 4, offset: 0, data: new Uint8Array(2) });
    const begun = chunk().catch(() => {});
    await uploads.clear();
    await begun;
    expect(readdirSync(folder)).toEqual([]);
    await expect(chunk()).rejects.toThrow('no longer linked');
  });

  it('say to attach again when the owning Loom restarted halfway', async () => {
    const uploads = new Uploads(tempDir('loom-uploads-'), new ManualClock());
    await expect(uploads.write({ upload: crypto.randomUUID(), size: 4, offset: 2, data: new Uint8Array(2) })).rejects.toThrow('Attach it again');
  });

  it('are refused by name when this machine has no such file', async () => {
    const { workstation, api } = await linked();
    await expect(sendTo(api, workstation, [{ name: 'gone.txt', path: join(tempDir('loom-attached-'), 'gone.txt') }])).rejects.toThrow('"gone.txt" is not a file');
    expect(workstation.loom.invoked).toEqual([]);
  });
});

describe('the list of linked Looms', () => {
  it('follows each link, for the machines this one can use', async () => {
    const { laptop, workstation, cable } = await linked();
    const lists: (readonly LinkedLoom[])[] = [];
    const states: unknown[] = [];
    laptop.machines.subscribe((looms) => {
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
    workstation.machines.subscribe((looms) => expect(looms).toEqual([]));
  });
});
