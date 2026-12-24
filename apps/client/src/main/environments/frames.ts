const MAX_FRAME_SIZE = 16 << 20;

export function encodeFrame(message: unknown): Buffer {
  const payload = Buffer.from(JSON.stringify(message), 'utf8');
  if (payload.length > MAX_FRAME_SIZE) throw new Error(`the message is too large for the bridge: ${payload.length} bytes, over the ${MAX_FRAME_SIZE} byte limit`);
  const header = Buffer.alloc(4);
  header.writeUInt32BE(payload.length);
  return Buffer.concat([header, payload]);
}

export class FrameDecoder {
  private buffered = Buffer.alloc(0);

  push(chunk: Buffer): unknown[] {
    this.buffered = Buffer.concat([this.buffered, chunk]);
    const messages: unknown[] = [];
    while (this.buffered.length >= 4) {
      const size = this.buffered.readUInt32BE(0);
      if (size > MAX_FRAME_SIZE) throw new Error(`bridge sent a ${size} byte frame, over the ${MAX_FRAME_SIZE} byte limit`);
      if (this.buffered.length < 4 + size) break;
      messages.push(JSON.parse(this.buffered.subarray(4, 4 + size).toString('utf8')));
      this.buffered = this.buffered.subarray(4 + size);
    }
    return messages;
  }
}
