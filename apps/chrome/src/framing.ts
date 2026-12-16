/*
 * Chrome native messaging framing: every message is UTF-8 JSON preceded by its byte length as a 32-bit unsigned
 * integer in native byte order (little-endian on every platform Jarvis supports).
 * https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging
 */

/** Chrome sends at most 64 MiB to a host. Anything larger means the stream is out of step. */
export const MAX_INCOMING = 64 * 1024 * 1024;

export function encodeFrame(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

/** Reads framed messages from a byte stream that may split or join frames arbitrarily. */
export class FrameReader {
  private buffer: Buffer = Buffer.alloc(0);
  constructor(private readonly onMessage: (message: unknown) => void, private readonly limit = MAX_INCOMING) {}
  push(chunk: Buffer) {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    while (this.buffer.length >= 4) {
      const size = this.buffer.readUInt32LE(0);
      if (size > this.limit) throw new Error(`Refused a ${size}-byte message from Chrome.`);
      if (this.buffer.length < 4 + size) return;
      const body = this.buffer.subarray(4, 4 + size).toString('utf8');
      this.buffer = this.buffer.subarray(4 + size);
      this.onMessage(JSON.parse(body));
    }
  }
}
