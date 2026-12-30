import { describe, expect, test } from 'bun:test';
import type { IBufferCell, IMarker, Terminal } from '@xterm/xterm';
import {
  buildKittyQueryReply,
  decodePlaceholderCell,
  groupPlaceholderCells,
  KITTY_DIACRITICS,
  KITTY_PLACEHOLDER_CODEPOINT,
  KittyApcStreamSplitter,
  KittyGraphicsController,
  parseKittyCommand,
} from './kittyGraphics';

const enc = new TextEncoder();
const dec = new TextDecoder();

class FakeElement {
  className = '';
  style: Record<string, string> = {};
  src = '';
  alt = '';
  draggable = false;
  parent: FakeElement | null = null;
  children: FakeElement[] = [];

  get isConnected(): boolean {
    return this.parent !== null;
  }

  get firstElementChild(): FakeElement | null {
    return this.children[0] ?? null;
  }

  appendChild(child: FakeElement): FakeElement {
    child.parent = this;
    this.children.push(child);
    return child;
  }

  remove(): void {
    if (!this.parent) return;
    const idx = this.parent.children.indexOf(this);
    if (idx >= 0) this.parent.children.splice(idx, 1);
    this.parent = null;
  }
}

function createMockTerminal(options?: {
  placeholderLine?: { row: number; col: number; imageId: number };
}) {
  const screenEl = new FakeElement();
  const rootEl = new FakeElement();
  rootEl.appendChild(screenEl);
  let querySelectorCalls = 0;

  const listeners = {
    scroll: [] as Array<() => void>,
    render: [] as Array<() => void>,
    resize: [] as Array<() => void>,
    writeParsed: [] as Array<() => void>,
    bufferChange: [] as Array<() => void>,
  };

  const makeDisposable = (arr: Array<() => void>, cb: () => void) => {
    arr.push(cb);
    return {
      dispose() {
        const idx = arr.indexOf(cb);
        if (idx >= 0) arr.splice(idx, 1);
      },
    };
  };

  const placeholderChar = String.fromCodePoint(
    KITTY_PLACEHOLDER_CODEPOINT,
    KITTY_DIACRITICS[0]!,
    KITTY_DIACRITICS[0]!,
  );

  const nullCell = {} as IBufferCell;
  const placeholderCell: Partial<IBufferCell> = {
    getChars: () => placeholderChar,
    isFgRGB: () => true,
    isFgPalette: () => false,
    getFgColor: () => options?.placeholderLine?.imageId ?? 0,
    isBgRGB: () => false,
    getBgColor: () => 0,
  };
  const emptyCell: Partial<IBufferCell> = {
    getChars: () => ' ',
    isFgRGB: () => false,
    isFgPalette: () => false,
    getFgColor: () => 0,
    isBgRGB: () => false,
    getBgColor: () => 0,
  };

  const term = {
    rows: 24,
    cols: 80,
    element: {
      querySelector(selector: string) {
        querySelectorCalls += 1;
        return selector === '.xterm-screen' ? screenEl : null;
      },
    },
    buffer: {
      active: {
        type: 'normal' as const,
        viewportY: 0,
        cursorX: 0,
        cursorY: 0,
        getNullCell: () => nullCell,
        getLine: (y: number) => ({
          getCell: (x: number) => {
            if (
              options?.placeholderLine &&
              y === options.placeholderLine.row &&
              x === options.placeholderLine.col
            ) {
              return placeholderCell as IBufferCell;
            }
            return emptyCell as IBufferCell;
          },
        }),
      },
      onBufferChange: (cb: () => void) => makeDisposable(listeners.bufferChange, cb),
    },
    parser: {
      registerCsiHandler: () => ({ dispose() {} }),
    },
    onScroll: (cb: () => void) => makeDisposable(listeners.scroll, cb),
    onRender: (cb: () => void) => makeDisposable(listeners.render, cb),
    onResize: (cb: () => void) => makeDisposable(listeners.resize, cb),
    onWriteParsed: (cb: () => void) => makeDisposable(listeners.writeParsed, cb),
    registerMarker: (): IMarker => {
      let disposed = false;
      return {
        id: 1,
        line: 0,
        get isDisposed() {
          return disposed;
        },
        onDispose: () => ({ dispose() {} }),
        dispose() {
          disposed = true;
        },
      };
    },
  };

  return {
    term: term as unknown as Terminal,
    screenEl,
    listeners,
    getQuerySelectorCalls: () => querySelectorCalls,
  };
}

