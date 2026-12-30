import type { IBufferCell, IDisposable, IMarker, Terminal } from '@xterm/xterm';

export const KITTY_PLACEHOLDER_CODEPOINT = 0x10eeee;

// Official Kitty Graphics Protocol 297-entry row/column diacritic table (matches Ghostty & Kitty).
export const KITTY_DIACRITICS: readonly number[] = [
  0x0305, 0x030d, 0x030e, 0x0310, 0x0312, 0x033d, 0x033e, 0x033f, 0x0346, 0x034a,
  0x034b, 0x034c, 0x0350, 0x0351, 0x0352, 0x0357, 0x035b, 0x0363, 0x0364, 0x0365,
  0x0366, 0x0367, 0x0368, 0x0369, 0x036a, 0x036b, 0x036c, 0x036d, 0x036e, 0x036f,
  0x0483, 0x0484, 0x0485, 0x0486, 0x0487, 0x0592, 0x0593, 0x0594, 0x0595, 0x0597,
  0x0598, 0x0599, 0x059c, 0x059d, 0x059e, 0x059f, 0x05a0, 0x05a1, 0x05a8, 0x05a9,
  0x05ab, 0x05ac, 0x05af, 0x05c4, 0x0610, 0x0611, 0x0612, 0x0613, 0x0614, 0x0615,
  0x0616, 0x0617, 0x0657, 0x0658, 0x0659, 0x065a, 0x065b, 0x065d, 0x065e, 0x06d6,
  0x06d7, 0x06d8, 0x06d9, 0x06da, 0x06db, 0x06dc, 0x06df, 0x06e0, 0x06e1, 0x06e2,
  0x06e4, 0x06e7, 0x06e8, 0x06eb, 0x06ec, 0x0730, 0x0732, 0x0733, 0x0735, 0x0736,
  0x073a, 0x073d, 0x073f, 0x0740, 0x0741, 0x0743, 0x0745, 0x0747, 0x0749, 0x074a,
  0x07eb, 0x07ec, 0x07ed, 0x07ee, 0x07ef, 0x07f0, 0x07f1, 0x07f3, 0x0816, 0x0817,
  0x0818, 0x0819, 0x081b, 0x081c, 0x081d, 0x081e, 0x081f, 0x0820, 0x0821, 0x0822,
  0x0823, 0x0825, 0x0826, 0x0827, 0x0829, 0x082a, 0x082b, 0x082c, 0x082d, 0x0951,
  0x0953, 0x0954, 0x0f82, 0x0f83, 0x0f86, 0x0f87, 0x135d, 0x135e, 0x135f, 0x17dd,
  0x193a, 0x1a17, 0x1a75, 0x1a76, 0x1a77, 0x1a78, 0x1a79, 0x1a7a, 0x1a7b, 0x1a7c,
  0x1b6b, 0x1b6d, 0x1b6e, 0x1b6f, 0x1b70, 0x1b71, 0x1b72, 0x1b73, 0x1cd0, 0x1cd1,
  0x1cd2, 0x1cda, 0x1cdb, 0x1ce0, 0x1dc0, 0x1dc1, 0x1dc3, 0x1dc4, 0x1dc5, 0x1dc6,
  0x1dc7, 0x1dc8, 0x1dc9, 0x1dcb, 0x1dcc, 0x1dd1, 0x1dd2, 0x1dd3, 0x1dd4, 0x1dd5,
  0x1dd6, 0x1dd7, 0x1dd8, 0x1dd9, 0x1dda, 0x1ddb, 0x1ddc, 0x1ddd, 0x1dde, 0x1ddf,
  0x1de0, 0x1de1, 0x1de2, 0x1de3, 0x1de4, 0x1de5, 0x1de6, 0x1dfe, 0x20d0, 0x20d1,
  0x20d4, 0x20d5, 0x20d6, 0x20d7, 0x20db, 0x20dc, 0x20e1, 0x20e7, 0x20e9, 0x20f0,
  0x2cef, 0x2cf0, 0x2cf1, 0x2de0, 0x2de1, 0x2de2, 0x2de3, 0x2de4, 0x2de5, 0x2de6,
  0x2de7, 0x2de8, 0x2de9, 0x2dea, 0x2deb, 0x2dec, 0x2ded, 0x2dee, 0x2def, 0x2df0,
  0x2df1, 0x2df2, 0x2df3, 0x2df4, 0x2df5, 0x2df6, 0x2df7, 0x2df8, 0x2df9, 0x2dfa,
  0x2dfb, 0x2dfc, 0x2dfd, 0x2dfe, 0x2dff, 0xa66f, 0xa67c, 0xa67d, 0xa6f0, 0xa6f1,
  0xa8e0, 0xa8e1, 0xa8e2, 0xa8e3, 0xa8e4, 0xa8e5, 0xa8e6, 0xa8e7, 0xa8e8, 0xa8e9,
  0xa8ea, 0xa8eb, 0xa8ec, 0xa8ed, 0xa8ee, 0xa8ef, 0xa8f0, 0xa8f1, 0xaab0, 0xaab2,
  0xaab3, 0xaab7, 0xaab8, 0xaabe, 0xaabf, 0xaac1, 0xfe20, 0xfe21, 0xfe22, 0xfe23,
  0xfe24, 0xfe25, 0xfe26, 0x10a0f, 0x10a38, 0x1d185, 0x1d186, 0x1d187, 0x1d188,
  0x1d189, 0x1d1aa, 0x1d1ab, 0x1d1ac, 0x1d1ad, 0x1d242, 0x1d243, 0x1d244,
];

export const KITTY_DIACRITIC_TO_INDEX = new Map<number, number>(
  KITTY_DIACRITICS.map((codePoint, index) => [codePoint, index]),
);

const ASCII_DECODER = new TextDecoder('ascii');
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false });

export type KittyStreamSegment =
  | { type: 'data'; bytes: Uint8Array }
  | { type: 'kitty'; content: string };

