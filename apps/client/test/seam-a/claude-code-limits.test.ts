import { describe, expect, it } from 'vitest';
import type { EnvironmentStatus, Session } from '../../src/shared/api';
import { startMain, tempMachine, waitFor, type AcpTurn } from './harness';

const windows = process.platform === 'win32';
const NOW = Date.UTC(2026, 11, 4, 14, 10);
const FIVE_HOUR_RESET = Date.UTC(2026, 11, 4, 16, 25) / 1000;
const WEEKLY_RESET = Date.UTC(2026, 11, 7, 8, 0) / 1000;

const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.find((a) => a.name === 'Claude Code')?.state === 'ready';
const finished = (id: number) => (sessions: Session[]) => sessions.some((s) => s.id === id && s.status === 'waiting');

const rateLimited = (rateLimit: unknown) => ({ update: { sessionUpdate: 'usage_update', used: 30000, size: 200000, _meta: { '_claude/rateLimit': rateLimit } } });

async function withClaudeCode(turns: AcpTurn[]) {
  const machine = tempMachine();
  machine.installClaude({ version: '2.1.332', signedIn: true, acp: { turns } });
  const checkout = machine.gitRepo('billing-api');
  const main = await startMain({ machine, now: NOW });
  await waitFor(main.api, 'environments', ready);
  const project = await main.api.invoke('projects.link', { path: checkout });
  const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Fix the total' });
  await waitFor(main.api, 'sessions', finished(id));
  return { main, id };
}

describe.skipIf(windows)("Claude Code's subscription limits", () => {
  it('are the 5-hour, weekly and Fable windows Claude Code last reported, for its Environment', async () => {
    const { main } = await withClaudeCode([
      {
        chunks: [
          'Fixed.',
          rateLimited({
            status: 'allowed',
            rateLimitType: 'five_hour',
            utilization: 0.71,
            unifiedWindows: {
              five_hour: { utilization: 0.71, resetsAt: FIVE_HOUR_RESET, status: 'allowed_warning' },
              seven_day: { utilization: 0.34, resetsAt: WEEKLY_RESET, status: 'allowed' },
              seven_day_overage_included: { utilization: 0.58, resetsAt: WEEKLY_RESET },
            },
          }),
        ],
      },
    ]);

    const limits = await waitFor(main.api, 'subscriptionLimits', (all) => all.length > 0);

    expect(limits).toEqual([
      {
        agent: 'Claude Code',
        environmentId: 'native',
        fiveHour: { used: 0.71, resetsAt: FIVE_HOUR_RESET * 1000 },
        weekly: { used: 0.34, resetsAt: WEEKLY_RESET * 1000 },
        fableWeekly: { used: 0.58, resetsAt: WEEKLY_RESET * 1000 },
      },
    ]);
  });

  it('keep a window the latest report leaves out, and ignore a report with none it can read', async () => {
    const { main, id } = await withClaudeCode([
      { chunks: ['Fixed.', rateLimited({ unifiedWindows: { five_hour: { utilization: 0.2, resetsAt: FIVE_HOUR_RESET }, seven_day_overage_included: { utilization: 0.5, resetsAt: WEEKLY_RESET } } })] },
      { chunks: ['Again.', rateLimited({ unifiedWindows: { five_hour: { utilization: 0.4, resetsAt: FIVE_HOUR_RESET } } })] },
      { chunks: ['Once more.', rateLimited({ status: 'allowed', unifiedWindows: { five_hour: { utilization: 'lots' } } })] },
    ]);
    await main.api.invoke('sessions.send', { id, prompt: 'Again' });
    await waitFor(main.api, 'subscriptionLimits', (all) => all[0]?.fiveHour?.used === 0.4);
    await main.api.invoke('sessions.send', { id, prompt: 'Once more' });
    await waitFor(main.api, 'sessions', finished(id));

    expect(await waitFor(main.api, 'subscriptionLimits', () => true)).toEqual([
      { agent: 'Claude Code', environmentId: 'native', fiveHour: { used: 0.4, resetsAt: FIVE_HOUR_RESET * 1000 }, fableWeekly: { used: 0.5, resetsAt: WEEKLY_RESET * 1000 } },
    ]);
  });
});
