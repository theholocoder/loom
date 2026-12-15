// Seam A: drives main in-process through the same typed API the renderer
// uses. Everything below the API is real: SQLite in a temporary userData and
// the real loom-bridge binary. Time is a manual clock the test advances, and
// the user's machine is a temporary one (see Machine).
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
import type { Updater } from '../../src/main/updates';
import type { SqliteDriver } from '../../src/main/storage/sqlite';
import type { Feedback, LoomApi, TopicArgs, TopicName, Topics } from '../../src/shared/api';
import { bridgeBinaryPath } from '../../src/main/environments/bridge-path';
import { FrameDecoder } from '../../src/main/environments/frames';
import clientPackage from '../../package.json';
import { standInWrapper, type StandInWrapper } from './wrapper';

export const appVersion = clientPackage.version;

/** The loom-bridge binary built for this machine. */
export const realBridgePath = bridgeBinaryPath(fileURLToPath(new URL('../../../../bridge/dist', import.meta.url)));

/** A clock that only moves when the test calls `advance`. */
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

  /** Moves time forward, firing every timer that falls due on the way. */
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
import { Machine, removeTemplates, type EditorInvocation } from './machine';

afterAll(removeTemplates);

/** Waits for the stub `name` to have been run `count` times, and returns its runs. */
export async function launched(machine: Machine, name: string, count = 1): Promise<EditorInvocation[]> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const runs = machine.editorInvocations(name);
    if (runs.length >= count) return runs;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`${name} was run ${machine.editorInvocations(name).length} times, want ${count}`);
}

export interface MainHarness {
  api: LoomApi;
  clock: ManualClock;
  userDataDir: string;
  machine: Machine;
  /** Every URL main has opened in the user's browser, in order. */
  opened: string[];
  /** Every desktop notification main has shown, in order; `click` clicks it. */
  notifications: ShownNotification[];
  /** Gives Loom's window the focus, or takes it away: it starts without. */
  setWindowFocused(focused: boolean): void;
  /** The native Environment's bridge process: the one started last. */
  bridge(): ChildProcess;
  /** How many times main has started a bridge. */
  bridgeStarts(): number;
  /** Starts bridges from `path` from now on; undefined goes back to the real one. */
  setBridgePath(path: string | undefined): void;
  /**
   * Moves the clock forward `ms` as time passes for real: what the bridges
   * were asked before lands first, and the native Environment's bridge
   * answers each ping it is sent on the way, so it isn't taken for frozen.
   */
  elapse(ms: number): Promise<void>;
  /** Shuts main down; the harness also does this after each test. */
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

/** A temporary folder for a test, removed after the mains started after it close. */
export function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  open.push(async () => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A Machine a test shares between mains, removed after they close. */
export function tempMachine(): Machine {
  const machine = new Machine();
  open.push(async () => machine.remove());
  return machine;
}

/** A desktop notification main showed. */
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
    /** An agent standing in for OpenCode over ACP, for what no ACP agent does yet. */
    adapter?: AgentAdapter;
    adapters?: AgentAdapter[];
    otherAgents?: Agent[];
    claudeWrapper?: Pick<StandInWrapper, 'release' | 'source'>;
    /** The clock time main starts at. */
    now?: number;
    pingIntervalMs?: number;
    /** The system's regional format, as Electron reports it. */
    systemLocale?: string;
    /** What stands in for electron-updater; main looks for no updates without one. */
    updater?: Updater;
    /** The SQLite driver the database is opened with; better-sqlite3 when it loads, as in the app. */
    sqliteDriver?: SqliteDriver;
    /** Where the user's feedback goes; main sends none without it. */
    sendFeedback?: (feedback: Feedback) => void;
    /** The folder picker, given the folder it opens in; main has none without it. */
    chooseFolder?: (defaultPath?: string) => Promise<string | null>;
    chooseImage?: (defaultPath?: string) => Promise<string | null>;
    /** Whether main reads the agents' own usage records when an Environment connects: off unless a test counts usage from them. */
    readUsage?: boolean;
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
  const loom: Loom = await createLoom({
    userDataDir,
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
    clock,
    userDataDir,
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

export const WAIT_MS = process.platform === 'win32' ? 20_000 : 5_000;

/** Resolves with the first value of `topic` that satisfies `predicate`. */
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

/** Resolves once `check` holds, looking every 20 ms: for what only the stand-ins' logs show. */
export async function until(check: () => boolean, timeoutMs = WAIT_MS): Promise<void> {
  for (const deadline = Date.now() + timeoutMs; !check(); ) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Resolves once the process with `pid` has exited. */
export async function processEnded(pid: number): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    if (Date.now() > deadline) throw new Error(`process ${pid} still running`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Resolves with what `check` returns once it returns something. */
export async function eventually<T>(check: () => T | undefined): Promise<T> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const value = check();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
