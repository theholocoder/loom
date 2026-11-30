// Sending a file on this machine to a path in an Environment, in chunks,
// through its bridge's `files.upload.*` methods: the bridge hashes it as it
// comes and puts it in place only once whole and unchanged.
import { open } from 'node:fs/promises';
import type { BridgeCall } from './exec';

/** How many bytes of a file go in one `files.upload.chunk`: few enough that a ping behind it is never late. */
const CHUNK_BYTES = 1024 * 1024;

/** How long the bridge gets to write one chunk, or to put a whole upload in place. */
const CHUNK_TIMEOUT_MS = 30_000;

/** How long the bridge gets to start an upload, hashing the file already there first. */
export const BEGIN_TIMEOUT_MS = 5 * 60_000;

/** The file sent: its name for errors, its size and SHA-256, and whether it lands runnable. */
export interface UploadedFile {
  name: string;
  size: number;
  sha256: string;
  executable?: boolean;
}

/** Whether a file of that size and SHA-256 is at `path` in the Environment already. */
export async function isUploaded(request: BridgeCall, path: string, { size, sha256, executable }: UploadedFile): Promise<boolean> {
  const begun = await request<{ upload?: string; present: boolean }>('files.upload.begin', BEGIN_TIMEOUT_MS, { path, size, sha256, ...(executable && { executable }) });
  if (!begun.present) await request('files.upload.abort', CHUNK_TIMEOUT_MS, { upload: begun.upload });
  return begun.present;
}

/**
 * Sends `source` to `path` in the Environment in chunks, one at a time, read
 * into one buffer; nothing when the bridge says it is there already.
 * `onSent` hears how many bytes have gone so far; `signal` stops it partway.
 */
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
      if (!bytesRead) throw new Error(`"${name}" is shorter than when its upload began.`);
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
