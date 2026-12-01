import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/main/storage/database';
import { migrations } from '../../src/main/storage/migrations';
import type { EnvironmentStatus, SessionHighlights } from '../../src/shared/api';
import { startMain, tempDir, tempMachine, waitFor, type AcpTurn, type MainHarness, type Machine } from './harness';

const windows = process.platform === 'win32';

const ready = (name: string) => (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.find((a) => a.name === name)?.state === 'ready';
const bothReady = (envs: EnvironmentStatus[]) => ready('OpenCode')(envs) && ready('Claude Code')(envs);
const signedIn = [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }];
const OPENCODE_MODELS = [
  { providerID: 'anthropic', id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', context: 200_000 },
  { providerID: 'anthropic', id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', context: 200_000, variants: ['low', 'high'] },
];
const CLAUDE_MODELS = [
  { value: 'default', name: 'Default (recommended)', efforts: ['low', 'high'] },
  { value: 'haiku', name: 'Haiku', efforts: ['low', 'high'] },
];

const answer = (value: unknown): AcpTurn => ({ chunks: ['```json\n', JSON.stringify(value), '\n```'] });
const noted = (text: string) => answer({ add: [{ kind: 'for-you', text }], resolve: [] });

function machineWithBoth(scripts: { opencode?: { turns?: AcpTurn[]; highlightTurns?: AcpTurn[] }; claude?: { turns?: AcpTurn[]; highlightTurns?: AcpTurn[] } }): { machine: Machine; checkout: string } {
  const machine = tempMachine();
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, models: OPENCODE_MODELS, acp: { turns: scripts.opencode?.turns ?? [], highlightTurns: scripts.opencode?.highlightTurns ?? [] } });
  machine.installClaude({ version: '2.1.332', signedIn: true, acp: { models: CLAUDE_MODELS, turns: scripts.claude?.turns ?? [], highlightTurns: scripts.claude?.highlightTurns ?? [] } });
  return { machine, checkout: machine.gitRepo('billing-api') };
}

async function start(machine: Machine, checkout: string) {
  const main = await startMain({ machine });
  await waitFor(main.api, 'environments', bothReady);
  const project = await main.api.invoke('projects.link', { path: checkout });
  return { main, project };
}

const highlightsWhere = (main: MainHarness, id: number, check: (h: SessionHighlights) => boolean) => waitFor(main.api, 'highlights', (h) => !h.checking && check(h), { sessionId: id });

/** The messages Claude Code's processes were sent that started without any tool: Session highlights' checks. */
function claudeChecks(machine: Machine) {
  const messages = machine.claudeAcpMessages();
  const checks = new Set(messages.filter((m) => m.message.method === 'session/new' && (m.message.params?._meta as { claudeCode?: { options?: { tools?: unknown[] } } })?.claudeCode?.options?.tools?.length === 0).map((m) => m.pid));
  return messages.filter((m) => checks.has(m.pid));
}

function opencodeChecks(machine: Machine) {
  return machine.acpMessages().filter((m) => m.config && JSON.parse(m.config).permission?.['*'] === 'deny');
}

const promptsOf = (messages: Array<{ message: { method?: string; params?: Record<string, unknown> } }>) =>
  messages.filter((m) => m.message.method === 'session/prompt').map((m) => ((m.message.params?.prompt as Array<{ text?: string }>) ?? []).map((b) => b.text ?? '').join(''));

describe('the Session highlights setting', () => {
  it('picks an agent Loom runs, then one of its models, and needs both to turn on', async () => {
    const { machine, checkout } = machineWithBoth({});
    const { main } = await start(machine, checkout);

    await expect(main.api.invoke('settings.setHighlights', { on: true, model: 'haiku' })).rejects.toThrow(/Pick the agent/);
    await expect(main.api.invoke('settings.setHighlights', { on: false, agent: 'Codex', model: 'haiku' })).rejects.toThrow("Loom can't run Codex.");
    await expect(main.api.invoke('settings.setHighlights', { on: true, agent: 'Claude Code' })).rejects.toThrow(/Pick the model/);

    const settings = await main.api.invoke('settings.setHighlights', { on: true, agent: 'Claude Code', model: 'haiku', effort: 'low' });
    expect(settings.highlights).toEqual({ on: true, agent: 'Claude Code', model: 'haiku', effort: 'low' });
    expect((await main.api.invoke('settings.setHighlights', { on: false, agent: 'OpenCode' })).highlights).toEqual({ on: false, agent: 'OpenCode' });
  });
});

