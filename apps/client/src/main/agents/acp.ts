// The Agent Client Protocol's transport: JSON-RPC 2.0, one message per line,
// over an agent process's stdio carried by a bridge channel.
import { StringDecoder } from 'node:string_decoder';
import type { Channel, ChannelExit } from '../environments/channel';

/** A JSON-RPC error the agent answered a request with. */
export class AcpError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

interface Message {
  jsonrpc?: '2.0';
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface AcpHandlers {
  onNotification(method: string, params: unknown): void;
  /**
   * A request from the agent: resolves with its result, rejects to answer it
   * with an error. Undefined for a method Loom doesn't handle.
   */
  onRequest?(method: string, params: unknown): Promise<unknown> | undefined;
  /** Ends with the process; `reason` says how. */
  onClose(reason: string): void;
}

const METHOD_NOT_FOUND = -32601;
const INTERNAL_ERROR = -32603;

/** The client side of an ACP connection: Loom's. */
export class AcpConnection {
  private nextId = 1;
  private pending = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void }>();
  private closedReason: Error | undefined;
  private onExited!: () => void;
  /** Resolves once the agent's process has ended. */
  readonly exited = new Promise<void>((resolve) => (this.onExited = resolve));

  constructor(
    private readonly channel: Channel,
    private readonly handlers: AcpHandlers,
  ) {
    const decoder = new StringDecoder('utf8');
    let partial = '';
    channel.listen({
      onData: (chunk) => {
        const lines = (partial + decoder.write(chunk)).split('\n');
        partial = lines.pop()!;
        for (const line of lines) if (line.trim()) this.receive(line);
      },
      onExit: (exit) => this.close(new Error(describeExit(exit), { cause: exit.cause })),
    });
  }

  /** Sends a request and resolves with its result; rejects with an AcpError, or when the process ends. */
  request<T>(method: string, params: unknown): Promise<T> {
    if (this.closedReason) return Promise.reject(this.closedReason);
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (result: unknown) => void, reject });
      this.send({ jsonrpc: '2.0', id, method, params }).catch((error: Error) => {
        this.pending.delete(id);
        reject(error);
      });
    });
  }

  notify(method: string, params: unknown): Promise<void> {
    return this.send({ jsonrpc: '2.0', method, params });
  }

  /**
   * Closes the agent's stdin, which tells it to exit, once the answers to
   * its requests already decided (such as a deny on archive) are written.
   */
  async end(): Promise<void> {
    // An answer goes out a few promise hops after it is decided; this lets them all run first.
    await new Promise((resolve) => setImmediate(resolve));
    return this.channel.closeStdin();
  }

  private send(message: Message): Promise<void> {
    return this.channel.write(JSON.stringify(message) + '\n');
  }

  private receive(line: string): void {
    let message: Message;
    try {
      message = JSON.parse(line) as Message;
    } catch {
      // Agents may log to stdout; a line that isn't JSON-RPC is not for Loom.
      return;
    }
    if (message.method !== undefined) {
      if (message.id === undefined) this.handlers.onNotification(message.method, message.params);
      else this.answer(message.id, message.method, message.params);
      return;
    }
    if (typeof message.id !== 'number') return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    if (message.error) pending.reject(new AcpError(message.error.code, withDetails(message.error), message.error.data));
    else pending.resolve(message.result);
  }

  /** Answers a request from the agent once its handler settles; unhandled methods are not found. */
  private answer(id: number | string, method: string, params: unknown): void {
    const reply = (message: Omit<Message, 'jsonrpc' | 'id'>) => {
      if (this.closedReason) return;
      void this.send({ jsonrpc: '2.0', id, ...message }).catch(() => {});
    };
    const handled = this.handlers.onRequest?.(method, params);
    if (!handled) return reply({ error: { code: METHOD_NOT_FOUND, message: `Loom does not handle ${method}` } });
    handled.then(
      (result) => reply({ result }),
      (error: Error) => reply({ error: { code: INTERNAL_ERROR, message: error.message } }),
    );
  }

  private close(reason: Error): void {
    if (this.closedReason) return;
    this.closedReason = reason;
    for (const { reject } of this.pending.values()) reject(reason);
    this.pending.clear();
    this.onExited();
    this.handlers.onClose(reason.message);
  }
}

function withDetails({ message, data }: NonNullable<Message['error']>): string {
  const details = (data as { details?: unknown } | undefined)?.details;
  return typeof details === 'string' && details.trim() ? `${message}: ${details.trim()}` : message;
}

function describeExit(exit: ChannelExit): string {
  if (exit.error) return `the agent's Environment went away: ${exit.error}`;
  const how = exit.exitCode === -1 ? 'was killed' : `exited with code ${exit.exitCode}`;
  return exit.stderr ? `the agent ${how}: ${exit.stderr}` : `the agent ${how}`;
}
