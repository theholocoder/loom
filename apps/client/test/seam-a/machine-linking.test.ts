import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { connect, createServer, Socket } from 'node:net';
import { connect as tlsConnect, type ConnectionOptions } from 'node:tls';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as PrivateAddresses from '../../src/main/machines/private-addresses';
import { loadIdentity } from '../../src/main/machines/identity';
import { LINK_FEATURES } from '../../src/main/machines/link-messages';
import { LinkStore } from '../../src/main/machines/link-store';
import { linkProof, newLinkCode, newNonce, readLinkCode } from '../../src/main/machines/link-code';
import { Wire } from '../../src/main/machines/wire';
import { ManualClock, tempDir } from './harness';
import { cableTo, linkIs, linkTwo, reachedBack, reachedLoom, showCode, silentAddress, startMachine, stranger } from './loopback-links';

const seenFrom = vi.hoisted(() => ({ address: undefined as string | undefined, apart: 0 }));
vi.mock('../../src/main/machines/private-addresses', async (original) => {
  const real = await original<typeof PrivateAddresses>();
  return { ...real, isPrivateAddress: (address: string | undefined) => real.isPrivateAddress(seenFrom.address ?? address), plainAddress: (address: string) => (seenFrom.apart ? `machine ${seenFrom.apart++}` : real.plainAddress(address)) };
});
afterEach(() => Object.assign(seenFrom, { address: undefined, apart: 0 }));

const hello = { protocol: { version: 1, oldest: 1 }, app: '1.0.0', name: 'stranger', features: [], run: randomUUID() };
const WRONG_CODE = /code is wrong, already used or expired, or was tried too often/;

describe('access to a machine', () => {
  it('is off until the user turns it on, and shows where to reach the machine', async () => {
    const machine = await startMachine(new ManualClock());
    expect(machine.access()).toMatchObject({ on: false, addresses: [], code: null });
    await expect(machine.machines.commands['machines.newCode']()).rejects.toThrow('Turn on access');

    await showCode(machine);
    expect(machine.access()).toMatchObject({ on: true, name: 'workstation' });
    expect(machine.access().code!.code).toMatch(/^\w{4}-\w{4}-\w{4}-\w{4}$/);
  });

  it('is kept across a restart', async () => {
    const clock = new ManualClock();
    const before = await startMachine(clock);
    await showCode(before);
    await before.stop();
    const after = await startMachine(clock, { userDataDir: before.userDataDir });
    expect(after.access().on).toBe(true);
    await linkTwo(await startMachine(clock, { name: 'laptop' }), after);
  });

  it('closes the port when turned off', async () => {
    const clock = new ManualClock();
    const machine = await startMachine(clock);
    await showCode(machine);
    const { port } = machine.access();
    await machine.machines.commands['machines.setAccess']({ on: false });
    expect(machine.access()).toMatchObject({ on: false, code: null });
    const code = await new Promise((resolve) => new Socket().once('error', (error: NodeJS.ErrnoException) => resolve(error.code)).connect(port, '127.0.0.1'));
    expect(code).toBe('ECONNREFUSED');
  });

  it('says when another program has its port, and starts once the port is free', async () => {
    const clock = new ManualClock();
    const machine = await startMachine(clock);
    const other = createServer();
    await new Promise<void>((resolve) => other.listen(0, resolve));
    const { port } = other.address() as { port: number };
    await machine.machines.commands['machines.setPort']({ port });
    await machine.machines.commands['machines.setAccess']({ on: true });
    expect(machine.access().problem).toContain(`Another program uses port ${port}`);
    await expect(machine.machines.commands['machines.newCode']()).rejects.toThrow('Another program');

    await new Promise((resolve) => other.close(resolve));
    clock.advance(30_000);
    await machine.until(({ access }) => access.problem === undefined);
    await linkTwo(await startMachine(clock, { name: 'laptop' }), machine);
  });
});

