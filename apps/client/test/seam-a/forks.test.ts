import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Commands, EnvironmentStatus, Session, TranscriptItem } from '../../src/shared/api';
import { git, startMain, tempDir, waitFor, type AcpTurn, type Machine, type MainHarness, type OpencodeScript } from './harness';
import { machineWithClone, ready, session, signedIn } from './worktrees';

const windows = process.platform === 'win32';
const finished = (s: Session) => s.status === 'waiting' && s.waitingReason === 'finished';
const models = [{ providerID: 'anthropic', id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', context: 200_000 }];
const claudeReady = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.find((a) => a.name === 'Claude Code')?.state === 'ready';
const said = (text: string, messageId: string) => ({ update: { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } } });

interface Started {
  machine: Machine;
  checkout: string;
  main: MainHarness;
  projectId: number;
}

async function started(acp: OpencodeScript['acp'], claudeTurns?: AcpTurn[], { refuse = false, userDataDir }: { refuse?: boolean; userDataDir?: string } = {}): Promise<Started> {
  const { machine, checkout } = machineWithClone();
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, models, acp });
  if (claudeTurns) machine.installClaude({ version: '2.1.332', signedIn: true, acp: { models: [{ value: 'default', name: 'Default' }, { value: 'haiku', name: 'Haiku' }], turns: claudeTurns, refuse } });
  const main = await startMain({ machine, userDataDir });
  await waitFor(main.api, 'environments', claudeTurns ? claudeReady : ready);
  const project = await main.api.invoke('projects.link', { path: checkout });
  return { machine, checkout, main, projectId: project.id };
}

async function talk({ main, projectId }: Started, prompts: string[], start: Partial<Commands['sessions.create']['params']> = {}): Promise<Session> {
  const [first, ...later] = prompts;
  const { id } = await main.api.invoke('sessions.create', { projectId, workingCopy: 'checkout', prompt: first!, agent: 'OpenCode', ...start });
  await waitFor(main.api, 'sessions', session(id, finished));
  for (const prompt of later) {
    await main.api.invoke('sessions.send', { id, prompt });
    await waitFor(main.api, 'sessions', session(id, finished));
  }
  return (await main.api.invoke('sessions.list')).find((s) => s.id === id)!;
}

async function fork(at: Started, source: Session, itemId: number, params: Partial<Commands['sessions.create']['params']> = {}): Promise<Session> {
  const { id } = await at.main.api.invoke('sessions.create', { projectId: at.projectId, workingCopy: 'checkout', prompt: 'Go another way', agent: source.agent, ...params, fork: { sessionId: source.id, itemId } });
  await waitFor(at.main.api, 'sessions', session(id, finished));
  return (await at.main.api.invoke('sessions.list')).find((s) => s.id === id)!;
}

const transcript = ({ main }: Started, id: number): Promise<TranscriptItem[]> => waitFor(main.api, 'transcript', (items) => items.length > 0, { sessionId: id });
const outline = (items: TranscriptItem[]) => items.map((i) => ('text' in i ? `${i.kind}: ${i.text}` : i.kind));

type Block = { type: string; text?: string; uri?: string; name?: string };
const blocks = (messages: Array<{ message: { method?: string; params?: Record<string, unknown> } }>): Block[][] => messages.filter((m) => m.message.method === 'session/prompt').map((m) => m.message.params!.prompt as Block[]);
const lastPrompt = (machine: Machine) => blocks(machine.acpMessages()).at(-1)!;
const forks = (messages: Array<{ message: { method?: string; params?: Record<string, unknown> } }>) => messages.filter((m) => m.message.method === 'session/fork').map((m) => m.message.params!);

const THREE_TURNS = { turns: [{ chunks: ['Alpha.'] }, { chunks: ['Beta.'] }, { chunks: ['Gamma.'] }] };

