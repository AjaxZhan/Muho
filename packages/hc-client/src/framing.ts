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
  const payload = new Uint8Array(4);
  const view = new DataView(payload.buffer);
  view.setUint16(0, cols & 0xffff, true);
  view.setUint16(2, rows & 0xffff, true);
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
 * the same chunk.
 */
export class FrameDecoder {
  private buffer = new Uint8Array(0);
  private readonly maxFrameBytes: number;

  constructor(maxFrameBytes = DEFAULT_MAX_FRAME_BYTES) {
    this.maxFrameBytes = maxFrameBytes;
  }

  get bufferedBytes(): number {
    return this.buffer.byteLength;
  }

  append(chunk: Uint8Array): void {
    if (chunk.byteLength === 0) return;
    if (this.buffer.byteLength === 0) {
      this.buffer = chunk.slice();
      return;
    }
    const merged = new Uint8Array(this.buffer.byteLength + chunk.byteLength);
    merged.set(this.buffer, 0);
    merged.set(chunk, this.buffer.byteLength);
    this.buffer = merged;
  }

  /**
   * Attempts to extract a single `\n`-terminated UTF-8 line (used for the initial
   * unframed `hello` reply before switching into binary framed mode).
   */
  readLine(): string | null {
    const nlIndex = this.buffer.indexOf(0x0a);
    if (nlIndex === -1) return null;
    const lineBytes = this.buffer.subarray(0, nlIndex);
    this.buffer = this.buffer.slice(nlIndex + 1);
    return textDecoder.decode(lineBytes).replace(/\r$/, '');
  }

  /**
   * Extracts all complete binary frames currently buffered.
   */
  readFrames(): HcFrame[] {
    const frames: HcFrame[] = [];
    let offset = 0;

    while (this.buffer.byteLength - offset >= FRAME_HEADER_BYTES) {
      const view = new DataView(this.buffer.buffer, this.buffer.byteOffset + offset);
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
      if (this.buffer.byteLength - offset < total) {
        break;
      }

      const payload = this.buffer.slice(offset + FRAME_HEADER_BYTES, offset + total);
      frames.push({
        channel,
        kind: rawKind as HcFrameKindValue,
        payload,
      });
      offset += total;
    }

    if (offset > 0) {
      this.buffer = this.buffer.slice(offset);
    }
    return frames;
  }
}
