import { UserError } from '../../shared/errors';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  attachmentFileName,
  bytesLabel,
  isImage,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  MAX_INLINE_IMAGE_BYTES,
  MAX_MESSAGE_ATTACHMENT_BYTES,
  MAX_PASTED_ATTACHMENT_BYTES,
  MAX_PREVIEW_BYTES,
  type Attachment,
  type Commands,
  type NewAttachment,
} from '../../shared/api';
import { PAGE_SOURCE_NAME } from '../../shared/pages';
import type { PromptFile } from '../agents/adapter';
import type { Clock, TimerHandle } from '../clock';
import type { BridgeCall } from '../environments/exec';
import { uploadFile } from '../environments/upload';

export const ATTACHMENTS_FOLDER = 'attachments';

const UPLOADS_FOLDER = 'uploads';

const UPLOADS_LEFT_MS = 30 * 60_000;

const COPY_TIMEOUT_MS = 5 * 60_000;

const REMOVE_TIMEOUT_MS = 60_000;

const MIME_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  json: 'application/json',
  yaml: 'application/yaml',
  yml: 'application/yaml',
  xml: 'application/xml',
  zip: 'application/zip',
  csv: 'text/csv',
  html: 'text/html',
  md: 'text/markdown',
  txt: 'text/plain',
  log: 'text/plain',
};

export interface AttachmentEnvironment {
  request: BridgeCall;
  folder: string;
  local: boolean;
}

export function isKeptByLoom(userDataDir: string, path: string): boolean {
  return isAbsolute(path) && [UPLOADS_FOLDER, ATTACHMENTS_FOLDER].some((folder) => resolve(path).startsWith(join(userDataDir, folder) + sep));
}

export class Attachments {
  private clearing: TimerHandle | undefined;

  constructor(
    private readonly userDataDir: string,
    private readonly clock: Clock,
  ) {}

  async store(sessionId: number, attachments: NewAttachment[]): Promise<Attachment[]> {
    const stored: Attachment[] = [];
    const folder = join(this.userDataDir, ATTACHMENTS_FOLDER, String(sessionId));
    for (const attachment of attachments) {
      await mkdir(folder, { recursive: true });
      // Written beside its place and renamed in, so a crash never leaves half a file under its hash.
      const partial = join(folder, `${randomUUID()}.partial`);
      const hash = createHash('sha256');
      let size = 0;
      const counted = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          size += chunk.byteLength;
          if (size > MAX_ATTACHMENT_BYTES) return done(new UserError(`"${attachment.name}" grew over ${bytesLabel(MAX_ATTACHMENT_BYTES)} as it was attached.`));
          hash.update(chunk);
          done(null, chunk);
        },
      });
      const source = 'path' in attachment ? createReadStream(attachment.path) : Readable.from([Buffer.from(attachment.data)]);
      try {
        await pipeline(source, counted, createWriteStream(partial));
      } catch (error) {
        await rm(partial, { force: true });
        throw error;
      }
      const name = attachmentFileName(attachment.name);
      const kept: Attachment = { name, mimeType: mimeTypeOf(name, attachment.mimeType), size, hash: hash.digest('hex') };
      await rename(partial, this.path(sessionId, kept));
      stored.push(kept);
      if ('path' in attachment && this.isUpload(attachment.path)) await rm(attachment.path, { force: true });
    }
    return stored;
  }

  async upload({ path, offset, data }: Commands['attachments.upload']['params']): Promise<{ path: string }> {
    if (!(data instanceof Uint8Array) || !Number.isSafeInteger(offset) || offset < 0) throw new Error('An upload needs its bytes and where they go.');
    if (path !== undefined && !this.isUpload(path)) throw new Error('This is not an upload of an attachment.');
    if (offset + data.byteLength > MAX_ATTACHMENT_BYTES) throw new UserError(`An attachment is at most ${bytesLabel(MAX_ATTACHMENT_BYTES)}.`);
    this.clearUploadsLater();
    const folder = join(this.userDataDir, UPLOADS_FOLDER);
    await mkdir(folder, { recursive: true });
    const upload = path ?? join(folder, randomUUID());
    const file = await open(upload, path === undefined ? 'wx' : 'r+');
    try {
      await file.write(data, 0, data.byteLength, offset);
    } finally {
      await file.close();
    }
    return { path: upload };
  }

  close(): void {
    if (this.clearing !== undefined) this.clock.clearTimeout(this.clearing);
    this.clearing = undefined;
  }

  private clearUploadsLater(): void {
    this.close();
    this.clearing = this.clock.setTimeout(() => {
      this.clearing = undefined;
      this.clearUploads().catch((error: unknown) => console.warn('could not clear the unfinished uploads:', error));
    }, UPLOADS_LEFT_MS);
  }

  async clearUploads(): Promise<void> {
    await rm(join(this.userDataDir, UPLOADS_FOLDER), { recursive: true, force: true });
  }

  private isUpload(path: string): boolean {
    return dirname(path) === join(this.userDataDir, UPLOADS_FOLDER) && /^[0-9a-f-]{36}$/.test(basename(path));
  }

  async copy(from: number, to: number, attachment: Pick<Attachment, 'name' | 'hash'>): Promise<void> {
    await mkdir(join(this.userDataDir, ATTACHMENTS_FOLDER, String(to)), { recursive: true });
    await copyFile(this.path(from, attachment), this.path(to, attachment)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }

  async read(sessionId: number, attachment: Pick<Attachment, 'name' | 'hash'>): Promise<Uint8Array> {
    const { path, size } = await this.kept(sessionId, attachment);
    if (size > MAX_PREVIEW_BYTES) throw new UserError(`"${attachment.name}" is over ${bytesLabel(MAX_PREVIEW_BYTES)}, too big to preview.`);
    return readFile(path);
  }

  async kept(sessionId: number, attachment: Pick<Attachment, 'name' | 'hash'>): Promise<{ path: string; size: number }> {
    const path = /^[0-9a-f]{64}$/.test(attachment.hash) ? this.path(sessionId, attachment) : undefined;
    const size = await fileSize(path);
    if (!path || size === undefined) throw new UserError(`Loom no longer has "${attachment.name}".`);
    return { path, size };
  }

  async storePage(sessionId: number, html: string): Promise<string> {
    const [stored] = await this.store(sessionId, [{ name: PAGE_SOURCE_NAME, mimeType: 'text/html', data: new TextEncoder().encode(html) }]);
    return stored!.hash;
  }

  readPage(sessionId: number, hash: string): Promise<string> {
    return readFile(this.path(sessionId, { name: PAGE_SOURCE_NAME, hash }), 'utf8');
  }

  async deliver(sessionId: number, attachments: Attachment[], environment: AttachmentEnvironment, signal?: AbortSignal): Promise<PromptFile[]> {
    const files: PromptFile[] = [];
    for (const attachment of attachments) {
      signal?.throwIfAborted();
      const { name, mimeType, size, hash } = attachment;
      const source = this.path(sessionId, attachment);
      const path = `${environment.folder}/${sessionId}/${hash}/${name}`;
      if (environment.local) await environment.request('files.copyTo', COPY_TIMEOUT_MS, { from: source, to: path, size, sha256: hash });
      else await uploadFile(environment.request, source, path, { name, size, sha256: hash }, { signal });
      const inline = isImage(mimeType) && size <= MAX_INLINE_IMAGE_BYTES;
      files.push({ path, name, mimeType, size, ...(inline ? { data: await readFile(source) } : {}) });
    }
    return files;
  }

  async remove(sessionId: number): Promise<void> {
    await rm(join(this.userDataDir, ATTACHMENTS_FOLDER, String(sessionId)), { recursive: true, force: true });
  }

  async removeCopies(sessionId: number, environment: Pick<AttachmentEnvironment, 'request' | 'folder'>): Promise<void> {
    await environment.request('files.remove', REMOVE_TIMEOUT_MS, { path: `${environment.folder}/${sessionId}` });
  }

  private path(sessionId: number, { hash, name }: Pick<Attachment, 'hash' | 'name'>): string {
    return join(this.userDataDir, ATTACHMENTS_FOLDER, String(sessionId), `${hash}${extensionOf(name)}`);
  }
}

