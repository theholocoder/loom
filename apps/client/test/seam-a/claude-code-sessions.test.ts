import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IDLE_STOP_MS } from '../../src/main/sessions/sessions';
import type { EnvironmentStatus, Session, TranscriptItem } from '../../src/shared/api';
import { eventually, processEnded, startMain, tempDir, tempMachine, until, waitFor, type ClaudeScript, type Machine } from './harness';

const windows = process.platform === 'win32';

const claudeReady = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.find((a) => a.name === 'Claude Code')?.state === 'ready';

const MODELS = [
  { value: 'default', name: 'Default (recommended)', efforts: ['low', 'medium', 'high'] },
  { value: 'claude-fable-5-2', name: 'Fable 5.2', efforts: ['low', 'high', 'max'] },
  { value: 'haiku', name: 'Haiku' },
];

async function withClaudeCode(acp: ClaudeScript['acp'] = {}, machine: Machine = tempMachine(), origin?: string) {
  machine.installClaude({ version: '2.1.332', signedIn: true, acp: { models: MODELS, ...acp } });
  const checkout = machine.gitRepo('billing-api', origin ? { origin } : undefined);
  const main = await startMain({ machine });
  await waitFor(main.api, 'environments', claudeReady);
  const project = await main.api.invoke('projects.link', { path: checkout });
  return { main, machine, project, checkout };
}

const session = (id: number, check: (s: Session) => boolean) => (sessions: Session[]) => {
  const found = sessions.find((s) => s.id === id);
  return !!found && check(found);
};
const finished = (s: Session) => s.status === 'waiting' && s.waitingReason === 'finished';
const agentSaid = (items: TranscriptItem[]) => items.filter((i) => i.kind === 'agent').map((i) => (i as { text: string }).text);

describe.skipIf(windows)('a Session on Claude Code', () => {
  it("runs the user's own claude through the wrapper, and streams its reply", async () => {
    const { main, machine, project, checkout } = await withClaudeCode({ turns: [{ chunks: ['Hello ', 'from Claude Code.'] }] });

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Say hello' });

    expect(created.agent).toBe('Claude Code');
    await waitFor(main.api, 'sessions', session(created.id, finished));
    const items = await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'agent' && !i.streaming), { sessionId: created.id });
    expect(agentSaid(items)).toEqual(['Hello from Claude Code.']);
    const [initialize] = machine.claudeAcpMessages();
    expect(initialize).toMatchObject({ cwd: checkout, executable: expect.stringMatching(/\/claude$/), message: { method: 'initialize' } });
  });

  it("starts with Loom's MCP server, and lets it work in the temp and attachments folders", async () => {
    const { main, machine, project, checkout } = await withClaudeCode();

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Hi' });
    await waitFor(main.api, 'sessions', session(created.id, finished));

    const started = machine.claudeAcpMessages().find((m) => m.message.method === 'session/new')!.message.params!;
    expect(started).toMatchObject({ cwd: checkout, mcpServers: [{ name: 'loom', command: expect.stringContaining('loom-bridge'), args: ['mcp'] }] });
    expect(started.additionalDirectories).toEqual(['/tmp', expect.stringMatching(/\/attachments$/)]);
  });

  it.each([
    ['its details', { details: '  The Claude CLI is missing: expected /opt/claude\n' }, 'Internal error: The Claude CLI is missing: expected /opt/claude'],
    ['blank details', { details: '  ' }, 'Internal error'],
    ['details that are not text', { details: { phase: 'spawn' } }, 'Internal error'],
    ['no details', { phase: 'spawn' }, 'Internal error'],
  ])("says why Claude Code could not start it, from an error with %s", async (_, data, reason) => {
    const { main, project } = await withClaudeCode({ failNew: { data } });

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Hi' });

    const [failed] = (await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'waiting'))).filter((s) => s.id === created.id);
    expect(failed).toMatchObject({ waitingReason: 'error', error: expect.stringMatching(new RegExp(`^Claude Code could not start a session: ${reason}\\. Its log is at \\S+\\.log$`)) });
  });

  it('keeps what Claude Code printed to stderr in a log file, and says where when it could not start', async () => {
    const { main, project } = await withClaudeCode({ stderr: '[session/create] phase=spawn\n', failNew: { data: {} } });

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Hi' });

    const [failed] = (await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'waiting'))).filter((s) => s.id === created.id);
    const [, logPath] = failed!.error!.match(/^Claude Code could not start a session: Internal error\. Its log is at (.+)$/) ?? [];
    expect(dirname(logPath!)).toBe(main.agentLogsDir);
    const log = await eventually(() => {
      const text = readFileSync(logPath!, 'utf8');
      return /^loom: the agent (was killed|exited with code \d+)$/m.test(text) ? text : undefined;
    });
    expect(log.split('[session/create] phase=spawn')).toHaveLength(2);
  });

  it('names no log file when it could not create one', async () => {
    const machine = tempMachine();
    machine.installClaude({ version: '2.1.332', signedIn: true, acp: { models: MODELS, failNew: { data: {} } } });
    const userDataDir = tempDir('loom-agent-logs-');
    writeFileSync(join(userDataDir, 'agent-logs'), 'a file where the folder should be');
    const main = await startMain({ machine, userDataDir });
    await waitFor(main.api, 'environments', claudeReady);
    const project = await main.api.invoke('projects.link', { path: machine.gitRepo('billing-api') });

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Hi' });

    const [failed] = (await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'waiting'))).filter((s) => s.id === created.id);
    expect(failed!.error).toBe('Claude Code could not start a session: Internal error');
  });

  it("logs the Session's agent session id and working copy next to Claude Code's stderr", async () => {
    const { main, project, checkout } = await withClaudeCode({ stderr: 'starting up\n', turns: [{ chunks: ['Done.'] }] });

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Hi' });

    const [done] = (await waitFor(main.api, 'sessions', session(created.id, finished))).filter((s) => s.id === created.id);
    const log = await eventually(() => {
      const [file] = readdirSync(main.agentLogsDir);
      if (!file) return undefined;
      const text = readFileSync(join(main.agentLogsDir, file), 'utf8');
      return text.includes('starting up') && text.includes(`loom: session ${done!.agentSessionId}\n`) ? text : undefined;
    });
    expect(log).toMatch(/^loom: Claude Code in Native\n/);
    expect(log).toContain(`loom: working copy ${checkout}\n`);
    expect(log).toContain(`loom: session ${done!.agentSessionId}\n`);
  });
});

