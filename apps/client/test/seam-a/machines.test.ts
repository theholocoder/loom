import { OwnUpdate } from '../../src/main/own-update';
import { Updates } from '../../src/main/updates';
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { LoomApi } from '../../src/shared/api';
import type { LinkedMessage, OwnerMessage } from '../../src/main/machines/link-messages';
import { ServedLoom } from '../../src/main/machines/served-loom';
import type { OwnerWire } from '../../src/main/machines/listener';
import { DATABASE_FILE } from '../../src/main/storage/database';
import { restoreLatestSnapshot, snapshotsDir } from '../../src/main/storage/snapshots';
import { ManualClock, startMain, tempDir, tempMachine, waitFor } from './harness';
import { linkTwo, StandInLoom, startMachine } from './loopback-links';

const linking = { port: 0 };

async function codeOn(api: LoomApi): Promise<{ code: string; address: string }> {
  await api.invoke('machines.setAccess', { on: true });
  await api.invoke('machines.newCode');
  const { access } = await waitFor(api, 'machines', ({ access }) => access.code !== null);
  return { code: access.code!.code, address: `127.0.0.1:${access.port}` };
}

describe('two Looms', () => {
  it('link from their Settings, and each keeps the link across a restart', async () => {
    const userDataDir = tempDir('loom-linked-');
    const machine = tempMachine();
    const laptop = await startMain({ linking, userDataDir, machine });
    const workstation = await startMain({ linking });
    await workstation.api.invoke('machines.renameThis', { name: 'workstation' });

    const { code, address } = await codeOn(workstation.api);
    await laptop.api.invoke('machines.link', { address, code, reachesThis: false });
    await waitFor(laptop.api, 'machines', ({ linked }) => linked[0]?.link?.state === 'connected');
    await waitFor(workstation.api, 'machines', ({ linked }) => linked[0]?.reachesThis === true);

    await laptop.close();
    const again = await startMain({ linking, userDataDir, machine });
    const { linked } = await waitFor(again.api, 'machines', ({ linked }) => linked[0]?.link?.state === 'connected');
    expect(linked).toMatchObject([{ number: 1, name: 'workstation', address }]);
  });

  it('start with no access and no port open', async () => {
    const { api } = await startMain({ linking });
    const { access, linked } = await waitFor(api, 'machines', () => true);
    expect(access).toMatchObject({ on: false, addresses: [], code: null });
    expect(linked).toEqual([]);
  });
});

describe('a database restored from a snapshot', () => {
  async function snapshotOfLinks(clock: ManualClock) {
    const laptop = await startMachine(clock, { name: 'laptop' });
    await linkTwo(laptop, await startMachine(clock), { reachesThis: true });
    await linkTwo(await startMachine(clock, { name: 'tablet' }), laptop);
    await laptop.stop();
    const { userDataDir } = laptop;
    mkdirSync(snapshotsDir(userDataDir));
    copyFileSync(join(userDataDir, DATABASE_FILE), join(snapshotsDir(userDataDir), '2026-01-01T00-00-00-000Z-v46.db'));
    return userDataDir;
  }
  const restore = (userDataDir: string, clock: ManualClock) => restoreLatestSnapshot(join(userDataDir, DATABASE_FILE), userDataDir, clock.now());

  it('lets no machine in, since it may hold a link the user removed', async () => {
    const clock = new ManualClock();
    const userDataDir = await snapshotOfLinks(clock);
    restore(userDataDir, clock);

    const laptop = await startMachine(clock, { userDataDir });
    expect(laptop.access().on).toBe(false);
    expect(laptop.linked().map(({ name, reachesThis }) => ({ name, reachesThis }))).toEqual([{ name: 'workstation', reachesThis: false }]);
  });

  it('gives a new link a number no link had before, however often it is restored', async () => {
    const clock = new ManualClock();
    const userDataDir = await snapshotOfLinks(clock);
    const numbers: number[] = [];
    for (let restored = 0; restored < 2; restored++) {
      restore(userDataDir, clock);
      const laptop = await startMachine(clock, { userDataDir });
      await linkTwo(laptop, await startMachine(clock, { name: 'phone' }));
      numbers.push(laptop.linked().at(-1)!.number);
      await laptop.stop();
    }
    expect(numbers).toEqual([1_001, 2_001]);
  });

  it('keeps the access the user turns on again later', async () => {
    const clock = new ManualClock();
    const userDataDir = await snapshotOfLinks(clock);
    restore(userDataDir, clock);
    const laptop = await startMachine(clock, { userDataDir });
    await laptop.machines.commands['machines.setAccess']({ on: true });
    await laptop.stop();

    expect((await startMachine(clock, { userDataDir })).access().on).toBe(true);
  });
});