const enum SplitterState {
  Normal = 0,
  Esc = 1,
  ApcIntro = 2,
  KittyBody = 3,
  KittyEsc = 4,
}

const MAX_KITTY_APC_BYTES = 32 * 1024 * 1024;

/**
 * Stateful binary splitter that extracts Kitty Graphics APC sequences (`\x1b_G...\x1b\\` or `\x07`)
 * across arbitrary WebSocket binary chunks while preserving exact ordering with regular PTY bytes.
 */
export class KittyApcStreamSplitter {
  private state: SplitterState = SplitterState.Normal;
  private apcBody = '';

  push(chunk: Uint8Array): KittyStreamSegment[] {
    if (chunk.length === 0) return [];
    // Fast path: in Normal state, avoid byte-by-byte array copying when no ESC or APC intro (`\x1b_`) is present.
    if (this.state === SplitterState.Normal) {
      let escIdx = chunk.indexOf(0x1b);
      if (escIdx === -1) {
        return [{ type: 'data', bytes: chunk }];
      }
      let hasPotentialApc = false;
      while (escIdx !== -1) {
        if (escIdx + 1 >= chunk.length || chunk[escIdx + 1] === 0x5f) {
          hasPotentialApc = true;
          break;
        }
        escIdx = chunk.indexOf(0x1b, escIdx + 1);
      }
      if (!hasPotentialApc) {
        return [{ type: 'data', bytes: chunk }];
      }
    }
    const segments: KittyStreamSegment[] = [];
    let dataBytes: number[] = [];

    const flushData = () => {
      if (dataBytes.length > 0) {
        segments.push({ type: 'data', bytes: Uint8Array.from(dataBytes) });
        dataBytes = [];
      }
    };

    for (let index = 0; index < chunk.length; index += 1) {
      const byte = chunk[index]!;
      switch (this.state) {
        case SplitterState.Normal: {
          if (byte === 0x1b) {
            this.state = SplitterState.Esc;
          } else {
            dataBytes.push(byte);
          }
          break;
        }
        case SplitterState.Esc: {
          if (byte === 0x5f) {
            this.state = SplitterState.ApcIntro;
          } else if (byte === 0x1b) {
            dataBytes.push(0x1b);
          } else {
            dataBytes.push(0x1b, byte);
            this.state = SplitterState.Normal;
          }
          break;
        }
        case SplitterState.ApcIntro: {
          if (byte === 0x47) {
            flushData();
            this.apcBody = '';
            this.state = SplitterState.KittyBody;
          } else if (byte === 0x1b) {
            dataBytes.push(0x1b, 0x5f);
            this.state = SplitterState.Esc;
          } else {
            dataBytes.push(0x1b, 0x5f, byte);
            this.state = SplitterState.Normal;
          }
          break;
        }
        case SplitterState.KittyBody: {
          if (byte === 0x1b) {
            this.state = SplitterState.KittyEsc;
          } else if (byte === 0x07) {
            segments.push({ type: 'kitty', content: this.apcBody });
            this.apcBody = '';
            this.state = SplitterState.Normal;
          } else {
            // Decode contiguous base64 directly from the WS frame. A number[]
            // per image can occupy several times the size of the original frame.
            let end = index + 1;
            while (end < chunk.length && chunk[end] !== 0x1b && chunk[end] !== 0x07) end++;
            const room = MAX_KITTY_APC_BYTES - this.apcBody.length;
            if (room > 0) this.apcBody += ASCII_DECODER.decode(chunk.subarray(index, Math.min(end, index + room)));
            index = end - 1;
          }
          break;
        }
        case SplitterState.KittyEsc: {
          if (byte === 0x5c) {
            segments.push({ type: 'kitty', content: this.apcBody });
            this.apcBody = '';
            this.state = SplitterState.Normal;
          } else if (byte === 0x1b) {
            if (this.apcBody.length < MAX_KITTY_APC_BYTES) {
              this.apcBody += '\x1b';
            }
          } else {
            if (this.apcBody.length + 1 < MAX_KITTY_APC_BYTES) {
              this.apcBody += '\x1b' + ASCII_DECODER.decode(chunk.subarray(index, index + 1));
            }
            this.state = SplitterState.KittyBody;
          }
          break;
        }
      }
    }

    flushData();
    return segments;
  }

  hasPendingPrefix(): boolean {
    return this.state === SplitterState.Esc || this.state === SplitterState.ApcIntro;
  }

  flushPendingPrefix(): Uint8Array | null {
    if (this.state === SplitterState.Esc) {
      this.state = SplitterState.Normal;
      return Uint8Array.of(0x1b);
    }
    if (this.state === SplitterState.ApcIntro) {
      this.state = SplitterState.Normal;
      return Uint8Array.of(0x1b, 0x5f);
    }
    return null;
  }

  reset(): void {
    this.state = SplitterState.Normal;
    this.apcBody = '';
  }
}

export interface KittyCommand {
  action?: string;
  medium?: string;
  format?: number;
  compression?: string;
  sourceWidth?: number;
  sourceHeight?: number;
  imageId?: number;
  imageNumber?: number;
  placementId?: number;
  columns?: number;
  rows?: number;
  cropX?: number;
  cropY?: number;
  cropW?: number;
  cropH?: number;
  cellOffsetX?: number;
  cellOffsetY?: number;
  zIndex?: number;
  cursorPolicy?: number;
  unicodePlaceholder?: number;
  more?: number;
  quiet?: number;
  deleteTarget?: string;
  payload: string;
}