describe('picking the agent of a new Session', () => {
  it("rejects an agent that isn't ready in the Project's Environment, and one Loom can't run", async () => {
    const machine = tempMachine();
    machine.installClaude({ version: '2.1.332', signedIn: false });
    const main = await startMain({ machine });
    await waitFor(main.api, 'environments', (envs) => envs.find((e) => e.id === 'native')?.agents?.find((a) => a.name === 'Claude Code')?.state === 'signed-out');
    const project = await main.api.invoke('projects.link', { path: machine.gitRepo('billing-api') });

    await expect(main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Hi' })).rejects.toThrow("Claude Code isn't ready in Native.");
    await expect(main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Codex', prompt: 'Hi' })).rejects.toThrow("Loom can't run Codex.");
    expect(await main.api.invoke('sessions.list')).toEqual([]);
  });
});

describe.skipIf(windows)("Claude Code's models and Effort", () => {
  it("lists the models Claude Code offers in the Project's checkout, by the name it gives them, with the Effort levels of each", async () => {
    const { main, project } = await withClaudeCode();

    const listed = await main.api.invoke('projects.models', { id: project.id, agent: 'Claude Code' });

    expect(listed).toEqual([
      { id: 'default', name: 'Default (recommended)', efforts: ['default', 'low', 'medium', 'high'], default: true },
      { id: 'claude-fable-5-2', name: 'Fable 5.2', efforts: ['default', 'low', 'high', 'max'] },
      { id: 'haiku', name: 'Haiku', efforts: [] },
    ]);
  });

  it("refuses a Session on a model Claude Code doesn't offer, such as one of OpenCode's, or an Effort it doesn't offer for the model picked", async () => {
    const { main, machine, project } = await withClaudeCode();
    const create = (pick: { model: string; effort?: string }) => main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Hi', ...pick });

    await expect(create({ model: 'anthropic/claude-sonnet-5-5' })).rejects.toThrow("Claude Code doesn't offer anthropic/claude-sonnet-5-5 in this Project.");
    await expect(create({ model: 'default', effort: 'max' })).rejects.toThrow('Claude Code offers no Effort max for Default (recommended).');
    await expect(create({ model: 'claude-fable-5-2', effort: 'medium' })).rejects.toThrow('Claude Code offers no Effort medium for Fable 5.2.');

    expect(await main.api.invoke('sessions.list')).toEqual([]);
    expect(machine.claudeAcpMessages().map((m) => m.message.method)).not.toContain('session/prompt');
  });

  it("takes an Effort for a model other than the one Claude Code runs while the Session's agent is stopped", async () => {
    const { main, machine, project } = await withClaudeCode({ turns: [{ chunks: ['One.'] }, { chunks: ['Two.'] }] });
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'One' });
    await waitFor(main.api, 'sessions', session(created.id, finished));
    await main.elapse(IDLE_STOP_MS);
    await processEnded(machine.claudeAcpMessages()[0]!.pid);

    await main.api.invoke('sessions.setModel', { id: created.id, model: 'claude-fable-5-2', effort: 'max' });

    expect((await main.api.invoke('sessions.list')).find((s) => s.id === created.id)).toMatchObject({ model: 'claude-fable-5-2', effort: 'max' });
  });

  it('runs the model and Effort picked from the first prompt, and another picked from the next', async () => {
    const { main, machine, project } = await withClaudeCode({ turns: [{ chunks: ['One.'] }, { chunks: ['Two.'] }] });

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', model: 'claude-fable-5-2', effort: 'max', prompt: 'One' });
    await waitFor(main.api, 'sessions', session(created.id, finished));
    await main.api.invoke('sessions.setModel', { id: created.id, model: 'haiku' });
    await main.api.invoke('sessions.send', { id: created.id, prompt: 'Two' });
    await waitFor(main.api, 'sessions', session(created.id, (s) => finished(s) && s.agentConfig?.model === 'haiku'));

    const messages = machine.claudeAcpMessages();
    const asked = messages
      .slice(messages.findLastIndex((m) => m.message.method === 'session/new'))
      .filter((m) => m.message.method === 'session/set_config_option' || m.message.method === 'session/prompt')
      .map(({ message: { method, params } }) => (method === 'session/prompt' ? 'prompt' : `${String(params!.configId)}=${String(params!.value)}`));
    expect(asked).toEqual(['mode=acceptEdits', 'model=claude-fable-5-2', 'effort=max', 'prompt', 'model=haiku', 'prompt']);
  });
});

function writeSkill(folder: string) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'SKILL.md'), `---\nname: ${folder.split('/').pop()}\n---\n`);
}

