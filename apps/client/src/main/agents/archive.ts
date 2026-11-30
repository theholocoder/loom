// Taking one file out of a release archive (a `.tar.gz` or a `.zip`),
// streamed to disk and hashed on the way, without unpacking the rest.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { Transform, type Readable, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createInflateRaw } from 'node:zlib';

/** What a file taken out of an archive turned out to be. */
export interface Extracted {
  size: number;
  sha256: string;
}

/**
 * Writes the file named `name` (at any depth) of the archive at `archive` to
 * `to`; rejects when the archive holds none.
 */
export async function extractFile(archive: string, name: string, to: string): Promise<Extracted> {
  if (archive.endsWith('.zip')) return extractFromZip(archive, name, to);
  if (archive.endsWith('.tar.gz') || archive.endsWith('.tgz')) return extractFromTarGz(archive, name, to);
  throw new Error(`${archive} is neither a .tar.gz nor a .zip`);
}

function baseName(path: string): string {
  return path.replace(/\/+$/, '').split('/').pop() ?? '';
}

/** Writes what comes out of `stages` to `to`. */
async function writeHashed(to: string, ...stages: [Readable, ...Transform[]]): Promise<Extracted> {
  const hash = createHash('sha256');
  let size = 0;
  const count = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk);
      size += chunk.length;
      callback(null, chunk);
    },
  });
  await pipeline([...stages, count, createWriteStream(to)]);
  return { size, sha256: hash.digest('hex') };
}

const BLOCK = 512;

/** The tar stream's entry `name`'s bytes, and nothing else; errors when it has none. */
class TarEntry extends Transform {
  private buffered: Buffer = Buffer.alloc(0);
  /** Bytes of the current entry still to come. */
  private left = 0;
  /** Bytes padding the current entry to a whole block, still to skip. */
  private padding = 0;
  private wanted = false;
  private found = false;
  private done = false;
  /** A long name given by the entry before (GNU `L` or pax `path`). */
  private longName: string | undefined;
  private longHeader: { type: string; chunks: Buffer[] } | undefined;

  constructor(private readonly name: string) {
    super();
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    if (this.done) return callback();
    this.buffered = this.buffered.length ? Buffer.concat([this.buffered, chunk]) : chunk;
    try {
      this.consume();
      callback();
    } catch (error) {
      callback(error as Error);
    }
  }

  override _flush(callback: TransformCallback): void {
    callback(this.found ? null : new Error(`the archive holds no ${this.name}`));
  }

  private consume(): void {
    while (!this.done) {
      if (this.left > 0) {
        if (!this.buffered.length) return;
        const take = this.buffered.subarray(0, Math.min(this.left, this.buffered.length));
        this.buffered = this.buffered.subarray(take.length);
        this.left -= take.length;
        if (this.wanted) this.push(take);
        else this.longHeader?.chunks.push(take);
        if (this.left === 0) this.endEntry();
        continue;
      }
      if (this.padding > 0) {
        const skip = Math.min(this.padding, this.buffered.length);
        this.buffered = this.buffered.subarray(skip);
        this.padding -= skip;
        if (this.padding > 0) return;
        continue;
      }
      if (this.buffered.length < BLOCK) return;
      const header = this.buffered.subarray(0, BLOCK);
      this.buffered = this.buffered.subarray(BLOCK);
      if (header.every((byte) => byte === 0)) {
        this.done = true;
        return;
      }
      this.startEntry(header);
    }
  }

  private startEntry(header: Buffer): void {
    const text = (start: number, length: number) => header.subarray(start, start + length).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(text(124, 12).trim() || '0', 8);
    const type = text(156, 1) || '0';
    const prefix = text(257, 6).startsWith('ustar') ? text(345, 155) : '';
    const path = this.longName ?? (prefix ? `${prefix}/${text(0, 100)}` : text(0, 100));
    this.longName = undefined;
    this.longHeader = type === 'L' || type === 'x' ? { type, chunks: [] } : undefined;
    this.wanted = (type === '0' || type === '7') && baseName(path) === this.name;
    this.left = size;
    this.padding = (BLOCK - (size % BLOCK)) % BLOCK;
    if (size === 0) this.endEntry();
  }

  private endEntry(): void {
    if (this.wanted) {
      this.found = true;
      this.done = true;
      return;
    }
    const long = this.longHeader;
    this.longHeader = undefined;
    if (!long) return;
    const body = Buffer.concat(long.chunks).toString('utf8');
    if (long.type === 'L') this.longName = body.replace(/\0.*$/s, '');
    else this.longName = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body)?.[1];
  }
}

function extractFromTarGz(archive: string, name: string, to: string): Promise<Extracted> {
  return writeHashed(to, createReadStream(archive), createGunzip(), new TarEntry(name));
}

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_FILE_HEADER = 0x02014b50;
const LOCAL_FILE_HEADER = 0x04034b50;

async function extractFromZip(archive: string, name: string, to: string): Promise<Extracted> {
  const file = await open(archive, 'r');
  let start: number;
  let compressed: number;
  let method: number;
  try {
    const { size } = await file.stat();
    const tailLength = Math.min(size, 0xffff + 22);
    const tail = Buffer.alloc(tailLength);
    await file.read(tail, 0, tailLength, size - tailLength);
    let end = -1;
    for (let i = tailLength - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === END_OF_CENTRAL_DIRECTORY) {
        end = i;
        break;
      }
    }
    if (end < 0) throw new Error(`${archive} is not a zip archive`);
    const entries = tail.readUInt16LE(end + 10);
    const directorySize = tail.readUInt32LE(end + 12);
    const directoryOffset = tail.readUInt32LE(end + 16);
    const directory = Buffer.alloc(directorySize);
    await file.read(directory, 0, directorySize, directoryOffset);
    let found: { method: number; compressed: number; offset: number } | undefined;
    for (let at = 0, i = 0; i < entries; i++) {
      if (directory.readUInt32LE(at) !== CENTRAL_FILE_HEADER) throw new Error(`${archive} has a damaged central directory`);
      const nameLength = directory.readUInt16LE(at + 28);
      const entryName = directory.subarray(at + 46, at + 46 + nameLength).toString('utf8');
      if (baseName(entryName) === name && !entryName.endsWith('/')) {
        found = { method: directory.readUInt16LE(at + 10), compressed: directory.readUInt32LE(at + 20), offset: directory.readUInt32LE(at + 42) };
        break;
      }
      at += 46 + nameLength + directory.readUInt16LE(at + 30) + directory.readUInt16LE(at + 32);
    }
    if (!found) throw new Error(`the archive holds no ${name}`);
    const local = Buffer.alloc(30);
    await file.read(local, 0, 30, found.offset);
    if (local.readUInt32LE(0) !== LOCAL_FILE_HEADER) throw new Error(`${archive} has a damaged entry for ${name}`);
    start = found.offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
    compressed = found.compressed;
    method = found.method;
  } finally {
    await file.close();
  }
  if (method !== 0 && method !== 8) throw new Error(`${name} is compressed in a way Loom can't read (method ${method})`);
  const raw = createReadStream(archive, { start, end: start + compressed - 1 });
  return method === 8 ? writeHashed(to, raw, createInflateRaw()) : writeHashed(to, raw);
}
