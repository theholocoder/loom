import type { TLSSocket } from 'node:tls';
import type { Clock, TimerHandle } from '../clock';
import { encodeLinkFrame, LINKED_FRAME_LIMIT, LinkFrameDecoder, UNLINKED_FRAME_LIMIT } from './link-frames';

const PING_EVERY_MS = 10_000;
const SILENT_FOR_MS = 35_000;
const CONGESTED_BYTES = 4 * 1024 * 1024;
const MAX_EARLY_MESSAGES = 4;

export class WireClosed extends Error {}

export class Wire<Sent extends { type: string }, Received extends { type: string }> {
  heardAt: number;
  private readonly decoder = new LinkFrameDecoder(UNLINKED_FRAME_LIMIT);
  private readonly early: Received[] = [];
  private waiting: { resolve: (message: Received) => void; reject: (error: Error) => void } | undefined;
  private receive: ((message: Received) => void) | undefined;
  private pinging: TimerHandle | undefined;
  private readonly onClose: (() => void)[] = [];
  private readonly onDrain = new Set<() => void>();
  private frameLimit = UNLINKED_FRAME_LIMIT;
  private ended = false;

  constructor(
    private readonly socket: TLSSocket,
    private readonly clock: Clock,
    private readonly read: (value: unknown) => Received | 'unknown',
  ) {
    this.heardAt = clock.now();
    socket.setNoDelay(true);
    socket.on('data', (chunk: Buffer) => this.received(chunk));
    socket.on('error', () => this.close());
    socket.on('end', () => this.close());
    socket.on('close', () => this.close());
    socket.on('drain', () => {
      const drained = [...this.onDrain];
      this.onDrain.clear();
      for (const run of drained) run();
    });
  }

  get closed(): boolean {
    return this.ended;
  }

  get congested(): boolean {
    return this.socket.writableLength > CONGESTED_BYTES;
  }

  whenDrained(run: () => void): void {
    this.onDrain.add(run);
  }

  whenClosed(run: () => void): void {
    if (this.ended) run();
    else this.onClose.push(run);
  }

  send(message: Sent): void {
    if (!this.ended) this.socket.write(encodeLinkFrame(message, this.frameLimit));
  }

  sendLast(message: Sent): void {
    if (!this.ended) this.socket.end(encodeLinkFrame(message, this.frameLimit));
  }

  next(): Promise<Received> {
    const early = this.early.shift();
    if (early) return Promise.resolve(early);
    if (this.ended) return Promise.reject(new WireClosed());
    return new Promise((resolve, reject) => (this.waiting = { resolve, reject }));
  }

  trust(receive: (message: Received) => void): void {
    this.decoder.limit = this.frameLimit = LINKED_FRAME_LIMIT;
    this.receive = receive;
    this.ping();
    this.closingOnNonsense(() => {
      for (const message of this.early.splice(0)) if (!this.ended) receive(message);
    });
  }

  close(): void {
    if (this.ended) return;
    this.ended = true;
    if (this.pinging !== undefined) this.clock.clearTimeout(this.pinging);
    this.socket.destroy();
    this.onDrain.clear();
    this.waiting?.reject(new WireClosed());
    for (const run of this.onClose.splice(0)) run();
  }

  private ping(): void {
    this.pinging = this.clock.setTimeout(() => {
      if (this.clock.now() - this.heardAt > SILENT_FOR_MS) return this.close();
      this.send({ type: 'ping' } as Sent);
      this.ping();
    }, PING_EVERY_MS);
  }

  private received(chunk: Buffer): void {
    if (this.ended) return;
    this.heardAt = this.clock.now();
    this.closingOnNonsense(() => {
      this.decoder.push(chunk);
      for (let frame = this.decoder.next(); frame && !this.ended; frame = this.decoder.next()) {
        const message = this.read(frame.message);
        if (message !== 'unknown') this.pass(message);
        else if (!this.receive) throw new Error('an unlinked machine sent a message Loom does not know');
      }
    });
  }

  private closingOnNonsense(work: () => void): void {
    try {
      work();
    } catch {
      if (this.receive) console.warn('closed a connection to a linked machine: it sent something Loom could not use');
      this.close();
    }
  }

  private pass(message: Received): void {
    if (this.receive) {
      if (message.type !== 'ping') this.receive(message);
    } else if (this.waiting) {
      const { resolve } = this.waiting;
      this.waiting = undefined;
      resolve(message);
    } else {
      if (this.early.length >= MAX_EARLY_MESSAGES) throw new Error('too many messages before the link is known');
      this.early.push(message);
    }
  }
}