describe.skipIf(windows)("Claude Code's commands and skills", () => {
  it("offers what Claude Code announces in the Project's checkout before a Session exists, then what its Session announces", async () => {
    const commands = [
      { name: 'review', description: 'Review the branch' },
      { name: 'deploy-docs', description: "The Project's own skill" },
    ];
    const { main, project } = await withClaudeCode({ commands });

    expect(await main.api.invoke('projects.commands', { id: project.id, agent: 'Claude Code' })).toEqual([
      { kind: 'command', name: 'review', description: 'Review the branch' },
      { kind: 'command', name: 'deploy-docs', description: "The Project's own skill" },
    ]);

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Hi' });
    const announced = await waitFor(main.api, 'agentCommands', (commands) => commands !== null, { sessionId: created.id });
    expect(announced?.map((c) => c.name)).toEqual(['review', 'deploy-docs']);
    await waitFor(main.api, 'sessions', session(created.id, finished));
  });

  it('tells a skill from a command by the skills on disk, and says where each skill comes from', async () => {
    const commands = [{ name: 'release', description: 'Ship a release.' }, { name: 'no-comment' }, { name: 'kit:implement' }, { name: 'compact', description: 'Compact the conversation' }];
    const { main, project, checkout, machine } = await withClaudeCode({ commands });
    const plugin = join(machine.home, '.claude', 'plugins', 'cache', 'market', 'kit', '1.0.0');
    writeSkill(join(checkout, '.claude', 'skills', 'release'));
    writeSkill(join(machine.home, '.claude', 'skills', 'no-comment'));
    writeSkill(join(plugin, 'skills', 'implement'));
    writeFileSync(join(machine.home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'kit@market': [{ scope: 'user', installPath: plugin }] } }));

    expect(await main.api.invoke('projects.commands', { id: project.id, agent: 'Claude Code' })).toEqual([
      { kind: 'skill', name: 'release', description: 'Ship a release.', source: 'project' },
      { kind: 'skill', name: 'no-comment', source: 'personal' },
      { kind: 'skill', name: 'kit:implement', source: 'personal' },
      { kind: 'command', name: 'compact', description: 'Compact the conversation' },
    ]);
  });
});

describe.skipIf(windows)('the Subagents a message to Claude Code can mention', () => {
  it("are those the user's claude lists, its own included, under the mention it understands", async () => {
    const machine = tempMachine();
    const { main, project } = await withClaudeCode({}, machine);
    machine.installClaude({
      version: '2.1.332',
      signedIn: true,
      acp: { models: MODELS },
      agents: [{ name: 'Explore', description: 'Explores the code.' }, { name: 'toolbox:reviewer' }, { name: 'not mentionable' }],
    });

    expect(await main.api.invoke('projects.subagentTypes', { id: project.id, agent: 'Claude Code' })).toEqual([
      { name: 'Explore', mention: '@"Explore (agent)"', description: 'Explores the code.' },
      { name: 'toolbox:reviewer', mention: '@"toolbox:reviewer (agent)"' },
    ]);
    expect(machine.claudeAcpMessages()).toEqual([]);
  });

  it('are asked again when asked for fresh, those listed before kept if claude then fails', async () => {
    const { main, project, machine } = await withClaudeCode();
    const claude = { version: '2.1.332', signedIn: true, acp: { models: MODELS } };
    const list = (fresh: boolean) => main.api.invoke('projects.subagentTypes', { id: project.id, agent: 'Claude Code', fresh });

    machine.installClaude({ ...claude, agents: 'broken' as never });
    await expect(list(false)).rejects.toThrow('Claude Code listed no Subagents');
    machine.installClaude({ ...claude, agents: [{ name: 'Plan' }] });
    expect((await list(false)).map((t) => t.name)).toEqual(['Plan']);
    machine.installClaude({ ...claude, agents: [{ name: 'Plan' }, { name: 'Explore' }] });
    expect((await list(false)).map((t) => t.name)).toEqual(['Plan']);
    expect((await list(true)).map((t) => t.name)).toEqual(['Plan', 'Explore']);
    machine.installClaude({ ...claude, agents: 'broken' as never });
    expect((await list(true)).map((t) => t.name)).toEqual(['Plan', 'Explore']);
  });

  it("are those of a Session's own worktree", async () => {
    const { main, machine, project, checkout } = await withClaudeCode();
    machine.commit(checkout, 'README.md', 'Billing\n');
    machine.installClaude({ version: '2.1.332', signedIn: true, acp: { models: MODELS }, agents: [{ name: 'Plan', description: 'In {cwd}' }] });
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', agent: 'Claude Code', prompt: 'Hi' });
    const [started] = await waitFor(main.api, 'sessions', session(created.id, finished));

    expect(await main.api.invoke('sessions.subagentTypes', { id: created.id })).toEqual([{ name: 'Plan', mention: '@"Plan (agent)"', description: `In ${started!.workingCopy.path}` }]);
  });
});