describe.skipIf(windows)('Session highlights on an agent other than the Session’s', () => {
  it('checks a Claude Code Session with OpenCode', async () => {
    const { machine, checkout } = machineWithBoth({
      claude: { turns: [{ chunks: ['I left the migration for you to run.'] }] },
      opencode: { highlightTurns: [noted('Run the migration.')] },
    });
    const { main, project } = await start(machine, checkout);
    await main.api.invoke('settings.setHighlights', { on: true, agent: 'OpenCode', model: 'anthropic/claude-haiku-5-5' });

    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Add the column' });
    const found = await highlightsWhere(main, id, (h) => h.highlights.length > 0);

    expect(found.highlights.map((h) => h.text)).toEqual(['Run the migration.']);
    expect(claudeChecks(machine)).toEqual([]);
    const checks = opencodeChecks(machine);
    expect(checks.filter((m) => m.message.method === 'session/set_config_option').map((m) => m.message.params?.value)).toEqual(['anthropic/claude-haiku-5-5']);
    expect(promptsOf(checks)[0]).toContain('Agent: I left the migration for you to run.');
  });

  it('checks an OpenCode Session with Claude Code, every tool off, in Loom’s highlights folder', async () => {
    const { machine, checkout } = machineWithBoth({
      opencode: { turns: [{ chunks: ['I skipped the flaky test.'] }] },
      claude: { highlightTurns: [noted('A test was skipped.')] },
    });
    const { main, project } = await start(machine, checkout);
    await main.api.invoke('settings.setHighlights', { on: true, agent: 'Claude Code', model: 'haiku', effort: 'low' });

    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'OpenCode', prompt: 'Fix the tests' });
    const found = await highlightsWhere(main, id, (h) => h.highlights.length > 0);

    expect(found.highlights.map((h) => h.text)).toEqual(['A test was skipped.']);
    expect(opencodeChecks(machine)).toEqual([]);
    const checks = claudeChecks(machine);
    const started = checks.find((m) => m.message.method === 'session/new')!.message.params!;
    expect(started.mcpServers).toEqual([]);
    expect(started._meta).toMatchObject({ claudeCode: { options: { tools: [], strictMcpConfig: true } } });
    expect(checks.every((m) => m.cwd !== checkout && m.cwd.endsWith('/loom-highlights'))).toBe(true);
    const picked = checks.filter((m) => m.message.method === 'session/set_config_option' && m.message.params?.configId !== 'mode');
    expect(picked.map((m) => m.message.params?.value)).toEqual(['haiku', 'low']);
    expect(promptsOf(checks)[0]).toContain('Agent: I skipped the flaky test.');
  });

  it('says why a check failed when its agent isn’t ready in the Session’s Environment', async () => {
    const machine = tempMachine();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, models: OPENCODE_MODELS, acp: { turns: [{ chunks: ['Done.'] }] } });
    machine.installClaude({ version: '2.1.332', signedIn: false });
    const main = await startMain({ machine });
    await waitFor(main.api, 'environments', (envs) => ready('OpenCode')(envs) && envs.find((e) => e.id === 'native')?.agents?.find((a) => a.name === 'Claude Code')?.state === 'signed-out');
    const project = await main.api.invoke('projects.link', { path: machine.gitRepo('billing-api') });
    await main.api.invoke('settings.setHighlights', { on: true, agent: 'Claude Code', model: 'haiku' });

    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'OpenCode', prompt: 'Hi' });
    const failed = await highlightsWhere(main, id, (h) => h.error !== undefined);

    expect(failed.error).toBe("Claude Code isn't ready in Native.");
  });
});

describe('an install from before Session highlights picked its agent', () => {
  it('keeps its setting on OpenCode', async () => {
    const userDataDir = tempDir('loom-highlights-agent-');
    await (await openDatabase(userDataDir, { migrations: migrations.slice(0, HIGHLIGHTS_AGENT_MIGRATION - 1) })).destroy();
    const db = new Database(join(userDataDir, 'loom.db'));
    db.prepare("insert into settings (key, value) values ('highlights', ?)").run(JSON.stringify({ on: true, model: 'anthropic/claude-haiku-5-5', effort: 'low' }));
    db.close();

    const main = await startMain({ machine: tempMachine(), userDataDir });

    expect((await waitFor(main.api, 'settings', () => true)).highlights).toEqual({ on: true, agent: 'OpenCode', model: 'anthropic/claude-haiku-5-5', effort: 'low' });
  });

  it('with the setting never set, leaves it off with no agent', async () => {
    const userDataDir = tempDir('loom-highlights-agent-');
    await (await openDatabase(userDataDir, { migrations: migrations.slice(0, HIGHLIGHTS_AGENT_MIGRATION - 1) })).destroy();

    const main = await startMain({ machine: tempMachine(), userDataDir });

    expect((await waitFor(main.api, 'settings', () => true)).highlights).toEqual({ on: false });
  });
});

const HIGHLIGHTS_AGENT_MIGRATION = 24;