describe('forking a message', () => {
  it("copies the conversation up to and including the agent's reply, then marks where it was forked", async () => {
    const at = await started(THREE_TURNS);
    const source = await talk(at, ['One', 'Two', 'Three']);

    const forked = await fork(at, source, 3);

    const items = await transcript(at, forked.id);
    expect(outline(items).slice(0, 6)).toEqual(['user: One', 'agent: Alpha.', 'user: Two', 'agent: Beta.', 'forked', 'user: Go another way']);
    expect(items[4]).toMatchObject({ kind: 'forked', sessionId: source.id, title: source.title });
    expect(items.map((i) => i.id)).toEqual(items.map((_, index) => index));
    expect(outline(await transcript(at, source.id))).toHaveLength(6);
  });

  it("copies the conversation up to the turn before the user's message", async () => {
    const at = await started(THREE_TURNS);
    const source = await talk(at, ['One', 'Two', 'Three']);

    const forked = await fork(at, source, 4);

    expect(outline(await transcript(at, forked.id)).slice(0, 6)).toEqual(['user: One', 'agent: Alpha.', 'user: Two', 'agent: Beta.', 'forked', 'user: Go another way']);
  });

  it('tells the agent what was said before the fork, ahead of the first message only', async () => {
    const at = await started(THREE_TURNS);
    const source = await talk(at, ['One', 'Two', 'Three']);

    const forked = await fork(at, source, 1);

    const [context, message] = lastPrompt(at.machine);
    expect(context!.text).toContain('User: One\n\nAgent: Alpha.');
    expect(context!.text).not.toContain('Two');
    expect(message).toEqual({ type: 'text', text: 'Go another way' });
    await at.main.api.invoke('sessions.send', { id: forked.id, prompt: 'And then?' });
    await waitFor(at.main.api, 'sessions', session(forked.id, finished));
    expect(lastPrompt(at.machine)).toEqual([{ type: 'text', text: 'And then?' }]);
  });

  it('starts with no history when the first message is forked', async () => {
    const at = await started(THREE_TURNS);
    const source = await talk(at, ['One', 'Two']);

    const forked = await fork(at, source, 0);

    expect(outline(await transcript(at, forked.id)).slice(0, 2)).toEqual(['forked', 'user: Go another way']);
    expect(lastPrompt(at.machine)).toEqual([{ type: 'text', text: 'Go another way' }]);
  });

  it("keeps the first and latest turns of a long conversation, and gives the agent a file with all of it", async () => {
    const long = (word: string) => `${word} `.repeat(6_000).trim();
    const at = await started({ turns: [{ chunks: ['First reply.'] }, ...['bravo', 'charlie', 'delta', 'echo', 'foxtrot'].map((word) => ({ chunks: [long(word)] })), { chunks: ['Last reply.'] }] });
    const source = await talk(at, ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven']);

    await fork(at, source, 11, { agent: 'OpenCode' });

    const [context, , file] = lastPrompt(at.machine);
    expect(context!.text!.length).toBeLessThan(66_000);
    expect(context!.text).toContain('First reply.');
    expect(context!.text).toContain('foxtrot');
    expect(context!.text).not.toContain('bravo');
    const path = fileURLToPath(file!.uri!);
    expect(context!.text).toContain(path.replaceAll('\\', '/'));
    const whole = readFileSync(path, 'utf8');
    expect(whole).toContain(long('bravo'));
    expect(whole).toContain(long('foxtrot'));
  });

  it('hands the conversation over again when the first run could not start, after a restart too', async () => {
    const userDataDir = tempDir('loom-forks-');
    const at = await started(THREE_TURNS, undefined, { userDataDir });
    const source = await talk(at, ['One', 'Two']);
    at.machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, models, acp: { ...THREE_TURNS, holdNew: 'never' } });
    const { id } = await at.main.api.invoke('sessions.create', { projectId: at.projectId, workingCopy: 'checkout', prompt: 'Go another way', agent: 'OpenCode', fork: { sessionId: source.id, itemId: 1 } });
    await at.main.close();
    at.machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, models, acp: THREE_TURNS });
    const main = await startMain({ machine: at.machine, userDataDir });
    await waitFor(main.api, 'environments', ready);

    await main.api.invoke('sessions.send', { id, prompt: 'Try now' });

    await waitFor(main.api, 'sessions', session(id, finished));
    expect(lastPrompt(at.machine)[0]!.text).toContain('Agent: Alpha.');
  });

  it('waits for a slash command to be over before it tells the agent, as a command must come first', async () => {
    const at = await started(THREE_TURNS);
    const source = await talk(at, ['One', 'Two']);

    const forked = await fork(at, source, 1, { prompt: '/compact' });

    expect(lastPrompt(at.machine)).toEqual([{ type: 'text', text: '/compact' }]);
    await at.main.api.invoke('sessions.send', { id: forked.id, prompt: 'Go on' });
    await waitFor(at.main.api, 'sessions', session(forked.id, finished));
    expect(lastPrompt(at.machine)[0]!.text).toContain('Agent: Alpha.');
  });

  it('forks a finished turn while the agent works on a later one, and refuses the one going on', async () => {
    const at = await started({ turns: [{ chunks: ['Alpha.'] }, { chunks: ['Beta so far', { hold: 'beta' }] }] });
    const source = await talk(at, ['One']);
    await at.main.api.invoke('sessions.send', { id: source.id, prompt: 'Two' });
    await waitFor(at.main.api, 'transcript', (items) => items.length === 4, { sessionId: source.id });
    const params = { projectId: at.projectId, workingCopy: 'checkout' as const, prompt: 'Go another way', agent: 'OpenCode' };

    await expect(at.main.api.invoke('sessions.start', { ...params, fork: { sessionId: source.id, itemId: 3 } })).rejects.toThrow('Wait for the agent to finish this turn before forking it.');
    const forked = await fork(at, source, 1);

    expect(outline(await transcript(at, forked.id)).slice(0, 3)).toEqual(['user: One', 'agent: Alpha.', 'forked']);
    at.machine.release('beta');
  });

  it("copies the Attachments, so the fork outlives its source", async () => {
    const userDataDir = tempDir('loom-forks-');
    const at = await started(THREE_TURNS, undefined, { userDataDir });
    const source = await talk(at, ['Read this', 'Two'], { attachments: [{ name: 'notes.txt', data: new TextEncoder().encode('remember\n') }] });

    const forked = await fork(at, source, 1);
    await at.main.api.invoke('sessions.delete', { id: source.id });

    const [first] = await transcript(at, forked.id);
    const [file] = (first as Extract<TranscriptItem, { kind: 'user' }>).attachments!;
    expect(Buffer.from(await at.main.api.invoke('sessions.attachment', { id: forked.id, ...file! })).toString()).toBe('remember\n');
  });

  it('sends an Attachment of the forked message again from where Loom keeps it, whatever its size', async () => {
    const at = await started(THREE_TURNS);
    const data = new Uint8Array(33 * 1024 * 1024).fill(7);
    const big = join(tempDir('loom-forks-'), 'big.log');
    writeFileSync(big, data);
    const source = await talk(at, ['Read this'], { attachments: [{ name: 'big.log', path: big }] });
    const [first] = await transcript(at, source.id);
    const [file] = (first as Extract<TranscriptItem, { kind: 'user' }>).attachments!;

    const path = await at.main.api.invoke('sessions.attachmentPath', { id: source.id, ...file! });
    const forked = await fork(at, source, 0, { attachments: [{ name: 'big.log', path }] });

    const [, sent] = await transcript(at, forked.id);
    expect(sent).toMatchObject({ kind: 'user', attachments: [{ name: 'big.log', size: data.byteLength, hash: file!.hash }] });
    await expect(at.main.api.invoke('sessions.attachmentPath', { id: source.id, name: 'big.log', hash: '../../etc' })).rejects.toThrow('Loom no longer has "big.log".');
  });

  it("is an ordinary Session that doesn't repeat the issue already in the conversation", async () => {
    const at = await started(THREE_TURNS);
    const issue = { number: 7, title: 'Login fails', body: 'It 500s.', url: 'https://github.com/acme/billing/issues/7' };
    const source = await talk(at, ['Fix it', 'Two'], { issue });

    const forked = await fork(at, source, 1, { issue });

    expect(forked.issue).toEqual({ number: 7, url: issue.url });
    expect(forked.parentId).toBeUndefined();
    expect(forked.mergeRequest).toBeUndefined();
    expect(lastPrompt(at.machine).at(-1)).toEqual({ type: 'text', text: 'Go another way' });
  });
});