function parseIntField(raw: string): number | undefined {
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function parseKittyCommand(content: string): KittyCommand {
  const semiIdx = content.indexOf(';');
  const controlStr = semiIdx >= 0 ? content.slice(0, semiIdx) : content;
  const payload = semiIdx >= 0 ? content.slice(semiIdx + 1) : '';
  const cmd: KittyCommand = { payload };

  if (!controlStr) return cmd;
  const parts = controlStr.split(',');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    switch (key) {
      case 'a':
        cmd.action = val;
        break;
      case 't':
        cmd.medium = val;
        break;
      case 'f':
        cmd.format = parseIntField(val);
        break;
      case 'o':
        cmd.compression = val;
        break;
      case 's':
        cmd.sourceWidth = parseIntField(val);
        break;
      case 'v':
        cmd.sourceHeight = parseIntField(val);
        break;
      case 'i':
        cmd.imageId = parseIntField(val);
        break;
      case 'I':
        cmd.imageNumber = parseIntField(val);
        break;
      case 'p':
        cmd.placementId = parseIntField(val);
        break;
      case 'c':
        cmd.columns = parseIntField(val);
        break;
      case 'r':
        cmd.rows = parseIntField(val);
        break;
      case 'x':
        cmd.cropX = parseIntField(val);
        break;
      case 'y':
        cmd.cropY = parseIntField(val);
        break;
      case 'w':
        cmd.cropW = parseIntField(val);
        break;
      case 'h':
        cmd.cropH = parseIntField(val);
        break;
      case 'X':
        cmd.cellOffsetX = parseIntField(val);
        break;
      case 'Y':
        cmd.cellOffsetY = parseIntField(val);
        break;
      case 'z':
        cmd.zIndex = parseIntField(val);
        break;
      case 'C':
        cmd.cursorPolicy = parseIntField(val);
        break;
      case 'U':
        cmd.unicodePlaceholder = parseIntField(val);
        break;
      case 'm':
        cmd.more = parseIntField(val);
        break;
      case 'q':
        cmd.quiet = parseIntField(val);
        break;
      case 'd':
        cmd.deleteTarget = val;
        break;
    }
  }
  return cmd;
}

export function buildKittyQueryReply(cmd: KittyCommand): string | null {
  if (cmd.action !== 'q') return null;
  if (cmd.quiet === 1 || cmd.quiet === 2) return null;
  const parts: string[] = [];
  if (typeof cmd.imageId === 'number' && cmd.imageId > 0) {
    parts.push(`i=${cmd.imageId}`);
  } else if (typeof cmd.imageNumber === 'number' && cmd.imageNumber > 0) {
    parts.push(`I=${cmd.imageNumber}`);
  }
  if (typeof cmd.placementId === 'number' && cmd.placementId > 0) {
    parts.push(`p=${cmd.placementId}`);
  }
  return `\x1b_G${parts.join(',')};OK\x1b\\`;
}

export interface PlaceholderCellSample {
  viewportRow: number;
  col: number;
  imageId: number;
  tileRow: number;
  tileCol: number;
  bgCss?: string;
}

export interface PlaceholderRect {
  key: string;
  imageId: number;
  viewportRow: number;
  col: number;
  visibleCols: number;
  visibleRows: number;
  startTileRow: number;
  startTileCol: number;
  bgCss?: string;
}

export function decodePlaceholderCell(
  chars: string,
  fgColor: number,
  isFgRgbOrPalette: boolean,
  prevRow?: { imageId: number; tileRow: number; tileCol: number; col: number },
): { imageId: number; tileRow: number; tileCol: number } | null {
  if (!chars || chars.codePointAt(0) !== KITTY_PLACEHOLDER_CODEPOINT || !isFgRgbOrPalette) {
    return null;
  }
  const diacriticIndices: number[] = [];
  let offset = 2; // U+10EEEE is a UTF-16 surrogate pair (length 2)
  while (offset < chars.length) {
    const codePoint = chars.codePointAt(offset);
    if (codePoint === undefined) break;
    offset += codePoint > 0xffff ? 2 : 1;
    const mapped = KITTY_DIACRITIC_TO_INDEX.get(codePoint);
    if (mapped !== undefined) {
      diacriticIndices.push(mapped);
    }
  }

  let imageId = fgColor >>> 0;
  const thirdIdx = diacriticIndices[2];
  if (thirdIdx !== undefined) {
    imageId = ((thirdIdx & 0xff) << 24) | (imageId & 0xffffff);
  }
  if (imageId === 0) return null;

  let tileRow: number;
  let tileCol: number;
  const firstIdx = diacriticIndices[0];
  const secondIdx = diacriticIndices[1];
  if (firstIdx !== undefined && secondIdx !== undefined) {
    tileRow = firstIdx;
    tileCol = secondIdx;
  } else if (firstIdx !== undefined) {
    tileRow = firstIdx;
    tileCol = prevRow && prevRow.imageId === imageId && prevRow.tileRow === tileRow ? prevRow.tileCol + 1 : 0;
  } else if (prevRow && prevRow.imageId === imageId) {
    tileRow = prevRow.tileRow;
    tileCol = prevRow.tileCol + 1;
  } else {
    tileRow = 0;
    tileCol = 0;
  }

  return { imageId, tileRow, tileCol };
}

/**
 * Groups contiguous 2D Kitty Unicode placeholder cells (`U+10EEEE`) into bounding rectangles
 * preserving source tile offsets so partially scrolled images render seamlessly.
 */
