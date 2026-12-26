import { connected, startMain, waitFor, type Machine } from './harness';
import type { ForgeAccount } from '../../src/shared/api';

export const github: ForgeAccount = { kind: 'github', host: 'github.com', user: 'octocat', environmentId: 'native' };
export const gitlab: ForgeAccount = { kind: 'gitlab', host: 'gitlab.example.org', user: 'octocat', environmentId: 'native' };

export async function startConnected(machine: Machine) {
  const main = await startMain({ machine });
  await waitFor(main.api, 'environments', connected);
  return main;
}
