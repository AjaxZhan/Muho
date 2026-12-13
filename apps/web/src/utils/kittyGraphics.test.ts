import { describe, expect, test } from 'bun:test';
import {
  buildKittyQueryReply,
  decodePlaceholderCell,
  groupPlaceholderCells,
  KITTY_DIACRITICS,
  KITTY_PLACEHOLDER_CODEPOINT,
  KittyApcStreamSplitter,
  parseKittyCommand,
} from './kittyGraphics';

const enc = new TextEncoder();
const dec = new TextDecoder();

describe('Kitty Graphics Protocol utilities', () => {
  test('KittyApcStreamSplitter splits chunked APC sequences cleanly across boundaries', () => {
    const splitter = new KittyApcStreamSplitter();
    const stream =
      'hello\x1b[32m' +
      '\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\' +
      'mid' +
      '\x1b_Ga=T,t=d,f=100,i=7,c=4,r=2;iVBORw0KGgo=\x07' +
      'world';
    const bytes = enc.encode(stream);

    const dataParts: string[] = [];
    const kittyParts: string[] = [];

    // Feed 3 bytes at a time to exercise every ESC/APC/ST boundary split
    for (let offset = 0; offset < bytes.length; offset += 3) {
      const segs = splitter.push(bytes.subarray(offset, offset + 3));
      for (const seg of segs) {
        if (seg.type === 'data') {
          dataParts.push(dec.decode(seg.bytes));
        } else {
          kittyParts.push(seg.content);
        }
      }
    }

    expect(splitter.hasPendingPrefix()).toBe(false);
    expect(dataParts.join('')).toBe('hello\x1b[32mmidworld');
    expect(kittyParts).toEqual([
      'i=31,s=1,v=1,a=q,t=d,f=24;AAAA',
      'a=T,t=d,f=100,i=7,c=4,r=2;iVBORw0KGgo=',
    ]);
  });

  test('parseKittyCommand and buildKittyQueryReply parse Codex query/transmit/delete commands', () => {
    const queryCmd = parseKittyCommand('i=31,s=1,v=1,a=q,t=d,f=24;AAAA');
    expect(queryCmd.action).toBe('q');
    expect(queryCmd.imageId).toBe(31);
    expect(queryCmd.format).toBe(24);
    expect(buildKittyQueryReply(queryCmd)).toBe('\x1b_Gi=31;OK\x1b\\');

    const quietQuery = parseKittyCommand('i=31,a=q,q=2;AAAA');
    expect(buildKittyQueryReply(quietQuery)).toBeNull();

    const virtualTransmit = parseKittyCommand('a=T,t=f,f=100,i=42,U=1,c=8,r=4,C=1,q=2;L3RtcC9hLnBuZw==');
    expect(virtualTransmit.action).toBe('T');
    expect(virtualTransmit.medium).toBe('f');
    expect(virtualTransmit.imageId).toBe(42);
    expect(virtualTransmit.unicodePlaceholder).toBe(1);
    expect(virtualTransmit.columns).toBe(8);
    expect(virtualTransmit.rows).toBe(4);
    expect(virtualTransmit.payload).toBe('L3RtcC9hLnBuZw==');
  });

  test('decodePlaceholderCell and groupPlaceholderCells reconstruct 2D image rects', () => {
    const placeholder = String.fromCodePoint(KITTY_PLACEHOLDER_CODEPOINT);
    const d = (idx: number) => String.fromCodePoint(KITTY_DIACRITICS[idx]!);

    const cell00 = decodePlaceholderCell(`${placeholder}${d(0)}${d(0)}`, 42, true);
    expect(cell00).toEqual({ imageId: 42, tileRow: 0, tileCol: 0 });

    const cell01 = decodePlaceholderCell(placeholder, 42, true, {
      imageId: 42,
      tileRow: 0,
      tileCol: 0,
      col: 5,
    });
    expect(cell01).toEqual({ imageId: 42, tileRow: 0, tileCol: 1 });

    const rects = groupPlaceholderCells([
      { viewportRow: 10, col: 2, imageId: 42, tileRow: 1, tileCol: 0 },
      { viewportRow: 10, col: 3, imageId: 42, tileRow: 1, tileCol: 1 },
      { viewportRow: 10, col: 4, imageId: 42, tileRow: 1, tileCol: 2 },
      { viewportRow: 11, col: 2, imageId: 42, tileRow: 2, tileCol: 0 },
      { viewportRow: 11, col: 3, imageId: 42, tileRow: 2, tileCol: 1 },
      { viewportRow: 11, col: 4, imageId: 42, tileRow: 2, tileCol: 2 },
    ]);

    expect(rects).toHaveLength(1);
    expect(rects[0]).toMatchObject({
      imageId: 42,
      viewportRow: 10,
      col: 2,
      visibleCols: 3,
      visibleRows: 2,
      startTileRow: 1,
      startTileCol: 0,
    });
  });
});
