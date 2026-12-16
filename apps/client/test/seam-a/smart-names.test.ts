import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { git, startMain, tempMachine, until, waitFor, type AcpTurn, type Machine, type MainHarness } from './harness';
import type { EnvironmentStatus, Session } from '../../src/shared/api';

const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready') === true;
const signedIn = [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }];
const MODELS = [{ providerID: 'anthropic', id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', context: 200_000 }];
const HAIKU = 'anthropic/claude-haiku-5-5';

const answer = (value: unknown): AcpTurn => ({ chunks: ['```json\n', JSON.stringify(value), '\n```'] });

async function started(namingTurns: AcpTurn[], { smartNames = true, holdNew }: { smartNames?: boolean; holdNew?: string } = {}) {
  const machine = tempMachine();
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, models: MODELS, acp: { turns: [], toolLessTurns: namingTurns, ...(holdNew && { holdNew }) } });
  const origin = machine.gitOrigin('billing-api');
  const checkout = machine.gitClone(origin, 'billing-api');
  const main = await startMain({ machine });
  await waitFor(main.api, 'environments', ready);
  const project = await main.api.invoke('projects.link', { path: checkout });
  if (smartNames) await main.api.invoke('settings.set', { smartNames: { on: true, agent: 'OpenCode', model: HAIKU } });
  return { machine, main, project, checkout };
}

const session = (id: number, check: (s: Session) => boolean) => (sessions: Session[]) => {
  const found = sessions.find((s) => s.id === id);
  return !!found && check(found);
};

function namingAgentEnded(main: MainHarness): Promise<void> {
  return until(() =>
    readdirSync(main.agentLogsDir).some((name) => {
      const log = readFileSync(join(main.agentLogsDir, name), 'utf8');
      return log.includes('loom-names') && /^loom: the agent (exited|was killed)/m.test(log);
    }),
  );
}

function namingPrompts(machine: Machine): string[] {
  return machine
    .acpMessages()
    .filter((m) => m.config && JSON.parse(m.config).permission?.['*'] === 'deny' && m.message.method === 'session/prompt')
    .map((m) => ((m.message.params?.prompt as Array<{ text?: string }>) ?? []).map((b) => b.text ?? '').join(''));
}

describe('the smart names setting', () => {
  it('picks an agent, then one of its models, and needs both to turn on', async () => {
    const { main } = await started([], { smartNames: false });

    await expect(main.api.invoke('settings.set', { smartNames: { on: true, model: HAIKU } })).rejects.toThrow(/Pick the agent/);
    await expect(main.api.invoke('settings.set', { smartNames: { on: true, agent: 'OpenCode' } })).rejects.toThrow(/Pick the model/);
    expect((await waitFor(main.api, 'settings', () => true)).smartNames).toEqual({ on: false });

    const settings = await main.api.invoke('settings.set', { smartNames: { on: true, agent: 'OpenCode', model: HAIKU } });
    expect(settings.smartNames).toEqual({ on: true, agent: 'OpenCode', model: HAIKU });
  });
});

