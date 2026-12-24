import { open } from 'node:fs/promises';
import type { LoomApi, NewAttachment } from '../../shared/api';
import { UserError } from '../../shared/errors';
import { machineOfName, nameOnMachine, THIS_MACHINE, type MachineNumber } from '../../shared/machine-ids';
import { checkAttachments } from '../sessions/attachments';

const CHUNK_BYTES = 1024 * 1024;

type ReadAt = (offset: number) => Promise<Uint8Array>;

export async function sendAttachments(api: LoomApi, machine: MachineNumber, attachments: NewAttachment[]): Promise<NewAttachment[]> {
  await checkOwnAttachments(attachments);
  const sent: NewAttachment[] = [];
  for (const attachment of attachments) {
    if (isKeptElsewhere(attachment)) {
      sent.push(attachment);
      continue;
    }
    const { name, mimeType } = attachment;
    const path = 'path' in attachment ? await sendFile(api, name, attachment.path) : await sendBytes(api, attachment.data);
    sent.push({ name, ...(mimeType !== undefined && { mimeType }), path: nameOnMachine(machine, path) });
  }
  return sent;
}

export async function checkOwnAttachments(attachments: NewAttachment[] = []): Promise<void> {
  await checkAttachments(attachments.filter((attachment) => !isKeptElsewhere(attachment)));
}

function isKeptElsewhere(attachment: NewAttachment): boolean {
  return 'path' in attachment && machineOfName(attachment.path) !== THIS_MACHINE;
}

function sendBytes(api: LoomApi, data: Uint8Array): Promise<string> {
  return send(api, data.byteLength, async (offset) => data.subarray(offset, offset + CHUNK_BYTES));
}

async function sendFile(api: LoomApi, name: string, source: string): Promise<string> {
  const file = await open(source, 'r');
  try {
    const { size } = await file.stat();
    return await send(api, size, async (offset) => {
      const buffer = new Uint8Array(Math.min(CHUNK_BYTES, size - offset));
      const { bytesRead } = await file.read(buffer, 0, buffer.byteLength, offset);
      if (!bytesRead && offset < size) throw new UserError(`"${name}" is shorter than when its upload began.`);
      return buffer.subarray(0, bytesRead);
    });
  } finally {
    await file.close();
  }
}

async function send(api: LoomApi, size: number, read: ReadAt): Promise<string> {
  const first = await read(0);
  const { path } = await api.invoke('attachments.upload', { offset: 0, data: first });
  for (let offset = first.byteLength; offset < size; ) {
    const data = await read(offset);
    await api.invoke('attachments.upload', { path, offset, data });
    offset += data.byteLength;
  }
  return path;
}
