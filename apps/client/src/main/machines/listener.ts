import { createServer as createNetServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { createServer as createTlsServer, type TLSSocket } from 'node:tls';
import { UserError } from '../../shared/errors';
import type { Clock, TimerHandle } from '../clock';
import { shownKey, tlsOptions } from './dial';
import type { Identity, PublicKey } from './identity';
import { readLinkedMessage, type LinkedMessage, type OwnerMessage } from './link-messages';
import { isPrivateAddress, plainAddress } from './private-addresses';
import { Wire } from './wire';

const KNOWN_WITHIN_MS = 10_000;
const MAX_UNKNOWN = 16;
const MAX_UNKNOWN_PER_ADDRESS = 4;

export type OwnerWire = Wire<OwnerMessage, LinkedMessage>;

export interface Caller {
  wire: OwnerWire;
  key: PublicKey;
  address: string;
  known(): void;
}

interface UnknownCaller {
  address: string;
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
    if (this.stopped || !isPrivateAddress(remoteAddress)) {
      socket.destroy();
      return false;
    }
    const address = plainAddress(remoteAddress!);
    this.makeRoom(address);
    const connection = connectionOf(socket);
    const drop = () => socket.destroy();
    const caller: UnknownCaller = { address, drop, timer: this.clock.setTimeout(drop, KNOWN_WITHIN_MS) };
    this.sockets.add(socket);
    this.unknown.set(connection, caller);
    socket.on('error', () => {});
    socket.on('close', () => {
      this.sockets.delete(socket);
      if (this.unknown.get(connection) === caller) this.known(connection);
      else this.clock.clearTimeout(caller.timer);
    });
    return true;
  }

  private makeRoom(address: string): void {
    const held = new Map<string, [string, UnknownCaller][]>();
    for (const entry of this.unknown) held.set(entry[1].address, [...(held.get(entry[1].address) ?? []), entry]);
    const own = held.get(address) ?? [];
    const most = [...held.values()].reduce((longest, callers) => (callers.length > longest.length ? callers : longest), own);
    const crowd = own.length >= MAX_UNKNOWN_PER_ADDRESS ? own : this.unknown.size >= MAX_UNKNOWN ? most : [];
    const [oldest] = crowd;
    if (!oldest) return;
    const [connection, caller] = oldest;
    this.known(connection);
    caller.drop();
  }

  private known(connection: string): void {
    const found = this.unknown.get(connection);
    if (!found) return;
    this.clock.clearTimeout(found.timer);
    this.unknown.delete(connection);
  }

  private secured(socket: TLSSocket, onCall: (caller: Caller) => void): void {
    const key = shownKey(socket);
    if (this.stopped || !key || !socket.remoteAddress) return void socket.destroy();
    const connection = connectionOf(socket);
    onCall({ wire: new Wire(socket, this.clock, readLinkedMessage), key, address: plainAddress(socket.remoteAddress), known: () => this.known(connection) });
  }
}

function connectionOf({ remoteAddress, remotePort, localAddress, localPort }: Socket): string {
  return `${remoteAddress} ${remotePort} ${localAddress} ${localPort}`;
}

function cannotListen(port: number, error: NodeJS.ErrnoException): UserError {
  if (error.code === 'EADDRINUSE') return new UserError(`Another program uses port ${port}. Close it, or give Loom another port.`);
  if (error.code === 'EACCES') return new UserError(`This machine doesn't let Loom use port ${port}. Give Loom another port.`);
  return new UserError(`Loom can't accept links on port ${port}: ${error.message}`);
}
