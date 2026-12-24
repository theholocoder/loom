import { UserError } from '../../shared/errors';
import type { ChildProcess } from 'node:child_process';
import type { AgentCommand, AgentStatus, BridgeInfo, EnvironmentStatus, ModelChoice, PrimaryAgent, ShellEnvironmentSource, SkillText, SubagentType } from '../../shared/api';
import type { AgentEnvironment } from '../agents/adapter';
import type { Agent, CheckoutOffer, DetectContext } from '../agents/registry';
import { KeptAnswers } from './kept-answers';
import type { BridgeCall } from './exec';
import type { Clock, TimerHandle } from '../clock';
import { BridgeConnection, type AnswerToolCall, type CloneProgressEvent } from './bridge-connection';
import type { Channel, ChannelParams } from './channel';
import { expandHome } from './folders';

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
export const RESTART_BACKOFF_MS = [1_000, 5_000, 30_000];
export const SHELL_ENVIRONMENT_TIMEOUT_MS = 15_000;
export const PROTOCOL_VERSION = 9;

const AGENT_METHODS = new Set(['exec', 'opencode.probe', 'opencode.subagents']);

export interface EnvironmentOptions {
  id: string;
  label: string;
  distro?: string;
  launch: () => Promise<BridgeLaunch>;
  install?: () => Promise<void>;
  waitsForUse?: boolean;
  agents: ReadonlyArray<Pick<Agent, 'name' | 'command' | 'detect' | 'probeCheckout' | 'listSubagentTypes' | 'readSkill'>>;
  agentPath: (agent: string) => string | undefined;
  appVersion: string;
  clock: Clock;
  pingIntervalMs?: number;
  spawnBridge: SpawnBridge;
  answerToolCall: AnswerToolCall;
  onCloneProgress?: (progress: CloneProgressEvent) => void;
  onChange: (status: EnvironmentStatus) => void;
}

async function detectOrFail(agent: Pick<Agent, 'name' | 'detect'>, call: BridgeCall, context: DetectContext): Promise<Omit<AgentStatus, 'checking'>> {
  try {
    return await agent.detect(call, context);
  } catch (error) {
    return { name: agent.name, state: 'error', error: (error as Error).message };
  }
}

