import { describe, expect, it } from 'vitest';
import { IDLE_STOP_MS } from '../../src/main/sessions/sessions';
import { processEnded, startMain, tempDir, tempMachine, waitFor, type AcpTurn, type ClaudeScript, type Machine, type OpencodeScript } from './harness';
import type { EnvironmentStatus, Session, TranscriptItem } from '../../src/shared/api';

const windows = process.platform === 'win32';
const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready') === true;
const session = (id: number, check: (s: Session) => boolean) => (sessions: Session[]) => {
  const found = sessions.find((s) => s.id === id);
  return !!found && check(found);
};
const finished = (s: Session) => s.status === 'waiting' && s.waitingReason === 'finished';

async function started(machine: Machine, checkout: string) {
  const userDataDir = tempDir('loom-primary-agents-');
  const main = await startMain({ machine, userDataDir });
  await waitFor(main.api, 'environments', ready);
  const project = await main.api.invoke('projects.link', { path: checkout });
  const run = async (prompt: string, pick: { primaryAgent?: string; model?: string } = {}) => {
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt, ...pick });
    await waitFor(main.api, 'sessions', session(id, finished));
    return id;
  };
  const sessionOf = async (id: number) => (await main.api.invoke('sessions.list')).find((s) => s.id === id)!;
  const transcript = (id: number) => waitFor(main.api, 'transcript', (items: TranscriptItem[]) => items.length > 0, { sessionId: id });
  return { main, project, run, sessionOf, transcript, userDataDir };
}

const PRIMARY_AGENTS: OpencodeScript['subagents'] = [
  { id: 'build', name: 'Build', mode: 'primary' },
  { id: 'plan', name: 'Plan', description: 'Plans first.', mode: 'primary' },
  { id: 'explore', mode: 'subagent' },
  { id: 'title', mode: 'primary', hidden: true },
];

function installOpenCode(machine: Machine, subagents: OpencodeScript['subagents'], turns: AcpTurn[] = []) {
  machine.installOpencode({
    version: 'opencode v2.1.4',
    integrations: [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }],
    models: [{ providerID: 'opencode', id: 'pulse-free', name: 'Pulse Free', context: 128_000 }],
    subagents,
    acp: { turns },
  });
}

function openCode(turns: AcpTurn[] = []) {
  const machine = tempMachine();
  installOpenCode(machine, PRIMARY_AGENTS, turns);
  return { machine, checkout: machine.gitRepo('billing-api') };
}

const openCodeAsked = (machine: Machine) =>
  machine
    .acpMessages()
    .filter((m) => m.message.method !== undefined && m.message.method !== 'initialize')
    .map(({ message: { method, params } }) => (method === 'session/set_config_option' ? `${params!.configId}=${String(params!.value)}` : method));

