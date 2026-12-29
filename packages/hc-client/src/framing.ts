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

/**
 * Incremental decoder supporting the pre-handshake newline-delimited `hello` reply
 * followed seamlessly by framed binary messages without losing trailing bytes in
 * the same chunk. Uses a chunk queue to avoid O(N^2) reallocation on fragmented frames
 * and enforces strict buffer ceilings to prevent memory-exhaustion DoS.
 */
export class FrameDecoder {
  private chunks: Uint8Array[] = [];
  private totalBytes = 0;
  private readonly maxFrameBytes: number;
  private readonly maxBufferedBytes: number;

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

  private flatten(): Uint8Array {
    if (this.chunks.length === 0) return new Uint8Array(0);
    if (this.chunks.length === 1) return this.chunks[0] as Uint8Array;
    const merged = new Uint8Array(this.totalBytes);
    let offset = 0;
    for (const c of this.chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    this.chunks = [merged];
    return merged;
  }

  private setRemaining(buf: Uint8Array): void {
    if (buf.byteLength === 0) {
      this.chunks = [];
      this.totalBytes = 0;
    } else {
      this.chunks = [buf];
      this.totalBytes = buf.byteLength;
    }
  }

  /**
   * Attempts to extract a single `\n`-terminated UTF-8 line (used for the initial
   * unframed `hello` reply before switching into binary framed mode).
   */
  readLine(): string | null {
    if (this.totalBytes === 0) return null;
    const buf = this.flatten();
    const nlIndex = buf.indexOf(0x0a);
    if (nlIndex === -1) {
      if (buf.byteLength > MAX_PRE_HANDSHAKE_LINE_BYTES) {
        throw new Error(
          `Pre-handshake line exceeds max allowed ${MAX_PRE_HANDSHAKE_LINE_BYTES} bytes`,
        );
      }
      return null;
    }
    if (nlIndex > MAX_PRE_HANDSHAKE_LINE_BYTES) {
      throw new Error(
        `Pre-handshake line length ${nlIndex} exceeds max allowed ${MAX_PRE_HANDSHAKE_LINE_BYTES} bytes`,
      );
    }
    const lineBytes = buf.subarray(0, nlIndex);
    this.setRemaining(buf.slice(nlIndex + 1));
    return textDecoder.decode(lineBytes).replace(/\r$/, '');
  }

  /**
   * Extracts all complete binary frames currently buffered.
   */
  readFrames(): HcFrame[] {
    if (this.totalBytes < FRAME_HEADER_BYTES) return [];
    const buf = this.flatten();
    const frames: HcFrame[] = [];
    let offset = 0;

    while (buf.byteLength - offset >= FRAME_HEADER_BYTES) {
      const view = new DataView(buf.buffer, buf.byteOffset + offset);
      const channel = view.getUint32(0, true);
      const rawKind = view.getUint8(4);
      const length = view.getUint32(5, true);

      if (length > this.maxFrameBytes) {
        throw new Error(
          `Frame payload length ${length} exceeds max allowed ${this.maxFrameBytes} bytes`,
        );
      }

      if (rawKind > HcFrameKind.AUTOMATIC_INPUT) {
        throw new Error(`Unknown hc frame kind: ${rawKind}`);
      }

      const total = FRAME_HEADER_BYTES + length;
      if (buf.byteLength - offset < total) {
        break;
      }

      const payload = buf.slice(offset + FRAME_HEADER_BYTES, offset + total);
      frames.push({
        channel,
        kind: rawKind as HcFrameKindValue,
        payload,
      });
      offset += total;
    }

    if (offset > 0) {
      this.setRemaining(buf.slice(offset));
    }
    return frames;
  }
}
