import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadIdentity } from '../../src/main/machines/identity';
import type { Session } from '../../src/shared/api';
import { UserError } from '../../src/shared/errors';
import { UPDATE_CHECK_INTERVAL_MS } from '../../src/main/updates';
import { ManualClock, until, waitFor } from './harness';
import { cableTo, linkIs, linkTwo, showCode, startMachine, stranger, type TestMachine, type TestMachineOptions } from './loopback-links';
import { StandInUpdater } from './stand-in-updater';
import { link, loom } from './two-looms';

const newer = { protocol: { version: 9, oldest: 9 } };
const working = (count: number) => Array.from({ length: count }, () => ({ status: 'working' }) as Session);

async function linked(workstationOptions: TestMachineOptions = {}, laptopOptions: TestMachineOptions = {}) {
  const clock = new ManualClock();
  const laptop = await startMachine(clock, { name: 'laptop', ...laptopOptions });
  const workstation = await startMachine(clock, workstationOptions);
  await showCode(workstation);
  const cable = await cableTo(workstation.access().port);
  await linkTwo(laptop, workstation, { address: cable.address });
  await laptop.until(({ linked: [machine] }) => machine?.update !== undefined);
  return { clock, laptop, workstation, cable };
}

async function tooOld(updater?: StandInUpdater) {
  const { clock, laptop, workstation } = await linked({ updater });
  await laptop.stop();
  const updated = await startMachine(clock, { name: 'laptop', userDataDir: laptop.userDataDir, ...newer });
  await updated.until(linkIs('incompatible'));
  return { clock, laptop: updated, workstation };
}

const update = ({ machines }: TestMachine, agreed = 0) => machines.commands['machines.update']({ number: 1, working: agreed });
const seen = (laptop: TestMachine) => laptop.linked()[0]!.update;

describe('a linked machine with an update ready', () => {
  it('says so, and installs it when asked, without asking anybody there', async () => {
    const updater = new StandInUpdater();
    const { laptop } = await linked({ updater });
    expect(seen(laptop)).toEqual({ state: 'none', working: 0 });
    updater.answer('2.0.0');
    await laptop.until(({ linked: [machine] }) => machine?.update?.state === 'ready');
    expect(seen(laptop)).toEqual({ state: 'ready', version: '2.0.0', working: 0 });
    await update(laptop);
    expect(updater.installs).toEqual([{ agreed: true }]);
  });

  it('stops no more working Sessions than the user agreed to', async () => {
    const updater = new StandInUpdater();
    const { laptop, workstation } = await linked({ updater });
    updater.answer('2.0.0');
    workstation.update.sessionsChanged(working(2));
    await laptop.until(({ linked: [machine] }) => machine?.update?.working === 2 && machine.update.state === 'ready');
    await expect(update(laptop)).rejects.toThrow('2 Sessions are working there now. Try again to stop them.');
    await expect(update(laptop, 1)).rejects.toThrow('2 Sessions are working there now.');
    expect(updater.installs).toEqual([]);
    await update(laptop, 2);
    expect(updater.installs).toEqual([{ agreed: true }]);
  });

  it('counts the Sessions working there', async () => {
    const updater = new StandInUpdater();
    const laptop = await loom('laptop');
    const workstation = await loom('workstation', { updater, turns: [{ chunks: [{ hold: 'go on' }] }] });
    await link(laptop, workstation);
    const session = await workstation.ownApi.invoke('sessions.create', { projectId: workstation.project.id, workingCopy: 'checkout', prompt: 'Fix it' });
    await waitFor(laptop.api, 'machines', ({ linked: [machine] }) => machine?.update?.working === 1);
    await workstation.ownApi.invoke('sessions.stop', { id: session.id });
    await waitFor(laptop.api, 'machines', ({ linked: [machine] }) => machine?.update?.working === 0);
  });
});

