import { describe, expect, it } from 'vitest';
import type { PublicKey } from '../../src/main/machines/identity';
import { LinkCode, linkProof, newLinkCode, readLinkCode, type LinkExchange } from '../../src/main/machines/link-code';
import { encodeLinkFrame, LinkFrameDecoder } from '../../src/main/machines/link-frames';
import { loomToUpdate, readGuestMessage, readOwnerMessage } from '../../src/main/machines/link-messages';
import { ManualClock } from './harness';

const LIMIT = 1024 * 1024;
const id = '123e4567-e89b-42d3-a456-426614174000';

function decoded(...chunks: Buffer[]): unknown[] {
  const decoder = new LinkFrameDecoder(LIMIT);
  const messages: unknown[] = [];
  for (const chunk of chunks) {
    decoder.push(chunk);
    for (let frame = decoder.next(); frame; frame = decoder.next()) messages.push(frame.message);
  }
  return messages;
}

function rawFrame(json: string, bytes = Buffer.alloc(0)): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(Buffer.byteLength(json), 0);
  header.writeUInt32BE(bytes.length, 4);
  return Buffer.concat([header, Buffer.from(json), bytes]);
}

describe('the frames between two Looms', () => {
  it('carry bytes as they are, wherever they sit in a message', () => {
    const message = { type: 'value', value: [{ data: new Uint8Array([0, 255, 128]) }, new Uint8Array(), { '0': new Uint8Array([7]), text: 'é' }] };
    expect(decoded(encodeLinkFrame(message, LIMIT))).toEqual([message]);
    expect(decoded(encodeLinkFrame(new Uint8Array([1]), LIMIT))).toEqual([new Uint8Array([1])]);
  });

  it('carry a Buffer as a Uint8Array', () => {
    expect(decoded(encodeLinkFrame({ data: Buffer.from('ls\n') }, LIMIT))).toEqual([{ data: new Uint8Array([108, 115, 10]) }]);
  });

  it('are found however the network cuts them', () => {
    const frames = Buffer.concat([encodeLinkFrame({ first: new Uint8Array([1, 2, 3]) }, LIMIT), encodeLinkFrame({ second: true }, LIMIT)]);
    expect(decoded(...[...frames].map((byte) => Buffer.from([byte])))).toEqual([{ first: new Uint8Array([1, 2, 3]) }, { second: true }]);
    expect(decoded(frames)).toHaveLength(2);
  });

  it('are refused over the limit, on both sides, before their content arrives', () => {
    expect(() => encodeLinkFrame({ data: new Uint8Array(LIMIT) }, LIMIT)).toThrow(/over the/);
    const header = Buffer.alloc(8, 0xff);
    expect(() => decoded(header)).toThrow(/over the/);
  });

  it.each([
    ['no list of bytes', '{"type":"ping"}', 0],
    ['bytes in no place', '[{"a":null},[[["b"],1]]]', 1],
    ['bytes on a prototype', '[{"a":null},[[["__proto__","x"],1]]]', 1],
    ['bytes over a value', '[{"a":1},[[["a"],1]]]', 1],
    ['more bytes than sent', '[{"a":null},[[["a"],2]]]', 1],
    ['a negative length', '[{"a":null},[[["a"],-1]]]', 0],
    ['bytes left over', '[{"a":null},[]]', 1],
    ['no JSON', 'x', 0],
  ])('are refused with %s', (_what, json, bytes) => {
    expect(() => decoded(rawFrame(json, Buffer.alloc(bytes)))).toThrow();
  });
});

describe('the messages between two Looms', () => {
  it('are kept to the fields Loom knows', () => {
    expect(readGuestMessage({ type: 'command', id, command: 'sessions.send', params: { id: 1 }, extra: true })).toEqual({ type: 'command', id, command: 'sessions.send', params: { id: 1 } });
    expect(readOwnerMessage({ type: 'answer', id, answer: { result: null } })).toEqual({ type: 'answer', id, answer: { result: null } });
  });

  it('are ignored when a newer Loom sends a type this one lacks', () => {
    expect(readGuestMessage({ type: 'teleport' })).toBe('unknown');
    expect(readGuestMessage({ type: 'toString' })).toBe('unknown');
  });

  it.each([
    null,
    [],
    'ping',
    { type: 1 },
    { type: 'command', id: '../../etc', command: 'sessions.list' },
    { type: 'command', id, command: 'sessions list' },
    { type: 'command', id, command: 'sessions.list', params: [1] },
    { type: 'chunk', id, upload: '../../key', size: 1, offset: 0, data: new Uint8Array(1) },
    { type: 'chunk', id, upload: id, size: -1, offset: 0, data: new Uint8Array(1) },
    { type: 'chunk', id, upload: id, size: 1, offset: 0, data: 'text' },
    { type: 'subscribe', id: 1.5, topic: 'sessions' },
    { type: 'link', nonce: 'short' },
    { type: 'hello', hello: { protocol: { version: '1', oldest: 1 }, app: '1.0.0', name: 'laptop', run: id } },
    { type: 'hello', hello: { protocol: { version: 1, oldest: 1 }, app: '1.0.0', name: '\u0000 \u202e', run: id } },
  ])('are refused with the wrong shape: %j', (message) => {
    expect(() => readGuestMessage(message)).toThrow();
  });

  it('say which Loom to update when they are too far apart', () => {
    expect(loomToUpdate({ version: 3, oldest: 2 }, { version: 2, oldest: 1 })).toBeUndefined();
    expect(loomToUpdate({ version: 1, oldest: 1 }, { version: 3, oldest: 2 })).toBe('this');
    expect(loomToUpdate({ version: 3, oldest: 2 }, { version: 1, oldest: 1 })).toBe('other');
  });
});