describe('a linked machine that is offline', () => {
  it('keeps the version it last had across a restart', async () => {
    const clock = new ManualClock();
    const laptop = await startMachine(clock, { name: 'laptop' });
    const workstation = await startMachine(clock, { appVersion: '0.9.1' });
    await linkTwo(laptop, workstation);
    await workstation.stop();
    await laptop.stop();
    expect((await startMachine(clock, { userDataDir: laptop.userDataDir })).linked()[0]!.version).toBe('0.9.1');
  });
});

describe('a value too big for another machine', () => {
  it('is left out, and the next one arrives whole', async () => {
    const clock = new ManualClock();
    const laptop = await startMachine(clock, { name: 'laptop' });
    const workstation = await startMachine(clock);
    const api = await linkTwo(laptop, workstation);
    const [first, second] = [{ id: 1 }, { id: 2 }];
    const topic = workstation.loom.topic('transcript', { sessionId: 1 });
    topic.set([first]);
    const got: unknown[] = [];
    let more = () => {};
    const next = () => new Promise<void>((resolve) => (more = resolve));
    const one = next();
    api.subscribe('transcript', (list) => (got.push(list), more()), { sessionId: 1 });
    await one;
    const two = next();
    topic.set([first, new Uint8Array(65 * 1024 * 1024)]);
    topic.set([first, second]);
    await two;
    expect(got).toEqual([[first], [first, second]]);
  });
});

describe('a transcript too long for one message', () => {
  it('arrives in parts, and keeps what did not change when it changes in places', async () => {
    const clock = new ManualClock();
    const laptop = await startMachine(clock, { name: 'laptop' });
    const workstation = await startMachine(clock);
    const api = await linkTwo(laptop, workstation);
    const long = () => new Uint8Array(24 * 1024 * 1024);
    const topic = workstation.loom.topic('transcript', { sessionId: 1 });
    const last = { id: 9 };
    topic.set([long(), long(), long(), last]);
    let got: unknown[] = [];
    let arrived = () => {};
    const withLength = (length: number) => new Promise<void>((resolve) => (arrived = () => got.length === length && resolve()));
    const whole = withLength(4);
    api.subscribe('transcript', (list) => ((got = list), arrived()), { sessionId: 1 });
    await whole;
    const [first, second] = got;

    const longer = withLength(5);
    topic.set([long(), long(), long(), last, { id: 10 }]);
    await longer;
    expect(got.slice(3)).toEqual([last, { id: 10 }]);
    expect([got[0] === first, got[1] === second]).toEqual([false, false]);
  });
});

describe('a linked machine on a slow connection', () => {
  it('gets only the latest value once it catches up, and the terminal output again from its replay', () => {
    const loom = new StandInLoom();
    const sent: OwnerMessage[] = [];
    let receive: (message: LinkedMessage) => void = () => {};
    let drained = new Set<() => void>();
    const wire = {
      congested: false,
      whenClosed: () => {},
      whenDrained: (run: () => void) => drained.add(run),
      send: (message: OwnerMessage) => sent.push(message),
      trust: (listener: typeof receive) => (receive = listener),
      close: () => {},
    };
    new ServedLoom(loom.api, new ManualClock(), tempDir('loom-uploads-'), new OwnUpdate(new Updates(undefined, new ManualClock()), 'package'), () => true).serve(wire as unknown as OwnerWire);
    receive({ type: 'subscribe', id: 1, topic: 'sessions' });
    receive({ type: 'subscribe', id: 2, topic: 'terminalOutput', params: { id: 7 } });
    receive({ type: 'subscribe', id: 3, topic: 'transcript', params: { sessionId: 7 } });
    sent.length = 0;

    wire.congested = true;
    for (const value of [['a'], ['b'], ['c']]) {
      loom.topic('sessions').set(value);
      loom.topic('terminalOutput', { id: 7 }).set(value);
      loom.topic('transcript', { sessionId: 7 }).set(value);
    }
    expect(sent).toEqual([]);
    wire.congested = false;
    const waiting = drained;
    drained = new Set();
    for (const run of waiting) run();

    expect(sent.filter((message) => message.type === 'value' && message.id === 1)).toEqual([{ type: 'value', id: 1, value: ['c'] }]);
    expect(sent.filter((message) => message.type === 'value' && message.id === 2)).toEqual([{ type: 'value', id: 2, value: ['c'] }]);
    loom.topic('terminalOutput', { id: 7 }).set(['d']);
    expect(sent.at(-1)).toEqual({ type: 'value', id: 2, value: ['d'] });
    expect(sent.filter((message) => message.type === 'value' && message.id === 3)).toEqual([{ type: 'value', id: 3, value: { length: 1, changed: [[0, 'c']] } }]);
  });
});
