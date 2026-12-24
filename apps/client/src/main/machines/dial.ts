import { connect, type TLSSocket } from 'node:tls';
import { UserError } from '../../shared/errors';
import type { MachineAddress } from '../../shared/machine-address';
import type { Clock } from '../clock';
import { publicKeyText, type Identity, type PublicKey } from './identity';
import { readOwnerMessage, type LinkedMessage, type OwnerMessage } from './link-messages';
import { privateAddressesOf } from './private-addresses';
import { Wire } from './wire';

const DIAL_TIMEOUT_MS = 10_000;

export type LinkedWire = Wire<LinkedMessage, OwnerMessage>;

export interface Dialled {
  wire: LinkedWire;
  key: PublicKey;
}

export function tlsOptions({ pem }: Identity) {
  return { key: pem, cert: pem, minVersion: 'TLSv1.3', rejectUnauthorized: false } as const;
}

export function shownKey(socket: TLSSocket): PublicKey | undefined {
  try {
    const certificate = socket.getPeerX509Certificate();
    return certificate && publicKeyText(certificate.publicKey);
  } catch {
    return undefined;
  }
}

export class OtherMachine extends UserError {}

export async function dial({ host, port }: MachineAddress, wanted: PublicKey | 'any', identity: Identity, clock: Clock, signal: AbortSignal): Promise<Dialled> {
  let other = false;
  for (const address of await privateAddressesOf(host)) {
    signal.throwIfAborted();
    const found = await dialAddress(address, port, identity, clock, signal);
    if (found && (wanted === 'any' || found.key === wanted)) return found;
    other ||= found !== undefined;
    found?.wire.close();
  }
  if (other) throw new OtherMachine(`Another machine answers at ${host}. Correct the address.`);
  throw new UserError(`Loom can't reach ${host}. Check that the machine is on, that access is on in its Settings, and that its firewall lets Loom in.`);
}

export function answersWithin(ms: number, { wire }: Dialled, clock: Clock): () => void {
  const timer = clock.setTimeout(() => wire.close(), ms);
  return () => clock.clearTimeout(timer);
}

function dialAddress(host: string, port: number, identity: Identity, clock: Clock, signal: AbortSignal): Promise<Dialled | undefined> {
  return new Promise((resolve) => {
    const socket = connect({ ...tlsOptions(identity), host, port });
    const finish = (dialled: Dialled | undefined) => {
      clock.clearTimeout(timer);
      signal.removeEventListener('abort', giveUp);
      socket.off('secureConnect', secured);
      socket.off('close', giveUp);
      if (!dialled) socket.destroy();
      resolve(dialled);
    };
    const giveUp = () => finish(undefined);
    const secured = () => {
      const key = shownKey(socket);
      finish(key && { key, wire: new Wire(socket, clock, readOwnerMessage) });
    };
    const timer = clock.setTimeout(giveUp, DIAL_TIMEOUT_MS);
    signal.addEventListener('abort', giveUp);
    socket.on('error', () => {});
    socket.once('secureConnect', secured);
    socket.once('close', giveUp);
  });
}