export async function checkAttachments(attachments: unknown): Promise<NewAttachment[]> {
  if (attachments === undefined) return [];
  if (!Array.isArray(attachments)) throw new Error('Attachments come as a list of files.');
  if (attachments.length > MAX_ATTACHMENTS) throw new UserError(`A message can have at most ${MAX_ATTACHMENTS} attachments.`);
  let total = 0;
  for (const attachment of attachments as Array<{ name?: unknown; mimeType?: unknown; path?: unknown; data?: unknown } | null>) {
    if (typeof attachment?.name !== 'string' || !attachmentFileName(attachment.name)) throw new Error('An attachment needs a file name.');
    if (attachment.mimeType !== undefined && typeof attachment.mimeType !== 'string') throw new Error(`The media type of "${attachment.name}" must be text.`);
    const tooBig = (cap: number) => new UserError(`"${attachment.name as string}" is over ${bytesLabel(cap)}, too big to attach.`);
    if ('path' in attachment) {
      const size = await fileSize(attachment.path);
      if (size === undefined) throw new UserError(`"${attachment.name}" is not a file to attach.`);
      if (size > MAX_ATTACHMENT_BYTES) throw tooBig(MAX_ATTACHMENT_BYTES);
      total += size;
    } else if (attachment.data instanceof Uint8Array) {
      if (attachment.data.byteLength > MAX_PASTED_ATTACHMENT_BYTES) throw tooBig(MAX_PASTED_ATTACHMENT_BYTES);
      total += attachment.data.byteLength;
    } else {
      throw new UserError(`"${attachment.name}" has no content to attach.`);
    }
  }
  if (total > MAX_MESSAGE_ATTACHMENT_BYTES) throw new UserError(`A message's attachments can come to at most ${bytesLabel(MAX_MESSAGE_ATTACHMENT_BYTES)}.`);
  return attachments as NewAttachment[];
}

async function fileSize(path: unknown): Promise<number | undefined> {
  if (typeof path !== 'string' || !isAbsolute(path)) return undefined;
  const found = await stat(path).catch(() => undefined);
  return found?.isFile() ? found.size : undefined;
}

function extensionOf(name: string): string {
  const match = /\.([A-Za-z0-9]{1,10})$/.exec(name);
  return match ? `.${match[1]!.toLowerCase()}` : '';
}

function mimeTypeOf(name: string, given: string | undefined): string {
  if (given && /^[\w.+-]+\/[\w.+-]+$/.test(given)) return given.toLowerCase();
  return MIME_TYPES[extensionOf(name).slice(1)] ?? 'application/octet-stream';
}