describe("OpenCode's primary agents", () => {
  it("lists those of the Project's checkout before a Session exists", async () => {
    const { machine, checkout } = openCode();
    const { main, project } = await started(machine, checkout);

    expect(await main.api.invoke('projects.primaryAgents', { id: project.id })).toEqual([
      { id: 'build', name: 'Build' },
      { id: 'plan', name: 'Plan', description: 'Plans first.' },
    ]);
  });

  it('runs a Session on the one picked from its first prompt, naming it on what it says', async () => {
    const { machine, checkout } = openCode([{ chunks: ['A plan.'] }]);
    const { run, sessionOf, transcript } = await started(machine, checkout);

    const id = await run('Hi', { primaryAgent: 'plan' });

    expect(openCodeAsked(machine)).toEqual(['session/new', 'mode=plan', 'session/prompt']);
    expect(await sessionOf(id)).toMatchObject({
      primaryAgent: 'plan',
      agentConfig: { primaryAgent: 'plan', primaryAgents: [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan', description: 'Plans first.' }] },
    });
    expect((await transcript(id)).find((i) => i.kind === 'agent')).toMatchObject({ text: 'A plan.', primaryAgent: 'Plan' });
  });

  it('refuses one it does not offer', async () => {
    const { machine, checkout } = openCode();
    const { main, project } = await started(machine, checkout);

    await expect(main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Hi', primaryAgent: 'ghost' })).rejects.toThrow('OpenCode offers no primary agent ghost in this Project.');
  });

  it('switches between runs, from the next prompt, and marks it', async () => {
    const { machine, checkout } = openCode();
    const { main, run, sessionOf, transcript } = await started(machine, checkout);
    const id = await run('Hi');

    await main.api.invoke('sessions.setModel', { id, primaryAgent: 'plan' });
    await main.api.invoke('sessions.send', { id, prompt: 'Again' });
    await waitFor(main.api, 'sessions', session(id, finished));

    expect(openCodeAsked(machine)).toEqual(['session/new', 'session/prompt', 'mode=plan', 'session/prompt']);
    expect((await sessionOf(id)).primaryAgent).toBe('plan');
    expect((await transcript(id)).find((i) => i.kind === 'model')).toMatchObject({ primaryAgent: 'Plan' });
  });

  it("follows OpenCode switching on its own, rather than switching it back at the next prompt", async () => {
    const { machine, checkout } = openCode([{ chunks: ['Planned.', { switchMode: 'build' }, { update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Now to build.' } } }] }, { chunks: ['Built.'] }]);
    const { main, run, sessionOf, transcript } = await started(machine, checkout);

    const id = await run('Hi', { primaryAgent: 'plan' });
    expect((await sessionOf(id)).primaryAgent).toBe('build');
    await main.api.invoke('sessions.send', { id, prompt: 'Go on' });
    await waitFor(main.api, 'transcript', (items: TranscriptItem[]) => items.some((i) => i.kind === 'agent' && i.text === 'Built.'), { sessionId: id });

    expect(openCodeAsked(machine).filter((m) => m?.startsWith('mode='))).toEqual(['mode=plan']);
    expect((await transcript(id)).flatMap((i) => (i.kind === 'agent' || i.kind === 'thinking' ? [i.primaryAgent] : []))).toEqual(['Plan', 'Build', 'Build']);
  });

  it("lets a stopped Session pick one its own working copy offers, though the checkout doesn't", async () => {
    const { machine, checkout } = openCode();
    const { main, run, sessionOf } = await started(machine, checkout);
    const id = await run('Hi');
    await main.elapse(IDLE_STOP_MS);
    await processEnded(machine.acpMessages()[0]!.pid);
    installOpenCode(machine, [{ id: 'build', name: 'Build', mode: 'primary' }]);
    await main.api.invoke('environments.detect');

    await main.api.invoke('sessions.setModel', { id, primaryAgent: 'plan' });

    expect((await sessionOf(id)).primaryAgent).toBe('plan');
  });

  it('keeps it across a restart', async () => {
    const { machine, checkout } = openCode();
    const first = await started(machine, checkout);
    const id = await first.run('Hi', { primaryAgent: 'plan' });
    await first.main.close();

    const main = await startMain({ machine, userDataDir: first.userDataDir });
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)!.primaryAgent).toBe('plan');
    await waitFor(main.api, 'environments', ready);
    await main.api.invoke('sessions.send', { id, prompt: 'Again' });
    await waitFor(main.api, 'sessions', session(id, finished));
    expect(openCodeAsked(machine).slice(-3)).toEqual(['session/resume', 'mode=plan', 'session/prompt']);
  });
});

function claude(acp: ClaudeScript['acp'] = {}) {
  const machine = tempMachine();
  machine.installClaude({ version: '2.1.332', signedIn: true, acp: { models: [{ value: 'opus', name: 'Opus' }, { value: 'haiku', name: 'Haiku' }], agents: [{ name: 'reviewer', description: 'Reviews.' }], ...acp } });
  return { machine, checkout: machine.gitRepo('billing-api') };
}

const claudeAsked = (machine: Machine) =>
  machine.claudeAcpMessages().flatMap(({ message: { method, params } }) => {
    if (method === 'session/set_config_option' && params!.configId === 'agent') return [`agent=${String(params!.value)}`];
    if (method !== 'session/new' && method !== 'session/resume') return [];
    const { agent } = (params as { _meta: { claudeCode: { options: { agent?: string } } } })._meta.claudeCode.options;
    return agent ? [`${method} ${agent}`] : [method];
  });

describe.skipIf(windows)("Claude Code's primary agents", () => {
  it('lists the custom agents, and none without any', async () => {
    const some = claude();
    const withSome = await started(some.machine, some.checkout);
    expect(await withSome.main.api.invoke('projects.primaryAgents', { id: withSome.project.id })).toEqual([{ id: 'reviewer', name: 'reviewer', description: 'Reviews.' }]);

    const none = claude({ agents: [] });
    const withNone = await started(none.machine, none.checkout);
    expect(await withNone.main.api.invoke('projects.primaryAgents', { id: withNone.project.id })).toEqual([]);
  });

  it('starts a Session on the one picked, and again when it is resumed after a restart', async () => {
    const { machine, checkout } = claude();
    const first = await started(machine, checkout);
    const id = await first.run('Hi', { primaryAgent: 'reviewer' });
    expect(await first.sessionOf(id)).toMatchObject({ primaryAgent: 'reviewer', primaryAgentFixed: true, agentConfig: { primaryAgent: 'reviewer' } });
    await first.main.close();

    const main = await startMain({ machine, userDataDir: first.userDataDir });
    await waitFor(main.api, 'environments', ready);
    await main.api.invoke('sessions.send', { id, prompt: 'Again' });
    await waitFor(main.api, 'sessions', session(id, finished));

    expect(claudeAsked(machine)).toEqual(['session/new', 'session/new reviewer', 'session/resume reviewer']);
  });

  it('can not switch once the Session started, its model still can', async () => {
    const { machine, checkout } = claude();
    const { main, run, sessionOf } = await started(machine, checkout);
    const id = await run('Hi');

    await expect(main.api.invoke('sessions.setModel', { id, primaryAgent: 'reviewer' })).rejects.toThrow("Claude Code's primary agent can't change once the Session has started.");
    await main.api.invoke('sessions.setModel', { id, model: 'haiku' });

    const now = await sessionOf(id);
    expect(now).toMatchObject({ model: 'haiku', primaryAgentFixed: true });
    expect(now.primaryAgent).toBeUndefined();
    expect(now.agentConfig!.primaryAgent).toBeUndefined();
  });
});
