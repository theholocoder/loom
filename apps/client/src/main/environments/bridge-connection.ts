import type { ChildProcess } from 'node:child_process';
import type { CloneProgress } from '../../shared/clones';
import { UserError } from '../../shared/errors';
import type { Clock, TimerHandle } from '../clock';
import { Channel, type ChannelExit, type ChannelParams } from './channel';
import { encodeFrame, FrameDecoder } from './frames';

interface Response {
  id: number;
  result?: unknown;
  error?: { code: string; message: string; retryAfterMs?: number };
}

export interface ToolCall {
  token: string;
  tool: string;
  arguments?: unknown;
}

export interface ToolAnswer {
  text: string;
  isError: boolean;
  image?: { mimeType: string; data: string };
}

export type AnswerToolCall = (call: ToolCall) => Promise<ToolAnswer>;

type ToolCallEvent = ToolCall & { call: number };

type ChannelEvent = { event: 'channel.data'; params: { channel: number; data: string } } | { event: 'channel.stderr'; params: { channel: number; data: string } } | { event: 'channel.exit'; params: { channel: number; exitCode: number; stderr: string } };

export type CloneProgressEvent = CloneProgress & { clone: string };

type BridgeEvent = ChannelEvent | { event: 'clone.progress'; params: CloneProgressEvent } | { event: 'lead.call'; params: ToolCallEvent };

const SHUTDOWN_SIGNALS = new Set<NodeJS.Signals>(['SIGTERM', 'SIGINT', 'SIGHUP']);
const STDERR_KEPT = 500;
const STDERR_WAIT_MS = 200;

const CHANNEL_OPEN_TIMEOUT_MS = 30_000;

const TOOL_ANSWER_REQUEST_TIMEOUT_MS = 10_000;

interface Pending {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: TimerHandle;
}

const EXPECTED_CODES = new Set(['folder_in_use', 'unsafe_path', 'not_ignored', 'not_found', 'no_directory', 'cancelled', 'not_signed_in', 'rate_limited', 'unreachable']);

export class BridgeRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }

  get expected(): boolean {
    return EXPECTED_CODES.has(this.code);
  }
}

export class BridgeConnection {
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private channels = new Map<number, Channel>();
  /**
   * Events for channels whose channel.open answer hasn't been handled yet:
   * the bridge may send a process's first output before that answer.
   */
  private unclaimed = new Map<number, ChannelEvent[]>();
  private closedReason: Error | undefined;
  private closing = false;
  private stderrTail = '';
  private closeListeners: Array<(reason: Error) => void> = [];