describe.skipIf(windows)("a Claude Code Session's runs", () => {
  it('streams its thinking, its plan, and its tool calls with their diffs and output', async () => {
    const { main, project } = await withClaudeCode({
      turns: [
        {
          chunks: [
            { update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Fix the total.' } } },
            { update: { sessionUpdate: 'plan', entries: [{ content: 'Fix the total', status: 'in_progress', priority: 'medium' }] } },
            { update: { sessionUpdate: 'tool_call', toolCallId: 'toolu_1', name: 'Edit', title: 'Edit `src/total.ts`', kind: 'edit', status: 'pending', locations: [{ path: '$CWD/src/total.ts' }], rawInput: { file_path: '$CWD/src/total.ts', old_string: 'a - b', new_string: 'a + b' } } },
            { update: { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_1', status: 'completed', content: [{ type: 'diff', path: '$CWD/src/total.ts', oldText: 'a - b', newText: 'a + b' }] } },
            { update: { sessionUpdate: 'tool_call', toolCallId: 'toolu_2', name: 'Bash', title: 'Terminal', kind: 'execute', status: 'pending', rawInput: {}, content: [{ type: 'terminal', terminalId: 'toolu_2' }], _meta: { terminal_info: { terminal_id: 'toolu_2' } } } },
            { update: { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_2', title: 'npm test', rawInput: { command: 'npm test', description: 'Run the tests' } } },
            { update: { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_2', _meta: { terminal_output: { terminal_id: 'toolu_2', data: '3 passed' } } } },
            { update: { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_2', status: 'completed', _meta: { claudeCode: { toolName: 'Bash' }, terminal_exit: { terminal_id: 'toolu_2', exit_code: 0, signal: null } } } },
            'Fixed.',
          ],
        },
      ],
    });

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Fix the total' });
    await waitFor(main.api, 'sessions', session(created.id, finished));
    const items = await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'agent' && !i.streaming), { sessionId: created.id });

    expect(items.filter((i) => i.kind !== 'user')).toMatchObject([
      { kind: 'thinking', text: 'Fix the total.' },
      { kind: 'plan', entries: [{ content: 'Fix the total', status: 'in_progress' }] },
      { kind: 'tool', toolCallId: 'toolu_1', name: 'Edit', toolKind: 'edit', subject: 'src/total.ts', status: 'completed', diffs: [{ path: 'src/total.ts', oldText: 'a - b', newText: 'a + b' }] },
      { kind: 'tool', toolCallId: 'toolu_2', name: 'Bash', title: 'npm test', command: 'npm test', status: 'completed', output: '3 passed' },
      { kind: 'agent', text: 'Fixed.' },
    ]);
  });

  it("fails with Claude Code's own message", async () => {
    const { main, project } = await withClaudeCode({ turns: [{ chunks: ['Working'], error: 'Credit balance is too low' }] });

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Hi' });

    const [failed] = await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'waiting' && s.waitingReason === 'error'));
    expect(failed!.error).toBe('Credit balance is too low');
  });
});

describe.skipIf(windows)('a skill a Claude Code Session loaded', () => {
  it("is the text Claude Code gave the model, read from its transcript, as the Skill call says only that it launched", async () => {
    const text = 'Base directory for this skill: /home/dev/.claude/skills/tdd\n\n# Test-Driven Development';
    const { main, project } = await withClaudeCode({ turns: [{ chunks: [{ skill: { toolCallId: 'toolu_tdd', name: 'tdd', text } }, 'Done.'] }] });

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Fix it test-first' });
    await waitFor(main.api, 'sessions', session(created.id, finished));
    const items = await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'tool'), { sessionId: created.id });

    expect(items.find((i) => i.kind === 'tool')).toMatchObject({ name: 'Skill', output: 'Launching skill: tdd' });
    expect(await main.api.invoke('sessions.skill', { id: created.id, toolCallId: 'toolu_tdd' })).toEqual({ text });
    expect(await main.api.invoke('sessions.skill', { id: created.id, toolCallId: 'toolu_other' })).toEqual({ gone: true });
  });
});

describe.skipIf(windows)("Loom's link tools in a Claude Code Session", () => {
  it('links the Merge request Claude Code names with mcp__loom__link_merge_request', async () => {
    const origin = 'https://github.com/acme/billing-api.git';
    const machine = tempMachine();
    machine.installForgeCli('gh', { signedInHosts: ['github.com'], mergeRequests: [{ number: 40, url: 'https://github.com/acme/billing-api/pull/40', branch: 'someone/fork-branch' }] });
    const { main, project } = await withClaudeCode(
      {
        turns: [
          {
            chunks: [
              { update: { sessionUpdate: 'tool_call', toolCallId: 'toolu_link', name: 'mcp__loom__link_merge_request', title: 'loom: link_merge_request', kind: 'other', status: 'pending', rawInput: { number: 40 } } },
              { update: { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_link', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'Loom links Merge request 40…' } }] } },
              'Linked it.',
            ],
          },
        ],
      },
      machine,
      origin,
    );
    await waitFor(main.api, 'projects', (list) => list.some((p) => p.id === project.id && p.forge.state === 'available'));

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Link it' });

    const [linked] = await waitFor(main.api, 'sessions', session(created.id, (s) => !!s.mergeRequest));
    expect(linked!.mergeRequest).toEqual({ number: 40, url: 'https://github.com/acme/billing-api/pull/40' });
  });
});

describe.skipIf(windows)('Attachments in a Claude Code Session', () => {
  it('sends Claude Code an image inline and another file by the path of its copy', async () => {
    const { main, machine, project } = await withClaudeCode({ turns: [{ chunks: ['Seen.'] }] });
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

    const created = await main.api.invoke('sessions.create', {
      projectId: project.id,
      workingCopy: 'checkout',
      agent: 'Claude Code',
      prompt: 'Look',
      attachments: [
        { name: 'screenshot.png', mimeType: 'image/png', data: png },
        { name: 'notes.txt', data: new TextEncoder().encode('notes') },
      ],
    });
    await waitFor(main.api, 'sessions', session(created.id, finished));

    const prompt = machine.claudeAcpMessages().find((m) => m.message.method === 'session/prompt')!.message.params!.prompt;
    expect(prompt).toEqual([
      { type: 'text', text: 'Look' },
      { type: 'image', mimeType: 'image/png', data: Buffer.from(png).toString('base64'), uri: expect.stringMatching(/\/screenshot\.png$/) },
      { type: 'resource_link', name: 'notes.txt', uri: expect.stringMatching(/^file:\/\/\/.*\/notes\.txt$/), mimeType: 'text/plain', size: 5 },
    ]);
  });
});

describe.skipIf(windows)('reopening a Claude Code Session', () => {
  it('takes up its Claude Code conversation again', async () => {
    const { main, machine, project } = await withClaudeCode({ turns: [{ chunks: ['Done.'] }], resumedTurns: [{ chunks: ['Back at it.'] }] });
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'First' });
    const [done] = await waitFor(main.api, 'sessions', session(created.id, finished));
    await main.api.invoke('sessions.archive', { id: created.id });
    await processEnded(machine.claudeAcpMessages()[0]!.pid);

    await main.api.invoke('sessions.send', { id: created.id, prompt: 'One more thing' });

    await waitFor(main.api, 'sessions', session(created.id, finished));
    expect(machine.claudeAcpMessages().find((m) => m.message.method === 'session/resume')?.message.params?.sessionId).toBe(done!.agentSessionId);
    const items = await waitFor(main.api, 'transcript', (all) => all.filter((i) => i.kind === 'agent' && !i.streaming).length === 2, { sessionId: created.id });
    expect(agentSaid(items)).toEqual(['Done.', 'Back at it.']);
  });

  it('stops Claude Code once the Session has waited idle, and takes its conversation up again with the next prompt', async () => {
    const { main, machine, project } = await withClaudeCode({ turns: [{ chunks: ['Done.'] }], resumedTurns: [{ chunks: ['Again.'] }] });
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'First' });
    const [done] = await waitFor(main.api, 'sessions', session(created.id, finished));

    await main.elapse(IDLE_STOP_MS);
    await processEnded(machine.claudeAcpMessages()[0]!.pid);
    await main.api.invoke('sessions.send', { id: created.id, prompt: 'Second' });

    await waitFor(main.api, 'sessions', session(created.id, finished));
    expect(machine.claudeAcpMessages().find((m) => m.message.method === 'session/resume')?.message.params?.sessionId).toBe(done!.agentSessionId);
  });

  it("says so when Claude Code can't take its conversation up again", async () => {
    const { main, machine, project } = await withClaudeCode({ turns: [{ chunks: ['Done.'] }] });
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'First' });
    await waitFor(main.api, 'sessions', session(created.id, finished));
    await main.api.invoke('sessions.archive', { id: created.id });
    await processEnded(machine.claudeAcpMessages()[0]!.pid);
    machine.installClaude({ version: '2.1.332', signedIn: true, acp: { models: MODELS, refuse: true } });

    await main.api.invoke('sessions.send', { id: created.id, prompt: 'One more thing' });

    const [failed] = await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'waiting' && s.waitingReason === 'error'));
    expect(failed!.error).toMatch(/^Claude Code could not resume this Session's conversation: Resource not found.*The next prompt starts a new conversation\.$/);
  });
});

