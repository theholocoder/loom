import { git, startMain, tempMachine, waitFor, type AcpTurn, type ForgeCli, type ForgeCliScript, type Machine, type MainHarness } from './harness';
import type { EnvironmentStatus, Session, TranscriptItem } from '../../src/shared/api';

export const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready') === true;
export const signedIn = [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }];
export const GITHUB = 'https://github.com/theholocoder/loom.git';
const GITLAB = 'git@gitlab.example.org:acme/loom.git';
export const URLS = { gh: 'https://github.com/theholocoder/loom/pull/12', glab: 'https://gitlab.example.org/acme/loom/-/merge_requests/12' };
export const BRANCH = 'loom/fix-login';

export const MINUTE = 60_000;
export const PENDING_CI_POLL = MINUTE / 2;
export const QUIET_WINDOW = 2 * MINUTE;

type Scripted = NonNullable<ForgeCliScript['mergeRequests']>[number];
export type Activity = Omit<Scripted, 'number' | 'url' | 'branch'>;
type Extras = Pick<ForgeCliScript, 'viewer' | 'offline' | 'listFails'>;

export async function babysat(
  cli: ForgeCli,
  initial: Activity = {},
  { turns = [], resumedTurns, userDataDir, worktree = false }: { turns?: AcpTurn[]; resumedTurns?: AcpTurn[]; userDataDir?: string; worktree?: boolean } = {},
) {
  const machine = tempMachine();
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns, ...(resumedTurns ? { resumedTurns } : {}) } });
  const host = cli === 'gh' ? 'github.com' : 'gitlab.example.org';
  const base: ForgeCliScript = { signedInHosts: [host] };
  if (cli === 'glab') base.repoView = { stdout: { path_with_namespace: 'acme/loom', web_url: 'https://gitlab.example.org/acme/loom' } };
  const forge = (activity: Activity, extras: Extras = {}) => machine.installForgeCli(cli, { ...base, ...extras, mergeRequests: [{ number: 12, url: URLS[cli], branch: BRANCH, ...activity }] });
  forge(initial);
  const { checkout } = machine.setUp(`babysat:${cli}:${worktree}`, (m) => {
    const checkout = m.gitRepo('loom', { origin: cli === 'gh' ? GITHUB : GITLAB });
    git(checkout, 'checkout', '--quiet', '-b', 'main');
    m.commit(checkout, 'README.md', '# loom\n');
    git(checkout, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    if (worktree) {
      git(checkout, 'branch', BRANCH);
      const mirror = m.gitOrigin('mirror');
      git(checkout, 'remote', 'add', 'mirror', mirror);
      git(checkout, 'push', '--quiet', '--force', 'mirror', 'main', BRANCH);
    } else {
      git(checkout, 'checkout', '--quiet', '-b', BRANCH);
    }
    return { checkout };
  });

  const main = await startMain({ machine, userDataDir });
  await waitFor(main.api, 'environments', ready);
  const project = await main.api.invoke('projects.link', { path: checkout });
  await waitFor(main.api, 'projects', (list) => list.some((p) => p.id === project.id && p.forge.state === 'available'));
  const workingCopy = worktree ? { workingCopy: 'worktree' as const, existing: { branch: { name: BRANCH, remote: false } } } : { workingCopy: 'checkout' as const };
  const { id, workingCopy: { path } } = await main.api.invoke('sessions.create', { projectId: project.id, ...workingCopy, prompt: 'Fix the login bug' });
  await waitFor(main.api, 'sessions', (list) => list.some((s) => s.id === id && !!s.mergeRequest && s.status === 'waiting' && s.babysit?.lastPollAt !== undefined));
  return { machine, main, id, forge, checkout, path, projectId: project.id };
}

export const sessionOf = (list: Session[], id: number) => list.find((s) => s.id === id)!;

export async function pollAfter(main: MainHarness, id: number, ms: number) {
  await main.elapse(ms);
  const at = main.clock.now();
  await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).babysit!.lastPollAt === at);
}

const feedbackCards = (items: TranscriptItem[]) => items.filter((i): i is Extract<TranscriptItem, { kind: 'feedback' }> => i.kind === 'feedback');
export const cardsOf = async (main: MainHarness, id: number) => feedbackCards(await waitFor(main.api, 'transcript', () => true, { sessionId: id }));
export const nextCard = async (main: MainHarness, id: number, count = 1) => feedbackCards(await waitFor(main.api, 'transcript', (items) => feedbackCards(items).length >= count, { sessionId: id })).at(count - 1)!;

export async function pollNow(main: MainHarness, id: number) {
  await main.elapse(1000);
  const at = main.clock.now();
  await main.api.invoke('sessions.check');
  await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).babysit!.lastPollAt === at);
}

export const prompts = (machine: Machine) =>
  machine
    .acpMessages()
    .filter((m) => m.message.method === 'session/prompt')
    .map((m) => (m.message.params?.prompt as Array<{ text: string }>)[0]!.text);
export const infoCards = (items: TranscriptItem[]) => items.filter((i) => i.kind === 'feedback-info');
export const graphql = (machine: Machine) => machine.forgeCliInvocations('gh').filter((args) => args[0] === 'api' && args[1] === 'graphql');

export const endedCards = (items: TranscriptItem[]) => items.filter((i) => i.kind === 'merge-request-ended');
export async function pollEnded(main: MainHarness) {
  await main.elapse(1000);
  await main.api.invoke('sessions.check');
}
