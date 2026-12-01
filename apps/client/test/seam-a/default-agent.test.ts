import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/main/storage/database';
import { migrations } from '../../src/main/storage/migrations';
import type { EnvironmentStatus } from '../../src/shared/api';
import { startMain, tempDir, tempMachine, waitFor, type Machine } from './harness';

const native = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native');
const ready = (name: string) => (envs: EnvironmentStatus[]) => native(envs)?.agents?.find((a) => a.name === name)?.state === 'ready';
const connected = (envs: EnvironmentStatus[]) => native(envs)?.state === 'connected';
const checked = (envs: EnvironmentStatus[]) => {
  const agents = native(envs)?.agents;
  return !!agents?.length && agents.every((a) => !a.checking && a.state !== 'unknown' && a.state !== 'installing');
};

const settingsOf = (main: { api: Parameters<typeof waitFor>[0] }) => waitFor(main.api, 'settings', () => true);

const signedIn = [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }];

function withClaudeCodeOnly(machine: Machine = tempMachine()): Machine {
  machine.installClaude({ version: '2.1.332', signedIn: true });
  return machine;
}

describe("a Project's default agent", () => {
  it('is picked in its settings, among the agents Loom runs, and kept when main starts again', async () => {
    const machine = tempMachine();
    const userDataDir = tempDir('loom-default-agent-');
    const first = await startMain({ machine, userDataDir });
    await waitFor(first.api, 'environments', connected);
    const project = await first.api.invoke('projects.link', { path: machine.gitRepo('billing-api') });

    const edited = await first.api.invoke('projects.edit', { id: project.id, defaultAgent: 'Claude Code', defaultModel: { model: 'claude-fable-5-2', effort: 'high' } });

    expect(edited).toMatchObject({ defaultAgent: 'Claude Code', defaultModel: { model: 'claude-fable-5-2', effort: 'high' } });
    await expect(first.api.invoke('projects.edit', { id: project.id, defaultAgent: 'Codex' })).rejects.toThrow("Loom can't run Codex.");
    await first.close();
    const second = await startMain({ machine, userDataDir });
    expect((await second.api.invoke('projects.list'))[0]).toMatchObject({ defaultAgent: 'Claude Code', defaultModel: { model: 'claude-fable-5-2', effort: 'high' } });
  });

  it("clears a default model of the agent it had, when it changes, and keeps it when it doesn't", async () => {
    const machine = tempMachine();
    const main = await startMain({ machine });
    await waitFor(main.api, 'environments', connected);
    const { id } = await main.api.invoke('projects.link', { path: machine.gitRepo('billing-api') });
    await expect(main.api.invoke('projects.edit', { id, defaultModel: { model: 'anthropic/claude-haiku-5-5' } })).rejects.toThrow('pick the agent first');
    await main.api.invoke('projects.edit', { id, defaultAgent: 'OpenCode', defaultModel: { model: 'anthropic/claude-haiku-5-5', effort: 'high' } });

    expect((await main.api.invoke('projects.edit', { id, defaultAgent: 'OpenCode' })).defaultModel).toEqual({ model: 'anthropic/claude-haiku-5-5', effort: 'high' });
    const changed = await main.api.invoke('projects.edit', { id, defaultAgent: 'Claude Code' });

    expect(changed.defaultAgent).toBe('Claude Code');
    expect(changed.defaultModel).toBeUndefined();
  });

  it('is the agent a new Session runs on when none is picked', async () => {
    const machine = withClaudeCodeOnly();
    const main = await startMain({ machine });
    await waitFor(main.api, 'environments', ready('Claude Code'));
    const { id } = await main.api.invoke('projects.link', { path: machine.gitRepo('billing-api') });
    await main.api.invoke('projects.edit', { id, defaultAgent: 'Claude Code' });

    const created = await main.api.invoke('sessions.create', { projectId: id, workingCopy: 'checkout', prompt: 'Hi' });

    expect(created.agent).toBe('Claude Code');
  });

  it('is, while it has none, the agent of the first Session started in it, which runs on the first agent ready', async () => {
    const machine = tempMachine();
    const main = await startMain({ machine });
    await waitFor(main.api, 'environments', checked);
    const project = await main.api.invoke('projects.link', { path: machine.gitRepo('billing-api') });
    withClaudeCodeOnly(machine);
    await main.api.invoke('environments.detect');
    await waitFor(main.api, 'environments', ready('Claude Code'));

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Hi' });

    expect(created.agent).toBe('Claude Code');
    expect((await main.api.invoke('projects.list'))[0]!.defaultAgent).toBe('Claude Code');
    await main.api.invoke('projects.edit', { id: project.id, defaultAgent: 'OpenCode' });
    await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Again' });
    expect((await main.api.invoke('projects.list'))[0]!.defaultAgent).toBe('OpenCode');
  });
});