describe.skipIf(windows)('a Claude Code Session after claude moved', () => {
  const versionChecks = (machine: Machine) => machine.claudeInvocations().filter((args) => args[0] === '--version').length;
  const moveClaude = (machine: Machine, acp: ClaudeScript['acp'] = {}) => {
    const moved = machine.binDir('moved');
    machine.installClaude({ version: '2.1.332', signedIn: true, acp: { models: MODELS, ...acp } }, moved);
    machine.addToShellPath(moved);
    return `${moved}/claude`;
  };
  const failedWith = async (main: Awaited<ReturnType<typeof withClaudeCode>>['main'], id: number) =>
    (await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting' && s.waitingReason === 'error'))).find((s) => s.id === id)!;

  it('looks for claude again and starts the Session on the second attempt, when the claude Loom found no longer runs', async () => {
    const { main, machine, project } = await withClaudeCode();
    const checked = versionChecks(machine);
    machine.breakClaude();
    const moved = moveClaude(machine, { turns: [{ chunks: ['Found it.'] }] });

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Hi' });

    await waitFor(main.api, 'sessions', session(created.id, finished));
    const starts = machine.claudeAcpMessages().filter((m) => m.message.method === 'session/new');
    expect(starts.map((m) => m.executable)).toEqual([`${machine.binDir()}/claude`, moved]);
    expect(versionChecks(machine)).toBe(checked + 1);
    expect(await waitFor(main.api, 'agentRecovered', (r) => r?.sessionId === created.id)).toEqual({ sessionId: created.id, agent: 'Claude Code' });
  });

  it('looks for claude again before starting the Session, when the claude Loom found is gone', async () => {
    const { main, machine, project } = await withClaudeCode();
    const checked = versionChecks(machine);
    machine.uninstallClaude();
    const moved = moveClaude(machine, { turns: [{ chunks: ['Found it.'] }] });

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Hi' });

    await waitFor(main.api, 'sessions', session(created.id, finished));
    expect(machine.claudeAcpMessages().filter((m) => m.message.method === 'session/new').map((m) => m.executable)).toEqual([moved]);
    expect(versionChecks(machine)).toBe(checked + 1);
    expect(await waitFor(main.api, 'agentRecovered', (r) => r?.sessionId === created.id)).toEqual({ sessionId: created.id, agent: 'Claude Code' });
  });

  it('looks for claude again before starting the Session, when the claude Loom found links to nothing', async () => {
    const { main, machine, project } = await withClaudeCode();
    const checked = versionChecks(machine);
    machine.linkClaudeToNothing();
    const moved = moveClaude(machine, { turns: [{ chunks: ['Found it.'] }] });

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Hi' });

    await waitFor(main.api, 'sessions', session(created.id, finished));
    expect(machine.claudeAcpMessages().filter((m) => m.message.method === 'session/new').map((m) => m.executable)).toEqual([moved]);
    expect(versionChecks(machine)).toBe(checked + 1);
  });

  it("takes the Session's conversation up again from the claude it found, after stopping its idle agent", async () => {
    const { main, machine, project } = await withClaudeCode({ turns: [{ chunks: ['Done.'] }] });
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'First' });
    const [done] = await waitFor(main.api, 'sessions', session(created.id, finished));
    await main.elapse(IDLE_STOP_MS);
    await processEnded(machine.claudeAcpMessages()[0]!.pid);
    machine.breakClaude();
    const moved = moveClaude(machine, { resumedTurns: [{ chunks: ['Again.'] }] });

    await main.api.invoke('sessions.send', { id: created.id, prompt: 'Second' });

    await waitFor(main.api, 'sessions', session(created.id, finished));
    const resumed = machine.claudeAcpMessages().filter((m) => m.message.method === 'session/resume' && m.executable === moved);
    expect(resumed.map((m) => m.message.params?.sessionId)).toEqual([done!.agentSessionId]);
    const items = await waitFor(main.api, 'transcript', (all) => all.filter((i) => i.kind === 'agent' && !i.streaming).length === 2, { sessionId: created.id });
    expect(agentSaid(items)).toEqual(['Done.', 'Again.']);
  });

  it('looks for claude only once, when the claude it found before starting fails too', async () => {
    const { main, machine, project } = await withClaudeCode();
    const checked = versionChecks(machine);
    machine.uninstallClaude();
    moveClaude(machine, { failNew: { data: {} } });

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Hi' });

    expect((await failedWith(main, created.id)).error).toMatch(/^Claude Code could not start a session: Internal error\. Its log is at /);
    expect(machine.claudeAcpMessages().filter((m) => m.message.method === 'session/new')).toHaveLength(1);
    expect(versionChecks(machine)).toBe(checked + 1);
  });

  it("says Claude Code isn't installed, when the claude Loom found is gone and no other is on the PATH", async () => {
    const { main, machine, project } = await withClaudeCode();
    machine.uninstallClaude();

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Hi' });

    expect((await failedWith(main, created.id)).error).toMatch(/^Claude Code isn't installed in this Environment, or isn't on your shell's PATH\. Install Claude Code/);
    expect(machine.claudeAcpMessages().filter((m) => m.message.method === 'session/new')).toEqual([]);
  });

  it("puts Claude Code's wrapper back and starts the Session, when the wrapper is gone", async () => {
    const { main, machine, project } = await withClaudeCode({ turns: [{ chunks: ['Back.'] }] });
    machine.removeClaudeWrapper();

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Hi' });

    await waitFor(main.api, 'sessions', session(created.id, finished));
    expect(await waitFor(main.api, 'agentRecovered', (r) => r?.sessionId === created.id)).toEqual({ sessionId: created.id, agent: 'Claude Code' });
  });

  it('tries a second time only once', async () => {
    const { main, machine, project } = await withClaudeCode({ failNew: { data: { details: 'Something else went wrong' } } });
    const checked = versionChecks(machine);

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Hi' });

    expect((await failedWith(main, created.id)).error).toMatch(/^Claude Code could not start a session: Internal error/);
    expect(machine.claudeAcpMessages().filter((m) => m.message.method === 'session/new')).toHaveLength(2);
    expect(versionChecks(machine)).toBe(checked + 1);
  });

  it("says what is wrong with Claude Code when it isn't ready any more, not that it hit an internal error", async () => {
    const { main, machine, project } = await withClaudeCode();
    machine.installClaude({ version: '2.1.332', signedIn: false, acp: { models: MODELS, failNew: { data: {} } } });

    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Hi' });

    expect((await failedWith(main, created.id)).error).toBe("Claude Code isn't signed in. Run claude auth login in a terminal, then Reload.");
    expect(machine.claudeAcpMessages().filter((m) => m.message.method === 'session/new')).toHaveLength(1);
  });
});