describe('linking two machines', () => {
  it('gives the one that typed the code access to the one that showed it, and not the other way', async () => {
    const clock = new ManualClock();
    const [laptop, workstation] = [await startMachine(clock, { name: 'laptop', appVersion: '1.2.0' }), await startMachine(clock, { appVersion: '1.1.0' })];
    await linkTwo(laptop, workstation);

    expect(laptop.linked()).toEqual([{ number: 1, name: 'workstation', address: workstation.address(), link: { state: 'connected' }, version: '1.1.0', features: LINK_FEATURES, reachesThis: false }]);
    expect(workstation.linked()).toEqual([{ number: 1, name: 'laptop', address: null, link: null, version: '1.2.0', reachesThis: true }]);
    expect(reachedLoom(workstation, 1)).toBeUndefined();
    expect(laptop.access().on).toBe(false);
    expect(workstation.access()).toMatchObject({ code: null, codeEnded: 'used' });
  });

  it('gives access the other way too when asked, and turns access on for the machine that asks', async () => {
    const clock = new ManualClock();
    const [laptop, workstation] = [await startMachine(clock, { name: 'laptop' }), await startMachine(clock)];
    const toWorkstation = await linkTwo(laptop, workstation, { reachesThis: true });
    await reachedBack(clock, workstation);

    expect(laptop.access().on).toBe(true);
    expect(laptop.linked()).toMatchObject([{ reachesThis: true }]);
    expect(workstation.linked()).toMatchObject([{ reachesThis: true, address: laptop.address() }]);
    laptop.loom.commands['sessions.list'] = () => ['on the laptop'];
    workstation.loom.commands['sessions.list'] = () => ['on the workstation'];
    expect(await reachedLoom(workstation, 1)!.api.invoke('sessions.list')).toEqual(['on the laptop']);
    expect(await toWorkstation.invoke('sessions.list')).toEqual(['on the workstation']);
  });

  it('keeps a link whose last step was lost, which works once the other machine kept it', async () => {
    const clock = new ManualClock();
    const [laptop, workstation] = [await startMachine(clock, { name: 'laptop' }), await startMachine(clock)];
    const code = await showCode(workstation);
    const cable = await cableTo(workstation.access().port);
    const kept = workstation.until(({ linked }) => linked.length === 1);
    const sendLast = vi.spyOn(Wire.prototype, 'sendLast').mockImplementationOnce(function (this: Wire<{ type: string }, { type: string }>) {
      this.close();
    });
    await expect(laptop.machines.commands['machines.link']({ address: cable.address, code, reachesThis: false })).rejects.toThrow("The connection dropped at the last step. If workstation doesn't connect below, link it again with a new code.");
    expect(sendLast).toHaveBeenCalledTimes(1);
    sendLast.mockRestore();
    await kept;
    await laptop.until(linkIs('connected'));
    await workstation.until(({ linked }) => linked[0]!.notSeenYet === undefined);
  });

  it('shows a link the other machine did not keep, and a new code repairs it in place', async () => {
    const clock = new ManualClock();
    const [laptop, workstation] = [await startMachine(clock, { name: 'laptop' }), await startMachine(clock)];
    const code = await showCode(workstation);
    const store = (workstation.machines as unknown as { store: LinkStore }).store;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const keep = vi.spyOn(store, 'link').mockRejectedValueOnce(new Error('the disk is full'));
    await expect(laptop.machines.commands['machines.link']({ address: workstation.address(), code, reachesThis: false })).rejects.toThrow('The connection dropped at the last step');
    keep.mockRestore();
    errors.mockRestore();
    const { linked } = await laptop.until(linkIs('offline'));
    expect(linked).toMatchObject([{ number: 1, name: 'workstation', link: { state: 'offline', reason: 'refused' } }]);
    expect(workstation.linked()).toEqual([]);
    await linkTwo(laptop, workstation);
    expect(laptop.linked()).toMatchObject([{ number: 1 }]);
  });

  it('says on the machine that showed the code that the other has not come yet', async () => {
    const clock = new ManualClock();
    const [laptop, workstation] = [await startMachine(clock, { name: 'laptop' }), await startMachine(clock)];
    const code = await showCode(workstation);
    const store = (laptop.machines as unknown as { store: LinkStore }).store;
    const keep = vi.spyOn(store, 'link').mockRejectedValueOnce(new Error('the disk is full'));
    await expect(laptop.machines.commands['machines.link']({ address: workstation.address(), code, reachesThis: false })).rejects.toThrow('the disk is full');
    keep.mockRestore();
    expect(workstation.linked()).toMatchObject([{ name: 'laptop', notSeenYet: true }]);

    await workstation.stop();
    const restarted = await startMachine(clock, { userDataDir: workstation.userDataDir });
    expect(restarted.linked()).toMatchObject([{ name: 'laptop', notSeenYet: true }]);
    await linkTwo(laptop, restarted);
    await restarted.until(({ linked }) => linked[0]!.notSeenYet === undefined);

    await restarted.stop();
    const again = await startMachine(clock, { userDataDir: workstation.userDataDir });
    expect(again.linked()[0]).not.toHaveProperty('notSeenYet');
  });

  it('refuses a wrong code, and leaves access to this machine as it was', async () => {
    const clock = new ManualClock();
    const [laptop, workstation] = [await startMachine(clock, { name: 'laptop' }), await startMachine(clock)];
    await showCode(workstation);
    await expect(laptop.machines.commands['machines.link']({ address: workstation.address(), code: newLinkCode(), reachesThis: true })).rejects.toThrow(WRONG_CODE);
    expect(laptop.access()).toMatchObject({ on: false });
    expect([...laptop.linked(), ...workstation.linked()]).toEqual([]);
    expect(workstation.access().code).not.toBeNull();
  });

  it("doesn't link when it can't give the access asked for, and leaves access off with no problem shown", async () => {
    const clock = new ManualClock();
    const [laptop, workstation] = [await startMachine(clock, { name: 'laptop' }), await startMachine(clock)];
    const code = await showCode(workstation);
    await laptop.machines.commands['machines.setPort']({ port: workstation.access().port });
    await expect(laptop.machines.commands['machines.link']({ address: workstation.address(), code, reachesThis: true })).rejects.toThrow('Another program uses port');
    expect(laptop.access()).toMatchObject({ on: false });
    expect(laptop.access().problem).toBeUndefined();
    expect(workstation.access().code).not.toBeNull();
  });

  it('refuses a code already used, and one that expired', async () => {
    const clock = new ManualClock();
    const [laptop, workstation, tablet] = [await startMachine(clock, { name: 'laptop' }), await startMachine(clock), await startMachine(clock, { name: 'tablet' })];
    const code = await showCode(workstation);
    const link = (from: typeof laptop, typed: string) => from.machines.commands['machines.link']({ address: workstation.address(), code: typed, reachesThis: false });
    await link(laptop, code);
    await expect(link(tablet, code)).rejects.toThrow(WRONG_CODE);

    const late = await showCode(workstation);
    clock.advance(5 * 60_000);
    expect(workstation.access()).toMatchObject({ code: null, codeEnded: 'expired' });
    await expect(link(tablet, late)).rejects.toThrow(WRONG_CODE);
    expect(workstation.linked()).toHaveLength(1);
  });

  it('stops listening to a machine after five wrong tries, and to every other one it still answers', async () => {
    const clock = new ManualClock();
    const [laptop, workstation] = [await startMachine(clock, { name: 'laptop' }), await startMachine(clock)];
    const code = await showCode(workstation);
    const link = (typed: string) => laptop.machines.commands['machines.link']({ address: workstation.address(), code: typed, reachesThis: false });
    for (let tried = 0; tried < 5; tried++) await expect(link(newLinkCode())).rejects.toThrow(WRONG_CODE);
    await expect(link(code)).rejects.toThrow(WRONG_CODE);
    expect(workstation.access().code!.code).toBe(code);
    await linkTwo(laptop, workstation);
  });

  it('leaves access off when the user turns it off while a link is made', async () => {
    const clock = new ManualClock();
    const [laptop, workstation] = [await startMachine(clock, { name: 'laptop' }), await startMachine(clock)];
    const code = await showCode(workstation);
    await laptop.machines.commands['machines.setAccess']({ on: true });
    const linking = laptop.machines.commands['machines.link']({ address: workstation.address(), code, reachesThis: true });
    await laptop.machines.commands['machines.setAccess']({ on: false });
    await linking;
    expect(laptop.access()).toMatchObject({ on: false, addresses: [] });
    await showCode(laptop);
  });

  it("doesn't leave access on when Loom quits before the link is made", async () => {
    const clock = new ManualClock();
    const laptop = await startMachine(clock, { name: 'laptop' });
    const address = await silentAddress();
    const linking = laptop.machines.commands['machines.link']({ address, code: newLinkCode(), reachesThis: true }).catch(() => {});
    await laptop.until(({ access }) => access.on);
    await laptop.stop();
    await linking;
    expect((await startMachine(clock, { userDataDir: laptop.userDataDir })).access().on).toBe(false);
  });

  it.each(['link', 'keepAccess'] as const)('closes access again, and says why, when Loom fails to keep it: %s', async (failing) => {
    const clock = new ManualClock();
    const [laptop, workstation] = [await startMachine(clock, { name: 'laptop' }), await startMachine(clock)];
    const code = await showCode(workstation);
    const real = LinkStore.prototype[failing];
    const full = vi.spyOn(LinkStore.prototype, failing).mockImplementation(async function (this: LinkStore, ...args: unknown[]) {
      if (this === (laptop.machines as unknown as { store: LinkStore }).store) throw new Error('the disk is full');
      return (await (real as (...args: unknown[]) => Promise<never>).apply(this, args)) as never;
    });
    await expect(laptop.machines.commands['machines.link']({ address: workstation.address(), code, reachesThis: true })).rejects.toThrow('the disk is full');
    expect(laptop.access().on).toBe(false);
    full.mockRestore();
    const { userDataDir } = laptop;
    await laptop.stop();
    expect((await startMachine(clock, { userDataDir })).access().on).toBe(false);
  });

  it('shows access off, with nobody let in, when Loom fails to keep that it was turned off', async () => {
    const laptop = await startMachine(new ManualClock(), { name: 'laptop' });
    await laptop.machines.commands['machines.setAccess']({ on: true });
    const full = vi.spyOn(LinkStore.prototype, 'keepAccess').mockRejectedValue(new Error('the disk is full'));
    await expect(laptop.machines.commands['machines.setAccess']({ on: false })).rejects.toThrow('the disk is full');
    full.mockRestore();
    expect(laptop.access()).toMatchObject({ on: false, addresses: [] });
    await laptop.machines.commands['machines.setAccess']({ on: true });
    expect(laptop.access().on).toBe(true);
  });

  it('stops listening once the link fails, when Loom failed to keep that access was turned on meanwhile', async () => {
    const clock = new ManualClock();
    const laptop = await startMachine(clock, { name: 'laptop' });
    const address = await silentAddress();
    const linking = laptop.machines.commands['machines.link']({ address, code: newLinkCode(), reachesThis: true }).catch(() => {});
    const { access } = await laptop.until(({ access }) => access.on);
    const full = vi.spyOn(LinkStore.prototype, 'keepAccess').mockRejectedValue(new Error('the disk is full'));
    await expect(laptop.machines.commands['machines.setAccess']({ on: true })).rejects.toThrow('the disk is full');
    full.mockRestore();
    clock.advance(60_000);
    await linking;
    expect(laptop.access().on).toBe(false);
    const caller = connect(access.port, '127.0.0.1');
    await expect(once(caller, 'connect')).rejects.toThrow('ECONNREFUSED');
  });

  it('cuts a removed machine off, even when Loom fails to keep that it was removed', async () => {
    const clock = new ManualClock();
    const [laptop, workstation] = [await startMachine(clock, { name: 'laptop' }), await startMachine(clock)];
    await linkTwo(laptop, workstation, { reachesThis: true });
    await workstation.db.schema.alterTable('machine_links').renameTo('machine_links_gone').execute();
    const dropped = laptop.until(linkIs('connecting'));
    await expect(workstation.machines.commands['machines.remove']({ number: 1 })).rejects.toThrow();
    await dropped;
    expect(workstation.linked()).toEqual([]);
    expect(workstation.links.value).toEqual([]);
  });

  it('gives a machine no access again from a removal Loom failed to keep', async () => {
    const clock = new ManualClock();
    const [laptop, workstation] = [await startMachine(clock, { name: 'laptop' }), await startMachine(clock)];
    await linkTwo(laptop, workstation, { reachesThis: true });
    const table = (from: string, to: string) => workstation.db.schema.alterTable(from).renameTo(to).execute();
    await table('machine_links', 'machine_links_gone');
    await expect(workstation.machines.commands['machines.remove']({ number: 1 })).rejects.toThrow();
    await table('machine_links_gone', 'machine_links');

    await linkTwo(workstation, laptop);
    expect(workstation.linked()).toMatchObject([{ number: 2, reachesThis: false }]);
  });

  it('lets in no machine linked before until the new link is made', async () => {
    const clock = new ManualClock();
    const [laptop, tablet] = [await startMachine(clock, { name: 'laptop' }), await startMachine(clock, { name: 'tablet' })];
    await linkTwo(tablet, laptop);
    const { port } = laptop.access();
    await laptop.machines.commands['machines.setPort']({ port });
    await laptop.machines.commands['machines.setAccess']({ on: false });
    const address = await silentAddress();
    const linking = laptop.machines.commands['machines.link']({ address, code: newLinkCode(), reachesThis: true }).catch(() => {});
    await laptop.until(({ access }) => access.on);
    const caller = await stranger(laptop, clock, await loadIdentity(tablet.userDataDir));
    caller.send({ type: 'hello', hello });
    expect(await caller.next()).toEqual({ type: 'refused', reason: 'not-linked' });
    await laptop.stop();
    await linking;
  });

  it('makes one link at a time', async () => {
    const clock = new ManualClock();
    const [laptop, workstation] = [await startMachine(clock, { name: 'laptop' }), await startMachine(clock)];
    const code = await showCode(workstation);
    const link = () => laptop.machines.commands['machines.link']({ address: workstation.address(), code, reachesThis: true });
    const first = link();
    await expect(link()).rejects.toThrow('already linking');
    await first;
  });

  it('refuses an address that is wrong, public, or its own', async () => {
    const clock = new ManualClock();
    const workstation = await startMachine(clock);
    const code = await showCode(workstation);
    const link = (address: string, typed = code) => workstation.machines.commands['machines.link']({ address, code: typed, reachesThis: false });
    await expect(link('https://workstation')).rejects.toThrow('Type an address');
    await expect(link('8.8.8.8')).rejects.toThrow("isn't on a private network");
    await expect(link(workstation.address())).rejects.toThrow('address of this machine');
    await expect(link('127.0.0.1:1')).rejects.toThrow("can't reach");
    await expect(link(workstation.address(), '1234')).rejects.toThrow('16 letters and digits');
    expect(workstation.access().code).not.toBeNull();
  });

  it('keeps the number of a machine linked again, and never gives a removed one to another', async () => {
    const clock = new ManualClock();
    const [laptop, workstation, desktop] = [await startMachine(clock, { name: 'laptop' }), await startMachine(clock), await startMachine(clock, { name: 'desktop' })];
    await linkTwo(laptop, workstation);
    await linkTwo(laptop, workstation);
    expect(laptop.linked().map(({ number }) => number)).toEqual([1]);

    await laptop.machines.commands['machines.remove']({ number: 1 });
    await linkTwo(laptop, desktop);
    expect(laptop.linked()).toMatchObject([{ name: 'desktop' }]);
    expect(laptop.linked()[0]!.number).toBeGreaterThan(1);
  });

  it('keeps a name the user gave, and otherwise follows the one the machine gives itself', async () => {
    const clock = new ManualClock();
    const [laptop, workstation] = [await startMachine(clock, { name: 'laptop' }), await startMachine(clock)];
    await linkTwo(laptop, workstation);
    expect(await laptop.machines.commands['machines.rename']({ number: 1, name: ' Big one ' })).toBe('Big one');
    expect(laptop.linked()[0]!.name).toBe('Big one');
    await workstation.machines.commands['machines.renameThis']({ name: 'tower' });
    await linkTwo(laptop, workstation);
    expect(laptop.linked()[0]!.name).toBe('Big one');
    expect(await laptop.machines.commands['machines.rename']({ number: 1, name: '' })).toBe('tower');
    expect(laptop.linked()[0]!.name).toBe('tower');
  });
});

