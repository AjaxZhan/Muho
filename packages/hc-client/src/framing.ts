import type { HcDisplayFacts } from './types.ts';

/**
 * Framed binary wire protocol for `hc 0.1.23` (`hc connect` after `hello({ framed: true })`).
 *
 * Frame header: 9 bytes little-endian
 *   [0..4)  channel: uint32 LE (0 = JSON-RPC control channel, >=1 = stream channels)
 *   [4]     kind:    uint8     (0..6)
 *   [5..9)  length:  uint32 LE (payload byte length)
 *   [9..]   payload: Uint8Array
 */
export const FRAME_HEADER_BYTES = 9;
export const DEFAULT_MAX_FRAME_BYTES = 16 * 1024 * 1024; // 16 MiB safety cap
export const MAX_PRE_HANDSHAKE_LINE_BYTES = 64 * 1024; // 64 KiB cap for hello line

export const HcFrameKind = {
  DATA: 0,
  CREDIT: 1,
  CLOSE: 2,
  RESIZE: 3,
  FOCUS: 4,
  FACTS: 5,
  AUTOMATIC_INPUT: 6,
} as const;

export type HcFrameKindValue = (typeof HcFrameKind)[keyof typeof HcFrameKind];

export interface HcFrame {
  channel: number;
  kind: HcFrameKindValue;
  payload: Uint8Array;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function encodeFrame(
  channel: number,
  kind: HcFrameKindValue,
  payload: Uint8Array = new Uint8Array(0),
): Uint8Array {
  if (payload.byteLength > DEFAULT_MAX_FRAME_BYTES) {
    throw new Error(
      `Outbound frame payload length ${payload.byteLength} exceeds max allowed ${DEFAULT_MAX_FRAME_BYTES} bytes`,
    );
  }
  const out = new Uint8Array(FRAME_HEADER_BYTES + payload.byteLength);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(0, channel >>> 0, true);
  view.setUint8(4, kind);
  view.setUint32(5, payload.byteLength >>> 0, true);
  if (payload.byteLength > 0) {
    out.set(payload, FRAME_HEADER_BYTES);
  }
  return out;
}

export function encodeDataFrame(channel: number, data: Uint8Array | string): Uint8Array {
  const payload = typeof data === 'string' ? textEncoder.encode(data) : data;
  return encodeFrame(channel, HcFrameKind.DATA, payload);
}

export function encodeCreditFrame(channel: number, bytes: number): Uint8Array {
  const payload = new Uint8Array(4);
  new DataView(payload.buffer).setUint32(0, bytes >>> 0, true);
  return encodeFrame(channel, HcFrameKind.CREDIT, payload);
}

export function encodeCloseFrame(channel: number, reason?: string): Uint8Array {
  const payload = reason ? textEncoder.encode(JSON.stringify({ reason })) : new Uint8Array(0);
  return encodeFrame(channel, HcFrameKind.CLOSE, payload);
}

export function encodeResizeFrame(channel: number, cols: number, rows: number): Uint8Array {
  const safeCols = Math.min(65535, Math.max(1, Number.isFinite(cols) ? Math.trunc(cols) : 80));
  const safeRows = Math.min(65535, Math.max(1, Number.isFinite(rows) ? Math.trunc(rows) : 24));
  const payload = new Uint8Array(4);
  const view = new DataView(payload.buffer);
  view.setUint16(0, safeCols, true);
  view.setUint16(2, safeRows, true);
  return encodeFrame(channel, HcFrameKind.RESIZE, payload);
}

export function encodeFocusFrame(channel: number, focused: boolean): Uint8Array {
  return encodeFrame(channel, HcFrameKind.FOCUS, new Uint8Array([focused ? 1 : 0]));
}

export function encodeFactsFrame(channel: number, facts: HcDisplayFacts): Uint8Array {
  return encodeFrame(channel, HcFrameKind.FACTS, textEncoder.encode(JSON.stringify(facts)));
}

export function encodeAutomaticInputFrame(channel: number, data: Uint8Array | string): Uint8Array {
  const payload = typeof data === 'string' ? textEncoder.encode(data) : data;
  return encodeFrame(channel, HcFrameKind.AUTOMATIC_INPUT, payload);
}

export function decodeCreditPayload(payload: Uint8Array): number {
  if (payload.byteLength !== 4) {
    throw new Error(`Invalid CREDIT payload length: expected 4, got ${payload.byteLength}`);
  }
  return new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0, true);
}

