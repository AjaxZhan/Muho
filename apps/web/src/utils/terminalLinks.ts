import type {
  IBuffer,
  IBufferCell,
  IBufferLine,
  IBufferRange,
  ILink,
  ILinkProvider,
  Terminal,
} from '@xterm/xterm';

export interface LinkLineSegment {
  /** 1-based buffer row index */
  y: number;
  /** 1-based inclusive start column */
  xStart: number;
  /** 1-based inclusive end column */
  xEnd: number;
}

export interface LinkCellPosition {
  xStart: number;
  xEnd: number;
  y: number;
}

export interface ExtractedBufferLine {
  rowIndex: number;
  isWrapped: boolean;
  text: string;
  positions: LinkCellPosition[];
  leadingSpaces: number;
  trimmedEndCol: number;
}

export interface DetectedTextLink {
  kind: 'url' | 'path';
  text: string;
  start: number;
  end: number;
}

export interface ResolvedBufferLink {
  kind: 'url' | 'path';
  /** The TUI underlined a document title or a literal path. */
  isDocument?: boolean;
  text: string;
  fallbackTarget?: string;
  range: IBufferRange;
  segments: LinkLineSegment[];
}

export type MinimalBuffer = Pick<IBuffer, 'length' | 'getLine' | 'getNullCell'>;

export interface MinimalOsc8Cell {
  hasExtendedAttrs(): boolean;
  extended?: { urlId?: number };
  getChars(): string;
  getWidth(): number;
}

export interface MinimalOsc8Line {
  length: number;
  getTrimmedLength(): number;
  hasContent(col: number): boolean;
  loadCell(col: number, cell: MinimalOsc8Cell): void;
}

export interface MinimalOsc8Buffer {
  length: number;
  getLine(rowIndex: number): MinimalOsc8Line | undefined;
  getUriById(urlId: number): string | undefined;
  createCell(): MinimalOsc8Cell;
}

const ALLOWED_URI_PROTOCOLS = new Set([
  'http:',
  'https:',
  'file:',
  'mailto:',
  'vscode:',
  'cursor:',
]);

