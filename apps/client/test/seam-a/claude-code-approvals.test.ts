import { describe, expect, it } from 'vitest';
import { IDLE_STOP_MS } from '../../src/main/sessions/sessions';
import type { ApprovalCategory, ApprovalPolicy, EnvironmentStatus, Session, TranscriptItem } from '../../src/shared/api';
import { processEnded, startMain, tempMachine, waitFor, type AcpTurn, type ClaudeScript, type ClaudeToolUse } from './harness';

const windows = process.platform === 'win32';

const claudeReady = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.find((a) => a.name === 'Claude Code')?.state === 'ready';
const session = (id: number, check: (s: Session) => boolean) => (sessions: Session[]) => sessions.some((s) => s.id === id && check(s));
const waitingOn = (id: number, reason: Session['waitingReason']) => session(id, (s) => s.status === 'waiting' && s.waitingReason === reason);
type Approval = Extract<TranscriptItem, { kind: 'approval' }>;
const approvals = (items: TranscriptItem[]) => items.filter((i): i is Approval => i.kind === 'approval');
type Tool = Extract<TranscriptItem, { kind: 'tool' }>;
const toolStates = (items: TranscriptItem[]) => Object.fromEntries(items.filter((i): i is Tool => i.kind === 'tool').map((t) => [t.toolCallId, t.status]));

const bash = (command: string, toolCallId = 'toolu_sh'): { tool: ClaudeToolUse } => ({ tool: { toolCallId, name: 'Bash', input: { command, description: command } } });
const write = (file_path: string, toolCallId = 'toolu_w'): { tool: ClaudeToolUse } => ({ tool: { toolCallId, name: 'Write', input: { file_path, content: 'hi\n' } } });
const mcp = (name: string, toolCallId = 'toolu_mcp'): { tool: ClaudeToolUse } => ({ tool: { toolCallId, name, input: { title: 'Flaky test' } } });

const attachmentsOf = (home: string) => `${home}/.cache/loom/attachments`;

interface Setup {
  turns: AcpTurn[] | ((checkout: string, home: string) => AcpTurn[]);
  settings?: ClaudeScript['settings'];
  resumedTurns?: AcpTurn[];
}

async function startSession({ turns, settings, resumedTurns }: Setup, options: { workingCopy?: 'checkout' | 'worktree'; approvalMode?: 'full'; policy?: Partial<ApprovalPolicy> } = {}) {
  const machine = tempMachine();
  const checkout = machine.gitClone(machine.gitOrigin('billing-api', 'main'), 'billing-api');
  machine.installClaude({ version: '2.1.332', signedIn: true, ...(settings ? { settings } : {}), acp: { turns: typeof turns === 'function' ? turns(checkout, machine.home) : turns, ...(resumedTurns ? { resumedTurns } : {}) } });
  const main = await startMain({ machine });
  await waitFor(main.api, 'environments', claudeReady);
  for (const [category, setting] of Object.entries(options.policy ?? {})) await main.api.invoke('settings.set', { approvals: { [category as ApprovalCategory]: setting } });
  const project = await main.api.invoke('projects.link', { path: checkout });
  const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: options.workingCopy ?? 'worktree', agent: 'Claude Code', prompt: 'Ship it', ...(options.approvalMode ? { approvalMode: options.approvalMode } : {}) });
  const stopped = await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
  const items = await waitFor(main.api, 'transcript', () => true, { sessionId: id });
  return { main, machine, checkout, id, session: stopped.find((s) => s.id === id)!, items };
}

type Started = Awaited<ReturnType<typeof startSession>>;

const permissionAnswers = ({ machine }: Pick<Started, 'machine'>) =>
  machine
    .claudeAcpMessages()
    .filter(({ message }) => message.method === undefined && message.id !== undefined && message.id >= 1000)
    .map(({ message }) => (message.result as { outcome?: { optionId?: string } } | undefined)?.outcome?.optionId);

const sessionNew = ({ machine }: Pick<Started, 'machine'>) => machine.claudeAcpMessages().find((m) => m.message.method === 'session/new')!.message.params!;
const claudeOptions = (started: Pick<Started, 'machine'>) => (sessionNew(started)._meta as { claudeCode: { options: { allowDangerouslySkipPermissions?: boolean; permissionMode?: string; settings: { permissions: { allow?: string[]; ask: string[] } } } } }).claudeCode.options;
const askRules = (started: Pick<Started, 'machine'>) => claudeOptions(started).settings.permissions.ask;
const allowRules = (started: Pick<Started, 'machine'>) => claudeOptions(started).settings.permissions.allow;