describe('a new worktree Session with smart names on', () => {
  it('fetches origin while the model names the branch and title, then creates the worktree on that branch and starts its agent', async () => {
    const { machine, main, project } = await started([{ chunks: [{ hold: 'naming' }, JSON.stringify({ branch: 'fix/login-redirect', title: 'Fix the login redirect loop' })] }]);

    const start = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'worktree', prompt: 'the login page keeps redirecting to itself after I sign in, please look' });

    expect(start).toMatchObject({
      status: 'working',
      setup: {
        steps: [
          { kind: 'name', state: 'running' },
          { kind: 'fetch', state: 'running' },
          { kind: 'worktree', state: 'waiting' },
          { kind: 'agent', state: 'waiting' },
        ],
      },
    });
    expect(start.setup!.steps[2]!.branch).toBeUndefined();
    const fetched = await waitFor(main.api, 'sessions', session(start.id, (s) => s.setup?.steps[1]?.state === 'done'));
    expect(fetched.find((s) => s.id === start.id)!.setup!.steps.map((step) => [step.kind, step.state])).toEqual([
      ['name', 'running'],
      ['fetch', 'done'],
      ['worktree', 'waiting'],
      ['agent', 'waiting'],
    ]);

    machine.release('naming');

    const done = await waitFor(main.api, 'sessions', session(start.id, (s) => !s.setup));
    const named = done.find((s) => s.id === start.id)!;
    expect(named).toMatchObject({ branch: 'fix/login-redirect', title: 'Fix the login redirect loop' });
    expect(git(named.workingCopy.path, 'symbolic-ref', '--short', 'HEAD')).toBe('fix/login-redirect');
    const [prompt] = namingPrompts(machine);
    expect(prompt).toContain('the login page keeps redirecting to itself after I sign in, please look');
  });

  it("falls back to the branch and title Loom makes itself when the model's answer isn't usable", async () => {
    const { main, project } = await started([{ chunks: ['Sure! Here is a branch: fix the login'] }]);

    const start = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix the login bug' });

    const done = await waitFor(main.api, 'sessions', session(start.id, (s) => !s.setup));
    expect(done.find((s) => s.id === start.id)).toMatchObject({ branch: 'loom/fix-login-bug', title: 'Fix the login bug' });
  });

  it("falls back to Loom's own names when the naming agent doesn't even start within 30 seconds, and never prompts it once it does", async () => {
    const { machine, main, project } = await started([answer({ branch: 'fix/late', title: 'Late title' })], { holdNew: 'start' });

    const start = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix the login bug' });
    await main.elapse(31_000);

    const named = await waitFor(main.api, 'sessions', session(start.id, (s) => s.setup?.steps[0]?.state === 'done'));
    expect(named.find((s) => s.id === start.id)).toMatchObject({ branch: 'loom/fix-login-bug', title: 'Fix the login bug' });
    machine.release('start');
    await waitFor(main.api, 'sessions', session(start.id, (s) => s.status === 'waiting'));
    expect(namingPrompts(machine)).toEqual([]);
  });

  it('keeps a branch name the user typed, and only takes the title', async () => {
    const { main, project } = await started([answer({ branch: 'feat/other', title: 'Fix the login bug in the form' })]);

    const start = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix the login bug', branch: 'mine/login' });

    expect(start.setup!.steps.map((step) => step.kind)).toEqual(['fetch', 'worktree', 'agent']);
    const done = await waitFor(main.api, 'sessions', session(start.id, (s) => !s.setup && s.title === 'Fix the login bug in the form'));
    expect(done.find((s) => s.id === start.id)).toMatchObject({ branch: 'mine/login' });
  });

  it('drops a branch the model names without a semantic prefix', async () => {
    const { main, project } = await started([answer({ branch: 'login-redirect', title: 'Fix the login redirect' })]);

    const start = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix the login bug' });

    const done = await waitFor(main.api, 'sessions', session(start.id, (s) => !s.setup && s.title === 'Fix the login redirect'));
    expect(done.find((s) => s.id === start.id)).toMatchObject({ branch: 'loom/fix-login-bug' });
  });
});

describe('a Lead started from the New Session form with smart names on', () => {
  it('gets its branch and title from the model too', async () => {
    const { main, project } = await started([answer({ branch: 'feat/billing-export', title: 'Export billing data' })]);
    await main.api.invoke('settings.set', { leads: true });

    const start = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'worktree', prompt: 'Lead the billing export work', lead: true });

    const done = await waitFor(main.api, 'sessions', session(start.id, (s) => !s.setup));
    expect(done.find((s) => s.id === start.id)).toMatchObject({ lead: true, branch: 'feat/billing-export', title: 'Export billing data' });
  });
});

describe('a Session on the checkout with smart names on', () => {
  it('starts its agent at once and takes the title the model names', async () => {
    const { main, project } = await started([answer({ branch: 'fix/login', title: 'Fix the login bug in the form' })]);

    const start = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'checkout', prompt: 'Fix the login bug' });

    expect(start.setup!.steps.map((step) => step.kind)).toEqual(['agent']);
    expect(start.title).toBe('Fix the login bug');
    const done = await waitFor(main.api, 'sessions', session(start.id, (s) => s.title === 'Fix the login bug in the form'));
    expect(done.find((s) => s.id === start.id)!.branch).not.toBe('fix/login');
  });

  it("keeps a title the user gave the Session while the model was naming it", async () => {
    const { machine, main, project } = await started([{ chunks: [{ hold: 'naming' }, JSON.stringify({ branch: 'fix/login', title: 'Model title' })] }]);

    const start = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'checkout', prompt: 'Fix the login bug' });
    await waitFor(main.api, 'sessions', session(start.id, (s) => s.status === 'waiting'));
    await main.api.invoke('sessions.rename', { id: start.id, title: 'My title' });
    machine.release('naming');

    await waitFor(main.api, 'sessions', session(start.id, (s) => s.title === 'My title'));
    await namingAgentEnded(main);
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === start.id)!.title).toBe('My title');
  });
});
