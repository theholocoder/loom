import { git, startMain, tempMachine, waitFor, type AcpTurn, type ForgeCli, type ForgeCliScript, type Machine } from './harness';
import type { EnvironmentStatus, Session, TranscriptItem } from '../../src/shared/api';

const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready') === true;
const signedIn = [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }];

export const GITHUB = 'https://github.com/theholocoder/loom.git';
export const GITLAB = 'git@gitlab.example.org:acme/loom.git';
export const pr = (number: number) => `https://github.com/theholocoder/loom/pull/${number}`;
export const mr = (number: number) => `https://gitlab.example.org/acme/loom/-/merge_requests/${number}`;

export type MergeRequests = NonNullable<ForgeCliScript['mergeRequests']>;

export function machineOn(cli: ForgeCli, origin: string, { turns = [], mergeRequests = [], branch = 'loom/fix-login', mergeChecksUnsupported }: { turns?: AcpTurn[]; mergeRequests?: MergeRequests; branch?: string; mergeChecksUnsupported?: boolean } = {}) {
  const machine = tempMachine();
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns } });
  const host = cli === 'gh' ? 'github.com' : 'gitlab.example.org';
  const script: ForgeCliScript = { signedInHosts: [host], mergeRequests, mergeChecksUnsupported };
  if (cli === 'glab') script.repoView = { stdout: { path_with_namespace: 'acme/loom', web_url: 'https://gitlab.example.org/acme/loom' } };
  machine.installForgeCli(cli, script);
  const { checkout } = machine.setUp(`${origin} ${branch}`, (m) => {
    const checkout = m.gitRepo('loom', { origin });
    git(checkout, 'checkout', '--quiet', '-b', 'main');
    m.commit(checkout, 'README.md', '# loom\n');
    setOriginDefaultBranch(checkout, 'main');
    if (branch !== 'main') git(checkout, 'checkout', '--quiet', '-b', branch);
    return { checkout };
  });
  const forge = (scripted: MergeRequests) => machine.installForgeCli(cli, { ...script, mergeRequests: scripted });
  return { machine, checkout, forge };
}

function setOriginDefaultBranch(checkout: string, branch: string) {
  git(checkout, 'symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${branch}`);
}

export async function withSession(machine: Machine, checkout: string, worktree?: string) {
  const main = await startMain({ machine });
  await waitFor(main.api, 'environments', ready);
  const project = await main.api.invoke('projects.link', { path: checkout });
  await waitFor(main.api, 'projects', (list) => list.some((p) => p.id === project.id && p.forge.state === 'available'));
  const prompt = 'Fix the login bug';
  const { id } = await main.api.invoke('sessions.create', worktree ? { projectId: project.id, workingCopy: 'worktree', existing: { worktree }, prompt } : { projectId: project.id, workingCopy: 'checkout', prompt });
  return { main, id };
}

export const session = (id: number, check: (s: Session) => boolean) => (sessions: Session[]) => {
  const found = sessions.find((s) => s.id === id);
  return !!found && check(found);
};

export const cards = (items: TranscriptItem[]) => items.filter((i) => i.kind === 'merge-request');
