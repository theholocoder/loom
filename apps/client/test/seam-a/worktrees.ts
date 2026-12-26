import { git, signedIn, tempMachine, type AcpTurn, type Machine } from './harness';

export function machineWithClone(turns: AcpTurn[] = [], defaultBranch = 'main'): { machine: Machine; origin: string; checkout: string } {
  const machine = tempMachine();
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns } });
  const origin = machine.gitOrigin('billing-api', defaultBranch);
  return { machine, origin, checkout: machine.gitClone(origin, 'billing-api') };
}

export function pushedByOthers(machine: Machine, origin: string, branch = 'main'): string {
  const other = machine.gitClone(origin, `other-${Math.random().toString(36).slice(2)}`);
  const commit = machine.commit(other, 'CHANGELOG.md', 'Newer\n');
  git(other, 'push', '--quiet', 'origin', `HEAD:${branch}`);
  return commit;
}
