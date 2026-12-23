type Path = (string | number)[];

const HEADER_BYTES = 8;

export const UNLINKED_FRAME_LIMIT = 4 * 1024;

export const LINKED_FRAME_LIMIT = 64 * 1024 * 1024;

const MAX_BYTE_VALUES = 10_000;

export class FrameTooLarge extends Error {}

export function encodeLinkFrame(message: unknown, limit: number): Buffer {
  const paths: [Path, number][] = [];
  const parts: Uint8Array[] = [];
  const path: Path = [];
  const inside = (key: string | number, value: unknown): unknown => {
    path.push(key);
    const stripped = withoutBytes(value);
    path.pop();
    return stripped;
  };
  const withoutBytes = (value: unknown): unknown => {
    if (value instanceof Uint8Array) {
      paths.push([[...path], value.byteLength]);
      parts.push(value);
      return null;
    }
    if (Array.isArray(value)) return value.map((item, index) => inside(index, item));
    if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, inside(key, item)]));
    return value;
  };
  const stripped = withoutBytes(message);
  const json = Buffer.from(JSON.stringify([stripped, paths]), 'utf8');
  const bytes = parts.reduce((total, part) => total + part.byteLength, 0);
  if (json.length + bytes > limit) throw new FrameTooLarge(`a ${json.length + bytes} byte message is over the ${limit} byte limit`);
  const header = Buffer.alloc(HEADER_BYTES);
  header.writeUInt32BE(json.length, 0);
  header.writeUInt32BE(bytes, 4);
  return Buffer.concat([header, json, ...parts]);
}

export class LinkFrameDecoder {
  private chunks: Buffer[] = [];
  private buffered = 0;
  private needed = HEADER_BYTES;

  constructor(public limit: number) {}

  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.buffered += chunk.length;
  }

  next(): { message: unknown } | undefined {
    if (this.buffered < this.needed) return undefined;
    const data = this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks);
    this.chunks = [data];
    const jsonLength = data.readUInt32BE(0);
    const byteLength = data.readUInt32BE(4);
    const size = jsonLength + byteLength;
    if (size > this.limit) throw new FrameTooLarge(`a ${size} byte message is over the ${this.limit} byte limit`);
    this.needed = HEADER_BYTES + size;
    if (this.buffered < this.needed) return undefined;
    const json = data.subarray(HEADER_BYTES, HEADER_BYTES + jsonLength);
    const message = withBytes(JSON.parse(json.toString('utf8')), data.subarray(HEADER_BYTES + jsonLength, this.needed));
    const rest = data.subarray(this.needed);
    this.chunks = rest.length ? [rest] : [];
    this.buffered = rest.length;
    this.needed = HEADER_BYTES;
    return { message };
  }
}

function withBytes(decoded: unknown, bytes: Buffer): unknown {
  if (!Array.isArray(decoded) || decoded.length !== 2 || !Array.isArray(decoded[1]) || decoded[1].length > MAX_BYTE_VALUES) throw new Error('a message has the wrong shape');
  const [message, paths] = decoded as [unknown, unknown[]];
  const holder: { message: unknown } = { message };
  let offset = 0;
  for (const entry of paths) {
    const [path, length] = Array.isArray(entry) ? (entry as unknown[]) : [];
    if (!Array.isArray(path) || !Number.isInteger(length) || (length as number) < 0 || offset + (length as number) > bytes.length) throw new Error('a message has the wrong bytes');
    place(holder, ['message', ...(path as unknown[])], new Uint8Array(bytes.subarray(offset, offset + (length as number))));
    offset += length as number;
  }
  if (offset !== bytes.length) throw new Error('a message has bytes left over');
  return holder.message;
}

function place(holder: object, path: unknown[], bytes: Uint8Array): void {
  let at: unknown = holder;
  path.forEach((key, depth) => {
    if (typeof at !== 'object' || at === null || (typeof key !== 'string' && typeof key !== 'number') || !Object.hasOwn(at, key)) throw new Error('a message has bytes in no place');
    const container = at as Record<string | number, unknown>;
    if (depth < path.length - 1) at = container[key];
    else if (container[key] === null) container[key] = bytes;
    else throw new Error('a message has bytes over another value');
  });
}
