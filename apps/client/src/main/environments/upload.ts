import { UserError } from '../../shared/errors';
import { open } from 'node:fs/promises';
import type { BridgeCall } from './exec';

const CHUNK_BYTES = 1024 * 1024;

const CHUNK_TIMEOUT_MS = 30_000;

export const BEGIN_TIMEOUT_MS = 5 * 60_000;

export interface UploadedFile {
  name: string;
  size: number;
  sha256: string;
  executable?: boolean;
}

export async function isUploaded(request: BridgeCall, path: string, { size, sha256, executable }: UploadedFile): Promise<boolean> {
  const begun = await request<{ upload?: string; present: boolean }>('files.upload.begin', BEGIN_TIMEOUT_MS, { path, size, sha256, ...(executable && { executable }) });
  if (!begun.present) await request('files.upload.abort', CHUNK_TIMEOUT_MS, { upload: begun.upload });
  return begun.present;
}

export async function uploadFile(
  request: BridgeCall,
  source: string,
  path: string,
  { name, size, sha256, executable }: UploadedFile,
  { signal, onSent }: { signal?: AbortSignal; onSent?: (bytes: number) => void } = {},
): Promise<void> {
  const begun = await request<{ upload?: string; present: boolean }>('files.upload.begin', BEGIN_TIMEOUT_MS, { path, size, sha256, ...(executable && { executable }) });
  if (begun.present) return;
  const file = await open(source, 'r');
  try {
    const buffer = Buffer.alloc(Math.min(CHUNK_BYTES, size));
    for (let offset = 0; offset < size; ) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
      if (!bytesRead) throw new UserError(`"${name}" is shorter than when its upload began.`);
      await request('files.upload.chunk', CHUNK_TIMEOUT_MS, { upload: begun.upload, offset, data: buffer.subarray(0, bytesRead).toString('base64') });
      offset += bytesRead;
      onSent?.(offset);
    }
    await request('files.upload.end', CHUNK_TIMEOUT_MS, { upload: begun.upload });
  } catch (error) {
    void request('files.upload.abort', CHUNK_TIMEOUT_MS, { upload: begun.upload }).catch(() => {});
    throw error;
  } finally {
    await file.close();
  }
}
