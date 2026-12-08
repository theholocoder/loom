import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentStatus, EnvironmentStatus } from '../../src/shared/api';
import { startMain, tempDir, tempMachine, waitFor } from './harness';

const signedIn = [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }];
const agentOf = (envs: EnvironmentStatus[], name: string): AgentStatus | undefined => envs.find((e) => e.id === 'native')?.agents?.find((a) => a.name === name);
const settled = (name: string, state: AgentStatus['state']) => (envs: EnvironmentStatus[]) => {
  const agent = agentOf(envs, name);
  return agent?.state === state && !agent.checking;
};
const program = (dir: string, name: string) => join(dir, process.platform === 'win32' ? `${name}.cmd` : name);

describe('turning an agent off', () => {
  it('starts no new Session on it, the default agent included, until it is turned on again', async () => {
    const machine = tempMachine();
    const userDataDir = tempDir('loom-agent-settings-');
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn });
    machine.installClaude({ version: '2.1.332', signedIn: true });
    const first = await startMain({ machine, userDataDir });
    await waitFor(first.api, 'environments', (e) => settled('OpenCode', 'ready')(e) && settled('Claude Code', 'ready')(e));
    const { id } = await first.api.invoke('projects.link', { path: machine.gitRepo('billing-api') });
    await first.api.invoke('projects.edit', { id, defaultAgent: 'OpenCode' });
    await first.api.invoke('settings.setDefaultAgent', { agent: 'OpenCode' });

    await first.api.invoke('settings.setAgentOn', { agent: 'OpenCode', on: false });

    await expect(first.api.invoke('sessions.create', { projectId: id, workingCopy: 'checkout', agent: 'OpenCode', prompt: 'Hi' })).rejects.toThrow('OpenCode is turned off in Settings.');
    expect((await first.api.invoke('sessions.create', { projectId: id, workingCopy: 'checkout', prompt: 'Hi' })).agent).toBe('Claude Code');
    expect((await first.api.invoke('projects.link', { path: machine.gitRepo('other') })).defaultAgent).toBeUndefined();

    await first.close();
    const second = await startMain({ machine, userDataDir });
    expect((await waitFor(second.api, 'settings', () => true)).agentsOff).toEqual(['OpenCode']);
    await waitFor(second.api, 'environments', settled('OpenCode', 'ready'));
    await second.api.invoke('settings.setAgentOn', { agent: 'OpenCode', on: true });
    expect((await second.api.invoke('sessions.create', { projectId: id, workingCopy: 'checkout', prompt: 'Hi' })).agent).toBe('OpenCode');
  });

  it('refuses an agent Loom does not run', async () => {
    const main = await startMain();

    await expect(main.api.invoke('settings.setAgentOn', { agent: 'Codex', on: false })).rejects.toThrow("Loom can't run Codex.");
  });
});

describe("an agent's binary path", () => {
  it('replaces the one on the PATH for checking OpenCode, listing its models and Subagent types, and running Sessions, and is kept', async () => {
    const machine = tempMachine();
    const userDataDir = tempDir('loom-agent-settings-');
    const elsewhere = machine.binDir('elsewhere');
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, models: [{ providerID: 'opencode', id: 'pulse-free', name: 'Pulse Free', context: 128_000 }], subagents: [{ id: 'explore', mode: 'subagent' }] }, elsewhere);
    const path = program(elsewhere, 'opencode');
    const first = await startMain({ machine, userDataDir });
    await waitFor(first.api, 'environments', settled('OpenCode', 'missing'));

    await first.api.invoke('settings.setAgentPath', { agent: 'OpenCode', environmentId: 'native', path: ` ${path} ` });

    const envs = await waitFor(first.api, 'environments', settled('OpenCode', 'ready'));
    expect(agentOf(envs, 'OpenCode')).toMatchObject({ version: '2.1.4', path, binaryPath: path });
    const { id } = await first.api.invoke('projects.link', { path: machine.gitRepo('billing-api') });
    expect((await first.api.invoke('projects.models', { id, agent: 'OpenCode' })).map((m) => m.id)).toEqual(['opencode/pulse-free']);
    expect((await first.api.invoke('projects.subagentTypes', { id, agent: 'OpenCode' })).map((t) => t.name)).toEqual(['explore']);
    await first.api.invoke('sessions.create', { projectId: id, workingCopy: 'checkout', agent: 'OpenCode', prompt: 'Hi' });
    await waitFor(first.api, 'sessions', (list) => list[0]?.status === 'waiting');
    expect(machine.opencodeInvocations().some(([command]) => command === 'acp')).toBe(true);

    await first.close();
    const second = await startMain({ machine, userDataDir });
    await waitFor(second.api, 'environments', settled('OpenCode', 'ready'));

    await second.api.invoke('settings.setAgentPath', { agent: 'OpenCode', environmentId: 'native', path: '' });

    await waitFor(second.api, 'environments', settled('OpenCode', 'missing'));
  });

  it('replaces the one on the PATH for Claude Code, from the home folder with ~', async () => {
    const machine = tempMachine();
    const elsewhere = join(machine.home, 'tools');
    machine.installClaude({ version: '2.1.332', signedIn: true, agents: [{ name: 'Plan' }] }, machine.binDir(join('home', 'tools')));
    const main = await startMain({ machine });
    await waitFor(main.api, 'environments', settled('Claude Code', 'missing'));

    await main.api.invoke('settings.setAgentPath', { agent: 'Claude Code', environmentId: 'native', path: program('~/tools', 'claude').replaceAll('\\', '/') });

    const envs = await waitFor(main.api, 'environments', settled('Claude Code', 'ready'));
    expect(agentOf(envs, 'Claude Code')?.path?.replaceAll('\\', '/')).toBe(program(elsewhere, 'claude').replaceAll('\\', '/'));
    const { id } = await main.api.invoke('projects.link', { path: machine.gitRepo('billing-api') });
    expect((await main.api.invoke('projects.subagentTypes', { id, agent: 'Claude Code' })).map((t) => t.name)).toEqual(['Plan']);
  });

  it('reports the agent missing when nothing is there, even with one on the PATH', async () => {
    const machine = tempMachine();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn });
    const main = await startMain({ machine });
    await waitFor(main.api, 'environments', settled('OpenCode', 'ready'));

    await main.api.invoke('settings.setAgentPath', { agent: 'OpenCode', environmentId: 'native', path: '/nowhere/opencode' });

    const envs = await waitFor(main.api, 'environments', settled('OpenCode', 'missing'));
    expect(agentOf(envs, 'OpenCode')?.binaryPath).toBe('/nowhere/opencode');
  });

  it('must be absolute or under the home folder, of an agent and Environment Loom knows', async () => {
    const main = await startMain();

    await expect(main.api.invoke('settings.setAgentPath', { agent: 'OpenCode', environmentId: 'native', path: 'bin/opencode' })).rejects.toThrow('it must be an absolute path or start with ~');
    await expect(main.api.invoke('settings.setAgentPath', { agent: 'Codex', environmentId: 'native', path: '/bin/codex' })).rejects.toThrow("Loom can't run Codex.");
    await expect(main.api.invoke('settings.setAgentPath', { agent: 'OpenCode', environmentId: 'moon', path: '/bin/opencode' })).rejects.toThrow('unknown Environment "moon"');
  });
});
