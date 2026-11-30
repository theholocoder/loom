import type { ChildProcess } from 'node:child_process';
import type { AgentCommand, AgentStatus, BridgeInfo, EnvironmentStatus, ModelChoice, ShellEnvironmentSource } from '../../shared/api';
import type { AgentEnvironment } from '../agents/adapter';
import type { Agent, CheckoutOffer, DetectContext } from '../agents/registry';
import type { BridgeCall } from './exec';
import type { Clock, TimerHandle } from '../clock';
import { BridgeConnection } from './bridge-connection';
import type { Channel, ChannelParams } from './channel';

export type SpawnBridge = (command: string, args: string[], env?: Record<string, string>) => ChildProcess;

export interface BridgeLaunch {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

export class BridgeNotInstalled extends Error {}

type Handshake = { kind: 'connected'; connection: BridgeConnection } | { kind: 'not-installed' | 'failed'; error: string };

export const HANDSHAKE_TIMEOUT_MS = 20_000;
export const PING_INTERVAL_MS = 30_000;
export const PING_TIMEOUT_MS = 10_000;
/** How long to wait before each restart of a bridge that died; after the last, the Environment is failed. */
export const RESTART_BACKOFF_MS = [1_000, 5_000, 30_000];
/** Resolving the shell environment runs the shell twice at most, 5 s each. */
export const SHELL_ENVIRONMENT_TIMEOUT_MS = 15_000;
/** The bridge protocol version this Client speaks. */
export const PROTOCOL_VERSION = 6;

export interface EnvironmentOptions {
  id: string;
  label: string;
  distro?: string;
  launch: () => Promise<BridgeLaunch>;
  install?: () => Promise<void>;
  waitsForUse?: boolean;
  /** The agents Loom runs Sessions on, checked in this order. */
  agents: ReadonlyArray<Pick<Agent, 'name' | 'detect' | 'probeCheckout'>>;
  /** The Client's version, which the bridge must have been built with. */
  appVersion: string;
  clock: Clock;
  spawnBridge: SpawnBridge;
  onChange: (status: EnvironmentStatus) => void;
}

/** What `agent` reports of itself, or why it couldn't be checked. */
async function detectOrFail(agent: Pick<Agent, 'name' | 'detect'>, call: BridgeCall, context: DetectContext): Promise<Omit<AgentStatus, 'checking'>> {
  try {
    return await agent.detect(call, context);
  } catch (error) {
    return { name: agent.name, state: 'error', error: (error as Error).message };
  }
}

/** One Environment, driven through its long-lived loom-bridge process. */
export class Environment {
  private connection: BridgeConnection | undefined;
  private current: EnvironmentStatus;
  private pingTimer: TimerHandle | undefined;
  private stopped = false;
  /** The check of the agents running, and the connection it runs on. */
  private detecting: { connection: BridgeConnection; done: Promise<void> } | undefined;
  private child: ChildProcess | undefined;
  private restartTimer: TimerHandle | undefined;
  /** Restarts tried since the bridge last connected. */
  private restarts = 0;
  private waiters: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
  /** What each agent offers, by agent and checkout, until the agents are checked again. */
  private offers = new Map<string, Promise<CheckoutOffer>>();
  /** Asks of the agents running, by agent and checkout. */
  private asking = new Map<string, Promise<CheckoutOffer>>();

  constructor(private readonly options: EnvironmentOptions) {
    this.current = { id: options.id, label: options.label, ...(options.distro && { distro: options.distro }), state: options.waitsForUse ? 'idle' : 'starting' };
  }

  get status(): EnvironmentStatus {
    return this.current;
  }

  start(): Promise<void> {
    if (this.current.state === 'idle') return Promise.resolve();
    return this.connect();
  }

  async restart(): Promise<void> {
    if ((this.current.state !== 'failed' && this.current.state !== 'idle') || this.stopped) return;
    this.restarts = 0;
    await this.connect();
  }

  ready(): Promise<void> {
    if (this.current.state === 'connected') return Promise.resolve();
    if (this.current.state === 'idle' && !this.stopped) void this.connect();
    if (this.current.state === 'failed' || this.stopped) return Promise.reject(this.failure());
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
  }

  private async connect(): Promise<void> {
    if (this.current.state !== 'starting') this.update({ state: 'starting' });
    let started = await this.handshake();
    if (started.kind === 'not-installed') started = await this.installThenHandshake(started.error);
    if (started.kind !== 'connected') {
      this.startFailed(started.error);
      return;
    }
    if (this.stopped) return;
    try {
      await this.readShellEnvironment(started.connection, 'environment.get');
    } catch {
      // Either the bridge went away, which its close listener has reported,
      // or it was slow; detecting below covers both.
    }
    await this.detectAgents();
  }