function withFakeBrowserEnv<T>(fn: (env: {
  flushRaf: () => number;
  getScheduledRafCount: () => number;
  revokedUrls: string[];
}) => Promise<T> | T): Promise<T> | T {
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;
  const prevDocument = globalThis.document;
  const prevCreateObjectURL = URL.createObjectURL;
  const prevRevokeObjectURL = URL.revokeObjectURL;

  let nextRafId = 1;
  let scheduledRafCount = 0;
  let urlSeq = 1;
  const rafQueue = new Map<number, FrameRequestCallback>();
  const revokedUrls: string[] = [];

  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    scheduledRafCount += 1;
    const id = nextRafId++;
    rafQueue.set(id, cb);
    return id;
  }) as typeof requestAnimationFrame;

  globalThis.cancelAnimationFrame = ((id: number) => {
    rafQueue.delete(id);
  }) as typeof cancelAnimationFrame;

  globalThis.document = {
    createElement: () => new FakeElement(),
  } as unknown as Document;

  URL.createObjectURL = () => `blob:kitty-test-${urlSeq++}`;
  URL.revokeObjectURL = (url: string) => {
    revokedUrls.push(url);
  };

  const restore = () => {
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancelRaf;
    globalThis.document = prevDocument;
    URL.createObjectURL = prevCreateObjectURL;
    URL.revokeObjectURL = prevRevokeObjectURL;
  };

  const flushRaf = () => {
    const callbacks = Array.from(rafQueue.entries());
    rafQueue.clear();
    for (const [, cb] of callbacks) {
      cb(16);
    }
    return callbacks.length;
  };

  try {
    const result = fn({
      flushRaf,
      getScheduledRafCount: () => scheduledRafCount,
      revokedUrls,
    });
    if (result instanceof Promise) {
      return result.finally(restore);
    }
    restore();
    return result;
  } catch (err) {
    restore();
    throw err;
  }
}

