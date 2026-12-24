import { describe, expect, it } from 'vitest';
import type { CloneElsewhere, CloneElsewhereParams } from '../../src/shared/clones';
import { idOnMachine } from '../../src/shared/machine-ids';
import { ClonesElsewhere } from '../../src/main/machines/clones-elsewhere';
import type { LinkedLoom } from '../../src/main/machines/linked-looms';
import { Topic } from '../../src/main/topic';
import { until } from './harness';
import { StandInLoom } from './loopback-links';

const workstation = (state: 'connected' | 'connecting') => ({ machine: { number: 1, name: 'workstation', link: { state } }, features: new Set(['clone']) }) as unknown as LinkedLoom;

async function cloned(files: CloneElsewhereParams['files'] = [], more: StandInLoom['commands'] = {}, { begins = files.length === 0 } = {}) {
  const loom = new StandInLoom();
  const looms = new Topic<readonly LinkedLoom[]>([workstation('connected')]);
  let sessionStarts!: (session: { id: number }) => void;
  const projectClone = new Topic<unknown>({ state: 'cloning', phase: 'receiving' });
  loom.api.subscribe = ((_: string, listener: (value: unknown) => void) => projectClone.subscribe(listener)) as never;
  loom.commands = {
    'projects.cloneSource': () => ({ url: 'git@fixture.test:app.git' }),
    'projects.list': () => [{ id: 1, name: 'App', color: 'blue', branchPrefix: 'loom', checkout: { environmentId: 'native', path: '/code/app' } }],
    'projects.clone': () => undefined,
    'sessions.start': () => new Promise((resolve) => (sessionStarts = resolve)),
    ...more,
  };
  const clones = new ClonesElsewhere(loom.api, looms);
  const { id } = await clones.commands['clones.start']({ projectId: 1, environmentId: 'machine:1:native', url: 'git@fixture.test:app.git', path: '~/app', files, session: { workingCopy: 'checkout', prompt: 'Fix it' } });
  if (begins) await until(() => clones.topic.value[0]?.state === 'cloning' && loom.invoked.some(({ command }) => command === 'projects.clone'));
  const started = () => loom.invoked.filter(({ command }) => command === 'sessions.start').length;
  const finish = () => projectClone.set({ state: 'done', projectId: idOnMachine(1, 2) });
  const is = (state: CloneElsewhere['state']) => until(() => clones.topic.value[0]?.state === state);
  return { clones, loom, looms, id, started, finish, is, sessionStarts: () => sessionStarts({ id: idOnMachine(1, 9) }) };
}

describe('a clone whose Session has still to start', () => {
  it('can be dismissed while its machine is away, and the Session never starts', async () => {
    const { clones, looms, id, started, finish, is } = await cloned();
    looms.set([workstation('connecting')]);
    finish();
    await is('starting');
    expect(clones.topic.value[0]!.reconnecting).toBe('workstation');
    await clones.commands['clones.dismiss']({ id });
    expect(clones.topic.value).toEqual([]);
    looms.set([workstation('connected')]);
    await new Promise((resolve) => setImmediate(resolve));
    expect(started()).toBe(0);
  });

  it('can not be dismissed once the Session was asked for', async () => {
    const { clones, id, started, finish, is, sessionStarts } = await cloned();
    finish();
    await until(() => started() === 1);
    await expect(clones.commands['clones.dismiss']({ id })).rejects.toThrow('its Session is starting');
    sessionStarts();
    await is('started');
    await clones.commands['clones.dismiss']({ id });
    expect(clones.topic.value).toEqual([]);
  });
});

describe('a folder of ignored files to send', () => {
  it('brings only what it holds, whatever its machine lists', async () => {
    const { clones, loom, id, is } = await cloned([{ path: 'data', folder: true }], {
      'projects.ignoredFiles': () => ({ entries: [{ path: 'data/a.csv', size: 1 }, { path: '.claude/settings.local.json', size: 1 }] }),
    });
    await is('failed');
    expect(clones.topic.value[0]).toMatchObject({ id, error: '"data" lists a file outside it: ".claude/settings.local.json".' });
    expect(loom.invoked.some(({ command }) => command === 'projects.clone' || command === 'projects.readIgnoredFile')).toBe(false);
  });
});

describe('the address of a clone', () => {
  it('is the one shown, or nothing is cloned', async () => {
    const { clones, loom, is } = await cloned([], { 'projects.cloneSource': () => ({ url: 'git@fixture.test:other.git' }) }, { begins: false });
    await is('failed');
    expect(clones.topic.value[0]).toMatchObject({ error: "The Project's origin changed to git@fixture.test:other.git. Go back to the form to clone from there." });
    expect(loom.invoked.some(({ command }) => command === 'projects.clone')).toBe(false);
  });
});

describe('a clone that is over', () => {
  it('says so when it is dismissed again', async () => {
    const { clones, id } = await cloned();
    await clones.commands['clones.dismiss']({ id });
    await expect(clones.commands['clones.dismiss']({ id })).rejects.toThrow('This clone is over.');
  });
});
