import { describe, expect, test } from 'bun:test';
import type { IBufferCell, IBufferLine } from '@xterm/xterm';
import {
  computeLinksForBufferLine,
  detectLinksInText,
  isAllowedOsc8Uri,
  isLinkOpenModifier,
  type MinimalBuffer,
} from './terminalLinks';

function isWideChar(ch: string): boolean {
  const code = ch.codePointAt(0) ?? 0;
  return (
    (code >= 0x3000 && code <= 0x9fff) ||
    (code >= 0xff00 && code <= 0xffef) ||
    (code >= 0x20000 && code <= 0x2fa1f)
  );
}

function createMockBuffer(
  rows: Array<{ text: string; isWrapped?: boolean }>,
  cols = 96,
): MinimalBuffer {
  const builtLines: IBufferLine[] = rows.map(({ text, isWrapped = false }) => {
    const cells: Array<{ chars: string; width: number }> = [];
    for (const ch of text) {
      const width = isWideChar(ch) ? 2 : 1;
      cells.push({ chars: ch, width });
      if (width === 2) {
        cells.push({ chars: '', width: 0 });
      }
    }
    while (cells.length < cols) {
      cells.push({ chars: '', width: 1 });
    }
    const line: Partial<IBufferLine> = {
      isWrapped,
      length: cells.length,
      getCell(col: number, target?: IBufferCell) {
        const entry = cells[col] ?? { chars: '', width: 1 };
        const cell = target ?? createCell();
        (cell as MockCell)._chars = entry.chars;
        (cell as MockCell)._width = entry.width;
        return cell;
      },
      translateToString(trimRight?: boolean) {
        let out = '';
        for (const c of cells) {
          if (c.width === 0) continue;
          out += c.chars || ' ';
        }
        return trimRight ? out.replace(/\s+$/, '') : out;
      },
    };
    return line as IBufferLine;
  });

  type MockCell = IBufferCell & { _chars: string; _width: number };
  function createCell(): MockCell {
    const cell = {
      _chars: '',
      _width: 1,
      getChars() {
        return cell._chars;
      },
      getWidth() {
        return cell._width;
      },
    };
    return cell as unknown as MockCell;
  }

  return {
    length: builtLines.length,
    getLine(y: number) {
      return builtLines[y];
    },
    getNullCell() {
      return createCell();
    },
  };
}

