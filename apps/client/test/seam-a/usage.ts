import { startMain, tempMachine, WAIT_MS, waitFor, waitWithin, type AcpTurn, type MainHarness, type Machine } from './harness';
import type { EnvironmentStatus, Session } from '../../src/shared/api';

export const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready') === true;
export const signedIn = [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }];
export const models = [
  { providerID: 'anthropic', id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', context: 200_000 },
  { providerID: 'anthropic', id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', context: 200_000 },
];

export const DAY_MS = 24 * 60 * 60_000;

export function machineWith(turns: AcpTurn[]): { machine: Machine; checkout: string } {
  const machine = tempMachine();
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, models, acp: { turns } });
  const { checkout } = machine.setUp('loom', (m) => {
    const checkout = m.gitRepo('loom');
    m.commit(checkout, 'README.md', '# loom\n');
    return { checkout };
  });
  return { machine, checkout };
}

export async function start(machine: Machine, checkout: string, options: { now?: number; userDataDir?: string } = {}) {
  const main = await startMain({ readUsage: true, machine, ...options });
  await waitFor(main.api, 'environments', ready);
  const project = await main.api.invoke('projects.link', { path: checkout });
  return { main, project };
}

export const session = (id: number, check: (s: Session) => boolean) => (sessions: Session[]) => {
  const found = sessions.find((s) => s.id === id);
  return !!found && check(found);
};

export const waiting = (main: MainHarness, id: number) => waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));

export const SONNET = { providerID: 'anthropic', id: 'claude-sonnet-5-5' };

export const HAIKU = { providerID: 'anthropic', id: 'claude-haiku-5-5' };

export function recordsMachine(turns: AcpTurn[], sessionList = true): { machine: Machine; checkout: string } {
  const machine = tempMachine();
  machine.installOpencode({ version: 'opencode v2.4.2', integrations: signedIn, models, sessionList, acp: { turns } });
  const { checkout } = machine.setUp('loom', (m) => {
    const checkout = m.gitRepo('loom');
    m.commit(checkout, 'README.md', '# loom\n');
    return { checkout };
  });
  return { machine, checkout };
}

export const startNow = (machine: Machine, checkout: string, options: { userDataDir?: string } = {}) => start(machine, checkout, { now: Date.now(), ...options });

export function todayAtNoon(): number {
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  return noon.getTime();
}

export const caughtUpWithRealTime = (main: MainHarness) => main.elapse(Math.max(0, Date.now() - main.clock.now()));

export async function settled(main: MainHarness, days: 7 | 30 | 90 = 7, waitMs = WAIT_MS) {
  await main.api.invoke('usage.read');
  await waitWithin(waitMs, main.api, 'usage', (u) => !u.counting);
  return main.api.invoke('usage.dashboard', { days });
}
