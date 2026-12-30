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

  test('OPT-6: decodes a 1 MiB fragmented frame without flattening before completion', () => {
    const payloadSize = 1024 * 1024;
    const payload = new Uint8Array(payloadSize);
    for (let i = 0; i < payloadSize; i++) {
      payload[i] = (i * 31 + 7) & 0xff;
    }
    const encoded = encodeDataFrame(42, payload);

    const chunkSize = 4096;
    const decoder = new FrameDecoder();
    const received = [];
    for (let offset = 0; offset < encoded.byteLength; offset += chunkSize) {
      const end = Math.min(offset + chunkSize, encoded.byteLength);
      decoder.append(encoded.subarray(offset, end));
      const frames = decoder.readFrames();
      if (end < encoded.byteLength) {
        expect(frames).toHaveLength(0);
        expect(decoder.bufferedBytes).toBe(end);
      } else {
        received.push(...frames);
      }
    }

    expect(received).toHaveLength(1);
    expect(received[0].channel).toBe(42);
    expect(received[0].kind).toBe(HcFrameKind.DATA);
    expect(received[0].payload).toEqual(payload);
    expect(decoder.bufferedBytes).toBe(0);
  });

  test('OPT-6: decodes 9-byte headers split across chunk boundaries at every offset including high-bit channels', () => {
    const payload = new TextEncoder().encode('cross-boundary-payload');
    const encoded = encodeDataFrame(0x80000005, payload);

    for (let split = 1; split < FRAME_HEADER_BYTES; split++) {
      const decoder = new FrameDecoder();
      decoder.append(encoded.subarray(0, split));
      expect(decoder.readFrames()).toHaveLength(0);

      decoder.append(encoded.subarray(split, FRAME_HEADER_BYTES));
      expect(decoder.readFrames()).toHaveLength(0);

      decoder.append(encoded.subarray(FRAME_HEADER_BYTES, FRAME_HEADER_BYTES + 5));
      expect(decoder.readFrames()).toHaveLength(0);

      decoder.append(encoded.subarray(FRAME_HEADER_BYTES + 5));
      const frames = decoder.readFrames();
      expect(frames).toHaveLength(1);
      expect(frames[0].channel).toBe(0x80000005);
      expect(frames[0].kind).toBe(HcFrameKind.DATA);
      expect(frames[0].payload).toEqual(payload);
      expect(decoder.bufferedBytes).toBe(0);
    }
  });

  test('OPT-6: preserves coalesced multi-frame ordering and trailing partial frame bytes', () => {
    const f1 = encodeDataFrame(1, 'frame-one');
    const f2 = encodeCloseFrame(2); // 0-byte payload
    const f3 = encodeResizeFrame(3, 132, 43);
    const f4Payload = new Uint8Array(32 * 1024).fill(0x5a);
    const f4 = encodeDataFrame(4, f4Payload);

    const combined = new Uint8Array(f1.byteLength + f2.byteLength + f3.byteLength + f4.byteLength);
    let pos = 0;
    for (const f of [f1, f2, f3, f4]) {
      combined.set(f, pos);
      pos += f.byteLength;
    }

    const decoder = new FrameDecoder();
    // Chunk 1: all of f1, f2, f3 + first 100 bytes of f4 (header + partial payload)
    const cut1 = f1.byteLength + f2.byteLength + f3.byteLength + 100;
    decoder.append(combined.subarray(0, cut1));
    const batch1 = decoder.readFrames();
    expect(batch1).toHaveLength(3);
    expect(new TextDecoder().decode(batch1[0].payload)).toBe('frame-one');
    expect(batch1[1].kind).toBe(HcFrameKind.CLOSE);
    expect(batch1[1].payload.byteLength).toBe(0);
    expect(decodeResizePayload(batch1[2].payload)).toEqual({ cols: 132, rows: 43 });
    expect(decoder.bufferedBytes).toBe(100);

    // Chunk 2: middle slice of f4 (still incomplete)
    const cut2 = cut1 + 8192;
    decoder.append(combined.subarray(cut1, cut2));
    expect(decoder.readFrames()).toHaveLength(0);
    expect(decoder.bufferedBytes).toBe(100 + 8192);

    // Chunk 3: remainder of f4
    decoder.append(combined.subarray(cut2));
    const batch2 = decoder.readFrames();
    expect(batch2).toHaveLength(1);
    expect(batch2[0].channel).toBe(4);
    expect(batch2[0].payload).toEqual(f4Payload);
    expect(decoder.bufferedBytes).toBe(0);
  });

  test('OPT-6: rejects oversized length and invalid kind across split 9-byte headers before payload completes', () => {
    const oversizedHeader = new Uint8Array(FRAME_HEADER_BYTES);
    const oversizedView = new DataView(oversizedHeader.buffer);
    oversizedView.setUint32(0, 1, true);
    oversizedView.setUint8(4, HcFrameKind.DATA);
    oversizedView.setUint32(5, 0xffffffff, true); // high-bit uint32 length

    const dec1 = new FrameDecoder(1024);
    dec1.append(oversizedHeader.subarray(0, 4));
    expect(dec1.readFrames()).toHaveLength(0);
    dec1.append(oversizedHeader.subarray(4));
    expect(() => dec1.readFrames()).toThrow(/exceeds max allowed/);

    const badKindHeader = new Uint8Array(FRAME_HEADER_BYTES);
    const badKindView = new DataView(badKindHeader.buffer);
    badKindView.setUint32(0, 1, true);
    badKindView.setUint8(4, 7); // HcFrameKind.AUTOMATIC_INPUT is 6
    badKindView.setUint32(5, 4, true);

    const dec2 = new FrameDecoder();
    dec2.append(badKindHeader.subarray(0, 5));
    expect(dec2.readFrames()).toHaveLength(0);
    dec2.append(badKindHeader.subarray(5));
    expect(() => dec2.readFrames()).toThrow(/Unknown hc frame kind/);
  });

  test('OPT-6: handles chunk-split hello line with CRLF and coalesced trailing binary frames', () => {
    const helloBytes = new TextEncoder().encode(
      '{"jsonrpc":"2.0","id":1,"result":{"framed":true}}\r\n',
    );
    const frame1 = encodeDataFrame(0, '{"jsonrpc":"2.0","id":2,"result":{}}');
    const frame2 = encodeFocusFrame(5, true);

    const decoder = new FrameDecoder();
    // Chunk 1: first half of hello line
    decoder.append(helloBytes.subarray(0, 20));
    expect(decoder.readLine()).toBeNull();

    // Chunk 2: rest of hello line + first 5 bytes of frame1 header
    const chunk2 = new Uint8Array(helloBytes.byteLength - 20 + 5);
    chunk2.set(helloBytes.subarray(20), 0);
    chunk2.set(frame1.subarray(0, 5), helloBytes.byteLength - 20);
    decoder.append(chunk2);

    expect(decoder.readLine()).toBe('{"jsonrpc":"2.0","id":1,"result":{"framed":true}}');
    expect(decoder.bufferedBytes).toBe(5);
    expect(decoder.readFrames()).toHaveLength(0);

    // Chunk 3: rest of frame1 + complete frame2
    const chunk3 = new Uint8Array(frame1.byteLength - 5 + frame2.byteLength);
    chunk3.set(frame1.subarray(5), 0);
    chunk3.set(frame2, frame1.byteLength - 5);
    decoder.append(chunk3);

    const frames = decoder.readFrames();
    expect(frames).toHaveLength(2);
    expect(frames[0].channel).toBe(0);
    expect(new TextDecoder().decode(frames[0].payload)).toBe(
      '{"jsonrpc":"2.0","id":2,"result":{}}',
    );
    expect(frames[1].channel).toBe(5);
    expect(frames[1].kind).toBe(HcFrameKind.FOCUS);
    expect(frames[1].payload).toEqual(new Uint8Array([1]));
    expect(decoder.bufferedBytes).toBe(0);
  });
});