  private async installThenHandshake(notInstalled: string): Promise<Handshake> {
    const { install } = this.options;
    if (!install || this.stopped) return { kind: 'failed', error: notInstalled };
    this.update({ installing: true });
    try {
      await install();
    } catch (error) {
      return { kind: 'failed', error: (error as Error).message };
    } finally {
      this.update({ installing: undefined });
    }
    return this.handshake();
  }

  private async handshake(): Promise<Handshake> {
    const { clock } = this.options;
    let child: ChildProcess;
    try {
      const { command, args, env } = await this.options.launch();
      child = this.options.spawnBridge(command, args, env);
    } catch (error) {
      return { kind: error instanceof BridgeNotInstalled ? 'not-installed' : 'failed', error: (error as Error).message };
    }
    const connection = new BridgeConnection(child, clock);
    this.connection = connection;
    this.child = child;
    connection.onClose((reason) => {
      // A bridge that dies while starting fails its handshake, handled below.
      if (this.connection !== connection || this.stopped) return;
      if (this.current.state !== 'connected' && this.current.state !== 'unresponsive') return;
      this.cancelPing();
      this.update({ state: 'disconnected', error: reason.message });
      this.scheduleRestart();
    });
    try {
      const bridge = await connection.request<BridgeInfo>('handshake', HANDSHAKE_TIMEOUT_MS);
      if (bridge.protocolVersion !== PROTOCOL_VERSION || bridge.version !== this.options.appVersion) {
        child.kill();
        return { kind: 'failed', error: `loom-bridge ${bridge.version} (protocol ${bridge.protocolVersion}) does not match Loom ${this.options.appVersion} (protocol ${PROTOCOL_VERSION})` };
      }
      if (this.stopped) return { kind: 'connected', connection };
      this.restarts = 0;
      this.update({ state: 'connected', bridge, error: undefined, lastSeenAt: clock.now() });
      this.schedulePing(connection);
      return { kind: 'connected', connection };
    } catch (error) {
      child.kill();
      return { kind: 'failed', error: (error as Error).message };
    }
  }

  /**
   * A start that failed: during restarts, the next one is tried after its
   * backoff; otherwise, or once they're used up, the Environment is failed.
   */
  private startFailed(error: string): void {
    if (this.stopped) return;
    if (this.restarts > 0 && this.restarts < RESTART_BACKOFF_MS.length) {
      this.update({ state: 'disconnected', error });
      this.scheduleRestart();
    } else {
      this.update({ state: 'failed', error });
    }
  }

  /** Starts the bridge again after the next backoff delay. */
  private scheduleRestart(): void {
    if (this.stopped) return;
    const delay = RESTART_BACKOFF_MS[this.restarts++]!;
    this.restartTimer = this.options.clock.setTimeout(() => {
      this.restartTimer = undefined;
      void this.connect();
    }, delay);
  }

  private failure(): Error {
    return new Error(this.current.error ? `${this.options.label} could not start: ${this.current.error}` : `${this.options.label} is not connected`);
  }

  /**
   * Checks each of the Environment's agents, unless the bridge isn't
   * connected. A check already running is joined rather than repeated.
   */
  detectAgents(): Promise<void> {
    const connection = this.connected();
    if (!connection) return Promise.resolve();
    // Checked again, an agent may offer other models (the user signed in to a provider, or out), commands and skills.
    this.offers.clear();
    this.asking.clear();
    if (this.detecting?.connection !== connection) {
      const done = (async () => {
        const call: BridgeCall = (method, timeoutMs, params) => connection.request(method, timeoutMs, params);
        const previous = this.options.agents.map(({ name }) => this.current.agents?.find((a) => a.name === name) ?? { name, state: 'unknown' as const });
        this.update({ agents: previous.map((agent) => ({ ...agent, checking: true })) });
        const show = (name: string, status: AgentStatus) => {
          if (this.connection === connection) this.update({ agents: (this.current.agents ?? []).map((a) => (a.name === name ? status : a)) });
        };
        const bridge = this.current.bridge!;
        await Promise.all(
          this.options.agents.map(async (agent) => {
            const status = await detectOrFail(agent, call, { bridge, local: !this.options.distro, report: (passing) => show(agent.name, { ...passing, checking: true }) });
            show(agent.name, { ...status, checking: false });
          }),
        );
      })().finally(() => {
        if (this.detecting?.done === done) this.detecting = undefined;
      });
      this.detecting = { connection, done };
    }
    return this.detecting.done;
  }

  /**
   * Re-reads the shell environment for processes started from now on (running
   * ones keep theirs), then checks the agent again.
   */
  async reload(): Promise<void> {
    const connection = this.connected();
    if (!connection) throw new Error(`${this.options.label} is not connected`);
    await this.readShellEnvironment(connection, 'environment.reload');
    // A check started before the reload would report the old environment.
    await this.detecting?.done;
    await this.detectAgents();
  }