export class Environment {
  private connection: BridgeConnection | undefined;
  private current: EnvironmentStatus;
  private pingTimer: TimerHandle | undefined;
  private stopped = false;
  private detecting: { connection: BridgeConnection; done: Promise<void> } | undefined;
  private child: ChildProcess | undefined;
  private restartTimer: TimerHandle | undefined;
  private restarts = 0;
  private waiters: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
  private detectionWaiters: Array<{ agent: string; resolve: (status: AgentStatus | undefined) => void }> = [];
  private readonly offers = new KeptAnswers<CheckoutOffer>(({ models }) => models.length > 0);
  private readonly subagentTypes = new KeptAnswers<SubagentType[]>();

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
    const connection = new BridgeConnection(child, clock, this.options.answerToolCall, this.options.onCloneProgress);
    this.connection = connection;
    this.child = child;
    connection.onClose((reason) => {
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

  private startFailed(error: string): void {
    if (this.stopped) return;
    if (this.restarts > 0 && this.restarts < RESTART_BACKOFF_MS.length) {
      this.update({ state: 'disconnected', error });
      this.scheduleRestart();
    } else {
      this.update({ state: 'failed', error });
    }
  }

  private scheduleRestart(): void {
    if (this.stopped) return;
    const delay = RESTART_BACKOFF_MS[this.restarts++]!;
    this.restartTimer = this.options.clock.setTimeout(() => {
      this.restartTimer = undefined;
      void this.connect();
    }, delay);
  }

  private failure(): Error {
    if (this.stopped || !this.current.error) return new UserError(`${this.options.label} is not connected`);
    return new Error(`${this.options.label} could not start: ${this.current.error}`);
  }

  detectAgents(): Promise<void> {
    const connection = this.connected();
    if (!connection) return Promise.resolve();
    this.offers.clear();
    this.subagentTypes.clear();
    if (this.detecting?.connection !== connection) {
      const done = (async () => {
        const call: BridgeCall = (method, timeoutMs, params) => connection.request(method, timeoutMs, this.atAgentPath(method, params));
        const previous = this.options.agents.map(({ name }) => this.current.agents?.find((a) => a.name === name) ?? { name, state: 'unknown' as const });
        this.update({ agents: previous.map((agent) => ({ ...agent, checking: true })) });
        const show = (name: string, status: AgentStatus) => {
          if (this.connection === connection) this.update({ agents: (this.current.agents ?? []).map((a) => (a.name === name ? status : a)) });
        };
        const bridge = this.current.bridge!;
        await Promise.all(
          this.options.agents.map(async (agent) => {
            const binaryPath = this.options.agentPath(agent.name);
            const custom = binaryPath ? { binaryPath } : {};
            const status = await detectOrFail(agent, call, { bridge, local: !this.options.distro, report: (passing) => show(agent.name, { ...passing, ...custom, checking: true }) });
            show(agent.name, { ...status, ...custom, checking: false });
          }),
        );
      })().finally(() => {
        if (this.detecting?.done === done) this.detecting = undefined;
      });
      this.detecting = { connection, done };
    }
    return this.detecting.done;
  }

  async settledAgents(): Promise<AgentStatus[]> {
    await this.ready();
    if (this.detecting) await this.detecting.done;
    else if (!this.agentsKnown()) await this.detectAgents();
    return this.current.agents ?? [];
  }

  detectedAgent(agent: string): Promise<AgentStatus | undefined> {
    return new Promise((resolve) => {
      this.detectionWaiters.push({ agent, resolve });
      this.settleDetectionWaiters();
    });
  }

  private agentStatus(name: string): AgentStatus | undefined {
    return this.current.agents?.find((a) => a.name === name);
  }

  private settleDetectionWaiters(): void {
    const detectable = this.current.state === 'connected' && !this.stopped;
    const waiters = this.detectionWaiters;
    this.detectionWaiters = [];
    for (const waiter of waiters) {
      const status = this.agentStatus(waiter.agent);
      const settled = status && !status.checking && status.state !== 'unknown';
      if (detectable && !settled) this.detectionWaiters.push(waiter);
      else waiter.resolve(status);
    }
  }

  private agentsKnown(): boolean {
    const agents = this.current.agents ?? [];
    return agents.length > 0 && agents.every((a) => !a.checking && a.state !== 'unknown');
  }

  async reload(): Promise<void> {
    const connection = this.connected();
    if (!connection) throw new UserError(`${this.options.label} is not connected`);
    await this.readShellEnvironment(connection, 'environment.reload');
    await this.redetectAgents();
  }

  async redetectAgents(): Promise<void> {
    await this.detecting?.done;
    await this.detectAgents();
  }

  async listModels(agent: string, path: string): Promise<ModelChoice[]> {
    return (await this.offer(agent, path)).models;
  }

  async listPrimaryAgents(agent: string, path: string): Promise<PrimaryAgent[]> {
    return (await this.offer(agent, path)).primaryAgents;
  }

  async listCommands(agent: string, path: string, fresh = false): Promise<AgentCommand[]> {
    return (await this.offer(agent, path, fresh)).commands;
  }

  async listSubagentTypes(agentName: string, path: string, fresh = false): Promise<SubagentType[]> {
    const agent = this.agent(agentName);
    if (!agent.listSubagentTypes) return [];
    return this.subagentTypes.get(JSON.stringify([agentName, path]), async () => agent.listSubagentTypes!(this.request, path, this.forAgents), fresh);
  }

  async readSkill(agentName: string, conversationId: string | undefined, toolCallId: string): Promise<SkillText> {
    const agent = this.agent(agentName);
    if (!agent.readSkill) return { inCall: true };
    const text = conversationId === undefined ? null : await agent.readSkill(this.request, conversationId, toolCallId);
    return text === null ? { gone: true } : { text };
  }

  private async offer(agentName: string, path: string, fresh = false): Promise<CheckoutOffer> {
    const agent = this.agent(agentName);
    return this.offers.get(JSON.stringify([agentName, path]), () => agent.probeCheckout(this.request, path, this.forAgents), fresh);
  }

  private agent(name: string): EnvironmentOptions['agents'][number] {
    const agent = this.options.agents.find((a) => a.name === name);
    if (!agent) throw new Error(`Loom can't run ${name}.`);
    return agent;
  }

  get forAgents(): AgentEnvironment {
    return {
      label: this.options.label,
      openChannel: (params) => this.openChannel(params),
      bridge: () => this.current.bridge,
      agentStatus: (name) => this.agentStatus(name),
      detectedAgent: (name) => this.detectedAgent(name),
    };
  }

  readonly request = <T>(method: string, timeoutMs: number, params?: unknown): Promise<T> => {
    const connection = this.connected();
    if (!connection) return Promise.reject(new UserError(`${this.options.label} is not connected`));
    return connection.request<T>(method, timeoutMs, this.atAgentPath(method, params));
  };

  private atAgentPath(method: string, params: unknown): unknown {
    return AGENT_METHODS.has(method) ? this.withAgentPath(params as { command: string }) : params;
  }

  private withAgentPath<P extends { command?: string }>(params: P): P {
    const agent = this.options.agents.find(({ command }) => command !== undefined && command === params.command);
    const path = agent && this.options.agentPath(agent.name);
    return path ? { ...params, command: expandHome(path, this.current.bridge?.home ?? '') } : params;
  }

  openChannel(params: ChannelParams): Promise<Channel> {
    const connection = this.connected();
    if (!connection) return Promise.reject(new UserError(`${this.options.label} is not connected`));
    return connection.openChannel(params.pty ? params : this.withAgentPath(params));
  }

  private connected(): BridgeConnection | undefined {
    return this.current.state === 'connected' ? this.connection : undefined;
  }

  private async readShellEnvironment(connection: BridgeConnection, method: 'environment.get' | 'environment.reload'): Promise<void> {
    const { source } = await connection.request<{ source: ShellEnvironmentSource }>(method, SHELL_ENVIRONMENT_TIMEOUT_MS);
    if (this.connection === connection) this.update({ shellEnvironment: source });
  }

  answers(): Promise<boolean> {
    return this.request('ping', PING_TIMEOUT_MS).then(
      () => true,
      () => false,
    );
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
        this.update({ state: 'unresponsive' });
        this.child?.kill('SIGKILL');
      }
    }, this.options.pingIntervalMs ?? PING_INTERVAL_MS);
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
    this.settleDetectionWaiters();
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