describe("the agent's own fork", () => {
  it('is used by OpenCode from the end of the conversation, in the same folder', async () => {
    const at = await started(THREE_TURNS);
    const source = await talk(at, ['One', 'Two']);

    const forked = await fork(at, source, 3);

    expect(forks(at.machine.acpMessages())).toEqual([expect.objectContaining({ sessionId: source.agentSessionId, cwd: at.checkout })]);
    expect(forked.agentSessionId).toMatch(/^ses_fork/);
    expect(lastPrompt(at.machine)).toEqual([{ type: 'text', text: 'Go another way' }]);
  });

  it('is not asked of OpenCode at an earlier message, where it would fork everything', async () => {
    const at = await started(THREE_TURNS);
    const source = await talk(at, ['One', 'Two']);

    await fork(at, source, 1);

    expect(forks(at.machine.acpMessages())).toEqual([]);
  });

  it("is not used while the source's own agent still waits to be told the conversation it was forked from", async () => {
    const at = await started(THREE_TURNS);
    const source = await talk(at, ['One', 'Two']);
    const command = await fork(at, source, 1, { prompt: '/compact' });
    const reply = (await transcript(at, command.id)).findLast((item) => item.kind === 'agent')!;

    await fork(at, command, reply.id);

    expect(forks(at.machine.acpMessages())).toEqual([]);
    expect(lastPrompt(at.machine)[0]!.text).toContain('User: One');
  });

  it("doesn't count the source's cost again", async () => {
    const at = await started({ turns: [{ chunks: ['Alpha.'], cost: 2, used: 100 }] });
    const source = await talk(at, ['One']);
    at.machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, models, acp: { turns: [{ chunks: ['Beta.'], cost: 2.5, used: 100 }] } });

    const forked = await fork(at, source, 1);

    expect(forked.usage?.reportedCost).toBeCloseTo(0.5);
  });

  it('gives way to telling the agent what was said when it is refused', async () => {
    const at = await started({ ...THREE_TURNS, refuse: ['session/fork'] });
    const source = await talk(at, ['One', 'Two']);

    await fork(at, source, 3);

    expect(forks(at.machine.acpMessages())).toHaveLength(1);
    expect(lastPrompt(at.machine)[0]!.text).toContain('Agent: Beta.');
  });

  it.skipIf(windows)('is used by Claude Code at an earlier message, on another model', async () => {
    const at = await started(THREE_TURNS, [{ chunks: [said('Alpha ', 'msg_1'), said('done.', 'msg_2')] }, { chunks: [said('Beta.', 'msg_3')] }]);
    const source = await talk(at, ['One', 'Two'], { agent: 'Claude Code' });

    await fork(at, source, 2, { model: 'haiku' });

    const [asked] = forks(at.machine.claudeAcpMessages());
    expect(asked).toMatchObject({ sessionId: source.agentSessionId, cwd: at.checkout, _meta: { claudeCode: { options: expect.any(Object) }, jetbrains: { air: { fork: { version: 1, messageId: 'msg_2' } } } } });
    expect(blocks(at.machine.claudeAcpMessages()).at(-1)).toEqual([{ type: 'text', text: 'Go another way' }]);
  });

  it.skipIf(windows)('is not used when Claude Code named no message, or to go from one agent to another', async () => {
    const at = await started(THREE_TURNS, [{ chunks: ['Alpha.'] }]);
    const unnamed = await talk(at, ['One'], { agent: 'Claude Code' });

    await fork(at, unnamed, 1);
    await fork(at, unnamed, 1, { agent: 'OpenCode' });

    expect(forks([...at.machine.claudeAcpMessages(), ...at.machine.acpMessages()])).toEqual([]);
    expect(blocks(at.machine.claudeAcpMessages()).at(-1)![0]!.text).toContain('Agent: Alpha.');
    expect(lastPrompt(at.machine)[0]!.text).toContain('Agent: Alpha.');
  });
});

