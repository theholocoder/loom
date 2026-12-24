import type { Project } from '../../shared/api';
import { cloneUrl, type IgnoredFileChunk, type IgnoredFiles } from '../../shared/clones';
import { UserError } from '../../shared/errors';
import { exec, type BridgeCall } from '../environments/exec';
import { GIT_TIMEOUT_MS } from './forge';

const LIST_TIMEOUT_MS = 90_000;
const READ_TIMEOUT_MS = 60_000;

export const COPY_CHUNK_BYTES = 1024 * 1024;

export async function cloneSourceOf(call: BridgeCall, { name, checkout }: Project): Promise<{ url: string }> {
  const origin = await exec(call, 'git', ['-C', checkout.path, 'remote', 'get-url', 'origin'], GIT_TIMEOUT_MS);
  if (origin.exitCode !== 0) throw new UserError(`${name} has no origin, so it can't be cloned on another machine.`);
  return { url: cloneUrl(origin.stdout) };
}

export function ignoredFilesOf(call: BridgeCall, { checkout }: Project, folder?: string): Promise<IgnoredFiles> {
  return call<IgnoredFiles>('files.ignored', LIST_TIMEOUT_MS, { checkout: checkout.path, ...(folder !== undefined && { folder }) });
}

export async function readIgnoredFile(call: BridgeCall, { checkout }: Project, path: string, offset: number): Promise<IgnoredFileChunk> {
  const chunk = await call<Omit<IgnoredFileChunk, 'data'> & { data: string }>('files.readIgnored', READ_TIMEOUT_MS, { checkout: checkout.path, path, offset, length: COPY_CHUNK_BYTES });
  return { ...chunk, data: new Uint8Array(Buffer.from(chunk.data, 'base64')) };
}