describe.skipIf(windows)('steering a Claude Code run', () => {
  const shown = (items: TranscriptItem[]) => items.flatMap((i) => (i.kind === 'user' || i.kind === 'agent' ? [[i.kind, i.text]] : []));

  async function workingOn(acp: ClaudeScript['acp']) {
    const { main, machine, project } = await withClaudeCode(acp);
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', agent: 'Claude Code', prompt: 'Fix the login bug' });
    await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'agent'), { sessionId: id });
    await main.api.invoke('sessions.send', { id, prompt: 'Add a test too' });
    const [listed] = await waitFor(main.api, 'sessions', session(id, (s) => s.queue?.length === 1));
    return { main, machine, id, listed: listed! };
  }

  it('gives a queued message to the run going, with _session/steering, without interrupting it', async () => {
    const { main, machine, id, listed } = await workingOn({ turns: [{ chunks: ['Fixing it.'], hold: 'done' }], steers: [{ chunks: [{ hold: 'reply' }, 'Adding a test.'] }] });
    expect(listed.canSteer).toBe(true);

    await main.api.invoke('sessions.steer', { id, queuedId: listed.queue![0]!.id });

    const [steering] = machine.claudeAcpMessages().filter((m) => m.message.method === '_session/steering');
    expect(steering!.message.params).toEqual({ sessionId: expect.any(String), prompt: [{ type: 'text', text: 'Add a test too' }], _meta: { steering: { idleBehavior: 'promptRequired' } } });
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)).toMatchObject({ status: 'working' });
    machine.release('reply');
    await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'agent' && i.text === 'Adding a test.'), { sessionId: id });
    machine.release('done');
    await waitFor(main.api, 'sessions', session(id, finished));
    expect(shown(await waitFor(main.api, 'transcript', (all) => all.every((i) => i.kind !== 'agent' || !i.streaming), { sessionId: id }))).toEqual([
      ['user', 'Fix the login bug'],
      ['agent', 'Fixing it.'],
      ['user', 'Add a test too'],
      ['agent', 'Adding a test.'],
    ]);
    const methods = machine.claudeAcpMessages().map((m) => m.message.method);
    expect(methods).not.toContain('session/cancel');
    expect(methods.filter((m) => m === 'session/prompt')).toHaveLength(1);
  });

  it('prompts with the message once the run settles, when Claude Code had just ended it as Loom steered', async () => {
    const { main, machine, id, listed } = await workingOn({ turns: [{ chunks: ['Fixing it.'], settling: 'answer' }, { chunks: ['Test added.'] }] });

    const steered = main.api.invoke('sessions.steer', { id, queuedId: listed.queue![0]!.id });
    await until(() => machine.claudeAcpMessages().some((m) => m.message.method === '_session/steering'));
    machine.release('answer');
    await steered;

    await waitFor(main.api, 'sessions', session(id, finished));
    expect(shown(await waitFor(main.api, 'transcript', (all) => all.every((i) => i.kind !== 'agent' || !i.streaming), { sessionId: id }))).toEqual([
      ['user', 'Fix the login bug'],
      ['agent', 'Fixing it.'],
      ['user', 'Add a test too'],
      ['agent', 'Test added.'],
    ]);
    expect(machine.claudeAcpMessages().filter((m) => m.message.method === 'session/prompt').map((m) => m.message.params!.prompt)).toEqual([
      [{ type: 'text', text: 'Fix the login bug' }],
      [{ type: 'text', text: 'Add a test too' }],
    ]);
  });

  it('keeps the message queued when Stop comes as Claude Code ends the run it was steered into', async () => {
    const { main, machine, id, listed } = await workingOn({ turns: [{ chunks: ['Fixing it.'], settling: 'answer' }] });
    const steered = main.api.invoke('sessions.steer', { id, queuedId: listed.queue![0]!.id });
    await waitFor(main.api, 'sessions', session(id, (s) => s.queue === undefined));
    await until(() => machine.claudeAcpMessages().some((m) => m.message.method === '_session/steering'));

    await main.api.invoke('sessions.stop', { id });
    machine.release('answer');

    await steered;
    const [stopped] = await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
    expect(stopped).toMatchObject({ waitingReason: 'stopped', queue: [{ id: listed.queue![0]!.id, text: 'Add a test too' }] });
    expect(shown(await waitFor(main.api, 'transcript', (all) => all.at(-1)?.kind === 'interruption', { sessionId: id }))).toEqual([
      ['user', 'Fix the login bug'],
      ['agent', 'Fixing it.'],
    ]);
    expect(machine.claudeAcpMessages().filter((m) => m.message.method === 'session/prompt')).toHaveLength(1);
  });

  it("keeps the message queued, and says why, when Claude Code can't take it", async () => {
    const { main, id, listed } = await workingOn({ turns: [{ chunks: ['Fixing it.'], hold: 'never' }], steers: [{ error: 'Session ended' }] });

    await expect(main.api.invoke('sessions.steer', { id, queuedId: listed.queue![0]!.id })).rejects.toThrow('Claude Code could not take the message mid-run: Session ended');

    const [kept] = (await main.api.invoke('sessions.list')).filter((s) => s.id === id);
    expect(kept).toMatchObject({ status: 'working', queue: [{ id: listed.queue![0]!.id, text: 'Add a test too' }] });
    expect(shown(await waitFor(main.api, 'transcript', (all) => all.length > 0, { sessionId: id }))).toEqual([
      ['user', 'Fix the login bug'],
      ['agent', 'Fixing it.'],
    ]);
  });

  it('sends the message as the next prompt when the run ended while Claude Code was being steered', async () => {
    const { main, machine, id, listed } = await workingOn({ turns: [{ chunks: ['Fixing it.'], hold: 'done' }, { chunks: ['Test added.'] }], steers: [{ holdAnswer: 'steering' }] });
    const steered = main.api.invoke('sessions.steer', { id, queuedId: listed.queue![0]!.id });
    await until(() => machine.claudeAcpMessages().some((m) => m.message.method === '_session/steering'));
    machine.release('done');
    await waitFor(main.api, 'sessions', session(id, finished));

    machine.release('steering');
    await steered;

    await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'agent' && i.text === 'Test added.' && !i.streaming), { sessionId: id });
    expect(shown(await waitFor(main.api, 'transcript', (all) => all.length > 0, { sessionId: id }))).toEqual([
      ['user', 'Fix the login bug'],
      ['agent', 'Fixing it.'],
      ['user', 'Add a test too'],
      ['agent', 'Test added.'],
    ]);
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)?.queue).toBeUndefined();
  });

  it('sends the message as the next prompt when the run ended, leaving a Background command running, while Claude Code was being steered', async () => {
    const background = [
      { update: { sessionUpdate: 'tool_call', toolCallId: 'toolu_bg', name: 'Bash', title: 'npm run dev', kind: 'execute', status: 'pending', rawInput: { command: 'npm run dev', run_in_background: true } } },
      { update: { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_bg', status: 'completed', _meta: { claudeCode: { toolName: 'Bash', toolResponse: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bt_dev' } } } } },
      'Serving.',
    ];
    const { main, machine, id, listed } = await workingOn({ turns: [{ chunks: background, hold: 'done' }, { chunks: ['Test added.'] }], steers: [{ holdAnswer: 'steering' }] });
    const steered = main.api.invoke('sessions.steer', { id, queuedId: listed.queue![0]!.id });
    await until(() => machine.claudeAcpMessages().some((m) => m.message.method === '_session/steering'));
    machine.release('done');
    await waitFor(main.api, 'sessions', session(id, (s) => s.backgroundOnly === true));

    machine.release('steering');
    await steered;

    await waitFor(main.api, 'transcript', (all) => all.some((i) => i.kind === 'agent' && i.text === 'Test added.' && !i.streaming), { sessionId: id });
    expect(shown(await waitFor(main.api, 'transcript', (all) => all.length > 0, { sessionId: id }))).toEqual([
      ['user', 'Fix the login bug'],
      ['agent', 'Serving.'],
      ['user', 'Add a test too'],
      ['agent', 'Test added.'],
    ]);
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)?.queue).toBeUndefined();
  });

  it('keeps the message queued when Claude Code took it into the run Stop then cancelled', async () => {
    const { main, machine, id, listed } = await workingOn({ turns: [{ chunks: ['Fixing it.'], hold: 'never' }], steers: [{ holdReply: 'steering' }] });
    const steered = main.api.invoke('sessions.steer', { id, queuedId: listed.queue![0]!.id });
    await until(() => machine.claudeAcpMessages().some((m) => m.message.method === '_session/steering'));
    await main.api.invoke('sessions.stop', { id });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));

    machine.release('steering');
    await steered;

    const [stopped] = (await main.api.invoke('sessions.list')).filter((s) => s.id === id);
    expect(stopped).toMatchObject({ waitingReason: 'stopped', queue: [{ id: listed.queue![0]!.id, text: 'Add a test too' }] });
    expect(shown(await waitFor(main.api, 'transcript', (all) => all.at(-1)?.kind === 'interruption', { sessionId: id }))).toEqual([
      ['user', 'Fix the login bug'],
      ['agent', 'Fixing it.'],
    ]);
  });

  it('keeps the message queued when Stop cancels the run Claude Code took it into, leaving a Background command running', async () => {
    const background = [
      { update: { sessionUpdate: 'tool_call', toolCallId: 'toolu_bg', name: 'Bash', title: 'npm run dev', kind: 'execute', status: 'pending', rawInput: { command: 'npm run dev', run_in_background: true } } },
      { update: { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_bg', status: 'completed', _meta: { claudeCode: { toolName: 'Bash', toolResponse: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bt_dev' } } } } },
      'Serving.',
    ];
    const { main, machine, id, listed } = await workingOn({ turns: [{ chunks: background, hold: 'never' }], steers: [{ holdReply: 'steering' }] });
    const steered = main.api.invoke('sessions.steer', { id, queuedId: listed.queue![0]!.id });
    await until(() => machine.claudeAcpMessages().some((m) => m.message.method === '_session/steering'));
    await main.api.invoke('sessions.stop', { id });
    await waitFor(main.api, 'sessions', session(id, (s) => s.backgroundOnly === true));

    machine.release('steering');
    await steered;

    const [kept] = (await main.api.invoke('sessions.list')).filter((s) => s.id === id);
    expect(kept).toMatchObject({ status: 'working', backgroundOnly: true, queue: [{ id: listed.queue![0]!.id, text: 'Add a test too' }] });
    expect(machine.claudeAcpMessages().filter((m) => m.message.method === 'session/prompt')).toHaveLength(1);
  });

  it('keeps the message queued, for when the Session reopens, when it is archived while Claude Code is being steered', async () => {
    const { main, machine, id, listed } = await workingOn({ turns: [{ chunks: ['Fixing it.'], hold: 'never' }], steers: [{ holdReply: 'steering' }] });
    const steered = main.api.invoke('sessions.steer', { id, queuedId: listed.queue![0]!.id });
    await until(() => machine.claudeAcpMessages().some((m) => m.message.method === '_session/steering'));

    await main.api.invoke('sessions.archive', { id });
    machine.release('steering');
    await steered;

    const [archived] = (await main.api.invoke('sessions.list')).filter((s) => s.id === id);
    expect(archived).toMatchObject({ status: 'archived', queue: [{ id: listed.queue![0]!.id, text: 'Add a test too' }] });
    expect(shown(await waitFor(main.api, 'transcript', (all) => all.length > 0, { sessionId: id }))).toEqual([
      ['user', 'Fix the login bug'],
      ['agent', 'Fixing it.'],
    ]);
  });

  it('Stop interrupts the run and keeps the queue', async () => {
    const { main, machine, id } = await workingOn({ turns: [{ chunks: ['Fixing it.'], hold: 'never' }] });

    await main.api.invoke('sessions.stop', { id });

    const [stopped] = await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
    expect(stopped).toMatchObject({ waitingReason: 'stopped', queue: [{ text: 'Add a test too' }] });
    expect(machine.claudeAcpMessages().filter((m) => m.message.method === 'session/cancel')).toHaveLength(1);
  });
});
