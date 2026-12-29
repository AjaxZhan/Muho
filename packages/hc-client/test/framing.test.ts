import { describe, expect, test } from 'bun:test';
import {
  decodeClosePayload,
  decodeCreditPayload,
  decodeResizePayload,
  encodeAutomaticInputFrame,
  encodeCloseFrame,
  encodeCreditFrame,
  encodeDataFrame,
  encodeFactsFrame,
  encodeFocusFrame,
  encodeFrame,
  encodeResizeFrame,
  FRAME_HEADER_BYTES,
  FrameDecoder,
  HcFrameKind,
} from '../src/framing.ts';

describe('@muho/hc-client framing codec', () => {
  test('encodes 9-byte little-endian header matching hc 0.1.23 wire format', () => {
    const payload = new TextEncoder().encode('{"jsonrpc":"2.0"}\n');
    const encoded = encodeDataFrame(0x01020304, payload);
    expect(encoded.byteLength).toBe(FRAME_HEADER_BYTES + payload.byteLength);

    const view = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
    expect(view.getUint32(0, true)).toBe(0x01020304);
    expect(view.getUint8(4)).toBe(HcFrameKind.DATA);
    expect(view.getUint32(5, true)).toBe(payload.byteLength);
    expect(encoded.slice(FRAME_HEADER_BYTES)).toEqual(payload);
  });

  test('encodes and decodes all 7 frame kinds accurately', () => {
    const decoder = new FrameDecoder();
    const framesToSend = [
      encodeDataFrame(0, 'rpc-line\n'),
      encodeCreditFrame(1, 131072),
      encodeCloseFrame(1, 'eof'),
      encodeResizeFrame(2, 160, 48),
      encodeFocusFrame(2, true),
      encodeFactsFrame(2, { fg: '#ffffff', bg: '#000000', cell: [9, 18] }),
      encodeAutomaticInputFrame(2, '\x1b[?1;2c'),
    ];

    for (const f of framesToSend) decoder.append(f);
    const decoded = decoder.readFrames();
    expect(decoded).toHaveLength(7);

    expect(decoded[0].channel).toBe(0);
    expect(decoded[0].kind).toBe(HcFrameKind.DATA);
    expect(new TextDecoder().decode(decoded[0].payload)).toBe('rpc-line\n');

    expect(decoded[1].channel).toBe(1);
    expect(decoded[1].kind).toBe(HcFrameKind.CREDIT);
    expect(decodeCreditPayload(decoded[1].payload)).toBe(131072);

    expect(decoded[2].channel).toBe(1);
    expect(decoded[2].kind).toBe(HcFrameKind.CLOSE);
    expect(decodeClosePayload(decoded[2].payload)).toEqual({
      reason: 'eof',
      raw: { reason: 'eof' },
    });

    expect(decoded[3].channel).toBe(2);
    expect(decoded[3].kind).toBe(HcFrameKind.RESIZE);
    expect(decodeResizePayload(decoded[3].payload)).toEqual({ cols: 160, rows: 48 });

    expect(decoded[4].channel).toBe(2);
    expect(decoded[4].kind).toBe(HcFrameKind.FOCUS);
    expect(decoded[4].payload).toEqual(new Uint8Array([1]));

    expect(decoded[5].channel).toBe(2);
    expect(decoded[5].kind).toBe(HcFrameKind.FACTS);
    expect(JSON.parse(new TextDecoder().decode(decoded[5].payload))).toEqual({
      fg: '#ffffff',
      bg: '#000000',
      cell: [9, 18],
    });

    expect(decoded[6].channel).toBe(2);
    expect(decoded[6].kind).toBe(HcFrameKind.AUTOMATIC_INPUT);
    expect(new TextDecoder().decode(decoded[6].payload)).toBe('\x1b[?1;2c');
  });

  test('handles hello line followed immediately by binary frames in the same chunk', () => {
    const helloLine = new TextEncoder().encode(
      '{"jsonrpc":"2.0","id":1,"result":{"framed":true}}\n',
    );
    const frame = encodeDataFrame(1, '{"jsonrpc":"2.0","method":"heartbeat","params":{"seq":7}}\n');
    const coalesced = new Uint8Array(helloLine.byteLength + frame.byteLength);
    coalesced.set(helloLine, 0);
    coalesced.set(frame, helloLine.byteLength);

    const decoder = new FrameDecoder();
    decoder.append(coalesced);

    const line = decoder.readLine();
    expect(line).toBe('{"jsonrpc":"2.0","id":1,"result":{"framed":true}}');

    const frames = decoder.readFrames();
    expect(frames).toHaveLength(1);
    expect(frames[0].channel).toBe(1);
    expect(new TextDecoder().decode(frames[0].payload)).toBe(
      '{"jsonrpc":"2.0","method":"heartbeat","params":{"seq":7}}\n',
    );
    expect(decoder.bufferedBytes).toBe(0);
  });

  test('reassembles frames fed byte-by-byte without losing state', () => {
    const f1 = encodeDataFrame(3, 'hello-pty');
    const f2 = encodeResizeFrame(3, 120, 40);
    const combined = new Uint8Array(f1.byteLength + f2.byteLength);
    combined.set(f1, 0);
    combined.set(f2, f1.byteLength);

    const decoder = new FrameDecoder();
    const received = [];
    for (let i = 0; i < combined.byteLength; i++) {
      decoder.append(combined.subarray(i, i + 1));
      received.push(...decoder.readFrames());
    }

    expect(received).toHaveLength(2);
    expect(new TextDecoder().decode(received[0].payload)).toBe('hello-pty');
    expect(decodeResizePayload(received[1].payload)).toEqual({ cols: 120, rows: 40 });
  });

  test('rejects frames exceeding maxFrameBytes or carrying unknown kind', () => {
    const decoder = new FrameDecoder(64);
    const oversized = encodeFrame(0, HcFrameKind.DATA, new Uint8Array(65));
    decoder.append(oversized);
    expect(() => decoder.readFrames()).toThrow(/exceeds max allowed/);

    const badKind = new Uint8Array(9);
    new DataView(badKind.buffer).setUint8(4, 99);
    const decoder2 = new FrameDecoder();
    decoder2.append(badKind);
    expect(() => decoder2.readFrames()).toThrow(/Unknown hc frame kind/);
  });

  test('enforces buffer overflow cap on append and pre-handshake line cap on readLine', () => {
    const decoder = new FrameDecoder(128);
    expect(() => decoder.append(new Uint8Array(128 + 9 + 64 * 1024 + 1))).toThrow(
      /buffer overflow/,
    );

    const lineDecoder = new FrameDecoder();
    lineDecoder.append(new Uint8Array(64 * 1024 + 10).fill(0x61));
    expect(() => lineDecoder.readLine()).toThrow(/Pre-handshake line/);
  });

  test('clamps resize dimensions and rejects oversized outbound frames', () => {
    const clamped = encodeResizeFrame(1, 0, 99999);
    const dec = new FrameDecoder();
    dec.append(clamped);
    const frames = dec.readFrames();
    expect(decodeResizePayload(frames[0].payload)).toEqual({ cols: 1, rows: 65535 });
    expect(() => encodeFrame(1, HcFrameKind.DATA, new Uint8Array(16 * 1024 * 1024 + 1))).toThrow(
      /exceeds max allowed/,
    );
  });
});
