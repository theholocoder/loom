import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EnvironmentStatus, Session } from '../../src/shared/api';
import { LIMITS_POLL_MS } from '../../src/main/usage/limits-poll';
import { startMain, tempDir, tempMachine, until, waitFor, type AcpTurn, type MainHarness } from './harness';

const windows = process.platform === 'win32';
const MINUTE = 60_000;
const NOW = Date.UTC(2026, 11, 4, 14, 10);
const FIVE_HOUR_RESET = '2026-12-04T16:25:00+00:00';
const WEEKLY_RESET = '2026-12-07T08:00:00+00:00';

const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.find((a) => a.name === 'Claude Code')?.state === 'ready';
const finished = (id: number) => (sessions: Session[]) => sessions.some((s) => s.id === id && s.status === 'waiting');

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

async function usageEndpoint(token: string) {
  const endpoint = { asked: 0, fiveHour: 19, weekly: 14, fable: 3.5 as number | undefined, refusal: undefined as Record<string, string> | undefined };
  const server = createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end();
      return;
    }
    endpoint.asked++;
    if (endpoint.refusal) {
      res.writeHead(429, endpoint.refusal).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        five_hour: { utilization: endpoint.fiveHour, resets_at: FIVE_HOUR_RESET },
        seven_day: { utilization: endpoint.weekly, resets_at: WEEKLY_RESET },
        seven_day_opus: null,
        limits: [
          { kind: 'session', group: 'session', percent: endpoint.fiveHour, resets_at: FIVE_HOUR_RESET, scope: null },
          { kind: 'weekly_all', group: 'weekly', percent: endpoint.weekly, resets_at: WEEKLY_RESET, scope: null },
          ...(endpoint.fable === undefined ? [] : [{ kind: 'weekly_scoped', group: 'weekly', percent: Math.round(endpoint.fable), percent_precise: endpoint.fable, resets_at: WEEKLY_RESET, scope: { model: { id: null, display_name: 'Fable' }, surface: null } }]),
        ],
      }),
    );
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { endpoint, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/oauth/usage` };
}

async function withClaudeCode(billing: { subscriptionType?: string }, turns: AcpTurn[] = [{ chunks: ['Fixed.'] }]) {
  const machine = tempMachine();
  machine.installClaude({ version: '2.1.332', signedIn: true, billing, acp: { turns } });
  const { endpoint, url } = await usageEndpoint('sk-ant-oat-team');
  machine.signInClaudeAi('sk-ant-oat-team', url);
  const checkout = machine.gitRepo('billing-api');
  const userDataDir = tempDir('loom-limits-poll-');
  const first = await startMain({ readUsage: true, machine, userDataDir, now: NOW });
  await waitFor(first.api, 'environments', ready);
  const project = await first.api.invoke('projects.link', { path: checkout });
  const { id } = await first.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Fix the total' });
  await waitFor(first.api, 'sessions', finished(id));
  await first.close();
  endpoint.asked = 0;
  const start = (now: number) => startMain({ readUsage: true, machine, userDataDir, now });
  const main = await start(NOW);
  await waitFor(main.api, 'environments', ready);
  const restart = async (running: MainHarness) => {
    await running.close();
    return start(running.clock.now() + MINUTE);
  };
  return { main, id, endpoint, machine, restart };
}

const reporting = (unifiedWindows: Record<string, unknown>): AcpTurn => ({
  chunks: ['Fixed.', { update: { sessionUpdate: 'usage_update', used: 30000, size: 200000, _meta: { '_claude/rateLimit': { unifiedWindows } } } }],
});

async function elapsePolls(main: MainHarness, minutes: number): Promise<void> {
  for (let passed = 0; passed < minutes * MINUTE; passed += LIMITS_POLL_MS) await main.elapse(LIMITS_POLL_MS);
}

async function refusedOnce(refusal: Record<string, string>) {
  const { main, endpoint } = await withClaudeCode({ subscriptionType: 'team' });
  await waitFor(main.api, 'subscriptionLimits', (all) => all.length > 0);
  endpoint.refusal = refusal;
  await elapsePolls(main, 10);
  expect(endpoint.asked).toBe(2);
  endpoint.asked = 0;
  return { main, endpoint };
}

describe.skipIf(windows)("Claude Code's subscription limits, asked every ten minutes", () => {
  it("are what Claude Code's /usage shows, as soon as Loom connects to an Environment with a Claude Code Session not archived and a subscription", async () => {
    const { main, endpoint } = await withClaudeCode({ subscriptionType: 'team' });

    expect(await waitFor(main.api, 'subscriptionLimits', (all) => all.length > 0)).toEqual([
      { agent: 'Claude Code', environmentId: 'native', fiveHour: { used: 0.19, resetsAt: Date.parse(FIVE_HOUR_RESET) }, weekly: { used: 0.14, resetsAt: Date.parse(WEEKLY_RESET) }, fableWeekly: { used: 0.035, resetsAt: Date.parse(WEEKLY_RESET) } },
    ]);

    endpoint.fiveHour = 42;
    await main.elapse(LIMITS_POLL_MS);
    await waitFor(main.api, 'subscriptionLimits', (all) => all[0]?.fiveHour?.used === 0.42);
  });

  it("keep the Fable limit when a run on another model reports without it, until the endpoint's answer has none", async () => {
    const withoutFable = reporting({ five_hour: { utilization: 0.25, resetsAt: Date.parse(FIVE_HOUR_RESET) / 1000 }, seven_day: { utilization: 0.15, resetsAt: Date.parse(WEEKLY_RESET) / 1000 } });
    const { main, id, endpoint } = await withClaudeCode({ subscriptionType: 'team' }, [withoutFable, withoutFable]);
    await waitFor(main.api, 'subscriptionLimits', (all) => all[0]?.fableWeekly?.used === 0.035);

    await main.api.invoke('sessions.send', { id, prompt: 'Again' });
    expect(await waitFor(main.api, 'subscriptionLimits', (all) => all[0]?.fiveHour?.used === 0.25)).toEqual([
      { agent: 'Claude Code', environmentId: 'native', fiveHour: { used: 0.25, resetsAt: Date.parse(FIVE_HOUR_RESET) }, weekly: { used: 0.15, resetsAt: Date.parse(WEEKLY_RESET) }, fableWeekly: { used: 0.035, resetsAt: Date.parse(WEEKLY_RESET) } },
    ]);

    endpoint.fable = undefined;
    await main.elapse(LIMITS_POLL_MS);
    const [polled] = await waitFor(main.api, 'subscriptionLimits', (all) => all[0]?.fiveHour?.used === 0.19);
    expect(polled).not.toHaveProperty('fableWeekly');
  });

  it('are shown as last known after a restart, until the endpoint answers again', async () => {
    const { main, endpoint, restart } = await withClaudeCode({ subscriptionType: 'team' });
    const known = await waitFor(main.api, 'subscriptionLimits', (all) => all[0]?.fableWeekly?.used === 0.035);

    endpoint.refusal = {};
    endpoint.asked = 0;
    const restarted = await restart(main);
    expect(await waitFor(restarted.api, 'subscriptionLimits', () => true)).toEqual(known);
    await waitFor(restarted.api, 'environments', ready);
    await until(() => endpoint.asked > 0);
    expect(await waitFor(restarted.api, 'subscriptionLimits', () => true)).toEqual(known);

    endpoint.refusal = undefined;
    endpoint.fable = 50;
    await elapsePolls(restarted, 20);
    await waitFor(restarted.api, 'subscriptionLimits', (all) => all[0]?.fableWeekly?.used === 0.5);
  });

  it('are kept from the runs of a login that names no plan, across polls and a restart', async () => {
    const { main, restart } = await withClaudeCode({}, [reporting({ seven_day_overage_included: { utilization: 0.5, resetsAt: Date.parse(WEEKLY_RESET) / 1000 } })]);
    const reported = [{ agent: 'Claude Code', environmentId: 'native', fableWeekly: { used: 0.5, resetsAt: Date.parse(WEEKLY_RESET) } }];

    await elapsePolls(main, 20);
    expect(await waitFor(main.api, 'subscriptionLimits', () => true)).toEqual(reported);
    const restarted = await restart(main);
    await waitFor(restarted.api, 'environments', ready);
    await elapsePolls(restarted, 20);
    expect(await waitFor(restarted.api, 'subscriptionLimits', () => true)).toEqual(reported);
  });

  it('are forgotten once Claude Code is billed through the API', async () => {
    const { main, machine, restart } = await withClaudeCode({ subscriptionType: 'team' });
    await waitFor(main.api, 'subscriptionLimits', (all) => all.length > 0);

    machine.installClaude({ version: '2.1.332', signedIn: true, billing: {}, acp: { turns: [] } });
    const billedByApi = await restart(main);
    await waitFor(billedByApi.api, 'subscriptionLimits', (all) => all.length === 0);
    const again = await restart(billedByApi);
    expect(await waitFor(again.api, 'subscriptionLimits', () => true)).toEqual([]);
  });

  it('are no longer asked once every Claude Code Session is archived', async () => {
    const { main, id, endpoint } = await withClaudeCode({ subscriptionType: 'team' });
    await until(() => endpoint.asked > 0);

    await main.api.invoke('sessions.archive', { id });
    const asked = endpoint.asked;
    await main.elapse(2 * LIMITS_POLL_MS);
    expect(endpoint.asked).toBe(asked);
  });

  it('are never asked when Claude Code is billed through the API', async () => {
    const { main, endpoint } = await withClaudeCode({});
    await main.elapse(2 * LIMITS_POLL_MS);
    expect(endpoint.asked).toBe(0);
    expect(await waitFor(main.api, 'subscriptionLimits', () => true)).toEqual([]);
  });
});

describe.skipIf(windows)("Claude Code's subscription limits, refused with a 429", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('are asked again after a wait that doubles up to an hour, and every ten minutes again after an answer', async () => {
    const { main, endpoint } = await refusedOnce({});
    for (const wait of [20, 40, 60, 60]) {
      endpoint.asked = 0;
      await elapsePolls(main, wait - 10);
      expect(endpoint.asked).toBe(0);
      await elapsePolls(main, 10);
      expect(endpoint.asked).toBe(1);
    }

    endpoint.refusal = undefined;
    endpoint.asked = 0;
    await elapsePolls(main, 60);
    expect(endpoint.asked).toBe(1);
    await elapsePolls(main, 10);
    expect(endpoint.asked).toBe(2);

    endpoint.refusal = {};
    await elapsePolls(main, 10);
    expect(endpoint.asked).toBe(3);
    await elapsePolls(main, 10);
    expect(endpoint.asked).toBe(3);
    await elapsePolls(main, 10);
    expect(endpoint.asked).toBe(4);
  }, 60_000);

  it('are asked again once the Retry-After the endpoint sent has passed', async () => {
    const { main, endpoint } = await refusedOnce({ 'retry-after': String(95 * 60) });
    await elapsePolls(main, 90);
    expect(endpoint.asked).toBe(0);
    await elapsePolls(main, 10);
    expect(endpoint.asked).toBe(1);
  }, 60_000);

  it('are not asked when the Environment connects again before the wait is over', async () => {
    const { main, endpoint } = await refusedOnce({});
    const bridge = main.bridge();
    const exited = new Promise((resolve) => bridge.once('exit', resolve));
    bridge.kill();
    await exited;
    await waitFor(main.api, 'environments', (envs) => envs.find((e) => e.id === 'native')?.state !== 'connected');
    main.clock.advance(1_000);
    await waitFor(main.api, 'environments', ready);
    await main.elapse(1_000);
    expect(endpoint.asked).toBe(0);
  });

  it('stay what they were last known to be, and nothing is reported', async () => {
    const logged = [vi.spyOn(console, 'error'), vi.spyOn(console, 'warn')];
    const { main } = await refusedOnce({});
    expect(await waitFor(main.api, 'subscriptionLimits', () => true)).toMatchObject([{ fiveHour: { used: 0.19 }, weekly: { used: 0.14 } }]);
    expect(logged.flatMap((spy) => spy.mock.calls).filter(([message]) => String(message).includes('subscription limits'))).toEqual([]);
  });
});