export function decodeResizePayload(payload: Uint8Array): { cols: number; rows: number } {
  if (payload.byteLength !== 4) {
    throw new Error(`Invalid RESIZE payload length: expected 4, got ${payload.byteLength}`);
  }
  const view = new DataView(payload.buffer, payload.byteOffset, 4);
  return {
    cols: view.getUint16(0, true),
    rows: view.getUint16(2, true),
  };
}

export function decodeClosePayload(payload: Uint8Array): { reason?: string; raw?: unknown } {
  if (payload.byteLength === 0) return {};
  const text = textDecoder.decode(payload).trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed === 'string') return { reason: parsed, raw: parsed };
    if (parsed && typeof parsed === 'object' && 'reason' in parsed) {
      const r = (parsed as { reason?: unknown }).reason;
      return { reason: typeof r === 'string' ? r : undefined, raw: parsed };
    }
    return { raw: parsed };
  } catch {
    return { reason: text, raw: text };
  }
}

const EMPTY_UINT8 = new Uint8Array(0);

/**
 * Incremental decoder supporting the pre-handshake newline-delimited `hello` reply
 * followed seamlessly by framed binary messages without losing trailing bytes in
 * the same chunk. Uses a cursor-addressed chunk queue so fragmented frames never
 * trigger O(k^2) flattening before a complete frame has arrived, and enforces
 * strict buffer ceilings to prevent memory-exhaustion DoS.
 */
export class FrameDecoder {
  private chunks: Uint8Array[] = [];
  private headIndex = 0;
  private headOffset = 0;
  private totalBytes = 0;
  private readonly maxFrameBytes: number;
  private readonly maxBufferedBytes: number;
  private readonly headerScratch = new Uint8Array(FRAME_HEADER_BYTES);
  private readonly headerView = new DataView(this.headerScratch.buffer);

  constructor(maxFrameBytes = DEFAULT_MAX_FRAME_BYTES) {
    this.maxFrameBytes = maxFrameBytes;
    this.maxBufferedBytes = maxFrameBytes + FRAME_HEADER_BYTES + 64 * 1024;
  }

  get bufferedBytes(): number {
    return this.totalBytes;
  }

  append(chunk: Uint8Array): void {
    if (chunk.byteLength === 0) return;
    if (this.totalBytes + chunk.byteLength > this.maxBufferedBytes) {
      throw new Error(
        `FrameDecoder buffer overflow (${this.totalBytes + chunk.byteLength} > ${this.maxBufferedBytes} bytes)`,
      );
    }
    this.chunks.push(chunk.slice());
    this.totalBytes += chunk.byteLength;
  }

  private compactChunks(): void {
    if (this.totalBytes === 0) {
      this.chunks = [];
      this.headIndex = 0;
      this.headOffset = 0;
    } else if (
      this.headIndex > 0 &&
      this.headIndex >= 32 &&
      this.headIndex * 2 >= this.chunks.length
    ) {
      this.chunks = this.chunks.slice(this.headIndex);
      this.headIndex = 0;
    }
  }

  /**
   * Peeks the 9-byte little-endian frame header across chunk boundaries without
   * mutating or flattening buffered chunks. Caller must ensure
   * `this.totalBytes >= FRAME_HEADER_BYTES`.
   */
  private peekHeader(): { channel: number; kind: number; length: number } {
    const head = this.chunks[this.headIndex] as Uint8Array;
    if (head.byteLength - this.headOffset >= FRAME_HEADER_BYTES) {
      const o = this.headOffset;
      const channel =
        ((head[o] as number) |
          ((head[o + 1] as number) << 8) |
          ((head[o + 2] as number) << 16) |
          ((head[o + 3] as number) << 24)) >>>
        0;
      const kind = head[o + 4] as number;
      const length =
        ((head[o + 5] as number) |
          ((head[o + 6] as number) << 8) |
          ((head[o + 7] as number) << 16) |
          ((head[o + 8] as number) << 24)) >>>
        0;
      return { channel, kind, length };
    }

    let copied = 0;
    let ci = this.headIndex;
    let co = this.headOffset;
    while (copied < FRAME_HEADER_BYTES) {
      const c = this.chunks[ci] as Uint8Array;
      const avail = c.byteLength - co;
      const take = Math.min(FRAME_HEADER_BYTES - copied, avail);
      this.headerScratch.set(c.subarray(co, co + take), copied);
      copied += take;
      ci += 1;
      co = 0;
    }
    return {
      channel: this.headerView.getUint32(0, true),
      kind: this.headerView.getUint8(4),
      length: this.headerView.getUint32(5, true),
    };
  }