export function groupPlaceholderCells(cells: PlaceholderCellSample[]): PlaceholderRect[] {
  if (cells.length === 0) return [];
  const byRow = new Map<number, PlaceholderCellSample[]>();
  for (const sample of cells) {
    const rowList = byRow.get(sample.viewportRow);
    if (rowList) {
      rowList.push(sample);
    } else {
      byRow.set(sample.viewportRow, [sample]);
    }
  }

  interface HorizontalRun {
    imageId: number;
    viewportRow: number;
    col: number;
    cols: number;
    tileRow: number;
    startTileCol: number;
    bgCss?: string;
  }

  const rowNumbers = Array.from(byRow.keys()).sort((left, right) => left - right);
  const runsByRow = new Map<number, HorizontalRun[]>();

  for (const viewportRow of rowNumbers) {
    const rowCells = byRow.get(viewportRow)!.sort((left, right) => left.col - right.col);
    const runs: HorizontalRun[] = [];
    for (const sample of rowCells) {
      const last = runs[runs.length - 1];
      if (
        last &&
        last.imageId === sample.imageId &&
        last.tileRow === sample.tileRow &&
        last.col + last.cols === sample.col &&
        last.startTileCol + last.cols === sample.tileCol
      ) {
        last.cols += 1;
      } else {
        runs.push({
          imageId: sample.imageId,
          viewportRow,
          col: sample.col,
          cols: 1,
          tileRow: sample.tileRow,
          startTileCol: sample.tileCol,
          bgCss: sample.bgCss,
        });
      }
    }
    runsByRow.set(viewportRow, runs);
  }

  const activeRects = new Map<string, PlaceholderRect>();
  const finishedRects: PlaceholderRect[] = [];

  for (const viewportRow of rowNumbers) {
    const runs = runsByRow.get(viewportRow) ?? [];
    const matchedKeys = new Set<string>();

    for (const run of runs) {
      const mergeKey = `${run.imageId}:${run.col}:${run.cols}:${run.startTileCol}`;
      const existing = activeRects.get(mergeKey);
      if (
        existing &&
        existing.viewportRow + existing.visibleRows === run.viewportRow &&
        existing.startTileRow + existing.visibleRows === run.tileRow
      ) {
        existing.visibleRows += 1;
        matchedKeys.add(mergeKey);
      } else {
        if (existing) {
          finishedRects.push(existing);
        }
        const rect: PlaceholderRect = {
          key: `u:${run.imageId}:${run.viewportRow}:${run.col}:${run.tileRow}:${run.startTileCol}`,
          imageId: run.imageId,
          viewportRow: run.viewportRow,
          col: run.col,
          visibleCols: run.cols,
          visibleRows: 1,
          startTileRow: run.tileRow,
          startTileCol: run.startTileCol,
          bgCss: run.bgCss,
        };
        activeRects.set(mergeKey, rect);
        matchedKeys.add(mergeKey);
      }
    }

    for (const [mergeKey, rect] of Array.from(activeRects.entries())) {
      if (!matchedKeys.has(mergeKey)) {
        finishedRects.push(rect);
        activeRects.delete(mergeKey);
      }
    }
  }

  for (const rect of activeRects.values()) {
    finishedRects.push(rect);
  }
  return finishedRects;
}