describe('the default agent of new Projects, in Settings', () => {
  it('is the first agent found ready on a fresh install, and new Projects start on it', async () => {
    const machine = withClaudeCodeOnly();
    const main = await startMain({ machine });

    await waitFor(main.api, 'settings', (s) => s.defaultAgent === 'Claude Code');
    const project = await main.api.invoke('projects.link', { path: machine.gitRepo('billing-api') });

    expect(project.defaultAgent).toBe('Claude Code');
  });

  it('stays as it was set once an agent is ready, whichever is found ready later', async () => {
    const machine = tempMachine();
    const userDataDir = tempDir('loom-default-agent-');
    const first = await startMain({ machine, userDataDir });
    await waitFor(first.api, 'environments', checked);
    expect((await settingsOf(first)).defaultAgent).toBeUndefined();

    await first.api.invoke('settings.setDefaultAgent', { agent: 'Claude Code' });
    await expect(first.api.invoke('settings.setDefaultAgent', { agent: 'Codex' })).rejects.toThrow("Loom can't run Codex.");
    await first.close();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn });
    const second = await startMain({ machine, userDataDir });
    await waitFor(second.api, 'environments', ready('OpenCode'));

    expect((await settingsOf(second)).defaultAgent).toBe('Claude Code');
    expect((await second.api.invoke('projects.link', { path: machine.gitRepo('billing-api') })).defaultAgent).toBe('Claude Code');
  });

  it('is unset on a fresh install while no agent is ready, and new Projects have none', async () => {
    const machine = tempMachine();
    const main = await startMain({ machine });
    await waitFor(main.api, 'environments', checked);
    expect((await settingsOf(main)).defaultAgent).toBeUndefined();
    const project = await main.api.invoke('projects.link', { path: machine.gitRepo('billing-api') });
    expect(project.defaultAgent).toBeUndefined();
    await expect(main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Hi' })).rejects.toThrow('No agent is ready in Native.');

    withClaudeCodeOnly(machine);
    await main.api.invoke('environments.detect');

    await waitFor(main.api, 'settings', (s) => s.defaultAgent === 'Claude Code');
    expect((await main.api.invoke('projects.list'))[0]!.defaultAgent).toBeUndefined();
  });
});

describe('an install from before agents could be picked', () => {
  it('keeps its Projects on OpenCode with their default model, and new Projects on OpenCode, with another agent ready first', async () => {
    const machine = withClaudeCodeOnly();
    const userDataDir = tempDir('loom-default-agent-');
    await (await openDatabase(userDataDir, { migrations: migrations.slice(0, DEFAULT_AGENT_MIGRATION - 1) })).destroy();
    const db = new Database(join(userDataDir, 'loom.db'));
    db.prepare("insert into projects (id, name, color, branch_prefix, default_model, default_effort, created_at) values (1, 'billing-api', 'blue', 'loom', 'anthropic/claude-haiku-5-5', 'high', 0)").run();
    db.prepare("insert into checkouts (project_id, environment_id, path) values (1, 'native', ?)").run(machine.gitRepo('billing-api'));
    db.close();

    const main = await startMain({ machine, userDataDir });
    await waitFor(main.api, 'environments', ready('Claude Code'));

    expect((await main.api.invoke('projects.list'))[0]).toMatchObject({ defaultAgent: 'OpenCode', defaultModel: { model: 'anthropic/claude-haiku-5-5', effort: 'high' } });
    expect((await settingsOf(main)).defaultAgent).toBe('OpenCode');
  });

  it('with settings but no Project, keeps new Projects on OpenCode', async () => {
    const machine = withClaudeCodeOnly();
    const userDataDir = tempDir('loom-default-agent-');
    await (await openDatabase(userDataDir, { migrations: migrations.slice(0, DEFAULT_AGENT_MIGRATION - 1) })).destroy();
    const db = new Database(join(userDataDir, 'loom.db'));
    db.prepare("insert into settings (key, value) values ('stuckAfterMinutes', '5')").run();
    db.close();

    const main = await startMain({ machine, userDataDir });
    await waitFor(main.api, 'environments', ready('Claude Code'));

    expect((await settingsOf(main)).defaultAgent).toBe('OpenCode');
  });
});

const DEFAULT_AGENT_MIGRATION = 23;
