import type { Updater } from '../../src/main/updates';
import { ready, signedIn } from './looms-at-work';
import { startMain, tempMachine, waitFor, type AcpTurn, type Machine } from './harness';
import { cableTo } from './loopback-links';

export type RunningLoom = Awaited<ReturnType<typeof loom>>;

export async function loom(name: string, { turns = [], updater, machine = tempMachine(), checkout = machine.gitRepo('billing-api'), userDataDir, port = 0 }: { turns?: AcpTurn[]; updater?: Updater; machine?: Machine; checkout?: string; userDataDir?: string; port?: number } = {}) {
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns } });
  const main = await startMain({ machine, linking: { port }, updater, userDataDir });
  await waitFor(main.ownApi, 'environments', ready);
  await main.api.invoke('machines.renameThis', { name });
  const known = (await main.ownApi.invoke('projects.list')).find((project) => project.checkout.path === checkout);
  return { ...main, checkout, project: known ?? (await main.ownApi.invoke('projects.link', { path: checkout })) };
}

export async function link(from: RunningLoom, to: RunningLoom) {
  await to.api.invoke('machines.setAccess', { on: true });
  await to.api.invoke('machines.newCode');
  const { access } = await waitFor(to.api, 'machines', ({ access }) => access.code !== null);
  const cable = await cableTo(access.port);
  await from.api.invoke('machines.link', { address: cable.address, code: access.code!.code, reachesThis: false });
  const { linked } = await waitFor(from.api, 'machines', ({ linked }) => linked.at(-1)?.link?.state === 'connected');
  await waitFor(from.api, 'projects', (list) => list.length > 1);
  return { number: linked.at(-1)!.number, port: access.port, cable };
}
