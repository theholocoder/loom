import { createServer as createNetServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { createServer as createTlsServer, type TLSSocket } from 'node:tls';
import { UserError } from '../../shared/errors';
import type { Clock, TimerHandle } from '../clock';
import { peerKey, tlsOptions } from './dial';
import type { Identity, PublicKey } from './identity';
import { readGuestMessage, type GuestMessage, type OwnerMessage } from './link-messages';
import { isPrivateAddress, plainAddress } from './private-addresses';
import { Wire } from './wire';

const KNOWN_WITHIN_MS = 10_000;
const MAX_UNKNOWN = 16;
const MAX_UNKNOWN_PER_ADDRESS = 4;

export type OwnerWire = Wire<OwnerMessage, GuestMessage>;

export interface Peer {
  wire: OwnerWire;
  key: PublicKey;
  address: string;
  known(): void;
}

interface UnknownPeer {
  address: string;
  timer: TimerHandle;
}

export class LinkListener {
  private readonly sockets = new Set<Socket>();
  private readonly unknown = new Map<string, UnknownPeer>();
  private stopped = false;

  private constructor(
    private readonly server: Server,
    private readonly clock: Clock,
  ) {}

  static async start(port: number, identity: Identity, clock: Clock, onPeer: (peer: Peer) => void): Promise<LinkListener> {
    const tls = createTlsServer({ ...tlsOptions(identity), requestCert: true, handshakeTimeout: KNOWN_WITHIN_MS });
    const server = createNetServer();
    const listener = new LinkListener(server, clock);
    server.on('connection', (socket) => {
      if (listener.admit(socket)) tls.emit('connection', socket);
    });
    tls.on('secureConnection', (socket) => listener.secured(socket, onPeer));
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
    const address = plainAddress(remoteAddress ?? '');
    const fromAddress = [...this.unknown.values()].filter((peer) => peer.address === address).length;
    if (this.stopped || !isPrivateAddress(remoteAddress) || this.unknown.size >= MAX_UNKNOWN || fromAddress >= MAX_UNKNOWN_PER_ADDRESS) {
      socket.destroy();
      return false;
    }
    const peer = peerOf(socket);
    this.sockets.add(socket);
    this.unknown.set(peer, { address, timer: this.clock.setTimeout(() => socket.destroy(), KNOWN_WITHIN_MS) });
    socket.on('error', () => {});
    socket.on('close', () => {
      this.sockets.delete(socket);
      this.known(peer);
    });
    return true;
  }

  private known(peer: string): void {
    const found = this.unknown.get(peer);
    if (!found) return;
    this.clock.clearTimeout(found.timer);
    this.unknown.delete(peer);
  }

  private secured(socket: TLSSocket, onPeer: (peer: Peer) => void): void {
    const key = peerKey(socket);
    if (this.stopped || !key || !socket.remoteAddress) return void socket.destroy();
    const peer = peerOf(socket);
    onPeer({ wire: new Wire(socket, this.clock, readGuestMessage), key, address: plainAddress(socket.remoteAddress), known: () => this.known(peer) });
  }
}

function peerOf({ remoteAddress, remotePort }: Socket): string {
  return `${remoteAddress} ${remotePort}`;
}

function cannotListen(port: number, error: NodeJS.ErrnoException): UserError {
  if (error.code === 'EADDRINUSE') return new UserError(`Another program uses port ${port}. Close it, or give Loom another port.`);
  if (error.code === 'EACCES') return new UserError(`This machine doesn't let Loom use port ${port}. Give Loom another port.`);
  return new UserError(`Loom can't accept links on port ${port}: ${error.message}`);
}