  constructor(
    private readonly child: ChildProcess,
    private readonly clock: Clock,
    private readonly answerToolCall: AnswerToolCall,
    private readonly onCloneProgress: (progress: CloneProgressEvent) => void = () => {},
  ) {
    const decoder = new FrameDecoder();
    child.stdout!.on('data', (chunk: Buffer) => {
      let messages: unknown[];
      try {
        messages = decoder.push(chunk);
      } catch (error) {
        this.fail(error as Error);
        child.kill();
        return;
      }
      for (const message of messages) {
        if ('event' in (message as object)) this.dispatch(message as BridgeEvent);
        else this.receive(message as Response);
      }
    });
    child.stdin!.on('error', () => {});
    child.on('error', (error) => this.fail(error));
    child.stderr?.on('data', (chunk: Buffer) => (this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-STDERR_KEPT)));
    child.on('exit', (code, signal) => {
      const exited = () => {
        const lastWords = this.stderrTail.replaceAll('\0', '').replace(/\s+/g, ' ').trim();
        const said = `bridge exited (${signal ?? `code ${code}`})${lastWords ? `: ${lastWords}` : ''}`;
        this.fail(this.closing || (signal && SHUTDOWN_SIGNALS.has(signal)) ? new UserError(said) : new Error(said));
      };
      const stderr = child.stderr;
      if (!stderr || stderr.readableEnded) return exited();
      const timer = setTimeout(exited, STDERR_WAIT_MS);
      stderr.once('end', () => {
        clearTimeout(timer);
        exited();
      });
    });
  }

  request<T>(method: string, timeoutMs: number, params?: unknown): Promise<T> {
    if (this.closedReason) return Promise.reject(this.closedReason);
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const frame = encodeFrame(params === undefined ? { id, method } : { id, method, params });
      const timer = this.clock.setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`bridge did not answer "${method}" within ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (r: unknown) => void, reject, timer });
      this.child.stdin!.write(frame);
    });
  }

  async openChannel(params: ChannelParams): Promise<Channel> {
    const { channel: id, path } = await this.request<{ channel: number; path: string }>('channel.open', CHANNEL_OPEN_TIMEOUT_MS, params);
    const channel = new Channel(id, path, this);
    if (this.closedReason) {
      channel.receiveExit({ stderr: '', error: this.closedReason.message, cause: this.closedReason });
      return channel;
    }
    this.channels.set(id, channel);
    for (const event of this.unclaimed.get(id) ?? []) this.dispatch(event);
    this.unclaimed.delete(id);
    return channel;
  }

  onClose(listener: (reason: Error) => void): void {
    this.closeListeners.push(listener);
  }

  /**
   * Closes the bridge's stdin, which tells it to shut down, and waits for it
   * to exit, killing it if it hasn't within `graceMs`. This runs on real time
   * rather than the Clock: shutting down must not wait on a test's clock.
   * The default outlasts the bridge's own 5 s grace for its agents' process
   * groups, so the bridge gets to kill the stubborn ones before it is killed.
   */
  async close(graceMs = 10_000): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    this.closing = true;
    const exited = new Promise<void>((resolve) => this.child.once('exit', () => resolve()));
    this.child.stdin!.end();
    const kill = setTimeout(() => this.child.kill('SIGKILL'), graceMs);
    await exited;
    clearTimeout(kill);
  }

  private dispatch(event: BridgeEvent): void {
    if (event.event === 'lead.call') return this.relayToolCall(event.params);
    if (event.event === 'clone.progress') return this.onCloneProgress(event.params);
    const channel = this.channels.get(event.params.channel);
    if (!channel) {
      const waiting = this.unclaimed.get(event.params.channel) ?? [];
      waiting.push(event);
      this.unclaimed.set(event.params.channel, waiting);
      return;
    }
    if (event.event === 'channel.data') {
      channel.receiveData(Buffer.from(event.params.data, 'base64'));
    } else if (event.event === 'channel.stderr') {
      channel.receiveStderr(Buffer.from(event.params.data, 'base64'));
    } else {
      this.channels.delete(event.params.channel);
      channel.receiveExit({ exitCode: event.params.exitCode, stderr: event.params.stderr });
    }
  }

  private relayToolCall({ call, ...asked }: ToolCallEvent): void {
    void Promise.resolve()
      .then(() => this.answerToolCall(asked))
      .catch((error: unknown): ToolAnswer => ({ text: (error as Error).message, isError: true }))
      .then((answer) => this.request('lead.answer', TOOL_ANSWER_REQUEST_TIMEOUT_MS, { call, ...answer }))
      .catch(() => {});
  }

  private receive(response: Response): void {
    const pending = this.pending.get(response.id);
    if (!pending) return;
    this.pending.delete(response.id);
    this.clock.clearTimeout(pending.timer);
    if (response.error) pending.reject(new BridgeRequestError(response.error.code, response.error.message, response.error.retryAfterMs));
    else pending.resolve(response.result);
  }

  private fail(reason: Error): void {
    if (this.closedReason) return;
    this.closedReason = reason;
    // Listeners hear of it first, before the channels' processes report
    // their exits, so they can tell those exits came from the bridge's.
    for (const listener of this.closeListeners) listener(reason);
    for (const { reject, timer } of this.pending.values()) {
      this.clock.clearTimeout(timer);
      reject(reason);
    }
    this.pending.clear();
    const exit: ChannelExit = { stderr: '', error: reason.message, cause: reason };
    for (const channel of this.channels.values()) channel.receiveExit(exit);
    this.channels.clear();
    this.unclaimed.clear();
  }
}