  /** The models `agent` offers in the checkout at `path` (see `offer`). */
  async listModels(agent: string, path: string): Promise<ModelChoice[]> {
    return (await this.offer(agent, path)).models;
  }

  /**
   * The commands and skills `agent` offers in the checkout at `path` (see
   * `offer`); asked of it again when `fresh`, as skills may have been added.
   */
  async listCommands(agent: string, path: string, fresh = false): Promise<AgentCommand[]> {
    return (await this.offer(agent, path, fresh)).commands;
  }

  /**
   * What `agent` offers in the checkout at `path`, asked once per agent and
   * checkout until the agents are checked again, or until asked `fresh`; a failed ask is
   * asked again, and so is one that listed no models, as the agent may not
   * have loaded them yet. An ask already running is joined rather than
   * repeated; a fresh one that fails answers what was kept.
   */
  private offer(agentName: string, path: string, fresh = false): Promise<CheckoutOffer> {
    const agent = this.options.agents.find((a) => a.name === agentName);
    if (!agent) return Promise.reject(new Error(`Loom can't run ${agentName}.`));
    const key = JSON.stringify([agentName, path]);
    const kept = this.offers.get(key);
    if (kept && !fresh) return kept;
    let asked = this.asking.get(key);
    if (!asked) {
      const probe = agent.probeCheckout((method, timeoutMs, params) => this.request(method, timeoutMs, params), path, this.forAgents);
      this.asking.set(key, probe);
      asked = probe;
      const settled = (keep: boolean) => {
        // Asked before the agents were checked again, it isn't kept.
        if (this.asking.get(key) !== probe) return;
        this.asking.delete(key);
        if (keep) this.offers.set(key, probe);
      };
      probe.then(({ models }) => settled(models.length > 0), () => settled(false));
    }
    return kept ? asked.catch(() => kept) : asked;
  }

  get forAgents(): AgentEnvironment {
    return {
      label: this.options.label,
      openChannel: (params) => this.openChannel(params),
      bridge: () => this.current.bridge,
      agentStatus: (name) => this.current.agents?.find((a) => a.name === name),
    };
  }

  /** Sends one request to the bridge; rejects unless the Environment is connected. */
  readonly request = <T>(method: string, timeoutMs: number, params?: unknown): Promise<T> => {
    const connection = this.connected();
    if (!connection) return Promise.reject(new Error(`${this.options.label} is not connected`));
    return connection.request<T>(method, timeoutMs, params);
  };

  /** Starts a process on a channel; rejects unless the Environment is connected. */
  openChannel(params: ChannelParams): Promise<Channel> {
    const connection = this.connected();
    if (!connection) return Promise.reject(new Error(`${this.options.label} is not connected`));
    return connection.openChannel(params);
  }

  private connected(): BridgeConnection | undefined {
    return this.current.state === 'connected' ? this.connection : undefined;
  }

  /** Records where the bridge's shell environment came from, after `method` resolves it. */
  private async readShellEnvironment(connection: BridgeConnection, method: 'environment.get' | 'environment.reload'): Promise<void> {
    const { source } = await connection.request<{ source: ShellEnvironmentSource }>(method, SHELL_ENVIRONMENT_TIMEOUT_MS);
    if (this.connection === connection) this.update({ shellEnvironment: source });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.cancelPing();
    if (this.restartTimer !== undefined) this.options.clock.clearTimeout(this.restartTimer);
    this.settleWaiters();
    await this.connection?.close();
  }

  private schedulePing(connection: BridgeConnection): void {
    if (this.stopped) return;
    this.pingTimer = this.options.clock.setTimeout(async () => {
      this.schedulePing(connection);
      try {
        await connection.request('ping', PING_TIMEOUT_MS);
        if (this.connection !== connection || this.stopped) return;
        this.update({ state: 'connected', lastSeenAt: this.options.clock.now() });
      } catch {
        if (this.connection !== connection || this.stopped || this.current.state !== 'connected') return;
        // A bridge that doesn't answer is killed, and so restarted.
        this.update({ state: 'unresponsive' });
        this.child?.kill('SIGKILL');
      }
    }, PING_INTERVAL_MS);
  }

  private cancelPing(): void {
    if (this.pingTimer === undefined) return;
    this.options.clock.clearTimeout(this.pingTimer);
    this.pingTimer = undefined;
  }

  private update(change: Partial<EnvironmentStatus>): void {
    this.current = { ...this.current, ...change };
    this.options.onChange(this.current);
    this.settleWaiters();
  }

  private settleWaiters(): void {
    const { state } = this.current;
    if (state !== 'connected' && state !== 'failed' && !this.stopped) return;
    const waiters = this.waiters;
    this.waiters = [];
    for (const waiter of waiters) {
      if (state === 'connected' && !this.stopped) waiter.resolve();
      else waiter.reject(this.failure());
    }
  }
}