describe('a linked machine that has not downloaded an update', () => {
  it('looks for one first, then installs it', async () => {
    const updater = new StandInUpdater();
    const { laptop } = await linked({ updater });
    updater.answer(null);
    await update(laptop);
    await laptop.until(({ linked: [machine] }) => machine?.update?.state === 'checking');
    expect(updater.installs).toEqual([]);
    await until(() => updater.checks.length === 1);
    updater.answer('2.0.0');
    await until(() => updater.installs.length === 1);
  });

  it('offers it again when it could not be installed', async () => {
    const updater = new StandInUpdater();
    updater.quitAndInstall = () => Promise.reject(new UserError('Loom could not install its update. Try again.'));
    const { laptop } = await linked({ updater });
    updater.answer('2.0.0');
    await laptop.until(({ linked: [machine] }) => machine?.update?.state === 'ready');
    await update(laptop);
    await laptop.until(({ linked: [machine] }) => machine?.update?.problem !== undefined);
    expect(seen(laptop)).toEqual({ state: 'ready', version: '2.0.0', working: 0, problem: 'Loom could not install its update. Try again.' });
  });

  it('says there is none', async () => {
    const updater = new StandInUpdater();
    const { laptop } = await linked({ updater });
    updater.answer(null);
    await update(laptop);
    await until(() => updater.checks.length === 1);
    updater.answer(null);
    await laptop.until(({ linked: [machine] }) => machine?.update?.problem !== undefined);
    expect(seen(laptop)).toEqual({ state: 'none', working: 0, problem: "Loom found no newer version there. If there is one, check that machine's internet connection." });
    expect(updater.installs).toEqual([]);
  });

  it('drops what it said once there is one', async () => {
    const updater = new StandInUpdater();
    const { clock, laptop } = await linked({ updater });
    updater.answer(null);
    await update(laptop);
    await until(() => updater.checks.length === 1);
    updater.answer(null);
    await laptop.until(({ linked: [machine] }) => machine?.update?.problem !== undefined);
    clock.advance(UPDATE_CHECK_INTERVAL_MS);
    await until(() => updater.checks.length === 1);
    updater.answer('2.0.0');
    await laptop.until(({ linked: [machine] }) => machine?.update?.state === 'ready');
    expect(seen(laptop)).toEqual({ state: 'ready', version: '2.0.0', working: 0 });
  });

  it.each([
    ['removed', ({ machines }: TestMachine) => machines.commands['machines.remove']({ number: 1 })],
    ['refused access', ({ machines }: TestMachine) => machines.commands['machines.setAccess']({ on: false })],
  ])('installs nothing for a machine %s while it downloaded', async (_, revoke) => {
    const updater = new StandInUpdater();
    const { laptop, workstation } = await linked({ updater });
    updater.answer(null);
    await update(laptop, 9);
    await until(() => updater.checks.length === 1);
    await revoke(workstation);
    updater.answer('2.0.0');
    await until(() => workstation.update.topic.value.state === 'ready');
    expect(updater.installs).toEqual([]);
  });

  it('asks again when a Session started working while it downloaded', async () => {
    const updater = new StandInUpdater();
    const { laptop, workstation } = await linked({ updater });
    updater.answer(null);
    await update(laptop);
    await until(() => updater.checks.length === 1);
    workstation.update.sessionsChanged(working(1));
    updater.answer('2.0.0');
    await laptop.until(({ linked: [machine] }) => machine?.update?.problem !== undefined);
    expect(seen(laptop)).toEqual({ state: 'ready', version: '2.0.0', working: 1, problem: '1 Session is working there now. Try again to stop it.' });
    expect(updater.installs).toEqual([]);
  });
});

describe('a linked machine that is too old to work with this one', () => {
  it('still says what it has, and installs it when asked', async () => {
    const updater = new StandInUpdater();
    const { laptop } = await tooOld(updater);
    expect(laptop.linked()[0]).toMatchObject({ link: { state: 'incompatible', update: 'other' }, update: { state: 'none' } });
    updater.answer('2.0.0');
    await update(laptop);
    expect(updater.installs).toEqual([{ agreed: true }]);
    expect(seen(laptop)).toEqual({ state: 'restarting', working: 0 });
  });

  it('no longer installs for a machine it removed meanwhile', async () => {
    const updater = new StandInUpdater();
    const { laptop, workstation, clock } = await linked({ updater });
    const older = await stranger(workstation, clock, await loadIdentity(laptop.userDataDir));
    older.send({ type: 'hello', hello: { protocol: { version: 0, oldest: 0 }, app: '0.1.0', name: 'laptop', features: [], run: randomUUID() } });
    expect(await older.next()).toMatchObject({ type: 'hello' });
    expect(await older.next()).toMatchObject({ type: 'update' });
    await workstation.machines.commands['machines.remove']({ number: 1 });
    updater.answer('2.0.0');
    older.send({ type: 'install', id: randomUUID(), working: 9 });
    expect(await older.next()).toEqual({ type: 'refused', reason: 'not-linked' });
    expect(updater.checks).toEqual([]);
  });

  it('refuses in plain words when it runs a package', async () => {
    const { laptop } = await tooOld();
    expect(seen(laptop)).toEqual({ state: 'off', cannot: 'package', working: 0 });
    await expect(update(laptop)).rejects.toThrow('Loom was installed there without its own updates.');
  });
});

describe('a machine that cannot be updated from here', () => {
  it.each([
    ['development', 'It runs a development build of Loom.'],
    ['macos', "Loom doesn't update itself on macOS."],
  ] as const)('says why: %s', async (cannotUpdate, message) => {
    const { laptop } = await linked({ cannotUpdate });
    expect(seen(laptop)).toEqual({ state: 'off', cannot: cannotUpdate, working: 0 });
    await expect(update(laptop)).rejects.toThrow(message);
  });

  it('is one whose connection is down', async () => {
    const { laptop, cable } = await linked({ updater: new StandInUpdater() });
    cable.leadTo(1);
    cable.cut();
    await laptop.until(linkIs('connecting'));
    await expect(update(laptop)).rejects.toThrow("workstation isn't connected");
  });

  it('is one that is newer: this Loom is the one to update', async () => {
    const clock = new ManualClock();
    const [laptop, workstation] = [await startMachine(clock, { name: 'laptop' }), await startMachine(clock, newer)];
    const code = await showCode(workstation);
    await laptop.machines.commands['machines.link']({ address: workstation.address(), code, reachesThis: false });
    await laptop.until(linkIs('incompatible'));
    await expect(update(laptop)).rejects.toThrow('Update Loom on this machine to use workstation.');
  });
});
