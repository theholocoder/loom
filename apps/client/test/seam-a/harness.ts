import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach } from 'vitest';
import { createLoom, type Loom } from '../../src/main/loom';
import type { Clock, TimerHandle } from '../../src/main/clock';
import type { AgentAdapter } from '../../src/main/agents/adapter';
import type { Agent } from '../../src/main/agents/registry';
import type { LinkingOptions } from '../../src/main/machines/machines';
import type { PageEngine } from '../../src/main/browser/page';
import type { Updater } from '../../src/main/updates';
import type { LinkedLooms } from '../../src/main/machines/linked-looms';
import type { SqliteDriver } from '../../src/main/storage/sqlite';
import type { EnvironmentStatus, Feedback, LoomApi, Session, TopicArgs, TopicName, Topics, TranscriptItem } from '../../src/shared/api';
import { bridgeBinaryPath } from '../../src/main/environments/bridge-path';
import { FrameDecoder } from '../../src/main/environments/frames';
import clientPackage from '../../package.json';
import { standInWrapper, type StandInWrapper } from './wrapper';
import { SEAM_A_TEST_TIMEOUT_MS } from '../timeouts';

export const appVersion = clientPackage.version;

export const realBridgePath = bridgeBinaryPath(fileURLToPath(new URL('../../../../bridge/dist', import.meta.url)));

export class ManualClock implements Clock {
  private nextId = 1;
  private timers = new Map<number, { at: number; fn: () => void }>();

  constructor(private time = 1_000_000) {}

  now(): number {
    return this.time;
  }

  setTimeout(fn: () => void, ms: number): TimerHandle {
    const id = this.nextId++;
    this.timers.set(id, { at: this.time + ms, fn });
    return id;
  }

  clearTimeout(handle: TimerHandle): void {
    this.timers.delete(handle as number);
  }

  nextDue(): number | undefined {
    const times = [...this.timers.values()].map((t) => t.at);
    return times.length ? Math.min(...times) : undefined;
  }

  jumpTo(time: number): void {
    const moved = time - this.time;
    this.time = time;
    for (const timer of this.timers.values()) timer.at += moved;
  }

  advance(ms: number): void {
    const end = this.time + ms;
    for (;;) {
      const due = [...this.timers.entries()]
        .filter(([, t]) => t.at <= end)
        .sort(([a, ta], [b, tb]) => ta.at - tb.at || a - b)[0];
      if (!due) break;
      const [id, timer] = due;
      this.timers.delete(id);
      this.time = timer.at;
      timer.fn();
    }
    this.time = end;
  }
}

export * from './machine';
export * from './wrapper';
import { Machine, removeTemplates, type EditorInvocation, type OpencodeScript } from './machine';

afterAll(removeTemplates);

export function launched(machine: Machine, name: string, count = 1): Promise<EditorInvocation[]> {
  return polled(
    () => {
      const runs = machine.editorInvocations(name);
      return runs.length >= count ? runs : undefined;
    },
    () => `${name} was run ${machine.editorInvocations(name).length} times, want ${count}`,
  );
}

export interface MainHarness {
  api: LoomApi;
  ownApi: LoomApi;
  clock: ManualClock;
  userDataDir: string;
  agentLogsDir: string;
  machine: Machine;
  opened: string[];
  notifications: ShownNotification[];
  setWindowFocused(focused: boolean): void;
  bridge(): ChildProcess;
  bridgeStarts(): number;
  setBridgePath(path: string | undefined): void;
  /**
   * Moves the clock forward `ms` as time passes for real: what the bridges
   * were asked before lands first, and the native Environment's bridge
   * answers each ping it is sent on the way, so it isn't taken for frozen.
   */
  elapse(ms: number): Promise<void>;
  close(): Promise<void>;
}

// Undone last first after each test, so a folder is removed only once every
// main started after it has closed: Windows can't remove a database in use.
const open: Array<() => Promise<void>> = [];
afterEach(async () => {
  const errors: unknown[] = [];
  while (open.length) await open.pop()!().catch((error: unknown) => errors.push(error));
  if (errors.length) throw errors[0];
});