describe('terminalLinks detection & multi-line wrapping', () => {
  test('detects URLs, file:// links, ~ paths, absolute paths, and relative paths cleanly', () => {
    const links = detectLinksInText(
      'See (https://en.wikipedia.org/wiki/Rust_(programming_language)), file:///tmp/a.html, ~/docs/out.html, /Users/me/demo.png, apps/web/src/App.tsx:42:5, and README.md.',
    );
    expect(links.map((l) => [l.kind, l.text])).toEqual([
      ['url', 'https://en.wikipedia.org/wiki/Rust_(programming_language)'],
      ['url', 'file:///tmp/a.html'],
      ['path', '~/docs/out.html'],
      ['path', '/Users/me/demo.png'],
      ['path', 'apps/web/src/App.tsx:42:5'],
      ['path', 'README.md'],
    ]);
  });

  test('joins TUI hard-wrapped paths with leading indentation and CJK prefixes', () => {
    const cols = 92;
    const buffer = createMockBuffer(
      [
        {
          text: '    综合对比预览页：~/.gemini/antigravity-cli/brain/02a4de3c-cea1-4b57-b8df-1132160b55e2/scr',
        },
        {
          text: '    atch/showcase.html  |',
        },
        {
          text: '    高清渲染图：~/.gemini/antigravity-cli/brain/02a4de3c-cea1-4b57-b8df-1132160b55e2/scratch',
        },
        {
          text: '    /showcase.png',
        },
        {
          text: '      open',
        },
        {
          text: '      /Users/zexunzhan/.gemini/antigravity-cli/brain/02a4de3c-cea1-4b57-b8df-1132160b55e2/sc',
        },
        {
          text: '      ratch/showcase.html',
        },
        {
          text: '    ~/.gemini/antigravity-cli/brain/02a4de3c-cea1-4b57-b8df-1132160b55e2/scratch/concept-1-r',
        },
        {
          text: '    elay-monolith.svg',
        },
        {
          text: '    • 气质：冷静、精密',
        },
      ],
      cols,
    );

    // Hovering either line 1 or line 2 resolves the full showcase.html path with accurate CJK cell columns
    const line1Links = computeLinksForBufferLine(buffer, 1, cols);
    expect(line1Links).toHaveLength(1);
    expect(line1Links[0].text).toBe(
      '~/.gemini/antigravity-cli/brain/02a4de3c-cea1-4b57-b8df-1132160b55e2/scratch/showcase.html',
    );
    // 4 spaces + 8 CJK chars (16 cells) = 20 -> '~' starts at 1-based column 21
    expect(line1Links[0].range.start).toEqual({ x: 21, y: 1 });
    // 4 spaces + 'atch/showcase.html' (18 chars) -> ends at column 22 on line 2
    expect(line1Links[0].range.end).toEqual({ x: 22, y: 2 });

    const line2Links = computeLinksForBufferLine(buffer, 2, cols);
    expect(line2Links).toHaveLength(1);
    expect(line2Links[0].text).toBe(line1Links[0].text);

    // Line 3 + Line 4: .../scratch + /showcase.png
    const line4Links = computeLinksForBufferLine(buffer, 4, cols);
    expect(line4Links).toHaveLength(1);
    expect(line4Links[0].text).toBe(
      '~/.gemini/antigravity-cli/brain/02a4de3c-cea1-4b57-b8df-1132160b55e2/scratch/showcase.png',
    );

    // Line 6 + Line 7: /Users/.../sc + ratch/showcase.html
    const line6Links = computeLinksForBufferLine(buffer, 6, cols);
    expect(line6Links).toHaveLength(1);
    expect(line6Links[0].text).toBe(
      '/Users/zexunzhan/.gemini/antigravity-cli/brain/02a4de3c-cea1-4b57-b8df-1132160b55e2/scratch/showcase.html',
    );

    // Line 8 + Line 9: .../concept-1-r + elay-monolith.svg (does NOT merge line 10 bullet)
    const line8Links = computeLinksForBufferLine(buffer, 8, cols);
    expect(line8Links).toHaveLength(1);
    expect(line8Links[0].text).toBe(
      '~/.gemini/antigravity-cli/brain/02a4de3c-cea1-4b57-b8df-1132160b55e2/scratch/concept-1-relay-monolith.svg',
    );
  });

  test('joins soft-wrapped URLs and avoids falsely merging separate directory lines', () => {
    const cols = 60;
    const buffer = createMockBuffer(
      [
        { text: 'Visit https://example.com/very/long/documentation/path/with/' },
        { text: 'query?foo=bar&baz=1 now', isWrapped: true },
        { text: '/Users/zexunzhan/tools/muho/packages/core' },
        { text: '/Users/zexunzhan/tools/muho/packages/cli' },
      ],
      cols,
    );

    const urlLinks = computeLinksForBufferLine(buffer, 2, cols);
    expect(urlLinks).toHaveLength(1);
    expect(urlLinks[0].kind).toBe('url');
    expect(urlLinks[0].text).toBe(
      'https://example.com/very/long/documentation/path/with/query?foo=bar&baz=1',
    );

    // Separate absolute directory paths must stay distinct
    const dir1Links = computeLinksForBufferLine(buffer, 3, cols);
    const dir2Links = computeLinksForBufferLine(buffer, 4, cols);
    expect(dir1Links.map((l) => l.text)).toEqual(['/Users/zexunzhan/tools/muho/packages/core']);
    expect(dir2Links.map((l) => l.text)).toEqual(['/Users/zexunzhan/tools/muho/packages/cli']);
  });

  test('validates OSC 8 schemes and platform modifier keys', () => {
    expect(isAllowedOsc8Uri('https://example.com')).toBe(true);
    expect(isAllowedOsc8Uri('file:///Users/me/showcase.html')).toBe(true);
    expect(isAllowedOsc8Uri('vscode://file/tmp/a.ts:10')).toBe(true);
    expect(isAllowedOsc8Uri('javascript:alert(1)')).toBe(false);
    expect(isAllowedOsc8Uri('data:text/html,hi')).toBe(false);

    expect(isLinkOpenModifier({ metaKey: true, ctrlKey: false, altKey: false }, true)).toBe(true);
    expect(isLinkOpenModifier({ metaKey: false, ctrlKey: true, altKey: false }, true)).toBe(false);
    expect(isLinkOpenModifier({ metaKey: false, ctrlKey: true, altKey: false }, false)).toBe(true);
    expect(isLinkOpenModifier({ metaKey: true, ctrlKey: false, altKey: false }, false)).toBe(false);
  });
});
