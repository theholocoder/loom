import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { onTestFinished } from 'vitest';
import type { AgentEnvironment, AgentEvent, AgentSession, LoomTools, OpenOptions } from '../src/main/agents/adapter';
import { bridgeBinaryPath } from '../src/main/environments/bridge-path';
import type { LeadCall } from '../src/main/environments/bridge-connection';
import type { Channel, ChannelParams } from '../src/main/environments/channel';
import { DEFAULT_APPROVALS } from '../src/shared/api';

export const local: AgentEnvironment = {
  label: 'Native',
  openChannel: async ({ command, args = [], cwd, env }: ChannelParams) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => (stderr = (stderr + chunk.toString()).slice(-4000)));
    const channel = {
      listen: ({ onData, onExit }: Parameters<Channel['listen']>[0]) => {
        child.stdout.on('data', onData);
        child.on('exit', (code) => onExit({ exitCode: code ?? -1, stderr }));
      },
      write: async (data: string | Buffer) => void child.stdin.write(data),
      closeStdin: async () => void child.stdin.end(),
      kill: async () => void child.kill(),
    };
    return channel as unknown as Channel;
  },
};

export const sessionIn = (workingCopy: string, onEvent: OpenOptions['onEvent']): OpenOptions => ({ environment: local, workingCopy, tempDir: tmpdir(), approvals: DEFAULT_APPROVALS, onEvent });

export const bridgeBinary = bridgeBinaryPath(fileURLToPath(new URL('../../../bridge/dist', import.meta.url)));

export const loomTools = (env: LoomTools['env'] = []): LoomTools => ({ command: bridgeBinary, args: ['mcp'], env });

export async function standInBridge(answer: (call: LeadCall) => string): Promise<{ address: string; calls: LeadCall[] }> {
  const calls: LeadCall[] = [];
  const server = createServer((socket) => {
    createInterface({ input: socket }).once('line', (line) => {
      const call = JSON.parse(line) as LeadCall;
      calls.push(call);
      socket.end(JSON.stringify({ text: answer(call), isError: false }) + '\n');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => void server.close());
  const { port } = server.address() as { port: number };
  return { address: `127.0.0.1:${port}`, calls };
}

export const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', '-c', 'commit.gpgsign=false', ...args]);

export function gitRepository(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, 'init', '--quiet', '--initial-branch=main');
  return dir;
}

export const approvalAsked = (events: AgentEvent[]) => events.some((e) => e.type === 'approval-asked');

export type Open = (dir: string, onEvent: OpenOptions['onEvent']) => Promise<AgentSession>;

export type OpenWithLoomTools = (dir: string, tools: LoomTools, onEvent: OpenOptions['onEvent'], resume?: string) => Promise<AgentSession>;

export interface Turn {
  ended: AgentEvent['type'];
  events: AgentEvent[];
}

export interface Conversation {
  id: string;
  say(text: string): Promise<Turn>;
  close(): Promise<void>;
}

export const conversation = (prefix: string, open: Open): Promise<Conversation> => conversationIn(gitRepository(prefix), open);

export async function conversationIn(dir: string, open: Open): Promise<Conversation> {
  let events: AgentEvent[] = [];
  let settle: (event: AgentEvent) => void = () => {};
  const agent = await open(dir, (event) => {
    events.push(event);
    if (event.type === 'approval-asked') agent.answer(event.requestId, { kind: 'approval', approved: true });
    if (event.type === 'run-settled' || event.type === 'run-failed' || event.type === 'closed') settle(event);
  });
  onTestFinished(() => agent.close());
  return {
    id: agent.id,
    close: () => agent.close(),
    async say(text) {
      events = [];
      const ended = new Promise<AgentEvent>((resolve) => (settle = resolve));
      agent.prompt({ text, files: [] });
      return { ended: (await ended).type, events };
    },
  };
}
