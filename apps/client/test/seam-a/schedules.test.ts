import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { EnvironmentStatus, Session } from '../../src/shared/api';
import type { Schedule, ScheduleDraft } from '../../src/shared/schedules';
import { git, realBridgePath, startMain, tempDir, tempMachine, until, waitFor, type AcpTurn, type MainHarness } from './harness';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
const TUESDAY_4PM = at(22, 16);
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready') === true;
const claudeReady = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.find((a) => a.name === 'Claude Code')?.state === 'ready';
const signedIn = [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }];
const runsOf = (sessions: Session[], id: number) => sessions.filter((s) => s.scheduleId === id);
const finishedRuns = (id: number, count: number) => (sessions: Session[]) => runsOf(sessions, id).filter((s) => s.status === 'waiting').length === count;

function machineWith(turns: AcpTurn[] = Array.from({ length: 5 }, () => ({ chunks: ['Done.'] }))) {
  const machine = tempMachine();
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, models: [{ providerID: 'opencode', id: 'pulse-free', name: 'Pulse Free', context: 128_000 }], acp: { turns } });
  return { machine, checkout: machine.gitClone(machine.gitOrigin('billing-api'), 'billing-api') };
}

async function withProject({ turns, now = TUESDAY_4PM, userDataDir }: { turns?: AcpTurn[]; now?: number; userDataDir?: string } = {}) {
  const { machine, checkout } = machineWith(turns);
  const main = await startMain({ machine, now, userDataDir, pingIntervalMs: HOUR });
  await waitFor(main.api, 'environments', ready);
  const project = await main.api.invoke('projects.link', { path: checkout });
  return { main, machine, project };
}

const summary = (projectId: number, change: Partial<ScheduleDraft> = {}): ScheduleDraft => ({
  name: 'Daily summary',
  prompt: 'Sum up the day',
  projectId,
  workingCopy: 'checkout',
  agent: 'OpenCode',
  approvalMode: 'supervised',
  days: EVERY_DAY as ScheduleDraft['days'],
  time: '17:00',
  ...change,
});

const scheduleOf = (list: Schedule[], id: number) => list.find((s) => s.id === id)!;
const published = async (main: MainHarness, id: number) => scheduleOf(await waitFor(main.api, 'schedules', () => true), id);