  private skipBytes(count: number): void {
    let remaining = count;
    while (remaining > 0) {
      const c = this.chunks[this.headIndex] as Uint8Array;
      const avail = c.byteLength - this.headOffset;
      if (remaining < avail) {
        this.headOffset += remaining;
        this.totalBytes -= remaining;
        return;
      }
      remaining -= avail;
      this.totalBytes -= avail;
      this.chunks[this.headIndex] = EMPTY_UINT8;
      this.headIndex += 1;
      this.headOffset = 0;
    }
    this.compactChunks();
  }

  private readBytes(count: number): Uint8Array {
    if (count === 0) return new Uint8Array(0);
    const head = this.chunks[this.headIndex] as Uint8Array;
    const headAvail = head.byteLength - this.headOffset;
    if (headAvail >= count) {
      if (this.headOffset === 0 && headAvail === count) {
        this.chunks[this.headIndex] = EMPTY_UINT8;
        this.headIndex += 1;
        this.headOffset = 0;
        this.totalBytes -= count;
        this.compactChunks();
        return head;
      }
      const out = head.slice(this.headOffset, this.headOffset + count);
      this.headOffset += count;
      this.totalBytes -= count;
      if (this.headOffset === head.byteLength) {
        this.chunks[this.headIndex] = EMPTY_UINT8;
        this.headIndex += 1;
        this.headOffset = 0;
        this.compactChunks();
      }
      return out;
    }

    const out = new Uint8Array(count);
    let written = 0;
    while (written < count) {
      const c = this.chunks[this.headIndex] as Uint8Array;
      const avail = c.byteLength - this.headOffset;
      const take = Math.min(count - written, avail);
      out.set(c.subarray(this.headOffset, this.headOffset + take), written);
      written += take;
      this.totalBytes -= take;
      if (take < avail) {
        this.headOffset += take;
      } else {
        this.chunks[this.headIndex] = EMPTY_UINT8;
        this.headIndex += 1;
        this.headOffset = 0;
      }
    }
    this.compactChunks();
    return out;
  }

  /**
   * Attempts to extract a single `\n`-terminated UTF-8 line (used for the initial
   * unframed `hello` reply before switching into binary framed mode).
   */
  readLine(): string | null {
    if (this.totalBytes === 0) return null;
    let bytesBeforeNl = 0;
    let found = false;
    for (let ci = this.headIndex; ci < this.chunks.length; ci++) {
      const c = this.chunks[ci] as Uint8Array;
      const start = ci === this.headIndex ? this.headOffset : 0;
      const idx = c.indexOf(0x0a, start);
      if (idx !== -1) {
        bytesBeforeNl += idx - start;
        found = true;
        break;
      }
      bytesBeforeNl += c.byteLength - start;
      if (bytesBeforeNl > MAX_PRE_HANDSHAKE_LINE_BYTES) {
        throw new Error(
          `Pre-handshake line exceeds max allowed ${MAX_PRE_HANDSHAKE_LINE_BYTES} bytes`,
        );
      }
    }
    if (!found) {
      return null;
    }
    if (bytesBeforeNl > MAX_PRE_HANDSHAKE_LINE_BYTES) {
      throw new Error(
        `Pre-handshake line length ${bytesBeforeNl} exceeds max allowed ${MAX_PRE_HANDSHAKE_LINE_BYTES} bytes`,
      );
    }
    const lineBytes = this.readBytes(bytesBeforeNl);
    this.skipBytes(1);
    return textDecoder.decode(lineBytes).replace(/\r$/, '');
  }

  /**
   * Extracts all complete binary frames currently buffered.
   */
  readFrames(): HcFrame[] {
    if (this.totalBytes < FRAME_HEADER_BYTES) return [];
    const frames: HcFrame[] = [];

    while (this.totalBytes >= FRAME_HEADER_BYTES) {
      const { channel, kind: rawKind, length } = this.peekHeader();

      if (length > this.maxFrameBytes) {
        throw new Error(
          `Frame payload length ${length} exceeds max allowed ${this.maxFrameBytes} bytes`,
        );
      }

      if (rawKind > HcFrameKind.AUTOMATIC_INPUT) {
        throw new Error(`Unknown hc frame kind: ${rawKind}`);
      }

      const total = FRAME_HEADER_BYTES + length;
      if (this.totalBytes < total) {
        break;
      }

      this.skipBytes(FRAME_HEADER_BYTES);
      const payload = this.readBytes(length);
      frames.push({
        channel,
        kind: rawKind as HcFrameKindValue,
        payload,
      });
    }

    return frames;
  }
}