export function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  open.push(async () => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function tempMachine(): Machine {
  const machine = new Machine();
  open.push(async () => machine.remove());
  return machine;
}

export interface ShownNotification {
  title: string;
  body: string;
  click(): void;
}

export async function startMain(
  options: {
    userDataDir?: string;
    bridgePath?: string;
    appVersion?: string;
    machine?: Machine;
    maxUntrackedCounted?: number;
    adapter?: AgentAdapter;
    adapters?: AgentAdapter[];
    otherAgents?: Agent[];
    claudeWrapper?: Pick<StandInWrapper, 'release' | 'source'>;
    now?: number;
    pingIntervalMs?: number;
    systemLocale?: string;
    updater?: Updater;
    sqliteDriver?: SqliteDriver;
    sendFeedback?: (feedback: Feedback) => void;
    chooseFolder?: (defaultPath?: string) => Promise<string | null>;
    chooseImage?: (defaultPath?: string) => Promise<string | null>;
    readUsage?: boolean;
    browser?: PageEngine;
    linking?: LinkingOptions;
    linkedLooms?: LinkedLooms;
  } = {},
): Promise<MainHarness> {
  const ownDir = !options.userDataDir;
  const machine = options.machine ?? new Machine();
  const userDataDir = options.userDataDir ?? mkdtempSync(join(tmpdir(), 'loom-seam-a-'));
  const clock = new ManualClock(options.now);
  let bridge: ChildProcess | undefined;
  let bridgeStarts = 0;
  let bridgePath: string | undefined;
  const opened: string[] = [];
  const notifications: ShownNotification[] = [];
  let windowFocused = false;
  const unanswered = new Set<number>();
  let shellFellBack = false;
  const trackRequests = (child: ChildProcess) => {
    const sent = new FrameDecoder();
    const received = new FrameDecoder();
    const shellEnvironmentRequests = new Set<number>();
    let stopping = false;
    const kill = child.kill.bind(child);
    child.kill = (signal) => {
      stopping = true;
      return kill(signal);
    };
    const stdin = child.stdin!;
    stdin.once('finish', () => (stopping = true));
    const write = stdin.write.bind(stdin) as (chunk: Buffer) => boolean;
    stdin.write = ((chunk: Buffer, ...rest: unknown[]) => {
      for (const message of sent.push(chunk) as Array<{ id?: number; method?: string }>) {
        if (message.id === undefined || message.method === undefined) continue;
        unanswered.add(message.id);
        if (message.method === 'environment.get' || message.method === 'environment.reload') shellEnvironmentRequests.add(message.id);
      }
      return (write as (...args: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof stdin.write;
    child.stdout!.on('data', (chunk: Buffer) => {
      for (const message of received.push(chunk) as Array<{ id?: number; event?: unknown; result?: { source?: string } }>) {
        if (message.event !== undefined || message.id === undefined) continue;
        unanswered.delete(message.id);
        if (shellEnvironmentRequests.delete(message.id) && message.result?.source === 'bridge' && !stopping && process.platform !== 'win32') shellFellBack = true;
      }
    });
    child.on('exit', () => unanswered.clear());
  };
  const bridgeAnswered = async () => {
    for (let quiet = 0; quiet < 3; quiet = unanswered.size ? 0 : quiet + 1) await new Promise((resolve) => setImmediate(resolve));
  };
  const agentLogsDir = join(userDataDir, 'agent-logs');
  const loom: Loom = await createLoom({
    userDataDir,
    agentLogsDir,
    appVersion: options.appVersion ?? appVersion,
    clock,
    pingIntervalMs: options.pingIntervalMs,
    maxUntrackedCounted: options.maxUntrackedCounted,
    openCodeStandIns: options.adapters ?? (options.adapter && [options.adapter]),
    otherAgents: options.otherAgents,
    claudeWrapper: options.claudeWrapper ?? standInWrapper(),
    systemLocale: options.systemLocale,
    updater: options.updater,
    sqliteDriver: options.sqliteDriver,
    sendFeedback: options.sendFeedback,
    chooseFolder: options.chooseFolder,
    chooseImage: options.chooseImage,
    readUsage: options.readUsage ?? false,
    browser: options.browser,
    linking: options.linking,
    linkedLooms: options.linkedLooms,
    bridgePath: options.bridgePath ?? realBridgePath,
    spawnBridge: (command, args, env) => {
      if (command !== (options.bridgePath ?? realBridgePath)) return spawn(command, args, { stdio: 'pipe', env: { ...machine.bridgeEnv(), ...env } });
      bridgeStarts++;
      bridge = spawn(bridgePath ?? command, args, { stdio: 'pipe', env: { ...machine.bridgeEnv(), ...env } });
      trackRequests(bridge);
      return bridge;
    },
    openExternal: async (url) => {
      opened.push(url);
    },
    notify: ({ title, body, onClick }) => notifications.push({ title, body, click: onClick }),
    windowFocused: () => windowFocused,
  });
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await loom.close();
    if (ownDir) rmSync(userDataDir, { recursive: true, force: true });
    if (!options.machine) machine.remove();
    if (shellFellBack) {
      throw new Error(
        "the bridge ran with its own environment, not the stand-in login shell's, so this test reached the machine's real tools and config: check the tools Machine.systemBin links (env, git, sh) run under the shell-path's PATH",
      );
    }
  };
  open.push(close);
  return {
    api: loom.api,
    ownApi: loom.ownApi,
    clock,
    userDataDir,
    agentLogsDir,
    machine,
    opened,
    notifications,
    setWindowFocused: (focused) => (windowFocused = focused),
    bridge: () => {
      if (!bridge) throw new Error('the bridge has not been spawned');
      return bridge;
    },
    bridgeStarts: () => bridgeStarts,
    setBridgePath: (path) => (bridgePath = path),
    elapse: async (ms) => {
      const end = clock.now() + ms;
      for (;;) {
        await bridgeAnswered();
        const due = clock.nextDue();
        if (due === undefined || due > end) break;
        clock.advance(due - clock.now());
      }
      clock.advance(end - clock.now());
      const native = (await loom.api.invoke('environments.list')).find((e) => e.id === 'native');
      if (native && native.state !== 'connected') throw new Error(`elapse: the native Environment is ${native.state}`);
    },
    close,
  };
}

export const WAIT_MS = Math.round((SEAM_A_TEST_TIMEOUT_MS * 2) / 3);

export function waitFor<T extends TopicName>(
  api: LoomApi,
  topic: T,
  predicate: (value: Topics[T]) => boolean,
  ...params: TopicArgs<T>
): Promise<Topics[T]> {
  return waitWithin(WAIT_MS, api, topic, predicate, ...params);
}

export function waitWithin<T extends TopicName>(
  timeoutMs: number,
  api: LoomApi,
  topic: T,
  predicate: (value: Topics[T]) => boolean,
  ...params: TopicArgs<T>
): Promise<Topics[T]> {
  return new Promise((resolve, reject) => {
    let last: Topics[T] | undefined;
    let unsubscribe = () => {};
    // eslint-disable-next-line no-restricted-syntax -- a deadline, not a wait: it turns a hang into a failure that names the topic and its last value
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error(`timed out waiting on "${topic}"; last value: ${JSON.stringify(last)}`));
    }, timeoutMs);
    let done = false;
    unsubscribe = api.subscribe(
      topic,
      (value) => {
        last = value;
        if (done || !predicate(value)) return;
        done = true;
        clearTimeout(timer);
        queueMicrotask(() => unsubscribe());
        resolve(value);
      },
      ...params,
    );
    if (done) unsubscribe();
  });
}

/* eslint-disable no-restricted-syntax -- a process or a file outside Loom says nothing when it changes, so polling it is the only way to wait for it */
async function polled<T>(read: () => T | undefined, failure: () => string, timeoutMs = WAIT_MS): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(failure());
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
/* eslint-enable no-restricted-syntax */

export async function until(check: () => boolean, timeoutMs = WAIT_MS): Promise<void> {
  await polled(() => (check() ? true : undefined), () => 'timed out', timeoutMs);
}

export function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function processEnded(pid: number): Promise<void> {
  await polled(() => (running(pid) ? undefined : true), () => `process ${pid} still running`);
}

export function eventually<T>(check: () => T | undefined): Promise<T> {
  return polled(check, () => 'timed out waiting');
}

export const signedIn = [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }];