describe('the working copy of a fork', () => {
  it("is the source's worktree, or a copy of it with its commits and uncommitted files", async () => {
    const at = await started(THREE_TURNS);
    const source = await talk(at, ['One', 'Two'], { workingCopy: 'worktree', branch: 'loom/first' });
    const { path } = source.workingCopy;
    at.machine.commit(path, 'committed.txt', 'committed\n');
    writeFileSync(join(path, 'README.md'), 'changed\n');
    writeFileSync(join(path, 'untracked.txt'), 'untracked\n');

    const same = await fork(at, source, 1, { workingCopy: 'worktree', existing: { worktree: path } });
    const copy = await fork(at, source, 3, { workingCopy: 'worktree', copyOf: path, branch: 'loom/second' });

    expect(same.workingCopy.path).toBe(path);
    expect(copy.branch).toBe('loom/second');
    expect(copy.workingCopy.path).not.toBe(path);
    expect(git(copy.workingCopy.path, 'rev-parse', 'HEAD')).toBe(git(path, 'rev-parse', 'HEAD'));
    expect(git(copy.workingCopy.path, 'status', '--porcelain')).toBe(git(path, 'status', '--porcelain'));
    expect(readFileSync(join(copy.workingCopy.path, 'README.md'), 'utf8')).toBe('changed\n');
    expect(existsSync(join(copy.workingCopy.path, 'untracked.txt'))).toBe(true);
    expect(forks(at.machine.acpMessages())).toEqual([]);
  });

  it("can't be a copy of a folder that isn't the Project's worktree", async () => {
    const at = await started(THREE_TURNS);

    await expect(at.main.api.invoke('sessions.start', { projectId: at.projectId, workingCopy: 'worktree', copyOf: at.machine.home, prompt: 'Copy it' })).rejects.toThrow("isn't a worktree of");
  });
});