describe('a one-time code', () => {
  const exchange: LinkExchange = { connecting: 'laptop' as PublicKey, showing: 'workstation' as PublicKey, connectingNonce: 'a', showingNonce: 'b' };

  function shown() {
    const clock = new ManualClock();
    const code = new LinkCode(clock, () => {});
    code.show();
    return { clock, code, typed: readLinkCode(code.state.code!.code)! };
  }

  it('is 80 random bits, easy to read and to type', () => {
    const codes = new Set(Array.from({ length: 200 }, newLinkCode));
    expect(codes.size).toBe(200);
    for (const code of codes) expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){3}[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(readLinkCode(' abcd efgh-jkmn-pqrs ')).toBe('ABCDEFGHJKMNPQRS');
    expect(readLinkCode('oOiI-lL00-0000-0000')).toBe('0011110000000000');
    expect(readLinkCode('ABCD-EFGH')).toBeUndefined();
    expect(readLinkCode('ABCD-EFGH-JKMN-PQR!')).toBeUndefined();
  });

  it('works once', () => {
    const { code, typed } = shown();
    expect(code.use('192.168.1.20', linkProof(typed, 'connecting', exchange), exchange)).toBe(linkProof(typed, 'showing', exchange));
    expect(code.state).toEqual({ code: null, ended: 'used' });
    expect(code.use('192.168.1.20', linkProof(typed, 'connecting', exchange), exchange)).toBeUndefined();
  });

  it('proves both keys and both nonces', () => {
    for (const other of [{ connecting: 'middle' as PublicKey }, { showing: 'middle' as PublicKey }, { connectingNonce: 'c' }, { showingNonce: 'c' }]) {
      const { code, typed } = shown();
      expect(code.use('192.168.1.20', linkProof(typed, 'connecting', { ...exchange, ...other }), exchange)).toBeUndefined();
    }
  });

  it("isn't proven by the other side's own proof", () => {
    const { code, typed } = shown();
    expect(code.use('192.168.1.20', linkProof(typed, 'showing', exchange), exchange)).toBeUndefined();
  });

  it('expires after five minutes', () => {
    const { clock, code, typed } = shown();
    clock.advance(5 * 60_000);
    expect(code.state).toEqual({ code: null, ended: 'expired' });
    expect(code.use('192.168.1.20', linkProof(typed, 'connecting', exchange), exchange)).toBeUndefined();
  });

  it('expires on time even when the machine slept through its timer', () => {
    const { clock, code, typed } = shown();
    clock.jumpTo(clock.now() + 60 * 60_000);
    expect(code.use('192.168.1.20', linkProof(typed, 'connecting', exchange), exchange)).toBeUndefined();
  });

  it('stops answering an address after five wrong tries, but not the others', () => {
    const { code, typed } = shown();
    const right = linkProof(typed, 'connecting', exchange);
    for (let tried = 0; tried < 5; tried++) expect(code.use('192.168.1.66', '00'.repeat(32), exchange)).toBeUndefined();
    expect(code.use('192.168.1.66', right, exchange)).toBeUndefined();
    expect(code.use('192.168.1.20', right, exchange)).toBeDefined();
  });

  it('counts the addresses one IPv6 machine can take as one', () => {
    const { code, typed } = shown();
    for (let tried = 0; tried < 5; tried++) code.use(`fd00:1:2:3::${tried}`, '00'.repeat(32), exchange);
    expect(code.use('fd00:1:2:3:4:5:6:7', linkProof(typed, 'connecting', exchange), exchange)).toBeUndefined();
    expect(code.use('fd00:1:2:4::1', linkProof(typed, 'connecting', exchange), exchange)).toBeDefined();
  });

  it('ends after too many wrong tries from everywhere', () => {
    const { code } = shown();
    for (let tried = 0; tried < 1_000; tried++) code.use(`10.0.${tried >> 8}.${tried & 255}`, '00'.repeat(32), exchange);
    expect(code.state).toEqual({ code: null, ended: 'tries' });
  });
});