describe('Kitty Graphics Protocol utilities', () => {
  test('KittyApcStreamSplitter passes through plain text without ESC and non-APC ANSI zero-copy', () => {
    const splitter = new KittyApcStreamSplitter();

    const plain = enc.encode('plain terminal stdout line\r\nno escape bytes here');
    const plainSegs = splitter.push(plain);
    expect(plainSegs).toHaveLength(1);
    expect(plainSegs[0]?.type).toBe('data');
    if (plainSegs[0]?.type === 'data') {
      expect(plainSegs[0].bytes).toBe(plain);
    }
    expect(splitter.hasPendingPrefix()).toBe(false);

    const ansi = enc.encode('\x1b[32mgreen\x1b[0m \x1b]0;title\x07');
    const ansiSegs = splitter.push(ansi);
    expect(ansiSegs).toHaveLength(1);
    expect(ansiSegs[0]?.type).toBe('data');
    if (ansiSegs[0]?.type === 'data') {
      expect(ansiSegs[0].bytes).toBe(ansi);
    }
    expect(splitter.hasPendingPrefix()).toBe(false);
  });

  test('KittyApcStreamSplitter preserves cross-chunk ESC/APC prefixes and exact ordering', () => {
    const splitter = new KittyApcStreamSplitter();

    // Split ESC at end of chunk 1, followed by plain text without ESC in chunk 2
    expect(splitter.push(enc.encode('abc\x1b'))).toEqual([
      { type: 'data', bytes: enc.encode('abc') },
    ]);
    expect(splitter.hasPendingPrefix()).toBe(true);
    const afterEsc = splitter.push(enc.encode('def'));
    expect(splitter.hasPendingPrefix()).toBe(false);
    expect(afterEsc).toEqual([{ type: 'data', bytes: enc.encode('\x1bdef') }]);

    // Split `\x1b` | `_` | `G` | body | `\x1b` | `\` across individual chunks, plus leading `\x1b\x1b_G`
    const pieces = [
      enc.encode('pre\x1b'),
      enc.encode('\x1b'),
      enc.encode('_'),
      enc.encode('Ga=q,i=9;'),
      enc.encode('AA\x1b'),
      enc.encode('\\post'),
    ];
    const dataOut: string[] = [];
    const kittyOut: string[] = [];
    for (const p of pieces) {
      for (const seg of splitter.push(p)) {
        if (seg.type === 'data') dataOut.push(dec.decode(seg.bytes));
        else kittyOut.push(seg.content);
      }
    }
    expect(splitter.hasPendingPrefix()).toBe(false);
    expect(dataOut.join('')).toBe('pre\x1bpost');
    expect(kittyOut).toEqual(['a=q,i=9;AA']);
  });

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

  test('coalesces concurrent file loads and drops a stale decode after image ID reuse', async () => {
    await withFakeBrowserEnv(async ({ revokedUrls }) => {
      let resolveLoad!: (blob: Blob) => void;
      const pending = new Promise<Blob>((resolve) => { resolveLoad = resolve; });
      let requests = 0;
      const controller = new KittyGraphicsController({
        term: createMockTerminal().term,
        sendResponse: () => {},
        loadFile: () => { requests++; return pending; },
        getCellMetrics: () => ({ width: 8, height: 16 }),
        getDefaultBg: () => '#fff',
      });
      const path = btoa('/tmp/preview.png');
      controller.handleCommand(`a=t,t=f,i=1,q=2;${path}`);
      controller.handleCommand(`a=t,t=f,i=2,q=2;${path}`);
      controller.handleCommand('a=t,t=d,f=100,i=1,q=2;iVBORw0KGgo=');
      expect(requests).toBe(1);
      resolveLoad(new Blob(['old']));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(revokedUrls).toHaveLength(0);
      controller.dispose();
      expect(revokedUrls).toHaveLength(2);
    });
  });

  test('KittyGraphicsController short-circuits layout and rAF when 0 images exist', () => {
    withFakeBrowserEnv(({ flushRaf, getScheduledRafCount }) => {
      const mock = createMockTerminal();
      let metricsCalls = 0;
      const controller = new KittyGraphicsController({
        term: mock.term,
        sendResponse: () => {},
        loadFile: async () => null,
        getCellMetrics: () => {
          metricsCalls += 1;
          return { width: 8, height: 16 };
        },
        getDefaultBg: () => '#ffffff',
      });

      for (const cb of mock.listeners.render) cb();
      for (const cb of mock.listeners.scroll) cb();
      for (const cb of mock.listeners.resize) cb();
      for (const cb of mock.listeners.writeParsed) cb();
      controller.scheduleRender();

      expect(getScheduledRafCount()).toBe(0);
      expect(flushRaf()).toBe(0);
      expect(metricsCalls).toBe(0);
      expect(mock.getQuerySelectorCalls()).toBe(0);

      controller.dispose();
    });
  });

  test('KittyGraphicsController cleans up orphan DOM nodes when deleting the last image, then short-circuits again', async () => {
    await withFakeBrowserEnv(async ({ flushRaf, getScheduledRafCount, revokedUrls }) => {
      const mock = createMockTerminal();
      let metricsCalls = 0;
      const controller = new KittyGraphicsController({
        term: mock.term,
        sendResponse: () => {},
        loadFile: async () => null,
        getCellMetrics: () => {
          metricsCalls += 1;
          return { width: 10, height: 20 };
        },
        getDefaultBg: () => '#000000',
      });

      // Transmit + directly place a PNG image (i=5)
      controller.handleCommand('a=T,t=d,f=100,i=5,c=4,r=2,q=2;iVBORw0KGgo=');
      await new Promise((r) => setTimeout(r, 0));
      expect(flushRaf()).toBe(1);

      const layer = mock.screenEl.children[0];
      expect(layer?.className).toBe('muho-kitty-gfx-layer');
      expect(layer?.children.length).toBe(1);
      const metricsBeforeDelete = metricsCalls;
      expect(metricsBeforeDelete).toBeGreaterThan(0);

      // Delete all images & free data (d=A): images & directPlacements are now empty, domNodes has 1 node
      controller.handleCommand('a=d,d=A');
      expect(revokedUrls.length).toBe(1);
      expect(flushRaf()).toBe(1);
      expect(layer?.children.length).toBe(0);

      // After cleanup, further terminal renders must short-circuit with 0 rAF and 0 layout reads
      const rafsAfterCleanup = getScheduledRafCount();
      const metricsAfterCleanup = metricsCalls;
      for (const cb of mock.listeners.render) cb();
      for (const cb of mock.listeners.scroll) cb();
      controller.scheduleRender();

      expect(getScheduledRafCount()).toBe(rafsAfterCleanup);
      expect(metricsCalls).toBe(metricsAfterCleanup);

      controller.dispose();
    });
  });

  test('KittyGraphicsController still renders and cleans up Unicode placeholders without explicit placement', async () => {
    await withFakeBrowserEnv(async ({ flushRaf }) => {
      const mock = createMockTerminal({
        placeholderLine: { row: 2, col: 3, imageId: 42 },
      });
      const controller = new KittyGraphicsController({
        term: mock.term,
        sendResponse: () => {},
        loadFile: async () => null,
        getCellMetrics: () => ({ width: 8, height: 16 }),
        getDefaultBg: () => '#111111',
      });

      // Transmit-only (no directPlacement, no virtualPlacement): relies on `images.size > 0`
      controller.handleCommand('a=t,t=d,f=100,i=42,q=2;iVBORw0KGgo=');
      await new Promise((r) => setTimeout(r, 0));
      expect(flushRaf()).toBe(1);

      const layer = mock.screenEl.children[0];
      expect(layer?.children.length).toBe(1);
      expect(layer?.children[0]?.style.left).toBe('24px');
      expect(layer?.children[0]?.style.top).toBe('32px');

      // Delete image 42 with free data -> removes placeholder DOM node
      controller.handleCommand('a=d,d=I,i=42');
      expect(flushRaf()).toBe(1);
      expect(layer?.children.length).toBe(0);

      controller.dispose();
    });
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