describe('a machine that is not linked', () => {
  async function open() {
    const clock = new ManualClock();
    const workstation = await startMachine(clock);
    const code = await showCode(workstation);
    return { clock, workstation, code, caller: await stranger(workstation, clock) };
  }

  it('is refused, and told nothing about the machine', async () => {
    const { caller } = await open();
    caller.send({ type: 'hello', hello });
    expect(await caller.next()).toEqual({ type: 'refused', reason: 'not-linked' });
    expect(await caller.next()).toBe('closed');
  });

  it.each([{ type: 'command', id: randomUUID(), command: 'sessions.list' }, { type: 'subscribe', id: 1, topic: 'sessions' }])('can only try to link: $type', async (message) => {
    const { caller, workstation } = await open();
    caller.send(message);
    expect(await caller.next()).toEqual({ type: 'refused', reason: 'not-linked' });
    expect(workstation.loom.invoked).toEqual([]);
    expect(workstation.loom.subscribed).toEqual([]);
  });

  it("can't use the code of a link made by a machine in the middle", async () => {
    const { caller, workstation, code } = await open();
    const laptop = await loadIdentity((await startMachine(new ManualClock())).userDataDir);
    const nonce = newNonce();
    caller.send({ type: 'link', nonce });
    const challenge = await caller.next();
    if (challenge === 'closed' || challenge.type !== 'challenge') throw new Error('no challenge');
    const showing = (await loadIdentity(workstation.userDataDir)).publicKey;
    caller.send({ type: 'proof', proof: linkProof(readLinkCode(code)!, 'connecting', { connecting: laptop.publicKey, showing, connectingNonce: nonce, showingNonce: challenge.nonce }) });
    expect(await caller.next()).toEqual({ type: 'refused', reason: 'code' });
  });

  it("isn't linked before it accepts, though its code is used", async () => {
    const { caller, workstation, code } = await open();
    const nonce = newNonce();
    caller.send({ type: 'link', nonce });
    const challenge = await caller.next();
    if (challenge === 'closed' || challenge.type !== 'challenge') throw new Error('no challenge');
    const showing = (await loadIdentity(workstation.userDataDir)).publicKey;
    caller.send({ type: 'proof', proof: linkProof(readLinkCode(code)!, 'connecting', { connecting: caller.identity.publicKey, showing, connectingNonce: nonce, showingNonce: challenge.nonce }) });
    expect(await caller.next()).toMatchObject({ type: 'proven' });
    caller.send({ type: 'command', id: randomUUID(), command: 'sessions.list' });
    caller.wire.close();
    expect(workstation.linked()).toEqual([]);
    expect(workstation.access().codeEnded).toBe('used');
  });

  it('is closed when it sends a big message or stays silent', async () => {
    const { clock, workstation, caller } = await open();
    caller.send({ type: 'link', nonce: newNonce() });
    await caller.next();
    caller.wire.trust(() => {});
    const closed = new Promise<void>((resolve) => caller.wire.whenClosed(resolve));
    caller.send({ type: 'proof', proof: 'a'.repeat(5_000) });
    await closed;

    const silent = await stranger(workstation, clock);
    const dropped = silent.next();
    clock.advance(10_000);
    expect(await dropped).toBe('closed');
  });

  it('is refused without a certificate, and below TLS 1.3', async () => {
    const { workstation } = await open();
    const outcome = (options: object) =>
      new Promise<string>((resolve) => {
        const socket = tlsConnect({ host: '127.0.0.1', port: workstation.access().port, rejectUnauthorized: false, ...options });
        socket.on('error', () => {});
        socket.on('data', () => resolve('answered'));
        socket.on('close', () => resolve('closed'));
      });
    expect(await outcome({})).toBe('closed');
    const { pem } = await loadIdentity(workstation.userDataDir);
    expect(await outcome({ key: pem, cert: pem, minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' })).toBe('closed');
  });

  it('leaves no trace in the logs', async () => {
    const warn = vi.spyOn(console, 'warn');
    const { workstation } = await open();
    const { pem } = await loadIdentity(workstation.userDataDir);
    await new Promise<void>((resolve) => {
      const socket = tlsConnect({ host: '127.0.0.1', port: workstation.access().port, rejectUnauthorized: false, key: pem, cert: pem }, () => socket.write(Buffer.alloc(8, 0xff)));
      socket.on('error', () => {});
      socket.on('close', () => resolve());
    });
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('has a few places from one address: the oldest goes', async () => {
    const { clock, workstation, caller } = await open();
    const oldest = caller.next();
    for (let held = 0; held < 4; held++) await stranger(workstation, clock);
    expect(await oldest).toBe('closed');
  });

  it.runIf(process.platform === 'linux')('is counted and timed for each connection, even from one port to two addresses', async () => {
    const { clock, workstation } = await open();
    const { port } = workstation.access();
    const { pem } = await loadIdentity(tempDir('loom-stranger-'));
    const from = async (host: string, localPort?: number) => {
      const socket = tlsConnect({ host, port, localAddress: '127.0.0.1', localPort, key: pem, cert: pem, rejectUnauthorized: false } as ConnectionOptions);
      socket.on('error', () => {});
      await new Promise((resolve) => socket.once('secureConnect', resolve));
      return socket;
    };
    const first = await from('127.0.0.1');
    const second = await from('127.0.0.2', first.localPort);
    const closed = new Promise((resolve) => second.once('close', resolve));
    first.destroy();
    await stranger(workstation, clock);
    clock.advance(10_000);
    await closed;
  });

  it("can't keep the others out by holding every place: the oldest goes", async () => {
    seenFrom.apart = 1;
    const clock = new ManualClock();
    const [laptop, workstation] = [await startMachine(clock, { name: 'laptop' }), await startMachine(clock)];
    await showCode(workstation);
    const callers = [];
    for (let held = 0; held < 16; held++) callers.push(await stranger(workstation, clock));
    const first = callers[0]!.next();
    await linkTwo(laptop, workstation);
    expect(await first).toBe('closed');
  });

  it('is refused from an address that is not private, before it can say anything', async () => {
    const { clock, workstation } = await open();
    seenFrom.address = '::ffff:8.8.8.8';
    await expect(stranger(workstation, clock)).rejects.toThrow("can't reach");
  });
});
