import type { IBuffer, IBufferCell, IBufferLine, IBufferRange, ILink, ILinkProvider } from '@xterm/xterm';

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
  text: string;
  fallbackTarget?: string;
  range: IBufferRange;
}

export type MinimalBuffer = Pick<IBuffer, 'length' | 'getLine' | 'getNullCell'>;

const ALLOWED_URI_PROTOCOLS = new Set([
  'http:',
  'https:',
  'file:',
  'mailto:',
  'vscode:',
  'cursor:',
]);

const KNOWN_FILE_EXT_RE =
  /\.(?:html?|tsx?|jsx?|mjs|cjs|json|jsonc|md|mdx|css|scss|sass|less|py|rs|go|java|kt|swift|c|cc|cpp|h|hpp|sh|zsh|bash|fish|ya?ml|toml|ini|conf|cfg|xml|svg|png|jpe?g|webp|gif|bmp|ico|pdf|csv|tsv|sql|txt|log|env|lock|diff|patch|dockerfile|makefile)(?::\d+(?::\d+)?|#L\d+(?:C\d+)?)?$/i;

const ROOT_DIR_PREFIX_RE =
  /^\/(?:Users|home|tmp|var|etc|opt|usr|Applications|Volumes|private|System|Library|root|mnt|srv|bin|sbin|dev|proc)\b/;

const EXPLICIT_URL_RE =
  /(?:https?:\/\/|file:\/\/|vscode:\/\/|cursor:\/\/|mailto:)[^\s"'<>`│╭╮╰╯┌┐└┘├┤─═]+/gi;

const PATH_PRECEDING_CHAR_RE = /^$|^[\s"'`([{<:;,=：，。；！？（）【】「」《》—–·•]$/;

const FILE_PATH_RE = new RegExp(
  [
    // Home-relative path: ~/...
    String.raw`(?:~\/[^\s"'<>` + '`' + String.raw`()[\]{}│╭╮╰╯┌┐└┘├┤─═，。；：！？（）【】「」《》]+)`,
    // Explicit relative path: ./foo or ../bar
    String.raw`(?:\.\.?\/[^\s"'<>` + '`' + String.raw`()[\]{}│╭╮╰╯┌┐└┘├┤─═，。；：！？（）【】「」《》]+)`,
    // Unix absolute path: at least two segments (/a/b) or root file (/foo.ext or /.env)
    String.raw`(?:\/(?:[A-Za-z0-9._@+\-~]+\/[A-Za-z0-9._@+\-~/%:=#]*|\.[A-Za-z0-9._-]+|[A-Za-z0-9._@+\-]+\.[A-Za-z0-9]{1,8}(?::\d+(?::\d+)?|#L\d+(?:C\d+)?)?))`,
    // Workspace-relative path with directory + file extension or :line suffix: src/app.ts:42
    String.raw`(?:[A-Za-z0-9._@\-]+(?:\/[A-Za-z0-9._@\-]+)+(?:\.[A-Za-z0-9]{1,8})?(?::\d+(?::\d+)?|#L\d+(?:C\d+)?)?)`,
    // Bare filename with known file extension: showcase.html, README.md, app.ts:12
    String.raw`(?:[A-Za-z0-9._@\-]+\.(?:html?|tsx?|jsx?|mjs|cjs|json|jsonc|md|mdx|css|scss|sass|less|py|rs|go|java|kt|swift|c|cc|cpp|h|hpp|sh|zsh|bash|fish|ya?ml|toml|ini|conf|cfg|xml|svg|png|jpe?g|webp|gif|bmp|ico|pdf|csv|tsv|sql|txt|log|env|lock|diff|patch)(?::\d+(?::\d+)?|#L\d+(?:C\d+)?)?)`,
  ].join('|'),
  'g',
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
  if (/(?::\d+(?::\d+)?|#L\d+(?:C\d+)?)$/i.test(lastSeg)) return true;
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
    const prevChar = start > 0 ? text[start - 1] : '';
    if (!PATH_PRECEDING_CHAR_RE.test(prevChar)) continue;
    if (raw.startsWith('/') && prevChar === '/') continue;

    const { value } = trimLinkBoundaries(raw);
    if (!value || value.length < 2) continue;
    const end = start + value.length;
    if (overlapsOccupied(start, end)) continue;

    if (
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
    if (nextChar && /[A-Za-z0-9_]/.test(nextChar)) continue;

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
      (prevTail.includes('/') && /^[A-Za-z0-9._@+\-~/%:=#]+$/.test(prevTail)));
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
  if (!/^[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+$/.test(cleanedNextFirst)) return false;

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

  return false;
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
      segments[0].skipLeading = current.leadingSpaces;
      segments[0].joinedByHardWrap = true;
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
    if (currentSeg.joinedByHardWrap) {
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
    for (let i = 0; i < slicePos.length; i += 1) {
      combinedPositions.push(slicePos[i]);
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
      text: item.text,
      fallbackTarget,
      range: {
        start: { x: startPos.xStart, y: startPos.y },
        end: { x: endPos.xEnd, y: endPos.y },
      },
    });
  }

  return resolved;
}

export interface ActiveHoverLinkInfo {
  kind: 'url' | 'path';
  target: string;
  fallbackTarget?: string;
  display: string;
  isOsc8: boolean;
  link?: ILink;
}

export interface CreateTerminalLinkProviderOptions {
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
      const matches = computeLinksForBufferLine(
        options.getBuffer(),
        bufferLineNumber,
        options.getCols(),
      );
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
            underline: active,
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
              isOsc8: false,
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
