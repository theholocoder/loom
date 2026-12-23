import { createServer as createNetServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { createServer as createTlsServer, type TLSSocket } from 'node:tls';
import { UserError } from '../../shared/errors';
import type { Clock, TimerHandle } from '../clock';
import { shownKey, tlsOptions } from './dial';
import type { Identity, PublicKey } from './identity';
import { readGuestMessage, type GuestMessage, type OwnerMessage } from './link-messages';
import { isPrivateAddress, networkOf, plainAddress } from './private-addresses';
import { Wire } from './wire';

const KNOWN_WITHIN_MS = 10_000;
const MAX_UNKNOWN = 16;
const MAX_UNKNOWN_PER_NETWORK = 4;

export type OwnerWire = Wire<OwnerMessage, GuestMessage>;

export interface Caller {
  wire: OwnerWire;
  key: PublicKey;
  address: string;
  known(): void;
}

interface UnknownCaller {
  network: string;
  timer: TimerHandle;
  drop(): void;
}

export class LinkListener {
  private readonly sockets = new Set<Socket>();
  private readonly unknown = new Map<string, UnknownCaller>();
  private stopped = false;

  private constructor(
    private readonly server: Server,
    private readonly clock: Clock,
  ) {}

  static async start(port: number, identity: Identity, clock: Clock, onCall: (caller: Caller) => void): Promise<LinkListener> {
    const tls = createTlsServer({ ...tlsOptions(identity), requestCert: true, handshakeTimeout: KNOWN_WITHIN_MS });
    const server = createNetServer();
    const listener = new LinkListener(server, clock);
    server.on('connection', (socket) => {
      if (listener.admit(socket)) tls.emit('connection', socket);
    });
    tls.on('secureConnection', (socket) => listener.secured(socket, onCall));
    tls.on('tlsClientError', (_error, socket) => socket.destroy());
    await new Promise<void>((resolve, reject) => {
      server.once('error', (error: NodeJS.ErrnoException) => reject(cannotListen(port, error)));
      server.listen(port, resolve);
    });
    server.on('error', () => {});
    return listener;
  }

  get port(): number {
    return (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    const closed = new Promise<void>((resolve) => this.server.close(() => resolve()));
    for (const socket of this.sockets) socket.destroy();
    for (const { timer } of this.unknown.values()) this.clock.clearTimeout(timer);
    this.unknown.clear();
    await closed;
  }

  private admit(socket: Socket): boolean {
    const { remoteAddress } = socket;
    const network = networkOf(plainAddress(remoteAddress ?? ''));
    const fromNetwork = [...this.unknown.values()].filter((caller) => caller.network === network).length;
    if (this.stopped || !isPrivateAddress(remoteAddress) || fromNetwork >= MAX_UNKNOWN_PER_NETWORK) {
      socket.destroy();
      return false;
    }
    if (this.unknown.size >= MAX_UNKNOWN) this.dropOldest();
    const caller = callerOf(socket);
    this.sockets.add(socket);
    const drop = () => {
      this.known(caller);
      socket.destroy();
    };
    this.unknown.set(caller, { network, drop, timer: this.clock.setTimeout(drop, KNOWN_WITHIN_MS) });
    socket.on('error', () => {});
    socket.on('close', () => {
      this.sockets.delete(socket);
      this.known(caller);
    });
    return true;
  }

  private dropOldest(): void {
    const [oldest] = this.unknown.values();
    oldest?.drop();
  }

  private known(caller: string): void {
    const found = this.unknown.get(caller);
    if (!found) return;
    this.clock.clearTimeout(found.timer);
    this.unknown.delete(caller);
  }

  private secured(socket: TLSSocket, onCall: (caller: Caller) => void): void {
    const key = shownKey(socket);
    if (this.stopped || !key || !socket.remoteAddress) return void socket.destroy();
    const caller = callerOf(socket);
    onCall({ wire: new Wire(socket, this.clock, readGuestMessage), key, address: plainAddress(socket.remoteAddress), known: () => this.known(caller) });
  }
}

function callerOf({ remoteAddress, remotePort }: Socket): string {
  return `${remoteAddress} ${remotePort}`;
}

function cannotListen(port: number, error: NodeJS.ErrnoException): UserError {
  if (error.code === 'EADDRINUSE') return new UserError(`Another program uses port ${port}. Close it, or give Loom another port.`);
  if (error.code === 'EACCES') return new UserError(`This machine doesn't let Loom use port ${port}. Give Loom another port.`);
  return new UserError(`Loom can't accept links on port ${port}: ${error.message}`);
}
