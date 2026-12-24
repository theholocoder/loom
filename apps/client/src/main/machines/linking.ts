import { UserError } from '../../shared/errors';
import type { LinkedWire } from './dial';
import type { PublicKey } from './identity';
import { linkProof, newNonce, sameProof, type LinkCode, type LinkExchange } from './link-code';
import type { Hello } from './link-messages';
import type { Caller } from './listener';
import { WireClosed } from './wire';

interface Accepted {
  hello: Hello;
  port?: number;
}

export async function showCodeTo({ wire, key, address }: Caller, connectingNonce: string, own: PublicKey, hello: () => Hello, code: LinkCode): Promise<Accepted | undefined> {
  const exchange: LinkExchange = { connecting: key, showing: own, connectingNonce, showingNonce: newNonce() };
  wire.send({ type: 'challenge', nonce: exchange.showingNonce });
  const claim = await wire.next();
  const proof = claim.type === 'proof' ? code.use(address, claim.proof, exchange) : undefined;
  if (!proof) {
    wire.sendLast({ type: 'refused', reason: 'code' });
    return undefined;
  }
  wire.send({ type: 'proven', proof, hello: hello() });
  const accepted = await wire.next();
  return accepted.type === 'accept' ? accepted : undefined;
}

interface Linked {
  hello: Hello;
  confirmed: boolean;
}

export async function linkWithCode(wire: LinkedWire, code: string, keys: Pick<LinkExchange, 'connecting' | 'showing'>, accept: Accepted): Promise<Linked> {
  const connectingNonce = newNonce();
  wire.send({ type: 'link', nonce: connectingNonce });
  const challenge = await wire.next();
  if (challenge.type !== 'challenge') throw wrongCode();
  const exchange: LinkExchange = { ...keys, connectingNonce, showingNonce: challenge.nonce };
  wire.send({ type: 'proof', proof: linkProof(code, 'connecting', exchange) });
  const answer = await wire.next();
  if (answer.type !== 'proven' || !sameProof(answer.proof, linkProof(code, 'showing', exchange))) throw wrongCode();
  wire.send({ type: 'accept', ...accept });
  const last = await wire.next().catch((error: unknown) => {
    if (error instanceof WireClosed) return undefined;
    throw error;
  });
  if (last && last.type !== 'linked') throw new UserError(`${answer.hello.name} didn't keep the link. Try again with a new code.`);
  return { hello: answer.hello, confirmed: last !== undefined };
}

function wrongCode(): UserError {
  return new UserError('That code is wrong, already used or expired, or was tried too often. Show a new one on the other machine.');
}