export function machineWith(acp: OpencodeScript['acp'], overrides: Partial<OpencodeScript> = {}): { machine: Machine; checkout: string } {
  const machine = tempMachine();
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp, ...overrides });
  return { machine, checkout: machine.gitRepo('billing-api') };
}

export const native = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native');

export const connected = (envs: EnvironmentStatus[]) => native(envs)?.state === 'connected';

export const ready = (envs: EnvironmentStatus[]) => native(envs)?.agents?.some((a) => a.state === 'ready') === true;

export const agentReady = (name: string) => (envs: EnvironmentStatus[]) => native(envs)?.agents?.find((a) => a.name === name)?.state === 'ready';

export const claudeReady = agentReady('Claude Code');

export const session = (id: number, check: (s: Session) => boolean) => (sessions: Session[]) => sessions.some((s) => s.id === id && check(s));

export const waiting = (reason: Session['waitingReason']) => (s: Session) => s.status === 'waiting' && s.waitingReason === reason;

export const finished = waiting('finished');

export const waitingOn = (id: number, reason: Session['waitingReason']) => session(id, waiting(reason));

export const approvals = (items: TranscriptItem[]) => items.filter((i): i is Extract<TranscriptItem, { kind: 'approval' }> => i.kind === 'approval');

export async function started(machine: Machine, userDataDir?: string): Promise<MainHarness> {
  const main = await startMain({ machine, userDataDir });
  await waitFor(main.api, 'environments', ready);
  return main;
}

export async function withProject(machine: Machine, checkout: string, userDataDir?: string) {
  const main = await started(machine, userDataDir);
  const project = await main.api.invoke('projects.link', { path: checkout });
  return { main, project };
}

export async function waitingSession(machine: Machine, checkout: string, { prompt = 'Go', userDataDir }: { prompt?: string; userDataDir?: string } = {}) {
  const { main, project } = await withProject(machine, checkout, userDataDir);
  const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt });
  await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
  return { main, id };
}

export const prompts = (machine: Machine) =>
  machine
    .acpMessages()
    .filter((m) => m.message.method === 'session/prompt')
    .map((m) => (m.message.params?.prompt as Array<{ text: string }>)[0]!.text);
