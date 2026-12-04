import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { EnvironmentStatus, Session } from '../../src/shared/api';
import { LIMITS_POLL_MS } from '../../src/main/usage/limits-poll';
import { startMain, tempDir, tempMachine, until, waitFor } from './harness';

const windows = process.platform === 'win32';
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
  const endpoint = { asked: 0, fiveHour: 19, weekly: 14 };
  const server = createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end();
      return;
    }
    endpoint.asked++;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ five_hour: { utilization: endpoint.fiveHour, resets_at: FIVE_HOUR_RESET }, seven_day: { utilization: endpoint.weekly, resets_at: WEEKLY_RESET }, seven_day_opus: null }));
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { endpoint, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/oauth/usage` };
}

async function withClaudeCode(billing: { subscriptionType?: string }) {
  const machine = tempMachine();
  machine.installClaude({ version: '2.1.332', signedIn: true, billing, acp: { turns: [{ chunks: ['Fixed.'] }] } });
  const { endpoint, url } = await usageEndpoint('sk-ant-oat-team');
  machine.signInClaudeAi('sk-ant-oat-team', url);
  const checkout = machine.gitRepo('billing-api');
  const userDataDir = tempDir('loom-limits-poll-');
  const first = await startMain({ machine, userDataDir, now: NOW });
  await waitFor(first.api, 'environments', ready);
  const project = await first.api.invoke('projects.link', { path: checkout });
  const { id } = await first.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Fix the total' });
  await waitFor(first.api, 'sessions', finished(id));
  await first.close();
  endpoint.asked = 0;
  const main = await startMain({ machine, userDataDir, now: NOW });
  await waitFor(main.api, 'environments', ready);
  return { main, id, endpoint };
}

describe.skipIf(windows)("Claude Code's subscription limits, asked every two minutes", () => {
  it("are what Claude Code's /usage shows, as soon as Loom connects to an Environment with a Claude Code Session not archived and a subscription", async () => {
    const { main, endpoint } = await withClaudeCode({ subscriptionType: 'team' });

    expect(await waitFor(main.api, 'subscriptionLimits', (all) => all.length > 0)).toEqual([
      { agent: 'Claude Code', environmentId: 'native', fiveHour: { used: 0.19, resetsAt: Date.parse(FIVE_HOUR_RESET) }, weekly: { used: 0.14, resetsAt: Date.parse(WEEKLY_RESET) } },
    ]);

    endpoint.fiveHour = 42;
    await main.elapse(LIMITS_POLL_MS);
    await waitFor(main.api, 'subscriptionLimits', (all) => all[0]?.fiveHour?.used === 0.42);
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