describe.skipIf(windows)("a Claude Code Session follows Loom's approval policy", () => {
  it("starts Claude Code in acceptEdits, with Loom's ask rules and bypassPermissions taken away", async () => {
    const started = await startSession({ turns: [{ chunks: ['Done.'] }] });

    expect(claudeOptions(started).allowDangerouslySkipPermissions).toBe(false);
    expect(claudeOptions(started).permissionMode).toBeUndefined();
    expect(askRules(started)).toEqual(expect.arrayContaining(['Bash(git push)', 'Bash(git push *)', 'Bash(git * push *)', 'Bash(gh *)', 'Bash(glab *)', 'Bash(sudo *)', 'Bash(npm * -g *)']));
    expect(askRules(started).filter((rule) => rule.startsWith('mcp__'))).toEqual([]);
    const modes = started.machine.claudeAcpMessages().filter((m) => m.message.method === 'session/set_config_option' && m.message.params?.configId === 'mode');
    expect(modes.map((m) => m.message.params!.value)).toEqual(['acceptEdits']);
  });

  it("allows Loom's own tools outright, so Claude Code never asks before them", async () => {
    const started = await startSession({ turns: [{ chunks: [mcp('mcp__loom__render_html', 'toolu_1'), mcp('mcp__loom__link_merge_request', 'toolu_2'), 'Done.'] }] });

    expect(allowRules(started)).toEqual(['mcp__loom']);
    expect(permissionAnswers(started)).toEqual([]);
    expect(approvals(started.items)).toEqual([]);
  });

  it('asks before what the categories set to Ask cover, naming the category, and runs the tool once approved', async () => {
    const started = await startSession(
      { turns: (checkout) => [{ chunks: [bash('git push --force origin HEAD', 'toolu_1'), bash('gh pr merge 12 --squash', 'toolu_2'), bash('sudo apt install jq', 'toolu_3'), write('/srv/elsewhere/notes.md', 'toolu_4'), mcp('mcp__github__create_issue', 'toolu_5'), 'Done.'] }] },
      { policy: { mcp: 'ask' } },
    );
    const { main, id } = started;
    const asked: Array<[string | undefined, string]> = [];
    for (let n = 1; n <= 5; n++) {
      const items = await waitFor(main.api, 'transcript', (list) => approvals(list).length === n, { sessionId: id });
      const card = approvals(items)[n - 1]!;
      asked.push([card.category, card.detail]);
      await main.api.invoke('sessions.approve', { id, itemId: card.id, decision: 'once' });
    }
    await waitFor(main.api, 'sessions', waitingOn(id, 'finished'));

    expect(asked).toEqual([
      ['otherPush', 'git push --force origin HEAD'],
      ['forge', 'gh pr merge 12 --squash'],
      ['system', 'sudo apt install jq'],
      ['writeElsewhere', '/srv/elsewhere/notes.md'],
      ['mcp', 'mcp__github__create_issue'],
    ]);
    expect(askRules(started)).toContain('mcp__*');
    expect(permissionAnswers(started)).toEqual(['allow-once', 'allow-once', 'allow-once', 'allow-once', 'allow-once']);
    const items = await waitFor(main.api, 'transcript', () => true, { sessionId: id });
    expect(toolStates(items)).toEqual({ toolu_1: 'completed', toolu_2: 'completed', toolu_3: 'completed', toolu_4: 'completed', toolu_5: 'completed' });
  });

  it('answers itself what its policy allows, even what Claude Code asks about by default, with no card', async () => {
    const started = await startSession(
      { turns: [{ chunks: [bash('git push -u origin HEAD', 'toolu_1'), bash('gh pr view --json url', 'toolu_2'), bash('gh issue close 4', 'toolu_3'), write('/srv/elsewhere/notes.md', 'toolu_4'), mcp('mcp__github__create_issue', 'toolu_5'), 'Done.'] }] },
      { policy: { forge: 'allow', writeElsewhere: 'allow' } },
    );

    expect(started.session.waitingReason).toBe('finished');
    expect(approvals(started.items)).toEqual([]);
    expect(askRules(started).filter((rule) => rule.startsWith('Bash(gh') || rule.startsWith('mcp__'))).toEqual([]);
    expect(permissionAnswers(started)).toEqual(['allow-once', 'allow-once', 'allow-once', 'allow-once', 'allow-once']);
  });

  it('never asks before edits in the working copy, the temp directory or the attachments folder', async () => {
    const started = await startSession({
      turns: (_checkout, home) => [{ chunks: [write('$CWD/src/app.ts', 'toolu_1'), write('/tmp/loom-scratch.md', 'toolu_2'), write(`${attachmentsOf(home)}/a1/notes.md`, 'toolu_3'), 'Done.'] }],
    });

    expect(started.session.waitingReason).toBe('finished');
    expect(permissionAnswers(started)).toEqual([]);
    expect(toolStates(started.items)).toEqual({ toolu_1: 'completed', toolu_2: 'completed', toolu_3: 'completed' });
  });

  it("lets Loom's own tools through when MCP tools ask", async () => {
    const started = await startSession({ turns: [{ chunks: [mcp('mcp__loom__link_issue', 'toolu_1'), 'Done.'] }] }, { policy: { mcp: 'ask' } });

    expect(started.session.waitingReason).toBe('finished');
    expect(approvals(started.items)).toEqual([]);
    expect(permissionAnswers(started)).toEqual(['allow-once']);
  });

  it('approves everything in a Full access Session, a push to the default branch included, with no card', async () => {
    const started = await startSession({ turns: [{ chunks: [bash('git push origin HEAD:main', 'toolu_1'), bash('sudo make install', 'toolu_2'), write('/srv/elsewhere/notes.md', 'toolu_3'), 'Done.'] }] }, { approvalMode: 'full' });

    expect(started.session).toMatchObject({ fullAccess: true, waitingReason: 'finished' });
    expect(approvals(started.items)).toEqual([]);
    expect(permissionAnswers(started)).toEqual(['allow-once', 'allow-once', 'allow-once']);
    expect(claudeOptions(started).allowDangerouslySkipPermissions).toBe(false);
    expect(askRules(started)).toContain('Bash(git push *)');
  });

  for (const defaultMode of ['bypassPermissions', 'plan']) {
    it(`behaves the same with the user's defaultMode ${defaultMode}, and their allow rules don't let through what Loom asks about`, async () => {
      const started = await startSession({
        settings: { permissions: { defaultMode, allow: ['Bash(git push:*)', 'Write'] } },
        turns: [{ chunks: [write('$CWD/src/app.ts', 'toolu_1'), bash('git push --force origin HEAD', 'toolu_2'), 'Done.'] }],
      });

      const [card] = approvals(started.items);
      expect(card).toMatchObject({ category: 'otherPush', detail: 'git push --force origin HEAD', state: 'asked' });
      expect(toolStates(started.items).toolu_1).toBe('completed');
    });
  }

  it("brings what the user's own ask rules ask about, with no category and no Approve always", async () => {
    const started = await startSession({ settings: { permissions: { ask: ['Bash(npm publish *)'] } }, turns: [{ chunks: [bash('npm publish --access public', 'toolu_1'), 'Done.'] }] });
    const { main, id } = started;

    const [card] = approvals(started.items);
    expect(card).toEqual({ kind: 'approval', id: 2, toolCallId: 'toolu_1', title: 'npm publish --access public', tool: 'Bash', actionKind: 'command', detail: 'npm publish --access public', state: 'asked' });
    await expect(main.api.invoke('sessions.approve', { id, itemId: card!.id, decision: 'always' })).rejects.toThrow("agent doesn't offer");
    await main.api.invoke('sessions.approve', { id, itemId: card!.id, decision: 'once' });
    await waitFor(main.api, 'sessions', waitingOn(id, 'finished'));
    expect(permissionAnswers(started)).toEqual(['allow-once']);
  });

  it("Approve always, on what Claude Code asks about by default, picks its own always-allow option, so it doesn't ask again", async () => {
    const started = await startSession({ turns: [{ chunks: [bash('npm test', 'toolu_1'), bash('npm test', 'toolu_2'), 'Done.'] }] });
    const { main, id } = started;

    const [card] = approvals(started.items);
    expect(card).toMatchObject({ tool: 'Bash', detail: 'npm test', always: true, state: 'asked' });
    expect(card!.category).toBeUndefined();
    await main.api.invoke('sessions.approve', { id, itemId: card!.id, decision: 'always' });
    await waitFor(main.api, 'sessions', waitingOn(id, 'finished'));

    expect(permissionAnswers(started)).toEqual(['allow-with-updates']);
    const items = await waitFor(main.api, 'transcript', () => true, { sessionId: id });
    expect(approvals(items).map((a) => a.state)).toEqual(['approved-always']);
    expect(toolStates(items)).toEqual({ toolu_1: 'completed', toolu_2: 'completed' });
  });

  it("keeps Loom's mode and rules once Claude Code takes the conversation up again", async () => {
    const started = await startSession({
      settings: { permissions: { defaultMode: 'plan' } },
      turns: [{ chunks: ['Done.'] }],
      resumedTurns: [{ chunks: [write('$CWD/src/app.ts', 'toolu_1'), bash('git push --force origin HEAD', 'toolu_2')] }],
    });
    const { main, machine, id } = started;

    await main.elapse(IDLE_STOP_MS);
    await processEnded(machine.claudeAcpMessages()[0]!.pid);
    await main.api.invoke('sessions.send', { id, prompt: 'Push it' });

    await waitFor(main.api, 'sessions', waitingOn(id, 'approval'));
    const resumed = machine.claudeAcpMessages().find((m) => m.message.method === 'session/resume')!.message.params!;
    expect(resumed._meta).toEqual(sessionNew(started)._meta);
    const items = await waitFor(main.api, 'transcript', () => true, { sessionId: id });
    expect(toolStates(items).toolu_1).toBe('completed');
    expect(approvals(items)[0]).toMatchObject({ category: 'otherPush', state: 'asked' });
  });
});
