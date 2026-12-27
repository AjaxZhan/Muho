import { describe, expect, test } from 'bun:test';
import type { IBufferCell, IBufferLine } from '@xterm/xterm';
import { codexDocumentLinks } from './codexDocumentLinks';
import { resolveTerminalPathToMissionFile } from './fileSandbox';
import { terminalHtmlPath } from './openHtml';
import {
  computeLinksForBufferLine,
  computeOsc8LinksForBufferLine,
  detectLinksInText,
  documentLinksInRow,
  documentTitleAtCell,
  isCodexFileLink,
  isAllowedOsc8Uri,
  isLinkOpenModifier,
  type MinimalBuffer,
  type MinimalOsc8Buffer,
  type MinimalOsc8Cell,
  type MinimalOsc8Line,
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
  rows: Array<{ text: string; isWrapped?: boolean; underlined?: boolean }>,
  cols = 96,
): MinimalBuffer {
  const builtLines: IBufferLine[] = rows.map(({ text, isWrapped = false, underlined }) => {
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
        cell.isUnderline = () => underlined && entry.chars ? 1 : 0;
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
  test('recognizes local HTML destinations without treating web and editor URLs as files', () => {
    expect(terminalHtmlPath('C:\\work\\index.html')).toBe('C:\\work\\index.html');
    expect(terminalHtmlPath('file:///D:/work/a%20b.html')).toBe('D:/work/a b.html');
    expect(detectLinksInText('see C:\\work\\src\\main.ts:23')[0]?.text).toBe('C:\\work\\src\\main.ts:23');
    expect(terminalHtmlPath('file://gpu/tmp/%E5%9B%BE%201.HTML#L9')).toBe('/tmp/图 1.HTML');
    expect(terminalHtmlPath('report.htm:12:3')).toBe('report.htm');
    expect(terminalHtmlPath('shared/design.html?preview=1#diagram')).toBe('shared/design.html');
    for (const href of [
      'https://host/demo.html', 'http://localhost:8080/demo.html:12',
      'vscode://file/demo.html', 'javascript:alert.html', '//host/a.htm', '/tmp/a.html.txt',
    ]) {
      expect(terminalHtmlPath(href)).toBeNull();
    }
  });

  test('recovers unique underlined Codex titles from assistant Markdown and respects CJK cells', () => {
    const title = '打开完整 HTML 架构图';
    const message = {
      type: 'assistant' as const,
      lineOffset: 1,
      timestamp: '',
      rawJson: '',
      summary: '[打开完整 **HTML** 架构图](/tmp/design%201.html) [报告](a.html) [报告](b.html)',
    };
    const targets = codexDocumentLinks([
      message, message,
      { ...message, summary: '![图片](image.html) `[示例](example.html)` [网站](https://test/a.html)' },
      { ...message, type: 'user', summary: '[用户输入](prompt.html)' },
    ]);
    expect([...targets]).toEqual([[title, '/tmp/design 1.html']]);
    const buffer = createMockBuffer([{ text: title }, { text: title, underlined: true }]);
    expect(documentLinksInRow(buffer, 1, targets)).toEqual([]);
    expect(documentLinksInRow(buffer, 2, targets)[0]?.range).toEqual({
      start: { x: 1, y: 2 }, end: { x: 20, y: 2 },
    });
  });

  test('routes Codex review directory and table titles to the correct Files scope', () => {
    const root = '/Users/dev/.muho/missions/spaceg-dev/shared/plan-c';
    const targets = codexDocumentLinks([{
      type: 'assistant', lineOffset: 1, timestamp: '', rawJson: '',
      summary: [
        `📁 [打开方案 C 审阅目录](${root}/)`,
        '',
        '| 文件 | 内容 |',
        '| --- | --- |',
        `| [架构总览图](${root}/a%20b.png) | 图片 |`,
        `| [Excalidraw 源文件](file://host${root}/01.excalidraw) | 源文件 |`,
        '| [审阅稿](docs/review.md#L23) | 设计说明 |',
        '[无扩展名](Makefile) [重复](a.md) [重复](b.png)',
        '[网页](https://example.org/a.md) [站内](#intro) [脚本](javascript:alert) [越界](../config)',
      ].join('\n'),
    }]);
    expect([...targets.keys()]).toEqual([
      '打开方案 C 审阅目录', '架构总览图', 'Excalidraw 源文件', '审阅稿', '无扩展名',
    ]);
    const resolve = (text: string) => {
      const buffer = createMockBuffer([{ text, underlined: true }]);
      const [link] = documentLinksInRow(buffer, 1, targets);
      expect(link?.isDocument).toBe(true);
      return resolveTerminalPathToMissionFile({
        rawTarget: link!.text,
        missionId: 'spaceg-dev',
        node: { id: 'worker', workspace: { path: '/src', description: '' } },
      });
    };
    expect(resolve('打开方案 C 审阅目录')).toMatchObject({ scope: 'shared', relPath: 'plan-c' });
    expect(resolve('架构总览图')).toMatchObject({ scope: 'shared', relPath: 'plan-c/a b.png' });
    expect(resolve('Excalidraw 源文件')).toMatchObject({ scope: 'shared', relPath: 'plan-c/01.excalidraw' });
    expect(resolve('审阅稿')).toMatchObject({ scope: 'node:worker', relPath: 'docs/review.md', line: 23 });
  });

  test('distinguishes an underlined literal path from unstyled prompt text', () => {
    const buffer = createMockBuffer([
      { text: 'docs/plan.md', underlined: true },
      { text: 'docs/plan.md' },
    ]);
    expect(computeLinksForBufferLine(buffer, 1, 96)[0]?.isDocument).toBe(true);
    expect(computeLinksForBufferLine(buffer, 2, 96)[0]?.isDocument).toBe(false);
  });

  test('recognizes Chinese Office paths even when the PTY lost link styling', () => {
    const name = '答辩-个人陈述稿.docx';
    const path = `/Users/dev/agent-workspace/方班答辩/output/${name}`;
    const relative = `方班答辩/output/${name}`;
    for (const target of [path, relative, '报告/汇报.PPTX', '附件/数据.xlsx']) {
      expect(detectLinksInText(`文件：${target}。`).map(link => link.text)).toEqual([target]);
      expect(isCodexFileLink({ kind: 'path', target })).toBe(true);
    }
    expect(detectLinksInText(name)[0]?.text).toBe(name);
    expect(isCodexFileLink({ kind: 'path', target: name })).toBe(false);
    expect(isCodexFileLink({ kind: 'path', target: name, isDocument: true })).toBe(true);
    expect(isCodexFileLink({ kind: 'url', target: 'https://host/file.docx' })).toBe(false);
    const buffer = createMockBuffer([
      { text: '/Users/dev/agent-workspace/方班答辩/output/答辩-' },
      { text: '   个人陈述稿.docx' },
    ], 48);
    expect(computeLinksForBufferLine(buffer, 2, 48)[0]?.text).toBe(path);
  });

  test('recovers an underlined Codex title before the session mirror has arrived', () => {
    const title = '下载 Word 版';
    const buffer = createMockBuffer([{ text: title, underlined: true }, { text: title }]);
    expect(documentLinksInRow(buffer, 1, new Map())).toEqual([]);
    expect(documentTitleAtCell(buffer, 1, 1)).toBe(title);
    expect(documentTitleAtCell(buffer, 2, 1)).toBe(title);
    expect(documentTitleAtCell(buffer, 1, 2)).toBeUndefined();
    const path = '/work/答辩/output/个人陈述稿.docx';
    const refreshed = codexDocumentLinks([{
      type: 'assistant', lineOffset: 1, timestamp: '', rawJson: '',
      summary: `[${title}](${path})`,
    }]);
    expect(refreshed.get(documentTitleAtCell(buffer, 2, 1)!)).toBe(path);
  });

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
          text: '    综合对比预览页：~/.gemini/antigravity-cli/brain/00000000-0000-4000-8000-000000000001/scr',
        },
        {
          text: '    atch/showcase.html  |',
        },
        {
          text: '    高清渲染图：~/.gemini/antigravity-cli/brain/00000000-0000-4000-8000-000000000001/scratch',
        },
        {
          text: '    /showcase.png',
        },
        {
          text: '      open',
        },
        {
          text: '      /Users/developer/.gemini/antigravity-cli/brain/00000000-0000-4000-8000-000000000001/sc',
        },
        {
          text: '      ratch/showcase.html',
        },
        {
          text: '    ~/.gemini/antigravity-cli/brain/00000000-0000-4000-8000-000000000001/scratch/concept-1-r',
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
    const l1 = line1Links[0]!;
    expect(l1.text).toBe(
      '~/.gemini/antigravity-cli/brain/00000000-0000-4000-8000-000000000001/scratch/showcase.html',
    );
    // 4 spaces + 8 CJK chars (16 cells) = 20 -> '~' starts at 1-based column 21
    expect(l1.range.start).toEqual({ x: 21, y: 1 });
    // 4 spaces + 'atch/showcase.html' (18 chars) -> ends at column 22 on line 2
    expect(l1.range.end).toEqual({ x: 22, y: 2 });
    expect(l1.segments).toEqual([
      { y: 1, xStart: 21, xEnd: 92 },
      { y: 2, xStart: 5, xEnd: 22 },
    ]);

    const line2Links = computeLinksForBufferLine(buffer, 2, cols);
    expect(line2Links).toHaveLength(1);
    expect(line2Links[0]!.text).toBe(l1.text);

    // Line 3 + Line 4: .../scratch + /showcase.png
    const line4Links = computeLinksForBufferLine(buffer, 4, cols);
    expect(line4Links).toHaveLength(1);
    expect(line4Links[0]!.text).toBe(
      '~/.gemini/antigravity-cli/brain/00000000-0000-4000-8000-000000000001/scratch/showcase.png',
    );

    // Line 6 + Line 7: /Users/.../sc + ratch/showcase.html
    const line6Links = computeLinksForBufferLine(buffer, 6, cols);
    expect(line6Links).toHaveLength(1);
    expect(line6Links[0]!.text).toBe(
      '/Users/developer/.gemini/antigravity-cli/brain/00000000-0000-4000-8000-000000000001/scratch/showcase.html',
    );

    // Line 8 + Line 9: .../concept-1-r + elay-monolith.svg (does NOT merge line 10 bullet)
    const line8Links = computeLinksForBufferLine(buffer, 8, cols);
    expect(line8Links).toHaveLength(1);
    expect(line8Links[0]!.text).toBe(
      '~/.gemini/antigravity-cli/brain/00000000-0000-4000-8000-000000000001/scratch/concept-1-relay-monolith.svg',
    );
  });

  test('joins soft-wrapped URLs and avoids falsely merging separate directory lines', () => {
    const cols = 60;
    const buffer = createMockBuffer(
      [
        { text: 'Visit https://example.com/very/long/documentation/path/with/' },
        { text: 'query?foo=bar&baz=1 now', isWrapped: true },
        { text: '/Users/developer/tools/muho/packages/core' },
        { text: '/Users/developer/tools/muho/packages/cli' },
      ],
      cols,
    );

    const urlLinks = computeLinksForBufferLine(buffer, 2, cols);
    expect(urlLinks).toHaveLength(1);
    expect(urlLinks[0]!.kind).toBe('url');
    expect(urlLinks[0]!.text).toBe(
      'https://example.com/very/long/documentation/path/with/query?foo=bar&baz=1',
    );

    // Separate absolute directory paths must stay distinct
    const dir1Links = computeLinksForBufferLine(buffer, 3, cols);
    const dir2Links = computeLinksForBufferLine(buffer, 4, cols);
    expect(dir1Links.map((l) => l.text)).toEqual(['/Users/developer/tools/muho/packages/core']);
    expect(dir2Links.map((l) => l.text)).toEqual(['/Users/developer/tools/muho/packages/cli']);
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

  test('merges multi-line OSC 8 hyperlinks across indented wrapped rows with exact per-line segments', () => {
    type CellEntry = { chars: string; width: number; urlId: number };
    const showcaseUri =
      'file:///Users/developer/.gemini/antigravity-cli/brain/00000000-0000-4000-8000-000000000001/scratch/showcase-topo.html';
    const uriMap = new Map<number, string>([
      [1, showcaseUri],
      [2, showcaseUri],
      [3, 'https://example.com/same-url'],
    ]);

    const makeOscRow = (spans: Array<{ text: string; urlId?: number }>): MinimalOsc8Line => {
      const cells: CellEntry[] = [];
      for (const span of spans) {
        const urlId = span.urlId ?? 0;
        for (const ch of span.text) {
          const width = isWideChar(ch) ? 2 : 1;
          cells.push({ chars: ch, width, urlId });
          if (width === 2) {
            cells.push({ chars: '', width: 0, urlId });
          }
        }
      }
      const trimmedLen = cells.length;
      while (cells.length < 120) {
        cells.push({ chars: '', width: 1, urlId: 0 });
      }
      return {
        length: cells.length,
        getTrimmedLength: () => trimmedLen,
        hasContent: (col) => Boolean(cells[col]?.chars),
        loadCell(col, target) {
          const e = cells[col] ?? { chars: '', width: 1, urlId: 0 };
          const mutable = target as MockOscCell;
          mutable._chars = e.chars;
          mutable._width = e.width;
          mutable.extended = { urlId: e.urlId };
        },
      };
    };

    type MockOscCell = MinimalOsc8Cell & { _chars: string; _width: number };
    const createOscCell = (): MockOscCell => {
      const cell: MockOscCell = {
        _chars: '',
        _width: 1,
        extended: { urlId: 0 },
        hasExtendedAttrs: () => Boolean(cell.extended?.urlId),
        getChars: () => cell._chars,
        getWidth: () => cell._width,
      };
      return cell;
    };

    const rows: MinimalOsc8Line[] = [
      makeOscRow([{ text: '  打开' }]),
      // Row 2 (1-based): indented OSC 8 link (urlId 1) ending at column 90 inside a 120-col pane
      makeOscRow([
        { text: '  ' },
        {
          text: '~/.gemini/antigravity-cli/brain/00000000-0000-4000-8000-000000000001/scratch/showcase-to',
          urlId: 1,
        },
      ]),
      // Row 3 (1-based): indented continuation with separate urlId 2 (same URI!) followed by CJK text
      makeOscRow([
        { text: '  ' },
        { text: 'po.html', urlId: 2 },
        { text: ' 看看，选定一版' },
      ]),
      // Row 4 & 5: two separate list items with the same URL should NOT merge because row 4 has trailing text & row 5 has bullet prefix
      makeOscRow([
        { text: '  • ' },
        { text: 'item1', urlId: 3 },
        { text: ' trailing' },
      ]),
      makeOscRow([
        { text: '  • ' },
        { text: 'item2', urlId: 3 },
      ]),
    ];

    const oscBuffer: MinimalOsc8Buffer = {
      length: rows.length,
      getLine: (r) => rows[r],
      getUriById: (id) => uriMap.get(id),
      createCell: createOscCell,
    };

    const fromRow2 = computeOsc8LinksForBufferLine(oscBuffer, 2);
    const fromRow3 = computeOsc8LinksForBufferLine(oscBuffer, 3);
    expect(fromRow2).toHaveLength(1);
    expect(fromRow3).toHaveLength(1);
    expect(fromRow2[0]).toEqual(fromRow3[0]);
    const r2 = fromRow2[0]!;
    expect(r2.kind).toBe('path');
    expect(r2.text).toBe(showcaseUri);
    expect(r2.range).toEqual({
      start: { x: 3, y: 2 },
      end: { x: 9, y: 3 },
    });
    expect(r2.segments).toEqual([
      { y: 2, xStart: 3, xEnd: 90 },
      { y: 3, xStart: 3, xEnd: 9 },
    ]);

    const fromRow4 = computeOsc8LinksForBufferLine(oscBuffer, 4);
    const fromRow5 = computeOsc8LinksForBufferLine(oscBuffer, 5);
    expect(fromRow4[0]!.segments).toEqual([{ y: 4, xStart: 5, xEnd: 9 }]);
    expect(fromRow5[0]!.segments).toEqual([{ y: 5, xStart: 5, xEnd: 9 }]);
  });
});
