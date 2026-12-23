import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { CodeEnd } from '../../shared/machines';
import type { Clock, TimerHandle } from '../clock';
import type { PublicKey } from './identity';
import { networkOf } from './private-addresses';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_BYTES = 10;
const CODE_LENGTH = 16;
const CODE_LASTS_MS = 5 * 60_000;
const MAX_TRIES_PER_NETWORK = 5;
const MAX_TRIES = 1_000;

export interface LinkExchange {
  connecting: PublicKey;
  showing: PublicKey;
  connectingNonce: string;
  showingNonce: string;
}

export function newNonce(): string {
  return randomBytes(32).toString('hex');
}

export function newLinkCode(): string {
  let bits = BigInt(`0x${randomBytes(CODE_BYTES).toString('hex')}`);
  let code = '';
  for (let at = 0; at < CODE_LENGTH; at++, bits >>= 5n) code += ALPHABET[Number(bits & 31n)];
  return code.replace(/.{4}(?=.)/g, '$&-');
}

export function readLinkCode(typed: string): string | undefined {
  const code = typed.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return code.length === CODE_LENGTH && [...code].every((letter) => ALPHABET.includes(letter)) ? code : undefined;
}

export function linkProof(code: string, side: 'connecting' | 'showing', { connecting, showing, connectingNonce, showingNonce }: LinkExchange): string {
  return createHmac('sha256', code)
    .update(JSON.stringify(['loom link 1', side, connecting, showing, connectingNonce, showingNonce]))
    .digest('hex');
}

export function sameProof(proof: string, expected: string): boolean {
  const [given, wanted] = [Buffer.from(proof, 'hex'), Buffer.from(expected, 'hex')];
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

export class LinkCode {
  private shown: { code: string; expiresAt: number; tries: number; triesFrom: Map<string, number>; timer: TimerHandle } | undefined;
  private ended: CodeEnd | undefined;

  constructor(
    private readonly clock: Clock,
    private readonly onChange: () => void,
  ) {}

  get state(): { code: { code: string; expiresAt: number } | null; ended?: CodeEnd } {
    if (this.shown) return { code: { code: this.shown.code, expiresAt: this.shown.expiresAt } };
    return { code: null, ...(this.ended && { ended: this.ended }) };
  }

  show(): void {
    this.end(undefined);
    this.shown = {
      code: newLinkCode(),
      expiresAt: this.clock.now() + CODE_LASTS_MS,
      tries: 0,
      triesFrom: new Map(),
      timer: this.clock.setTimeout(() => this.end('expired'), CODE_LASTS_MS),
    };
    this.onChange();
  }

  hide(): void {
    this.end(undefined);
  }

  use(address: string, proof: string, exchange: LinkExchange): string | undefined {
    if (this.shown && this.clock.now() >= this.shown.expiresAt) this.end('expired');
    if (!this.shown) return undefined;
    const network = networkOf(address);
    const tries = this.shown.triesFrom.get(network) ?? 0;
    if (tries >= MAX_TRIES_PER_NETWORK) return undefined;
    const code = readLinkCode(this.shown.code)!;
    if (!sameProof(proof, linkProof(code, 'connecting', exchange))) {
      this.shown.triesFrom.set(network, tries + 1);
      if (++this.shown.tries >= MAX_TRIES) this.end('tries');
      return undefined;
    }
    this.end('used');
    return linkProof(code, 'showing', exchange);
  }

  private end(ended: CodeEnd | undefined): void {
    if (this.shown) this.clock.clearTimeout(this.shown.timer);
    this.shown = undefined;
    this.ended = ended;
    this.onChange();
  }
}
