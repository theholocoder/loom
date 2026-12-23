import { open, mkdir, rm, type FileHandle } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { bytesLabel, MAX_ATTACHMENT_BYTES, MAX_MESSAGE_ATTACHMENT_BYTES, type NewAttachment } from '../../shared/api';
import { UserError } from '../../shared/errors';
import type { Clock } from '../clock';
import type { Chunk } from './link-messages';

export const UPLOADS_FOLDER = 'link-uploads';

const MAX_OPEN_UPLOADS = 40;

const IDLE_UPLOAD_MS = 60 * 60_000;

const UPLOAD_CHUNK_BYTES = 1024 * 1024;

type SentAttachment = { name: string; mimeType?: string } & ({ upload: string } | { data: Uint8Array });

interface Upload {
  path: string;
  file: FileHandle;
  size: number;
  received: number;
  touchedAt: number;
  inUse: boolean;
}

export class Uploads {
  private readonly uploads = new Map<string, Upload>();
  private writing: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(
    private readonly folder: string,
    private readonly clock: Clock,
  ) {}

  write(chunk: Chunk): Promise<void> {
    return this.inTurn(() => this.add(chunk));
  }

  async attached(params: object | undefined): Promise<{ params: object | undefined; done: () => Promise<void> }> {
    const attachments = (params as { attachments?: unknown } | undefined)?.attachments;
    if (!Array.isArray(attachments)) return { params, done: async () => {} };
    const used: string[] = [];
    const found = attachments.map((attachment: unknown): NewAttachment => {
      if (typeof attachment !== 'object' || attachment === null || 'path' in attachment) throw new UserError('Loom refused an attachment named by its path on the other machine.');
      if (!('upload' in attachment)) return attachment as NewAttachment;
      const { upload: id, ...rest } = attachment as { upload: unknown; name: string };
      const upload = typeof id === 'string' ? this.uploads.get(id) : undefined;
      if (!upload || upload.received !== upload.size) throw new UserError(`"${String(rest.name)}" didn't arrive whole. Attach it again.`);
      used.push(id as string);
      return { ...rest, path: upload.path };
    });
    for (const id of used) this.uploads.get(id)!.inUse = true;
    return { params: { ...params, attachments: found }, done: async () => void (await Promise.all(used.map((id) => this.inTurn(() => this.remove(id))))) };
  }

  discard(id: string): Promise<void> {
    return this.inTurn(async () => {
      if (!this.uploads.get(id)?.inUse) await this.remove(id);
    });
  }

  async clear(): Promise<void> {
    this.closed = true;
    await this.inTurn(async () => {
      for (const id of [...this.uploads.keys()]) await this.remove(id);
    });
  }

  private async remove(id: string): Promise<void> {
    const upload = this.uploads.get(id);
    if (!upload) return;
    this.uploads.delete(id);
    await upload.file.close().catch(() => {});
    await rm(upload.path, { force: true }).catch(() => {});
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = this.writing.then(work);
    this.writing = result.catch(() => {});
    return result;
  }

  private async add({ upload: id, size, offset, data }: Chunk): Promise<void> {
    const upload = this.uploads.get(id) ?? (await this.begin(id, size, offset));
    if (upload.size !== size || upload.received !== offset || offset + data.byteLength > size) throw new Error('an upload continued in the wrong place');
    for (let written = 0; written < data.byteLength; ) {
      const { bytesWritten } = await upload.file.write(data, written, data.byteLength - written, offset + written);
      written += bytesWritten;
    }
    upload.received += data.byteLength;
    upload.touchedAt = this.clock.now();
    if (upload.received === size) await upload.file.close();
  }

  private async begin(id: string, size: number, offset: number): Promise<Upload> {
    if (this.closed) throw new UserError('This machine is no longer linked.');
    if (offset > 0) throw new UserError("An attachment didn't arrive whole. Attach it again.");
    if (size > MAX_ATTACHMENT_BYTES) throw new UserError(`An attachment can be at most ${bytesLabel(MAX_ATTACHMENT_BYTES)}.`);
    const idleSince = this.clock.now() - IDLE_UPLOAD_MS;
    for (const [idle, { touchedAt, inUse }] of this.uploads) if (touchedAt < idleSince && !inUse) await this.remove(idle);
    const promised = [...this.uploads.values()].reduce((total, upload) => total + upload.size, size);
    if (this.uploads.size >= MAX_OPEN_UPLOADS || promised > 2 * MAX_MESSAGE_ATTACHMENT_BYTES) throw new UserError('Too many attachments are being sent at once. Try again in a moment.');
    await mkdir(this.folder, { recursive: true });
    const path = join(this.folder, id);
    const upload: Upload = { path, file: await open(path, 'wx', 0o600), size, received: 0, touchedAt: this.clock.now(), inUse: false };
    this.uploads.set(id, upload);
    return upload;
  }
}

interface UploadCalls {
  chunk(chunk: Chunk): Promise<unknown>;
  discard(upload: string): void;
}

export async function sendAttachments(attachments: NewAttachment[], newId: () => string, calls: UploadCalls): Promise<{ sent: SentAttachment[]; discard: () => void }> {
  const sent: SentAttachment[] = [];
  const uploaded: string[] = [];
  const discard = () => uploaded.forEach((id) => calls.discard(id));
  try {
    for (const attachment of attachments) {
      const { name, mimeType } = attachment;
      const described = { name, ...(mimeType !== undefined && { mimeType }) };
      if ('data' in attachment && attachment.data.byteLength <= UPLOAD_CHUNK_BYTES) {
        sent.push({ ...described, data: attachment.data });
        continue;
      }
      const upload = newId();
      uploaded.push(upload);
      if ('data' in attachment) await sendBytes(upload, attachment.data, calls);
      else await sendFile(upload, attachment, calls);
      sent.push({ ...described, upload });
    }
  } catch (error) {
    discard();
    throw error;
  }
  return { sent, discard };
}

async function sendBytes(upload: string, data: Uint8Array, calls: UploadCalls): Promise<void> {
  for (let offset = 0; offset < data.byteLength; offset += UPLOAD_CHUNK_BYTES) {
    await calls.chunk({ upload, size: data.byteLength, offset, data: data.subarray(offset, offset + UPLOAD_CHUNK_BYTES) });
  }
}

async function sendFile(upload: string, { name, path }: { name: string; path: string }, calls: UploadCalls): Promise<void> {
  const file = isAbsolute(path) ? await open(path, 'r').catch(() => undefined) : undefined;
  try {
    const found = await file?.stat();
    if (!file || !found?.isFile()) throw new UserError(`"${name}" is not a file to attach.`);
    const { size } = found;
    if (size > MAX_ATTACHMENT_BYTES) throw new UserError(`"${name}" is over ${bytesLabel(MAX_ATTACHMENT_BYTES)}, too big to attach.`);
    let offset = 0;
    do {
      const { bytesRead, buffer } = await file.read(Buffer.alloc(Math.min(UPLOAD_CHUNK_BYTES, size - offset)), 0, Math.min(UPLOAD_CHUNK_BYTES, size - offset), offset);
      if (bytesRead === 0 && size > 0) throw new UserError(`"${name}" is shorter than when it was attached.`);
      await calls.chunk({ upload, size, offset, data: buffer.subarray(0, bytesRead) });
      offset += bytesRead;
    } while (offset < size);
  } finally {
    await file?.close();
  }
}
