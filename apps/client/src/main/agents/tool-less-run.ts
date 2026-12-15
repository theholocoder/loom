import { DEFAULT_APPROVALS, type TokenCounts } from '../../shared/api';
import type { Clock, TimerHandle } from '../clock';
import type { BridgeCall } from '../environments/exec';
import type { AgentAdapter, AgentEnvironment, AgentEvent, AgentSession } from './adapter';

const WRITE_TIMEOUT_MS = 30_000;

export interface ToolLessEnvironment extends AgentEnvironment {
  ready(): Promise<void>;
  tempDir(): string;
  request: BridgeCall;
}

export const TOOL_LESS_FOLDERS = {
  highlights: { name: 'loom-highlights', readme: "Session highlights' checks run here, with every tool refused.\n" },
  names: { name: 'loom-names', readme: 'Smart names for new Sessions are asked for here, with every tool refused.\n' },
};

export type ToolLessFolder = (typeof TOOL_LESS_FOLDERS)[keyof typeof TOOL_LESS_FOLDERS];

export function isToolLessFolder(path: string): boolean {
  return Object.values(TOOL_LESS_FOLDERS).some(({ name }) => path.endsWith(`/${name}`));
}

const folderWrites = new Map<string, Promise<unknown>>();

// A folder of the runs' own, made by writing a file in it: the temp directory itself may not be there yet (native Windows).
function writeFolder(environment: ToolLessEnvironment, path: string, readme: string): Promise<unknown> {
  const write = (folderWrites.get(path) ?? Promise.resolve())
    .catch(() => {})
    .then(() => environment.request('files.write', WRITE_TIMEOUT_MS, { path: `${path}/README.md`, data: Buffer.from(readme, 'utf8').toString('base64') }));
  folderWrites.set(path, write);
  return write;
}

export interface ToolLessRun {
  adapter: AgentAdapter;
  environment: ToolLessEnvironment;
  folder: ToolLessFolder;
  prompt: string;
  pick: { model?: string; effort?: string };
  clock: Clock;
  timeoutMs: number;
  timeoutError: string;
  onOpened?: (conversationId: string) => Promise<void>;
  onClosed?: (spent: { tokens?: TokenCounts; cost: number }) => Promise<void> | void;
}

export function askToolLess(run: ToolLessRun): Promise<string> {
  const { clock, timeoutMs, timeoutError } = run;
  const deadline: Deadline = { passed: false, stop: () => {} };
  let timer: TimerHandle | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = clock.setTimeout(() => {
      deadline.passed = true;
      deadline.stop();
      reject(new Error(timeoutError));
    }, timeoutMs);
  });
  const asked = ask(run, deadline);
  asked.catch(() => {});
  return Promise.race([asked, late]).finally(() => clock.clearTimeout(timer!));
}

interface Deadline {
  passed: boolean;
  stop: () => void;
}

async function ask({ adapter, environment, folder, prompt, pick, timeoutError, onOpened, onClosed }: ToolLessRun, deadline: Deadline): Promise<string> {
  await environment.ready();
  const tempDir = environment.tempDir();
  const workingCopy = `${tempDir}/${folder.name}`;
  await writeFolder(environment, workingCopy, folder.readme);
  if (deadline.passed) throw new Error(timeoutError);
  let reply = '';
  let settle: (outcome: { error?: string }) => void = () => {};
  const done = new Promise<{ error?: string }>((resolve) => (settle = resolve));
  let tokens: TokenCounts | undefined;
  let cost = 0;
  let agent: AgentSession | undefined;
  const onEvent = (event: AgentEvent) => {
    switch (event.type) {
      case 'text-delta':
        reply += event.text;
        return;
      case 'turn-usage':
        tokens = event.tokens;
        return;
      case 'usage':
        if (event.cost !== undefined) cost = event.cost;
        return;
      case 'approval-asked':
        return agent?.answer(event.requestId, { kind: 'approval', approved: false });
      case 'question-asked':
        return agent?.answer(event.requestId, { kind: 'question', answer: null });
      case 'trust-asked':
        return agent?.answer(event.requestId, { kind: 'trust', trusted: false });
      case 'run-settled':
        return settle({});
      case 'run-failed':
        return settle({ error: event.error });
      case 'closed':
        return settle({ error: event.error ?? `${adapter.name} stopped` });
    }
  };
  // `toolsOff` stands in for any approval policy; the adapter still takes one.
  agent = await adapter.open({ environment, workingCopy, tempDir, approvals: DEFAULT_APPROVALS, toolsOff: true, onEvent });
  try {
    await onOpened?.(agent.id);
    await agent.configure(pick);
    if (deadline.passed) throw new Error(timeoutError);
    deadline.stop = () => {
      agent!.cancel();
      settle({ error: timeoutError });
    };
    agent.prompt({ text: prompt, files: [] });
    const outcome = await done;
    if (outcome.error) throw new Error(outcome.error);
    return reply;
  } finally {
    await agent.close().catch(() => {});
    await onClosed?.({ tokens, cost });
  }
}