function decodeBase64Bytes(raw: string): Uint8Array | null {
  try {
    const cleaned = raw.replace(/\s+/g, '');
    if (!cleaned) return new Uint8Array(0);
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function decompressZlib(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === 'undefined') return null;
  try {
    const stream = new Blob([bytes.buffer as ArrayBuffer])
      .stream()
      .pipeThrough(new DecompressionStream('deflate'));
    const ab = await new Response(stream).arrayBuffer();
    return new Uint8Array(ab);
  } catch {
    return null;
  }
}

async function encodeRawPixelsToPngBlob(
  pixels: Uint8Array,
  width: number,
  height: number,
  bytesPerPixel: 3 | 4,
): Promise<Blob | null> {
  if (typeof document === 'undefined' || width <= 0 || height <= 0) return null;
  const expected = width * height * bytesPerPixel;
  if (pixels.length < expected) return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const imgData = ctx.createImageData(width, height);
  const dst = imgData.data;
  if (bytesPerPixel === 4) {
    dst.set(pixels.subarray(0, expected));
  } else {
    let srcIdx = 0;
    let dstIdx = 0;
    for (let px = 0; px < width * height; px += 1) {
      dst[dstIdx] = pixels[srcIdx] ?? 0;
      dst[dstIdx + 1] = pixels[srcIdx + 1] ?? 0;
      dst[dstIdx + 2] = pixels[srcIdx + 2] ?? 0;
      dst[dstIdx + 3] = 255;
      srcIdx += 3;
      dstIdx += 4;
    }
  }
  ctx.putImageData(imgData, 0, 0);
  return new Promise<Blob | null>((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/png');
  });
}

function cellBgToCss(cell: IBufferCell): string | undefined {
  if (cell.isBgRGB()) {
    const rgb = cell.getBgColor();
    return `rgb(${(rgb >> 16) & 0xff}, ${(rgb >> 8) & 0xff}, ${rgb & 0xff})`;
  }
  return undefined;
}

interface StoredKittyImage {
  id: number;
  imageNumber?: number;
  url: string | null;
  naturalWidth: number;
  naturalHeight: number;
  byteSize: number;
  lastUsed: number;
  loading?: boolean;
}

interface DirectPlacement {
  key: string;
  imageId: number;
  placementId: number;
  bufferType: 'normal' | 'alternate';
  marker?: IMarker;
  altRow: number;
  col: number;
  columns?: number;
  rows?: number;
  cellOffsetX: number;
  cellOffsetY: number;
  zIndex: number;
}

interface VirtualPlacement {
  imageId: number;
  placementId: number;
  columns?: number;
  rows?: number;
}

interface PendingChunkTransfer {
  initialCmd: KittyCommand;
  payloadParts: string[];
  totalLength: number;
}

export interface KittyGraphicsControllerOptions {
  term: Terminal;
  sendResponse: (seq: string) => void;
  loadFile: (path: string) => Promise<Blob | null>;
  getCellMetrics: () => { width: number; height: number };
  getDefaultBg: () => string;
}

const MAX_STORED_IMAGES = 128;
const MAX_STORED_BYTES = 64 * 1024 * 1024;
const MAX_CHUNKED_PAYLOAD_CHARS = 32 * 1024 * 1024;

export class KittyGraphicsController {
  private readonly term: Terminal;
  private readonly sendResponse: (seq: string) => void;
  private readonly loadFile: (path: string) => Promise<Blob | null>;
  private readonly getCellMetrics: () => { width: number; height: number };
  private readonly getDefaultBg: () => string;

  private readonly images = new Map<number, StoredKittyImage>();
  private readonly fileLoads = new Map<string, Promise<Blob | null>>();
  private readonly directPlacements = new Map<string, DirectPlacement>();
  private readonly virtualPlacements = new Map<number, VirtualPlacement>();
  private readonly domNodes = new Map<string, HTMLElement>();
  private readonly disposables: IDisposable[] = [];

  private pendingTransfer: PendingChunkTransfer | null = null;
  private nextAnonymousImageId = 0xf0000001;
  private nextPlacementNonce = 1;
  private usageTick = 0;
  private layerEl: HTMLDivElement | null = null;
  private rafId = 0;
  private disposed = false;

  constructor(options: KittyGraphicsControllerOptions) {
    this.term = options.term;
    this.sendResponse = options.sendResponse;
    this.loadFile = options.loadFile;
    this.getCellMetrics = options.getCellMetrics;
    this.getDefaultBg = options.getDefaultBg;

    this.disposables.push(
      this.term.onScroll(() => this.scheduleRender()),
      this.term.onRender(() => this.scheduleRender()),
      this.term.onResize(() => this.scheduleRender()),
      this.term.onWriteParsed(() => this.scheduleRender()),
      this.term.buffer.onBufferChange(() => this.scheduleRender()),
      this.term.parser.registerCsiHandler({ final: 'J' }, (params) => {
        const mode = typeof params[0] === 'number' ? params[0] : 0;
        if (mode === 2 || mode === 3) {
          this.clearActiveBufferDirectPlacements();
        }
        return false;
      }),
    );
  }

  /**
   * Answers `a=q` capability queries immediately before xterm write queuing so `hc`'s
   * `HC_IMAGE_ANSWER_MS` window never times out. Returns true if the command was a query.
   */
  handleQueryIfImmediate(content: string): boolean {
    const cmd = parseKittyCommand(content);
    if (cmd.action !== 'q') return false;
    const reply = buildKittyQueryReply(cmd);
    if (reply) {
      this.sendResponse(reply);
    }
    return true;
  }

  handleCommand(content: string): void {
    if (this.disposed) return;
    const cmd = parseKittyCommand(content);

    if (cmd.action === 'q') {
      const reply = buildKittyQueryReply(cmd);
      if (reply) this.sendResponse(reply);
      return;
    }

    if (this.pendingTransfer) {
      if (cmd.payload) {
        if (this.pendingTransfer.totalLength + cmd.payload.length <= MAX_CHUNKED_PAYLOAD_CHARS) {
          this.pendingTransfer.payloadParts.push(cmd.payload);
          this.pendingTransfer.totalLength += cmd.payload.length;
        }
      }
      if (cmd.more === 1) {
        return;
      }
      const finalized: KittyCommand = {
        ...this.pendingTransfer.initialCmd,
        payload: this.pendingTransfer.payloadParts.join(''),
        more: 0,
      };
      this.pendingTransfer = null;
      this.executeFinalizedCommand(finalized);
      return;
    }

    if (cmd.more === 1) {
      this.pendingTransfer = {
        initialCmd: cmd,
        payloadParts: cmd.payload ? [cmd.payload] : [],
        totalLength: cmd.payload.length,
      };
      return;
    }

    this.executeFinalizedCommand(cmd);
  }

  private executeFinalizedCommand(cmd: KittyCommand): void {
    const action = cmd.action ?? (cmd.payload || cmd.format || cmd.medium ? 't' : '');

    if (action === 'd') {
      this.handleDelete(cmd);
      return;
    }

    if (action === 'p') {
      const imageId = this.resolveImageId(cmd);
      if (imageId === null) return;
      if (cmd.unicodePlaceholder === 1) {
        this.virtualPlacements.set(imageId, {
          imageId,
          placementId: cmd.placementId ?? 0,
          columns: cmd.columns,
          rows: cmd.rows,
        });
      } else {
        this.createDirectPlacement(imageId, cmd);
      }
      this.scheduleRender();
      return;
    }

    if (action === 't' || action === 'T') {
      const imageId =
        typeof cmd.imageId === 'number' && cmd.imageId > 0
          ? cmd.imageId
          : this.nextAnonymousImageId++;
      this.storeImagePlaceholder(imageId, cmd.imageNumber);
      void this.decodeAndStoreImage(imageId, cmd);

      if (action === 'T') {
        if (cmd.unicodePlaceholder === 1) {
          this.virtualPlacements.set(imageId, {
            imageId,
            placementId: cmd.placementId ?? 0,
            columns: cmd.columns,
            rows: cmd.rows,
          });
        } else {
          this.createDirectPlacement(imageId, cmd);
        }
      }

      if (cmd.quiet !== 1 && cmd.quiet !== 2 && typeof cmd.imageId === 'number' && cmd.imageId > 0) {
        this.sendResponse(`\x1b_Gi=${cmd.imageId};OK\x1b\\`);
      }
      this.scheduleRender();
    }
  }

  private resolveImageId(cmd: KittyCommand): number | null {
    if (typeof cmd.imageId === 'number' && cmd.imageId > 0) {
      return cmd.imageId;
    }
    if (typeof cmd.imageNumber === 'number' && cmd.imageNumber > 0) {
      let best: StoredKittyImage | null = null;
      for (const img of this.images.values()) {
        if (img.imageNumber === cmd.imageNumber && (!best || img.lastUsed > best.lastUsed)) {
          best = img;
        }
      }
      return best ? best.id : null;
    }
    return null;
  }

  private storeImagePlaceholder(id: number, imageNumber?: number): void {
    const existing = this.images.get(id);
    if (existing?.url) {
      URL.revokeObjectURL(existing.url);
    }
    this.images.set(id, {
      id,
      imageNumber,
      url: null,
      naturalWidth: 0,
      naturalHeight: 0,
      byteSize: 0,
      lastUsed: ++this.usageTick,
      loading: true,
    });
  }

  private async decodeAndStoreImage(imageId: number, cmd: KittyCommand): Promise<void> {
    const entry = this.images.get(imageId);
    if (!entry) return;
    const medium = cmd.medium ?? 'd';
    let blob: Blob | null = null;

    if (medium === 'f' || medium === 't') {
      const pathBytes = decodeBase64Bytes(cmd.payload);
      if (!pathBytes || pathBytes.length === 0) return;
      const filePath = UTF8_DECODER.decode(pathBytes).trim();
      if (!filePath) return;
      let pending = this.fileLoads.get(filePath);
      if (!pending) {
        pending = this.loadFile(filePath).catch(() => null).finally(() => {
          if (this.fileLoads.get(filePath) === pending) this.fileLoads.delete(filePath);
        });
        this.fileLoads.set(filePath, pending);
      }
      blob = await pending;
    } else if (medium === 'd') {
      const rawBytes = decodeBase64Bytes(cmd.payload);
      if (!rawBytes || rawBytes.length === 0) return;
      const format = cmd.format ?? 32;
      if (format === 100) {
        blob = new Blob([rawBytes.buffer as ArrayBuffer], { type: 'image/png' });
      } else if (format === 32 || format === 24) {
        const pixels = cmd.compression === 'z' ? await decompressZlib(rawBytes) : rawBytes;
        if (!pixels) return;
        const width = cmd.sourceWidth ?? 0;
        const height = cmd.sourceHeight ?? 0;
        blob = await encodeRawPixelsToPngBlob(pixels, width, height, format === 32 ? 4 : 3);
      }
    }

    if (this.disposed || !blob || this.images.get(imageId) !== entry) return;

    const objectUrl = URL.createObjectURL(blob);
    let naturalWidth = cmd.sourceWidth ?? 0;
    let naturalHeight = cmd.sourceHeight ?? 0;

    if ((!naturalWidth || !naturalHeight) && typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(blob);
        naturalWidth = bitmap.width;
        naturalHeight = bitmap.height;
        bitmap.close();
      } catch {
        // Fallback to intrinsic size when decoded by <img>
      }
    }

    if (this.disposed || this.images.get(imageId) !== entry) {
      URL.revokeObjectURL(objectUrl);
      return;
    }

    entry.url = objectUrl;
    entry.naturalWidth = naturalWidth;
    entry.naturalHeight = naturalHeight;
    entry.byteSize = blob.size;
    entry.lastUsed = ++this.usageTick;
    entry.loading = false;

    this.evictOldImagesIfNeeded();
    this.scheduleRender();
  }

  private evictOldImagesIfNeeded(): void {
    let totalBytes = 0;
    for (const img of this.images.values()) {
      totalBytes += img.byteSize;
    }
    if (this.images.size <= MAX_STORED_IMAGES && totalBytes <= MAX_STORED_BYTES) {
      return;
    }
    const referenced = new Set<number>();
    for (const placement of this.directPlacements.values()) {
      referenced.add(placement.imageId);
    }
    const candidates = Array.from(this.images.values()).sort(
      (left, right) => left.lastUsed - right.lastUsed,
    );
    for (const candidate of candidates) {
      if (this.images.size <= MAX_STORED_IMAGES && totalBytes <= MAX_STORED_BYTES) {
        break;
      }
      if (referenced.has(candidate.id)) continue;
      if (candidate.url) URL.revokeObjectURL(candidate.url);
      totalBytes -= candidate.byteSize;
      this.images.delete(candidate.id);
      this.virtualPlacements.delete(candidate.id);
    }
  }

  private createDirectPlacement(imageId: number, cmd: KittyCommand): void {
    const buffer = this.term.buffer.active;
    const bufferType = buffer.type;
    const placementId = cmd.placementId ?? 0;
    const key =
      placementId > 0
        ? `d:${imageId}:${placementId}`
        : `d:${imageId}:anon:${this.nextPlacementNonce++}`;

    const prev = this.directPlacements.get(key);
    if (prev?.marker) {
      prev.marker.dispose();
    }

    let marker: IMarker | undefined;
    if (bufferType === 'normal') {
      marker = this.term.registerMarker(0);
      marker.onDispose(() => {
        if (this.directPlacements.get(key)?.marker === marker) {
          this.directPlacements.delete(key);
          this.scheduleRender();
        }
      });
    }

    this.directPlacements.set(key, {
      key,
      imageId,
      placementId,
      bufferType,
      marker,
      altRow: buffer.cursorY,
      col: buffer.cursorX,
      columns: cmd.columns,
      rows: cmd.rows,
      cellOffsetX: cmd.cellOffsetX ?? 0,
      cellOffsetY: cmd.cellOffsetY ?? 0,
      zIndex: cmd.zIndex ?? 0,
    });
  }

  private handleDelete(cmd: KittyCommand): void {
    const target = cmd.deleteTarget ?? 'a';
    const freeData = target === target.toUpperCase();
    const kind = target.toLowerCase();
    const buffer = this.term.buffer.active;
    const activeType = buffer.type;

    const removePlacement = (placement: DirectPlacement) => {
      placement.marker?.dispose();
      this.directPlacements.delete(placement.key);
    };

    const placementViewportRow = (placement: DirectPlacement): number | null => {
      if (placement.bufferType !== activeType) return null;
      if (placement.bufferType === 'alternate') return placement.altRow;
      if (!placement.marker || placement.marker.isDisposed || placement.marker.line < 0) {
        return null;
      }
      return placement.marker.line - buffer.viewportY;
    };

    if (kind === 'a') {
      for (const placement of Array.from(this.directPlacements.values())) {
        if (placement.bufferType === activeType) {
          removePlacement(placement);
        }
      }
      if (freeData) {
        for (const img of this.images.values()) {
          if (img.url) URL.revokeObjectURL(img.url);
        }
        this.images.clear();
        this.virtualPlacements.clear();
      }
    } else if (kind === 'i') {
      const targetId = cmd.imageId;
      const targetPlacementId = cmd.placementId;
      if (typeof targetId === 'number' && targetId > 0) {
        for (const placement of Array.from(this.directPlacements.values())) {
          if (placement.imageId !== targetId) continue;
          if (
            typeof targetPlacementId === 'number' &&
            targetPlacementId > 0 &&
            placement.placementId !== targetPlacementId
          ) {
            continue;
          }
          removePlacement(placement);
        }
        if (freeData) {
          const img = this.images.get(targetId);
          if (img?.url) URL.revokeObjectURL(img.url);
          this.images.delete(targetId);
          this.virtualPlacements.delete(targetId);
        }
      }
    } else if (kind === 'c') {
      const curX = buffer.cursorX;
      const curY = buffer.cursorY;
      for (const placement of Array.from(this.directPlacements.values())) {
        const row = placementViewportRow(placement);
        if (row === null) continue;
        const rows = placement.rows ?? 1;
        const cols = placement.columns ?? 1;
        if (curY >= row && curY < row + rows && curX >= placement.col && curX < placement.col + cols) {
          removePlacement(placement);
        }
      }
    } else if (kind === 'x' && typeof cmd.cropX === 'number') {
      const colTarget = cmd.cropX - 1;
      for (const placement of Array.from(this.directPlacements.values())) {
        if (placement.bufferType !== activeType) continue;
        const cols = placement.columns ?? 1;
        if (colTarget >= placement.col && colTarget < placement.col + cols) {
          removePlacement(placement);
        }
      }
    } else if (kind === 'y' && typeof cmd.cropY === 'number') {
      const rowTarget = cmd.cropY - 1;
      for (const placement of Array.from(this.directPlacements.values())) {
        const row = placementViewportRow(placement);
        if (row === null) continue;
        const rows = placement.rows ?? 1;
        if (rowTarget >= row && rowTarget < row + rows) {
          removePlacement(placement);
        }
      }
    } else if (kind === 'p' && typeof cmd.cropX === 'number' && typeof cmd.cropY === 'number') {
      const colTarget = cmd.cropX - 1;
      const rowTarget = cmd.cropY - 1;
      for (const placement of Array.from(this.directPlacements.values())) {
        const row = placementViewportRow(placement);
        if (row === null) continue;
        const rows = placement.rows ?? 1;
        const cols = placement.columns ?? 1;
        if (
          rowTarget >= row &&
          rowTarget < row + rows &&
          colTarget >= placement.col &&
          colTarget < placement.col + cols
        ) {
          removePlacement(placement);
        }
      }
    } else if (kind === 'z' && typeof cmd.zIndex === 'number') {
      for (const placement of Array.from(this.directPlacements.values())) {
        if (placement.bufferType === activeType && placement.zIndex === cmd.zIndex) {
          removePlacement(placement);
        }
      }
    } else if (kind === 'r' && typeof cmd.cropX === 'number' && typeof cmd.cropY === 'number') {
      for (const placement of Array.from(this.directPlacements.values())) {
        if (placement.imageId >= cmd.cropX && placement.imageId <= cmd.cropY) {
          removePlacement(placement);
        }
      }
      if (freeData) {
        for (const [id, img] of Array.from(this.images.entries())) {
          if (id >= cmd.cropX && id <= cmd.cropY) {
            if (img.url) URL.revokeObjectURL(img.url);
            this.images.delete(id);
            this.virtualPlacements.delete(id);
          }
        }
      }
    }

    this.scheduleRender();
  }

  private clearActiveBufferDirectPlacements(): void {
    const activeType = this.term.buffer.active.type;
    let changed = false;
    for (const placement of Array.from(this.directPlacements.values())) {
      if (placement.bufferType !== activeType) continue;
      if (activeType === 'normal' && placement.marker && !placement.marker.isDisposed) {
        const viewportRow = placement.marker.line - this.term.buffer.active.viewportY;
        if (viewportRow < 0) continue;
      }
      placement.marker?.dispose();
      this.directPlacements.delete(placement.key);
      changed = true;
    }
    if (changed) {
      this.scheduleRender();
    }
  }

  private ensureLayer(): HTMLDivElement | null {
    if (this.layerEl && this.layerEl.isConnected) return this.layerEl;
    const host = this.term.element?.querySelector('.xterm-screen') as HTMLElement | null;
    if (!host) return null;
    const layer = document.createElement('div');
    layer.className = 'muho-kitty-gfx-layer';
    host.appendChild(layer);
    this.layerEl = layer;
    return layer;
  }

  private hasRenderableState(): boolean {
    return (
      this.images.size > 0 ||
      this.directPlacements.size > 0 ||
      this.domNodes.size > 0
    );
  }

  scheduleRender(): void {
    if (this.disposed || this.rafId !== 0 || !this.hasRenderableState()) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = 0;
      this.renderNow();
    });
  }

  private scanViewportPlaceholders(): PlaceholderRect[] {
    if (this.images.size === 0) return [];
    const buffer = this.term.buffer.active;
    const viewportY = buffer.viewportY;
    const rows = this.term.rows;
    const cols = this.term.cols;
    const samples: PlaceholderCellSample[] = [];
    const scratchCell = buffer.getNullCell();

    for (let viewportRow = 0; viewportRow < rows; viewportRow += 1) {
      const line = buffer.getLine(viewportY + viewportRow);
      if (!line) continue;
      let prevInRow: { imageId: number; tileRow: number; tileCol: number; col: number } | undefined;

      for (let col = 0; col < cols; col += 1) {
        const cell = line.getCell(col, scratchCell);
        if (!cell) continue;
        const chars = cell.getChars();
        if (!chars || chars.codePointAt(0) !== KITTY_PLACEHOLDER_CODEPOINT) {
          prevInRow = undefined;
          continue;
        }
        const isColor = cell.isFgRGB() || cell.isFgPalette();
        const decoded = decodePlaceholderCell(chars, cell.getFgColor(), isColor, prevInRow);
        if (!decoded || !this.images.has(decoded.imageId)) {
          prevInRow = undefined;
          continue;
        }
        prevInRow = {
          imageId: decoded.imageId,
          tileRow: decoded.tileRow,
          tileCol: decoded.tileCol,
          col,
        };
        samples.push({
          viewportRow,
          col,
          imageId: decoded.imageId,
          tileRow: decoded.tileRow,
          tileCol: decoded.tileCol,
          bgCss: cellBgToCss(cell),
        });
      }
    }

    return groupPlaceholderCells(samples);
  }

  private renderNow(): void {
    if (this.disposed) return;
    if (this.images.size === 0 && this.directPlacements.size === 0) {
      if (this.domNodes.size === 0) return;
      for (const el of this.domNodes.values()) {
        el.remove();
      }
      this.domNodes.clear();
      return;
    }
    const layer = this.ensureLayer();
    if (!layer) return;

    const metrics = this.getCellMetrics();
    const cellW = metrics.width;
    const cellH = metrics.height;
    if (cellW <= 0 || cellH <= 0) return;

    const buffer = this.term.buffer.active;
    const activeType = buffer.type;
    const viewportY = buffer.viewportY;
    const termRows = this.term.rows;
    const seenKeys = new Set<string>();

    for (const placement of this.directPlacements.values()) {
      if (placement.bufferType !== activeType) continue;
      const img = this.images.get(placement.imageId);
      if (!img || !img.url) continue;

      let viewportRow: number;
      if (placement.bufferType === 'alternate') {
        viewportRow = placement.altRow;
      } else {
        if (!placement.marker || placement.marker.isDisposed || placement.marker.line < 0) continue;
        viewportRow = placement.marker.line - viewportY;
      }

      const widthPx =
        typeof placement.columns === 'number' && placement.columns > 0
          ? placement.columns * cellW
          : img.naturalWidth > 0
            ? img.naturalWidth
            : cellW * 4;
      const heightPx =
        typeof placement.rows === 'number' && placement.rows > 0
          ? placement.rows * cellH
          : img.naturalHeight > 0
            ? img.naturalHeight
            : cellH * 2;

      const rowSpan = Math.ceil(heightPx / cellH);
      if (viewportRow + rowSpan <= 0 || viewportRow >= termRows) continue;

      seenKeys.add(placement.key);
      let wrapper = this.domNodes.get(placement.key);
      let imgEl: HTMLImageElement;
      if (!wrapper) {
        wrapper = document.createElement('div');
        wrapper.className = 'muho-kitty-gfx-item';
        imgEl = document.createElement('img');
        imgEl.draggable = false;
        imgEl.alt = '';
        wrapper.appendChild(imgEl);
        layer.appendChild(wrapper);
        this.domNodes.set(placement.key, wrapper);
      } else {
        imgEl = wrapper.firstElementChild as HTMLImageElement;
      }

      const leftPx = placement.col * cellW + placement.cellOffsetX;
      const topPx = viewportRow * cellH + placement.cellOffsetY;
      wrapper.style.left = `${leftPx}px`;
      wrapper.style.top = `${topPx}px`;
      wrapper.style.width = `${widthPx}px`;
      wrapper.style.height = `${heightPx}px`;
      wrapper.style.background = 'transparent';
      if (imgEl.src !== img.url) {
        imgEl.src = img.url;
      }
      imgEl.style.left = '0px';
      imgEl.style.top = '0px';
      imgEl.style.width = '100%';
      imgEl.style.height = '100%';
      imgEl.style.objectFit = 'contain';
      imgEl.style.objectPosition = 'left top';
    }

    const placeholderRects = this.scanViewportPlaceholders();
    const defaultBg = this.getDefaultBg();

    for (const rect of placeholderRects) {
      const img = this.images.get(rect.imageId);
      if (!img || !img.url) continue;

      const virtualPlacement = this.virtualPlacements.get(rect.imageId);
      const totalCols = Math.max(
        virtualPlacement?.columns ?? rect.startTileCol + rect.visibleCols,
        rect.startTileCol + rect.visibleCols,
      );
      const totalRows = Math.max(
        virtualPlacement?.rows ?? rect.startTileRow + rect.visibleRows,
        rect.startTileRow + rect.visibleRows,
      );

      seenKeys.add(rect.key);
      let wrapper = this.domNodes.get(rect.key);
      let imgEl: HTMLImageElement;
      if (!wrapper) {
        wrapper = document.createElement('div');
        wrapper.className = 'muho-kitty-gfx-item';
        imgEl = document.createElement('img');
        imgEl.draggable = false;
        imgEl.alt = '';
        wrapper.appendChild(imgEl);
        layer.appendChild(wrapper);
        this.domNodes.set(rect.key, wrapper);
      } else {
        imgEl = wrapper.firstElementChild as HTMLImageElement;
      }

      wrapper.style.left = `${rect.col * cellW}px`;
      wrapper.style.top = `${rect.viewportRow * cellH}px`;
      wrapper.style.width = `${rect.visibleCols * cellW}px`;
      wrapper.style.height = `${rect.visibleRows * cellH}px`;
      wrapper.style.background = rect.bgCss ?? defaultBg;

      if (imgEl.src !== img.url) {
        imgEl.src = img.url;
      }
      imgEl.style.left = `${-rect.startTileCol * cellW}px`;
      imgEl.style.top = `${-rect.startTileRow * cellH}px`;
      imgEl.style.width = `${totalCols * cellW}px`;
      imgEl.style.height = `${totalRows * cellH}px`;
      imgEl.style.objectFit = 'contain';
      imgEl.style.objectPosition = 'left top';
    }

    for (const [key, el] of Array.from(this.domNodes.entries())) {
      if (!seenKeys.has(key)) {
        el.remove();
        this.domNodes.delete(key);
      }
    }
  }

  reset(): void {
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.pendingTransfer = null;
    this.fileLoads.clear();
    for (const placement of this.directPlacements.values()) {
      placement.marker?.dispose();
    }
    this.directPlacements.clear();
    this.virtualPlacements.clear();
    for (const img of this.images.values()) {
      if (img.url) URL.revokeObjectURL(img.url);
    }
    this.images.clear();
    for (const el of this.domNodes.values()) {
      el.remove();
    }
    this.domNodes.clear();
  }

  dispose(): void {
    this.disposed = true;
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.reset();
    for (const disp of this.disposables) {
      disp.dispose();
    }
    this.disposables.length = 0;
    this.layerEl?.remove();
    this.layerEl = null;
  }
}
