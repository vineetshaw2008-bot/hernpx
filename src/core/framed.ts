export const KIND = {
  DATA: 0,
  CREDIT: 1,
  CLOSE: 2,
  RESIZE: 3,
  FOCUS: 4,
  FACTS: 5,
  AUTOMATIC_INPUT: 6,
  SIZE_CONTROL: 7,
} as const;

export const MAX_PAYLOAD = 16 * 1024 * 1024;
export const HEADER_SIZE = 9;

export type Frame = { channel: number; kind: number; payload: Buffer };

export function encodeFrame(channel: number, kind: number, payload: Buffer | string): Buffer {
  const body = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload;
  const header = Buffer.allocUnsafe(HEADER_SIZE);
  header.writeUInt32LE(channel, 0);
  header.writeUInt8(kind, 4);
  header.writeUInt32LE(body.length, 5);
  return Buffer.concat([header, body]);
}

/**
 * Incremental decoder for the framed wire format:
 * [channel u32 LE][kind u8][len u32 LE][payload]
 */
export class FrameDecoder {
  private buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): Frame[] {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    const frames: Frame[] = [];
    while (this.buffer.length >= HEADER_SIZE) {
      const len = this.buffer.readUInt32LE(5);
      if (len > MAX_PAYLOAD) throw new Error(`frame too large: ${len}`);
      if (this.buffer.length < HEADER_SIZE + len) break;
      frames.push({
        channel: this.buffer.readUInt32LE(0),
        kind: this.buffer.readUInt8(4),
        payload: this.buffer.subarray(HEADER_SIZE, HEADER_SIZE + len),
      });
      this.buffer = this.buffer.subarray(HEADER_SIZE + len);
    }
    return frames;
  }
}
