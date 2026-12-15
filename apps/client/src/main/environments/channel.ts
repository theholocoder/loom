import type { TerminalSize } from '../../shared/api';

export interface ChannelParams {
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  pty?: TerminalSize;
}

export interface ChannelExit {
  exitCode?: number;
  stderr: string;
  error?: string;
  cause?: Error;
}

export interface ChannelListener {
  onData(chunk: Buffer): void;
  onStderr?(chunk: Buffer): void;
  onExit(exit: ChannelExit): void;
}

export interface ChannelTransport {
  request<T>(method: string, timeoutMs: number, params?: unknown): Promise<T>;
}

const CHANNEL_REQUEST_TIMEOUT_MS = 30_000;
/** The most of a write one `channel.write` carries: base64 makes it a third bigger, under the bridge's 16 MiB frame. */
const MAX_WRITE_BYTES = 4 << 20;

/**
 * Bytes received but not yet acknowledged before main acknowledges them. It
 * is well under the bridge's 256 KiB window, so the bridge never stalls on a
 * process main is keeping up with.
 */
const ACK_THRESHOLD = 64 << 10;

export class Channel {
  private listener: ChannelListener | undefined;
  private early: Array<{ data: Buffer } | { stderr: Buffer } | { exit: ChannelExit }> = [];
  private unacknowledged = 0;
  private exited = false;
  /** Writes go one at a time: the bridge handles requests concurrently. */
  private writing: Promise<unknown> = Promise.resolve();

  constructor(
    readonly id: number,
    readonly path: string,
    private readonly transport: ChannelTransport,
  ) {}

  private manualAck = false;

  listen(listener: ChannelListener, options: { manualAck?: boolean } = {}): void {
    this.listener = listener;
    this.manualAck = options.manualAck ?? false;
    for (const item of this.early.splice(0)) {
      if ('data' in item) this.deliver(item.data);
      else if ('stderr' in item) listener.onStderr?.(item.stderr);
      else listener.onExit(item.exit);
    }
  }

  write(data: string | Buffer): Promise<void> {
    const bytes = Buffer.from(data);
    const write = this.writing.then(async () => {
      for (let at = 0; at < bytes.length || at === 0; at += MAX_WRITE_BYTES) {
        const encoded = bytes.subarray(at, at + MAX_WRITE_BYTES).toString('base64');
        await this.transport.request<void>('channel.write', CHANNEL_REQUEST_TIMEOUT_MS, { channel: this.id, data: encoded });
      }
    });
    this.writing = write.catch(() => {});
    return write;
  }

  closeStdin(): Promise<void> {
    const close = this.writing.then(() => this.transport.request<void>('channel.close', CHANNEL_REQUEST_TIMEOUT_MS, { channel: this.id }));
    this.writing = close.catch(() => {});
    return close;
  }

  acknowledge(bytes: number): void {
    if (bytes <= 0 || this.exited) return;
    // A failed ack means the channel or the bridge is gone, which its exit reports.
    this.transport.request('channel.ack', CHANNEL_REQUEST_TIMEOUT_MS, { channel: this.id, bytes }).catch(() => {});
  }

  resize(size: TerminalSize): Promise<void> {
    return this.transport.request<void>('channel.resize', CHANNEL_REQUEST_TIMEOUT_MS, { channel: this.id, ...size });
  }

  kill(): Promise<void> {
    return this.transport.request<void>('channel.kill', CHANNEL_REQUEST_TIMEOUT_MS, { channel: this.id });
  }

  receiveData(data: Buffer): void {
    if (this.listener) this.deliver(data);
    else this.early.push({ data });
  }

  receiveStderr(stderr: Buffer): void {
    if (this.listener) this.listener.onStderr?.(stderr);
    else this.early.push({ stderr });
  }

  receiveExit(exit: ChannelExit): void {
    if (this.exited) return;
    this.exited = true;
    if (this.listener) this.listener.onExit(exit);
    else this.early.push({ exit });
  }

  private deliver(data: Buffer): void {
    this.listener!.onData(data);
    if (this.manualAck) return;
    this.unacknowledged += data.length;
    if (this.unacknowledged < ACK_THRESHOLD) return;
    const bytes = this.unacknowledged;
    this.unacknowledged = 0;
    this.acknowledge(bytes);
  }
}