const KNOWN_FILE_EXT_RE =
  /\.(?:html?|tsx?|jsx?|mjs|cjs|json|jsonc|md|mdx|css|scss|sass|less|py|rs|go|java|kt|swift|c|cc|cpp|h|hpp|sh|zsh|bash|fish|ya?ml|toml|ini|conf|cfg|xml|svg|png|jpe?g|webp|gif|bmp|ico|pdf|docx?|xlsx?|pptx?|csv|tsv|sql|txt|log|env|lock|diff|patch|dockerfile|makefile)(?::\d+(?::\d+|-\d+)?|#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?)?$/i;

const ROOT_DIR_PREFIX_RE =
  /^\/(?:Users|home|tmp|var|etc|opt|usr|Applications|Volumes|private|System|Library|root|mnt|srv|bin|sbin|dev|proc)\b/;

const EXPLICIT_URL_RE =
  /(?:https?:\/\/|file:\/\/|vscode:\/\/|cursor:\/\/|mailto:)[^\s"'<>`│╭╮╰╯┌┐└┘├┤─═]+/gi;

const PATH_PRECEDING_CHAR_RE = /^$|^[\s"'`([{<:;,=：，。；！？（）【】「」《》—–·•]$/;

const FILE_PATH_RE = new RegExp(
  [
    // Drive-qualified paths with either native or Git for Windows separators.
    /(?:[a-zA-Z]:[\\/][^\s"'<>`()[\]{}│╭╮╰╯┌┐└┘├┤─═，。；：！？（）【】「」《》]+)/.source,
    // Home-relative path: ~/...
    String.raw`(?:~\/[^\s"'<>` + '`' + String.raw`()[\]{}│╭╮╰╯┌┐└┘├┤─═，。；：！？（）【】「」《》]+)`,
    // Explicit relative path: ./foo or ../bar
    String.raw`(?:\.\.?\/[^\s"'<>` + '`' + String.raw`()[\]{}│╭╮╰╯┌┐└┘├┤─═，。；：！？（）【】「」《》]+)`,
    // Unix absolute path: at least two segments (/a/b) or root file (/foo.ext or /.env)
    String.raw`(?:\/(?:[\p{L}\p{M}\p{N}._@+\-~]+\/[\p{L}\p{M}\p{N}._@+\-~/%:=#]*|\.[\p{L}\p{M}\p{N}._-]+|[A-Za-z0-9._@+\-]+\.[A-Za-z0-9]{1,8}(?::\d+(?::\d+|-\d+)?|#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?)?))`,
    // Workspace-relative path with directory + file extension or :line suffix: src/app.ts:42
    String.raw`(?:[\p{L}\p{M}\p{N}._@\-]+(?:\/[\p{L}\p{M}\p{N}._@\-]+)+(?:\.[A-Za-z0-9]{1,8})?(?::\d+(?::\d+|-\d+)?|#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?)?)`,
    // Bare filename with known file extension: showcase.html, README.md, app.ts:12
    String.raw`(?:[\p{L}\p{M}\p{N}._@\-]+\.(?:html?|tsx?|jsx?|mjs|cjs|json|jsonc|md|mdx|css|scss|sass|less|py|rs|go|java|kt|swift|c|cc|cpp|h|hpp|sh|zsh|bash|fish|ya?ml|toml|ini|conf|cfg|xml|svg|png|jpe?g|webp|gif|bmp|ico|pdf|docx?|xlsx?|pptx?|csv|tsv|sql|txt|log|env|lock|diff|patch)(?::\d+(?::\d+|-\d+)?|#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?)?)`,
  ].join('|'),
  'gu',
);

const TRAILING_PUNCT_RE = /[.,;!?'"`。，；：！？）】」》]+$/;
const OPENING_TO_CLOSING: Record<string, string> = {
  '(': ')',
  '[': ']',
  '{': '}',
  '<': '>',
};

export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

export function isLinkOpenModifier(
  ev: Pick<MouseEvent, 'metaKey' | 'ctrlKey' | 'altKey'>,
  isMac = isMacPlatform(),
): boolean {
  if (isMac) {
    return Boolean(ev.metaKey && !ev.ctrlKey && !ev.altKey);
  }
  return Boolean(ev.ctrlKey && !ev.metaKey && !ev.altKey);
}

export function isAllowedOsc8Uri(uri: string): boolean {
  try {
    const parsed = new URL(uri.trim());
    return ALLOWED_URI_PROTOCOLS.has(parsed.protocol.toLowerCase());
  } catch {
    return false;
  }
}

export function formatLinkDisplay(target: string): string {
  const trimmed = target.trim();
  if (/^file:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      return decodeURIComponent(parsed.pathname);
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

function trimLinkBoundaries(raw: string): { value: string; trimmedEndCount: number } {
  let value = raw;
  let trimmedEndCount = 0;

  while (value.length > 0) {
    const punctMatch = value.match(TRAILING_PUNCT_RE);
    if (punctMatch) {
      value = value.slice(0, -punctMatch[0].length);
      trimmedEndCount += punctMatch[0].length;
      continue;
    }

    const lastChar = value[value.length - 1];
    if (lastChar === ':' && !value.endsWith('://')) {
      value = value.slice(0, -1);
      trimmedEndCount += 1;
      continue;
    }

    const matchingOpen = Object.entries(OPENING_TO_CLOSING).find(
      ([, close]) => close === lastChar,
    )?.[0];
    if (matchingOpen) {
      let openCount = 0;
      let closeCount = 0;
      for (const ch of value) {
        if (ch === matchingOpen) openCount += 1;
        else if (ch === lastChar) closeCount += 1;
      }
      if (closeCount > openCount) {
        value = value.slice(0, -1);
        trimmedEndCount += 1;
        continue;
      }
    }

    break;
  }

  return { value, trimmedEndCount };
}

function isValidUrlMatch(candidate: string): boolean {
  try {
    const parsed = new URL(candidate);
    if (!ALLOWED_URI_PROTOCOLS.has(parsed.protocol.toLowerCase())) return false;
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return Boolean(parsed.hostname);
    }
    return true;
  } catch {
    return false;
  }
}

function looksLikeValidRelativePath(candidate: string): boolean {
  if (/^\d+(?:\/\d+)+$/.test(candidate)) return false;
  if (/^v?\d+(?:\.\d+)*\/v?\d+(?:\.\d+)*$/i.test(candidate)) return false;
  const lastSeg = candidate.split('/').pop() ?? '';
  if (!lastSeg) return false;
  if (/(?::\d+(?::\d+|-\d+)?|#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?)$/i.test(lastSeg)) return true;
  if (/\.[A-Za-z0-9]{1,8}$/.test(lastSeg)) return true;
  return false;
}

export function detectLinksInText(text: string): DetectedTextLink[] {
  const results: DetectedTextLink[] = [];
  const occupied: Array<[number, number]> = [];

  const overlapsOccupied = (start: number, end: number) =>
    occupied.some(([s, e]) => start < e && end > s);

  EXPLICIT_URL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = EXPLICIT_URL_RE.exec(text)) !== null) {
    const raw = match[0];
    const start = match.index;
    const { value } = trimLinkBoundaries(raw);
    if (!value || !isValidUrlMatch(value)) continue;
    const end = start + value.length;
    results.push({ kind: 'url', text: value, start, end });
    occupied.push([start, end]);
  }

  FILE_PATH_RE.lastIndex = 0;
  while ((match = FILE_PATH_RE.exec(text)) !== null) {
    const raw = match[0];
    const start = match.index;
    const prevChar = start > 0 ? (text[start - 1] ?? '') : '';
    if (!PATH_PRECEDING_CHAR_RE.test(prevChar)) continue;
    if (raw.startsWith('/') && prevChar === '/') continue;

    const { value } = trimLinkBoundaries(raw);
    if (!value || value.length < 2) continue;
    const end = start + value.length;
    if (overlapsOccupied(start, end)) continue;

    if (
      !/^[a-z]:[\\/]/i.test(value) &&
      !value.startsWith('~/') &&
      !value.startsWith('/') &&
      !value.startsWith('./') &&
      !value.startsWith('../')
    ) {
      if (value.includes('/')) {
        if (!looksLikeValidRelativePath(value)) continue;
      } else if (!KNOWN_FILE_EXT_RE.test(value)) {
        continue;
      }
      if (prevChar === '.') continue;
    }

    if (value === '/' || value === '~/' || value === './' || value === '../') continue;

    const nextChar = end < text.length ? text[end] : '';
    if (nextChar && /[\p{L}\p{M}\p{N}_]/u.test(nextChar)) continue;

    results.push({ kind: 'path', text: value, start, end });
    occupied.push([start, end]);
  }

  results.sort((a, b) => a.start - b.start);
  return results;
}

export function extractBufferLineInfo(
  buffer: MinimalBuffer,
  rowIndex: number,
  reusableCell?: IBufferCell,
): ExtractedBufferLine | null {
  if (rowIndex < 0 || rowIndex >= buffer.length) return null;
  const line: IBufferLine | undefined = buffer.getLine(rowIndex);
  if (!line) return null;

  const cell = reusableCell ?? buffer.getNullCell();
  let lastNonSpaceCol = -1;
  let trimmedEndCol = 0;

  for (let col = 0; col < line.length; col += 1) {
    line.getCell(col, cell);
    const width = cell.getWidth();
    if (width === 0) continue;
    const chars = cell.getChars();
    if (chars && chars !== ' ') {
      lastNonSpaceCol = col;
      trimmedEndCol = col + width;
    }
  }

  if (lastNonSpaceCol < 0) {
    return {
      rowIndex,
      isWrapped: line.isWrapped,
      text: '',
      positions: [],
      leadingSpaces: 0,
      trimmedEndCol: 0,
    };
  }

  let text = '';
  const positions: LinkCellPosition[] = [];
  for (let col = 0; col <= lastNonSpaceCol; col += 1) {
    line.getCell(col, cell);
    const width = cell.getWidth();
    if (width === 0) continue;
    const chars = cell.getChars() || ' ';
    text += chars;
    for (let i = 0; i < chars.length; i += 1) {
      positions.push({
        xStart: col + 1,
        xEnd: col + width,
        y: rowIndex + 1,
      });
    }
  }

  let leadingSpaces = 0;
  while (leadingSpaces < text.length && text[leadingSpaces] === ' ') {
    leadingSpaces += 1;
  }

  return {
    rowIndex,
    isWrapped: line.isWrapped,
    text,
    positions,
    leadingSpaces,
    trimmedEndCol,
  };
}

function extractTrailingLinkToken(lineText: string): string {
  const parts = lineText.split(/[\s"'`()[\]{}<>：，。；！？（）【】「」《》—–]+/);
  return parts[parts.length - 1] ?? '';
}

function extractLeadingContinuationToken(trimmedLine: string): string {
  const match = trimmedLine.match(
    /^([^\s"'`()[\]{}<>：，。；！？（）【】「」《》|│╭╮╰╯┌┐└┘├┤─═]+)/,
  );
  return match?.[1] ?? '';
}

export function canHardWrapJoin(
  prev: ExtractedBufferLine,
  next: ExtractedBufferLine,
  cols: number,
): boolean {
  if (!prev.text || !next.text || next.isWrapped) return false;
  if (next.leadingSpaces > 16) return false;

  const prevTail = extractTrailingLinkToken(prev.text);
  if (!prevTail || prevTail.length < 4) return false;
  if (/[,;!?。，；]$/.test(prevTail)) return false;

  const isUrlTail = /^(?:https?:\/\/|file:\/\/|vscode:\/\/|cursor:\/\/|mailto:)/i.test(prevTail);
  const isPathTail =
    !isUrlTail &&
    (/^(?:~\/|\/|\.\.?\/)/.test(prevTail) ||
      (prevTail.includes('/') && /^[\p{L}\p{M}\p{N}._@+\-~/%:=#]+$/u.test(prevTail)));
  if (!isUrlTail && !isPathTail) return false;

  const nextTrimmed = next.text.slice(next.leadingSpaces);
  if (!nextTrimmed) return false;
  if (/^(?:[-*•◦▪‣>#+]\s|[•◦▪‣│╭╮╰╯┌┐└┘├┤─═]|\d+\.\s)/.test(nextTrimmed)) return false;

  const nextFirst = extractLeadingContinuationToken(nextTrimmed);
  if (!nextFirst) return false;
  if (/^(?:https?:\/\/|file:\/\/|mailto:|vscode:\/\/|cursor:\/\/|~\/|\.\.?\/)/i.test(nextFirst)) {
    return false;
  }

  const cleanedNextFirst = trimLinkBoundaries(nextFirst).value;
  if (!cleanedNextFirst) return false;
  if (!/^[\p{L}\p{M}\p{N}._~:/?#[\]@!$&'()*+,;=%-]+$/u.test(cleanedNextFirst)) return false;

  const nearRightEdge = prev.trimmedEndCol >= Math.max(24, cols - 18);

  if (cleanedNextFirst.startsWith('/')) {
    if (prevTail.endsWith('/')) return false;
    if (ROOT_DIR_PREFIX_RE.test(cleanedNextFirst)) return false;
    const slashCount = (cleanedNextFirst.match(/\//g) ?? []).length;
    if (!nearRightEdge && slashCount >= 2) return false;
  }

  const nextHasPathOrExt =
    cleanedNextFirst.includes('/') || KNOWN_FILE_EXT_RE.test(cleanedNextFirst);

  if (isUrlTail) {
    const nextStartsWithUrlContinue = /^[/?#&=:%]/.test(cleanedNextFirst);
    return (
      nearRightEdge ||
      (prevTail.length >= 24 && (nextHasPathOrExt || nextStartsWithUrlContinue))
    );
  }

  const prevEndsWithExt = KNOWN_FILE_EXT_RE.test(prevTail);
  if (prevEndsWithExt) {
    return nearRightEdge && /^[:#]/.test(cleanedNextFirst);
  }

  if (nearRightEdge && (nextHasPathOrExt || /^[A-Za-z0-9._-]+$/.test(cleanedNextFirst))) {
    return true;
  }
  if (prevTail.length >= 18 && nextHasPathOrExt) {
    return true;
  }
  // Constrained-width TUI (e.g. 88-col content inside a 140-col pane) wrapping a long path mid-segment
  if (
    prevTail.length >= 24 &&
    prev.trimmedEndCol >= 50 &&
    /^[A-Za-z0-9._-]+$/.test(cleanedNextFirst) &&
    !cleanedNextFirst.startsWith('.')
  ) {
    return true;
  }

  return false;
}

function buildLineSegmentsFromPositions(
  positions: LinkCellPosition[],
  startIdx: number,
  endExclusive: number,
): LinkLineSegment[] {
  const segments: LinkLineSegment[] = [];
  for (let i = startIdx; i < endExclusive; i += 1) {
    const pos = positions[i];
    if (!pos) continue;
    const last = segments[segments.length - 1];
    if (last && last.y === pos.y) {
      last.xStart = Math.min(last.xStart, pos.xStart);
      last.xEnd = Math.max(last.xEnd, pos.xEnd);
    } else {
      segments.push({ y: pos.y, xStart: pos.xStart, xEnd: pos.xEnd });
    }
  }
  return segments;
}

export function computeLinksForBufferLine(
  buffer: MinimalBuffer,
  bufferLineNumber: number,
  cols: number,
): ResolvedBufferLink[] {
  const targetRow = bufferLineNumber - 1;
  const reusableCell = buffer.getNullCell();
  const centerLine = extractBufferLineInfo(buffer, targetRow, reusableCell);
  if (!centerLine || !centerLine.text) return [];

  const maxWalkLines = 4;
  const maxWindowChars = 2048;

  interface WindowSegment {
    line: ExtractedBufferLine;
    skipLeading: number;
    joinedByHardWrap: boolean;
  }

  const segments: WindowSegment[] = [
    { line: centerLine, skipLeading: 0, joinedByHardWrap: false },
  ];

  let backChars = centerLine.text.length;
  let current = centerLine;
  for (let step = 0; step < maxWalkLines && backChars < maxWindowChars; step += 1) {
    const prevRow = current.rowIndex - 1;
    if (prevRow < 0) break;
    const prev = extractBufferLineInfo(buffer, prevRow, reusableCell);
    if (!prev || !prev.text) break;

    if (current.isWrapped) {
      segments.unshift({ line: prev, skipLeading: 0, joinedByHardWrap: false });
      backChars += prev.text.length;
      current = prev;
      continue;
    }

    if (canHardWrapJoin(prev, current, cols)) {
      const headSeg = segments[0];
      if (headSeg) {
        headSeg.skipLeading = current.leadingSpaces;
        headSeg.joinedByHardWrap = true;
      }
      segments.unshift({ line: prev, skipLeading: 0, joinedByHardWrap: false });
      backChars += prev.text.length;
      current = prev;
      continue;
    }

    break;
  }

  let fwdChars = backChars;
  current = centerLine;
  for (let step = 0; step < maxWalkLines && fwdChars < maxWindowChars; step += 1) {
    const currentSeg = segments[segments.length - 1];
    if (currentSeg?.joinedByHardWrap) {
      const restAfterIndent = current.text.slice(currentSeg.skipLeading);
      if (/\s/.test(restAfterIndent)) break;
    }

    const nextRow = current.rowIndex + 1;
    if (nextRow >= buffer.length) break;
    const next = extractBufferLineInfo(buffer, nextRow, reusableCell);
    if (!next || !next.text) break;

    if (next.isWrapped) {
      segments.push({ line: next, skipLeading: 0, joinedByHardWrap: false });
      fwdChars += next.text.length;
      current = next;
      continue;
    }

    if (canHardWrapJoin(current, next, cols)) {
      segments.push({
        line: next,
        skipLeading: next.leadingSpaces,
        joinedByHardWrap: true,
      });
      fwdChars += next.text.length;
      current = next;
      continue;
    }

    break;
  }

  let combinedText = '';
  const combinedPositions: LinkCellPosition[] = [];
  const hardWrapCharOffsets: number[] = [];

  for (const seg of segments) {
    if (seg.joinedByHardWrap) {
      hardWrapCharOffsets.push(combinedText.length);
    }
    const sliceText = seg.skipLeading > 0 ? seg.line.text.slice(seg.skipLeading) : seg.line.text;
    const slicePos =
      seg.skipLeading > 0 ? seg.line.positions.slice(seg.skipLeading) : seg.line.positions;
    combinedText += sliceText;
    for (const pos of slicePos) {
      combinedPositions.push(pos);
    }
  }

  const detected = detectLinksInText(combinedText);
  if (detected.length === 0) return [];

  let singleLineLinks: DetectedTextLink[] | null = null;
  const resolved: ResolvedBufferLink[] = [];

  for (const item of detected) {
    const startPos = combinedPositions[item.start];
    const endPos = combinedPositions[item.end - 1];
    if (!startPos || !endPos) continue;
    if (startPos.y > bufferLineNumber || endPos.y < bufferLineNumber) continue;
    const lineSegments = buildLineSegmentsFromPositions(combinedPositions, item.start, item.end);
    if (lineSegments.length === 0) continue;

    const crossedHardWrap = hardWrapCharOffsets.some(
      (offset) => offset > item.start && offset < item.end,
    );

    let fallbackTarget: string | undefined;
    if (crossedHardWrap && item.kind === 'path') {
      if (singleLineLinks === null) {
        singleLineLinks = detectLinksInText(centerLine.text);
      }
      const centerMatch = singleLineLinks.find((single) => {
        const sPos = centerLine.positions[single.start];
        const ePos = centerLine.positions[single.end - 1];
        if (!sPos || !ePos) return false;
        const startInRange = startPos.y < bufferLineNumber ? 1 : startPos.xStart;
        const endInRange = endPos.y > bufferLineNumber ? cols : endPos.xEnd;
        return sPos.xStart <= endInRange && ePos.xEnd >= startInRange;
      });
      if (centerMatch && centerMatch.text !== item.text) {
        fallbackTarget = centerMatch.text;
      }
    }

    resolved.push({
      kind: item.kind,
      isDocument: item.kind === 'path' &&
        Boolean(buffer.getLine(startPos.y - 1)?.getCell(startPos.xStart - 1)?.isUnderline()),
      text: item.text,
      fallbackTarget,
      range: {
        start: { x: startPos.xStart, y: startPos.y },
        end: { x: endPos.xEnd, y: endPos.y },
      },
      segments: lineSegments,
    });
  }

  return resolved;
}

interface ScannedOsc8Segment {
  rowIndex: number;
  startCol: number;
  endCol: number;
  urlId: number;
  uri: string;
  isAtLineStart: boolean;
  isAtLineEnd: boolean;
}

function scanOsc8SegmentsInRow(
  oscBuffer: MinimalOsc8Buffer,
  rowIndex: number,
  cell: MinimalOsc8Cell,
): ScannedOsc8Segment[] {
  if (rowIndex < 0 || rowIndex >= oscBuffer.length) return [];
  const line = oscBuffer.getLine(rowIndex);
  if (!line) return [];

  const trimmedLen = line.getTrimmedLength();
  if (trimmedLen <= 0) return [];

  let firstNonSpaceCol = -1;
  let lastNonSpaceCol = -1;

  interface RawRun {
    startCol: number;
    endCol: number;
    urlId: number;
    uri: string;
  }
  const runs: RawRun[] = [];
  let activeRun: RawRun | null = null;

  for (let col = 0; col < trimmedLen; col += 1) {
    line.loadCell(col, cell);
    const width = cell.getWidth();
    if (width === 0) {
      // Trailing half of a wide character; extend active run end column if it owns col - 1
      if (activeRun && activeRun.endCol === col - 1) {
        activeRun.endCol = col;
      }
      continue;
    }
    const chars = cell.getChars();
    const isNonSpace = Boolean(chars && chars !== ' ');
    if (isNonSpace) {
      if (firstNonSpaceCol === -1) firstNonSpaceCol = col;
      lastNonSpaceCol = col + width - 1;
    }

    const urlId = cell.hasExtendedAttrs() ? (cell.extended?.urlId ?? 0) : 0;
    if (urlId) {
      const uri = oscBuffer.getUriById(urlId);
      if (uri) {
        const endCol = col + width - 1;
        if (activeRun && activeRun.uri === uri) {
          activeRun.endCol = endCol;
        } else {
          if (activeRun) runs.push(activeRun);
          activeRun = { startCol: col, endCol, urlId, uri };
        }
        continue;
      }
    }

    if (activeRun) {
      runs.push(activeRun);
      activeRun = null;
    }
  }
  if (activeRun) runs.push(activeRun);

  if (runs.length === 0 || firstNonSpaceCol === -1) return [];

  return runs.map((run) => ({
    rowIndex,
    startCol: run.startCol,
    endCol: run.endCol,
    urlId: run.urlId,
    uri: run.uri,
    isAtLineStart: run.startCol <= firstNonSpaceCol,
    isAtLineEnd: run.endCol >= lastNonSpaceCol,
  }));
}

export function computeOsc8LinksForBufferLine(
  oscBuffer: MinimalOsc8Buffer,
  bufferLineNumber: number,
): ResolvedBufferLink[] {
  const targetRow = bufferLineNumber - 1;
  const cell = oscBuffer.createCell();
  const rowCache = new Map<number, ScannedOsc8Segment[]>();
  const getRowSegments = (row: number) => {
    let cached = rowCache.get(row);
    if (!cached) {
      cached = scanOsc8SegmentsInRow(oscBuffer, row, cell);
      rowCache.set(row, cached);
    }
    return cached;
  };

  const centerSegments = getRowSegments(targetRow);
  if (centerSegments.length === 0) return [];

  const maxWalkLines = 8;
  const results: ResolvedBufferLink[] = [];

  for (const seg of centerSegments) {
    if (!isAllowedOsc8Uri(seg.uri)) continue;
    const chain: ScannedOsc8Segment[] = [seg];

    // Walk upward while current top segment begins at line start and previous row ends with same URI
    let top = seg;
    for (let step = 0; step < maxWalkLines && top.isAtLineStart; step += 1) {
      const prevRow = top.rowIndex - 1;
      if (prevRow < 0) break;
      const prevSegments = getRowSegments(prevRow);
      const prevLast = prevSegments[prevSegments.length - 1];
      if (!prevLast || !prevLast.isAtLineEnd || prevLast.uri !== seg.uri) break;
      chain.unshift(prevLast);
      top = prevLast;
    }

    // Walk downward while current bottom segment reaches line end and next row starts with same URI
    let bottom = seg;
    for (let step = 0; step < maxWalkLines && bottom.isAtLineEnd; step += 1) {
      const nextRow = bottom.rowIndex + 1;
      if (nextRow >= oscBuffer.length) break;
      const nextSegments = getRowSegments(nextRow);
      const nextFirst = nextSegments[0];
      if (!nextFirst || !nextFirst.isAtLineStart || nextFirst.uri !== seg.uri) break;
      chain.push(nextFirst);
      bottom = nextFirst;
    }

    const segments: LinkLineSegment[] = chain.map((part) => ({
      y: part.rowIndex + 1,
      xStart: part.startCol + 1,
      xEnd: part.endCol + 1,
    }));
    const first = segments[0];
    const last = segments[segments.length - 1];
    if (!first || !last) continue;
    results.push({
      kind: /^file:/i.test(seg.uri) ? 'path' : 'url',
      text: seg.uri,
      range: {
        start: { x: first.xStart, y: first.y },
        end: { x: last.xEnd, y: last.y },
      },
      segments,
    });
  }

  return results;
}

export interface ActiveHoverLinkInfo {
  isDocument?: boolean;
  kind: 'url' | 'path';
  target: string;
  fallbackTarget?: string;
  display: string;
  segments: LinkLineSegment[];
  isOsc8: boolean;
  link?: ILink;
}

/** xterm reports wide glyphs in two cells. Retain both columns for hit testing. */
function underlinedSpans(buffer: MinimalBuffer, row: number) {
  const spans: Array<{ title: string; start: number; end: number }> = [];
  const line = buffer.getLine(row - 1);
  if (!line) return spans;
  const cell = buffer.getNullCell();
  let start = -1;
  let text = '';
  for (let col = 0; col <= line.length; col++) {
    if (col < line.length && line.getCell(col, cell)) {
      if (cell.getWidth() === 0) continue;
      if (cell.isUnderline()) {
        if (start === -1) start = col;
        text += cell.getChars() || ' ';
        continue;
      }
    }
    if (start === -1) continue;
    spans.push({ title: text.trim().replace(/\s+/g, ' '), start: start + 1, end: col });
    start = -1;
    text = '';
  }
  return spans;
}

export function documentTitleAtCell(buffer: MinimalBuffer, x: number, y: number) {
  return underlinedSpans(buffer, y).find(span => x >= span.start && x <= span.end)?.title;
}

// Some PTY snapshots retain the visible path but drop OSC 8 and styling.
// Require a directory component for unstyled text to avoid stealing clicks
// from the Codex composer when the user is editing a bare filename.
export function isCodexFileLink(link: Pick<ActiveHoverLinkInfo, 'kind' | 'target' | 'isDocument'>): boolean {
  if (/^file:\/\//i.test(link.target)) return true;
  if (link.kind !== 'path') return false;
  return Boolean(link.isDocument || (/[\\/]/.test(link.target) && KNOWN_FILE_EXT_RE.test(link.target)));
}

export function documentLinksInRow(
  buffer: MinimalBuffer,
  row: number,
  targets: ReadonlyMap<string, string>,
): ResolvedBufferLink[] {
  if (!targets.size) return [];
  const links: ResolvedBufferLink[] = [];
  for (const { title, start, end } of underlinedSpans(buffer, row)) {
    const target = targets.get(title);
    if (target) {
      links.push({
        kind: 'path',
        isDocument: true,
        text: target,
        range: { start: { x: start, y: row }, end: { x: end, y: row } },
        segments: [{ xStart: start, xEnd: end, y: row }],
      });
    }
  }
  return links;
}

export interface CreateTerminalLinkProviderOptions {
  getDocumentLinks?: () => ReadonlyMap<string, string>;
  getBuffer: () => MinimalBuffer;
  getCols: () => number;
  isModifierHeld: () => boolean;
  onActivate: (
    event: MouseEvent,
    info: { kind: 'url' | 'path'; target: string; fallbackTarget?: string },
  ) => void;
  onHover: (event: MouseEvent, info: ActiveHoverLinkInfo) => void;
  onLeave: (event: MouseEvent, target: string) => void;
}

export function createTerminalLinkProvider(
  options: CreateTerminalLinkProviderOptions,
): ILinkProvider {
  return {
    provideLinks(bufferLineNumber, callback) {
      const buffer = options.getBuffer();
      const targets = options.getDocumentLinks?.();
      const matches = targets ? documentLinksInRow(buffer, bufferLineNumber, targets) : [];
      matches.push(...computeLinksForBufferLine(buffer, bufferLineNumber, options.getCols()));
      if (matches.length === 0) {
        callback(undefined);
        return;
      }

      const links: ILink[] = matches.map((m) => {
        const active = options.isModifierHeld();
        const link: ILink = {
          range: m.range,
          text: m.text,
          decorations: {
            underline: false,
            pointerCursor: active,
          },
          activate(event) {
            options.onActivate(event, {
              kind: m.kind,
              target: m.text,
              fallbackTarget: m.fallbackTarget,
            });
          },
          hover(event) {
            options.onHover(event, {
              kind: m.kind,
              target: m.text,
              fallbackTarget: m.fallbackTarget,
              display: formatLinkDisplay(m.text),
              segments: m.segments,
              isOsc8: false,
              isDocument: m.isDocument,
              link,
            });
          },
          leave(event) {
            options.onLeave(event, m.text);
          },
        };
        return link;
      });

      callback(links);
    },
  };
}

export interface InstallMultiLineOscLinkProviderOptions {
  isModifierHeld: () => boolean;
  onActivate: (
    event: MouseEvent,
    info: { kind: 'url' | 'path'; target: string },
  ) => void;
  onHover: (event: MouseEvent, info: ActiveHoverLinkInfo) => void;
  onLeave: (event: MouseEvent, target: string) => void;
}

interface InternalXtermOscProvider {
  _bufferService?: {
    buffer?: {
      lines?: {
        length: number;
        get(index: number): MinimalOsc8Line | undefined;
      };
    };
  };
  _oscLinkService?: {
    getLinkData(id: number): { uri: string } | undefined;
  };
}

interface InternalXtermCore extends InternalXtermOscProvider {
  _linkProviderService?: {
    linkProviders?: ILinkProvider[];
  };
}

// Resolve the current buffer cell even when the pointer hasn't moved since a redraw.
export function terminalLinkAtCell(
  term: Terminal,
  x: number,
  y: number,
  targets: ReadonlyMap<string, string>,
): Pick<ActiveHoverLinkInfo, 'kind' | 'target' | 'fallbackTarget' | 'isDocument'> | undefined {
  const buffer = term.buffer.active;
  const cell = buffer.getLine(y - 1)?.getCell(x - 1) as MinimalOsc8Cell | undefined;
  if (!cell) return;
  const urlId = cell.hasExtendedAttrs() && cell.extended?.urlId;
  if (urlId) {
    const core = (term as unknown as { _core?: InternalXtermCore })._core;
    const uri = core?._oscLinkService?.getLinkData(urlId)?.uri;
    if (!uri || !isAllowedOsc8Uri(uri)) return;
    return { kind: /^file:/i.test(uri) ? 'path' : 'url', target: uri };
  }
  const hit = (link: ResolvedBufferLink) =>
    link.segments.some(seg => seg.y === y && x >= seg.xStart && x <= seg.xEnd);
  const match = documentLinksInRow(buffer, y, targets).find(hit) ??
    computeLinksForBufferLine(buffer, y, term.cols).find(hit);
  if (match) {
    return {
      kind: match.kind,
      target: match.text,
      fallbackTarget: match.fallbackTarget,
      isDocument: match.isDocument,
    };
  }
}

/**
 * Upgrades xterm.js's built-in single-line `OscLinkProvider` in-place so wrapped OSC 8 hyperlinks
 * (both soft-wrapped and TUI hard-wrapped across indented lines) merge into one continuous multi-line
 * link with per-line highlight segments and Cmd/Ctrl-gated pointer/underline decorations.
 */
export function installMultiLineOscLinkProvider(
  term: Terminal,
  options: InstallMultiLineOscLinkProviderOptions,
): boolean {
  const core = (term as unknown as { _core?: InternalXtermCore })._core;
  const providers = core?._linkProviderService?.linkProviders;
  if (!Array.isArray(providers) || providers.length === 0) return false;

  const oscIndex = providers.findIndex((p) => {
    const candidate = p as unknown as InternalXtermOscProvider;
    return Boolean(candidate?._oscLinkService && candidate?._bufferService?.buffer?.lines);
  });
  if (oscIndex === -1) return false;

  const builtin = providers[oscIndex] as unknown as InternalXtermOscProvider;
  const bufferService = builtin._bufferService;
  const oscLinkService = builtin._oscLinkService;
  if (!bufferService || !oscLinkService) return false;

  const createCell = (): MinimalOsc8Cell =>
    term.buffer.active.getNullCell() as unknown as MinimalOsc8Cell;

  const upgradedProvider: ILinkProvider = {
    provideLinks(bufferLineNumber, callback) {
      const lines = bufferService.buffer?.lines;
      if (!lines) {
        callback(undefined);
        return;
      }
      const oscBuffer: MinimalOsc8Buffer = {
        length: lines.length,
        getLine: (row) => lines.get(row),
        getUriById: (id) => oscLinkService.getLinkData(id)?.uri,
        createCell,
      };
      const matches = computeOsc8LinksForBufferLine(oscBuffer, bufferLineNumber);
      if (matches.length === 0) {
        callback(undefined);
        return;
      }

      const links: ILink[] = matches.map((m) => {
        const active = options.isModifierHeld();
        const link: ILink = {
          range: m.range,
          text: m.text,
          decorations: {
            underline: false,
            pointerCursor: active,
          },
          activate(event) {
            options.onActivate(event, { kind: m.kind, target: m.text });
          },
          hover(event) {
            options.onHover(event, {
              kind: m.kind,
              target: m.text,
              display: formatLinkDisplay(m.text),
              segments: m.segments,
              isOsc8: true,
              link,
            });
          },
          leave(event) {
            options.onLeave(event, m.text);
          },
        };
        return link;
      });
      callback(links);
    },
  };

  providers[oscIndex] = upgradedProvider;
  return true;
}