describe('a Schedule', () => {
  it('starts a Session with its prompt at its time, named after it and the date, and says when it runs next', async () => {
    const { main, project } = await withProject();

    const { id } = await main.api.invoke('schedules.create', summary(project.id));
    expect(await published(main, id)).toMatchObject({ name: 'Daily summary', paused: false, nextRunAt: at(22, 17) });

    await main.elapse(HOUR - 1000);
    expect(await main.api.invoke('sessions.list')).toEqual([]);
    await main.elapse(1000);

    const sessions = await waitFor(main.api, 'sessions', finishedRuns(id, 1));
    expect(sessions).toMatchObject([{ title: 'Daily summary, Dec 22', scheduleId: id, workingCopy: { kind: 'checkout' } }]);
    const items = await waitFor(main.api, 'transcript', (all) => all.length > 1, { sessionId: sessions[0]!.id });
    expect(items[0]).toMatchObject({ kind: 'user', text: 'Sum up the day' });
    expect(await published(main, id)).toMatchObject({ nextRunAt: at(23, 17), lastResult: { kind: 'started', at: at(22, 17), sessionId: sessions[0]!.id } });
  });

  it('keeps the time of day it was given when the machine changes time zone or its clock changes', async () => {
    const { TZ } = process.env;
    const machineZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    onTestFinished(() => {
      // On Windows, Node changes the zone when TZ is set, never when it is deleted.
      process.env.TZ = TZ ?? machineZone;
      if (TZ === undefined) delete process.env.TZ;
    });
    process.env.TZ = 'Europe/Paris';
    const { main, project } = await withProject({ now: Date.UTC(2027, 2, 27, 15) });
    const { id } = await main.api.invoke('schedules.create', summary(project.id));

    await main.elapse(HOUR);
    await waitFor(main.api, 'schedules', (list) => scheduleOf(list, id).nextRunAt === Date.UTC(2027, 2, 28, 15));

    process.env.TZ = 'America/New_York';
    await main.elapse(2 * 60_000);
    await waitFor(main.api, 'schedules', (list) => scheduleOf(list, id).nextRunAt === Date.UTC(2027, 2, 27, 21));
  });

  it('runs only on the days picked', async () => {
    const { main, project } = await withProject({ now: at(25, 18) });

    const { nextRunAt } = await main.api.invoke('schedules.create', summary(project.id, { days: [1, 2, 3, 4, 5] }));

    expect(nextRunAt).toBe(at(28, 17));
  });

  it('starts one late run for all those missed while Loom was closed', async () => {
    const userDataDir = tempDir('loom-schedules-');
    const { main, machine, project } = await withProject({ userDataDir });
    const { id } = await main.api.invoke('schedules.create', summary(project.id));
    await main.close();

    const later = await startMain({ machine, userDataDir, now: at(26, 9), pingIntervalMs: HOUR });

    const sessions = await waitFor(later.api, 'sessions', finishedRuns(id, 1));
    expect(sessions).toMatchObject([{ title: 'Daily summary, Dec 26' }]);
    await later.elapse(7 * HOUR);
    expect(runsOf(await later.api.invoke('sessions.list'), id)).toHaveLength(1);
    expect(await published(later, id)).toMatchObject({ nextRunAt: at(26, 17) });
  });

  it('waits for its Environment when it is not running at that time', async () => {
    const userDataDir = tempDir('loom-schedules-');
    const { main, machine, project } = await withProject({ userDataDir });
    const { id } = await main.api.invoke('schedules.create', summary(project.id));
    await main.close();
    const later = await startMain({ machine, userDataDir, now: at(22, 18), bridgePath: '/nonexistent/loom-bridge', pingIntervalMs: HOUR });
    await waitFor(later.api, 'environments', (envs) => envs.find((e) => e.id === 'native')?.state === 'failed');
    expect(await later.api.invoke('sessions.list')).toEqual([]);
    await expect(later.api.invoke('schedules.runNow', { id })).rejects.toThrow('Native is not connected.');

    later.setBridgePath(realBridgePath);
    await later.api.invoke('environments.start', { id: 'native' });

    await waitFor(later.api, 'sessions', finishedRuns(id, 1));
  });

  it('skips a run while the one before is still Working, and starts once it is Waiting', async () => {
    const { main, machine, project } = await withProject({ turns: [{ hold: 'first', chunks: ['Done.'] }, { chunks: ['Done.'] }] });
    const { id } = await main.api.invoke('schedules.create', summary(project.id, { time: '16:05' }));
    await main.elapse(5 * 60_000);
    await waitFor(main.api, 'sessions', (list) => runsOf(list, id).length === 1);
    await expect(main.api.invoke('schedules.runNow', { id })).rejects.toThrow('Daily summary is already running.');
    await main.api.invoke('schedules.edit', { id, ...summary(project.id, { time: '16:08' }) });

    await main.elapse(3 * 60_000);
    await waitFor(main.api, 'schedules', (list) => scheduleOf(list, id).lastResult?.kind === 'skipped');
    expect(await published(main, id)).toMatchObject({ lastResult: { kind: 'skipped', at: at(22, 16, 8) }, nextRunAt: at(23, 16, 8) });

    machine.release('first');
    await waitFor(main.api, 'sessions', finishedRuns(id, 1));
    await main.elapse(DAY);
    await waitFor(main.api, 'sessions', finishedRuns(id, 2));
  });

  it('starts late when the machine was asleep at that time', async () => {
    const { main, project } = await withProject();
    const { id } = await main.api.invoke('schedules.create', summary(project.id));

    main.clock.jumpTo(at(22, 20));
    await main.elapse(60_000);

    await waitFor(main.api, 'sessions', finishedRuns(id, 1));
  });

  it('goes on at its time once a clock set far ahead is put right', async () => {
    const { main, project } = await withProject();
    const { id } = await main.api.invoke('schedules.create', summary(project.id));
    main.clock.jumpTo(at(22, 16) + 40 * DAY);
    await main.elapse(60_000);
    await waitFor(main.api, 'sessions', finishedRuns(id, 1));

    main.clock.jumpTo(at(23, 16));
    await main.elapse(HOUR);

    await waitFor(main.api, 'sessions', finishedRuns(id, 2));
  });

  it('starts while an earlier run the user went on with is Working, once the last one is Waiting', async () => {
    const { main, machine, project } = await withProject({ turns: [{ chunks: ['Done.'] }, { hold: 'more', chunks: ['More.'] }] });
    const { id } = await main.api.invoke('schedules.create', summary(project.id, { time: '16:05' }));
    const first = await main.api.invoke('schedules.runNow', { id });
    await waitFor(main.api, 'sessions', finishedRuns(id, 1));
    await main.api.invoke('schedules.runNow', { id });
    await waitFor(main.api, 'sessions', finishedRuns(id, 2));
    await main.api.invoke('sessions.send', { id: first.id, prompt: 'Go on' });
    await waitFor(main.api, 'sessions', (list) => list.some((s) => s.id === first.id && s.status === 'working'));

    await main.elapse(5 * 60_000);

    await waitFor(main.api, 'sessions', (list) => runsOf(list, id).length === 3);
    machine.release('more');
    await waitFor(main.api, 'sessions', finishedRuns(id, 3));
  });

  it.skipIf(process.platform === 'win32')('starts again at the next start when Loom quit before its worktree was made', async () => {
    const userDataDir = tempDir('loom-schedules-');
    const { main, machine, project } = await withProject({ userDataDir });
    const marker = join(tempDir('loom-hook-'), 'fetching');
    const slow = join(tempDir('loom-hook-'), 'upload-pack');
    writeFileSync(slow, `#!/bin/sh\n/usr/bin/touch '${marker}'\nexec /usr/bin/sleep 60\n`, { mode: 0o755 });
    git(project.checkout.path, 'config', 'remote.origin.uploadpack', slow);
    const { id } = await main.api.invoke('schedules.create', summary(project.id, { workingCopy: 'worktree' }));
    main.clock.advance(HOUR);
    await until(() => existsSync(marker));
    expect(await main.api.invoke('sessions.list')).toMatchObject([{ status: 'working' }]);
    await main.close();
    git(project.checkout.path, 'config', '--unset', 'remote.origin.uploadpack');

    const later = await startMain({ machine, userDataDir, now: at(22, 18), pingIntervalMs: HOUR });

    const sessions = await waitFor(later.api, 'sessions', finishedRuns(id, 1));
    expect(sessions).toHaveLength(1);
    expect(existsSync(join(sessions[0]!.workingCopy.path, '.git'))).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('keeps its run for when its Environment is back, if it stopped answering without Loom knowing yet', async () => {
    const { main, project } = await withProject();
    const { id } = await main.api.invoke('schedules.create', summary(project.id));
    const bridge = main.bridge();
    bridge.kill('SIGSTOP');
    onTestFinished(() => void bridge.kill('SIGKILL'));

    main.clock.jumpTo(at(22, 17));
    main.clock.advance(60_000);
    await new Promise((resolve) => setImmediate(resolve));
    main.clock.advance(20_000);
    await new Promise((resolve) => setImmediate(resolve));
    expect(await main.api.invoke('sessions.list')).toEqual([]);
    bridge.kill('SIGKILL');
    await waitFor(main.api, 'environments', (envs) => envs.find((e) => e.id === 'native')?.state !== 'connected');
    main.clock.advance(1_000);

    await waitFor(main.api, 'sessions', finishedRuns(id, 1));
  });

  it("stays paused, and keeps its own choices when the Project's defaults change, across a restart", async () => {
    const userDataDir = tempDir('loom-schedules-');
    const { main, machine, project } = await withProject({ userDataDir });
    const { id } = await main.api.invoke('schedules.create', summary(project.id, { model: 'opencode/pulse-free' }));
    await main.api.invoke('schedules.setPaused', { id, paused: true });
    await main.api.invoke('projects.edit', { id: project.id, defaultAgent: 'Claude Code', defaultWorkingCopy: 'worktree' });
    await main.close();

    const later = await startMain({ machine, userDataDir, now: at(24, 9), pingIntervalMs: HOUR });

    expect(await published(later, id)).toEqual({ ...summary(project.id, { model: 'opencode/pulse-free' }), days: [1, 2, 3, 4, 5, 6, 0], id, paused: true });
  });

  it('drops the runs that come due while paused, and waits for the next one once resumed', async () => {
    const { main, project } = await withProject();
    const { id } = await main.api.invoke('schedules.create', summary(project.id));

    await main.api.invoke('schedules.setPaused', { id, paused: true });
    expect(await published(main, id)).not.toHaveProperty('nextRunAt');
    await main.elapse(2 * HOUR);
    await main.api.invoke('schedules.setPaused', { id, paused: false });
    await main.elapse(HOUR);

    expect(await main.api.invoke('sessions.list')).toEqual([]);
    expect(await published(main, id)).toMatchObject({ paused: false, nextRunAt: at(23, 17) });
  });

  it('runs at once when asked, paused or not, without moving the next run', async () => {
    const { main, project } = await withProject();
    const { id } = await main.api.invoke('schedules.create', summary(project.id));

    await main.api.invoke('schedules.runNow', { id });
    await waitFor(main.api, 'sessions', finishedRuns(id, 1));
    expect(await published(main, id)).toMatchObject({ nextRunAt: at(22, 17) });

    await main.api.invoke('schedules.setPaused', { id, paused: true });
    await main.api.invoke('schedules.runNow', { id });
    await waitFor(main.api, 'sessions', finishedRuns(id, 2));
  });

  it('does not run at once when its time is moved to one already past today', async () => {
    const { main, project } = await withProject();
    const { id } = await main.api.invoke('schedules.create', summary(project.id));

    const { nextRunAt } = await main.api.invoke('schedules.edit', { id, ...summary(project.id, { time: '09:00' }) });

    expect(nextRunAt).toBe(at(23, 9));
    expect(await main.api.invoke('sessions.list')).toEqual([]);
  });

  it('gives each run in a new worktree a branch named after it and the date', async () => {
    const { main, project } = await withProject();
    const { id } = await main.api.invoke('schedules.create', summary(project.id, { workingCopy: 'worktree' }));

    await main.api.invoke('schedules.runNow', { id });
    await waitFor(main.api, 'sessions', finishedRuns(id, 1));
    await main.api.invoke('schedules.runNow', { id });

    const sessions = await waitFor(main.api, 'sessions', finishedRuns(id, 2));
    expect(sessions.map((s) => s.branch).sort()).toEqual(['loom/daily-summary-2026-12-22', 'loom/daily-summary-2026-12-22-2']);
  });

  it('keeps a failed setup as its last result across a restart, and still runs next time', async () => {
    const userDataDir = tempDir('loom-schedules-');
    const { main, machine, project } = await withProject({ userDataDir });
    writeFileSync(join(machine.home, 'loom'), 'in the way of the worktrees');
    const { id } = await main.api.invoke('schedules.create', summary(project.id, { workingCopy: 'worktree' }));

    await main.elapse(HOUR);
    const [failed] = await waitFor(main.api, 'sessions', (list) => runsOf(list, id).some((s) => s.waitingReason === 'error'));
    await waitFor(main.api, 'schedules', (list) => scheduleOf(list, id).lastResult?.kind === 'failed');
    const lastResult = { kind: 'failed', at: at(22, 17), sessionId: failed!.id, error: failed!.error };
    expect(await published(main, id)).toMatchObject({ lastResult, nextRunAt: at(23, 17) });
    await main.close();

    const again = await startMain({ machine, userDataDir, now: at(22, 18), pingIntervalMs: HOUR });
    expect(await published(again, id)).toMatchObject({ lastResult, nextRunAt: at(23, 17) });
  });

  it('says why no Session could start', async () => {
    const { main, project } = await withProject();
    const { id } = await main.api.invoke('schedules.create', summary(project.id));
    await main.api.invoke('settings.setAgentOn', { agent: 'OpenCode', on: false });

    await main.elapse(HOUR);

    await waitFor(main.api, 'schedules', (list) => scheduleOf(list, id).lastResult?.kind === 'failed');
    expect(await published(main, id)).toMatchObject({ lastResult: { error: 'OpenCode is turned off in Settings.' }, nextRunAt: at(23, 17) });
  });

  it("runs on the Project's default model when its own is no longer offered, and says so in the Session", async () => {
    const { main, project } = await withProject();
    await main.api.invoke('projects.edit', { id: project.id, defaultAgent: 'OpenCode', defaultModel: { model: 'opencode/pulse-free' } });
    const { id } = await main.api.invoke('schedules.create', summary(project.id, { model: 'anthropic/retired' }));

    await main.api.invoke('schedules.runNow', { id });

    const [run] = await waitFor(main.api, 'sessions', finishedRuns(id, 1));
    expect(run).toMatchObject({ model: 'opencode/pulse-free' });
    const items = await waitFor(main.api, 'transcript', (all) => all.length > 1, { sessionId: run!.id });
    expect(items.slice(0, 2)).toMatchObject([{ kind: 'model-gone', model: 'anthropic/retired', used: 'Pulse Free' }, { kind: 'user' }]);
  });

  it('leaves its Sessions when it is deleted', async () => {
    const { main, project } = await withProject();
    const { id } = await main.api.invoke('schedules.create', summary(project.id));
    await main.api.invoke('schedules.runNow', { id });
    await waitFor(main.api, 'sessions', finishedRuns(id, 1));

    await main.api.invoke('schedules.delete', { id });

    expect(await waitFor(main.api, 'schedules', () => true)).toEqual([]);
    const [kept] = await main.api.invoke('sessions.list');
    expect(kept).toMatchObject({ title: 'Daily summary, Dec 22', status: 'waiting' });
    expect(kept).not.toHaveProperty('scheduleId');
    await main.elapse(2 * HOUR);
    expect(await main.api.invoke('sessions.list')).toHaveLength(1);
  });

  it('goes with its Project when that is removed', async () => {
    const { main, project } = await withProject();
    await main.api.invoke('schedules.create', summary(project.id));

    await main.api.invoke('projects.remove', { id: project.id });

    expect(await waitFor(main.api, 'schedules', () => true)).toEqual([]);
  });

  it('needs a name, a prompt, a day and a time', async () => {
    const { main, project } = await withProject();
    const creating = (change: Partial<ScheduleDraft>) => main.api.invoke('schedules.create', summary(project.id, change));

    await expect(creating({ name: ' ' })).rejects.toThrow('A Schedule needs a name.');
    await expect(creating({ prompt: ' ' })).rejects.toThrow('A prompt needs some text.');
    await expect(creating({ days: [] })).rejects.toThrow('Pick at least one day.');
    await expect(creating({ time: '25:00' })).rejects.toThrow('A Schedule needs a time of day.');
  });
});

describe.skipIf(process.platform === 'win32')('a Schedule whose Subscription limit is used up', () => {
  it('holds its run until the limit resets', async () => {
    const resetsAt = at(22, 18, 30);
    const usage = { fiveHour: { utilization: 1, resetsAt: resetsAt / 1000 } };
    const machine = tempMachine();
    machine.installClaude({
      version: '2.1.332',
      signedIn: true,
      acp: { turns: [{ chunks: ['Fixed.', { update: { sessionUpdate: 'usage_update', used: 1, size: 200_000, _meta: { '_claude/rateLimit': { status: 'allowed', unifiedWindows: { five_hour: usage.fiveHour } } } } }] }, { chunks: ['Done.'] }] },
    });
    const main = await startMain({ machine, now: TUESDAY_4PM, pingIntervalMs: HOUR });
    await waitFor(main.api, 'environments', claudeReady);
    const project = await main.api.invoke('projects.link', { path: machine.gitRepo('billing-api') });
    await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Fix the total' });
    await waitFor(main.api, 'subscriptionLimits', (all) => all[0]?.fiveHour?.used === 1);
    const { id } = await main.api.invoke('schedules.create', summary(project.id, { agent: 'Claude Code' }));

    await main.elapse(HOUR);
    await waitFor(main.api, 'schedules', (list) => scheduleOf(list, id).heldUntil === resetsAt + 30_000);
    await main.elapse(90 * 60_000);
    expect(runsOf(await main.api.invoke('sessions.list'), id)).toEqual([]);

    await main.elapse(30_000);
    await waitFor(main.api, 'sessions', finishedRuns(id, 1));
    expect(await published(main, id)).not.toHaveProperty('heldUntil');
  });

  it("holds a run on the agent's default model when that is Fable and its own limit is used up", async () => {
    const resetsAt = at(24, 8);
    const machine = tempMachine();
    machine.installClaude({
      version: '2.1.332',
      signedIn: true,
      acp: {
        models: [{ value: 'claude-fable-5', name: 'Fable 5' }],
        turns: [{ chunks: ['Fixed.', { update: { sessionUpdate: 'usage_update', used: 1, size: 200_000, _meta: { '_claude/rateLimit': { status: 'allowed', unifiedWindows: { seven_day_overage_included: { utilization: 1, resetsAt: resetsAt / 1000 } } } } } }] }],
      },
    });
    const main = await startMain({ machine, now: TUESDAY_4PM, pingIntervalMs: HOUR });
    await waitFor(main.api, 'environments', claudeReady);
    const project = await main.api.invoke('projects.link', { path: machine.gitRepo('billing-api') });
    await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Fix the total' });
    await waitFor(main.api, 'subscriptionLimits', (all) => all[0]?.fableWeekly?.used === 1);
    const { id } = await main.api.invoke('schedules.create', summary(project.id, { agent: 'Claude Code' }));

    await main.elapse(HOUR);

    await waitFor(main.api, 'schedules', (list) => scheduleOf(list, id).heldUntil === resetsAt + 30_000);
    expect(runsOf(await main.api.invoke('sessions.list'), id)).toEqual([]);
  });
});
