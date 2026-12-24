import {
  resolveRelativeExternalPath,
  resolveRelativeSandboxPath,
} from '../../utils/fileSandbox';

const RASTER_IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg)$/i;
const OBSIDIAN_EMBED_RE = /!\[\[([^[\]\n]+?)\]\]/g;
const WIDTH_PARAM_RE = /^(\d{2,4})(?:x\d{2,4})?$/i;
const MUHO_WIDTH_TITLE_RE = /^muho-w:(\d{2,4})$/;

const COMMON_IMAGE_FALLBACK_DIRS = [
  'assets',
  'images',
  'attachments',
  '_assets',
  '../assets',
  '../images',
  '../attachments',
] as const;

function encodeMarkdownImageDest(rawPath: string): string {
  return encodeURI(rawPath).replace(/\(/g, '%28').replace(/\)/g, '%29');
}

function escapeMarkdownAlt(alt: string): string {
  return alt.replace(/\\/g, '\\\\').replace(/\]/g, '\\]');
}

function transformInlineSegment(segment: string): string {
  return segment.replace(OBSIDIAN_EMBED_RE, (fullMatch, rawInner: string) => {
    const parts = rawInner.split('|').map((p) => p.trim());
    const targetRaw = parts[0] ?? '';
    const target = targetRaw.split('#')[0]?.trim() ?? '';
    if (!target || !RASTER_IMAGE_EXT_RE.test(target)) {
      return fullMatch;
    }

    let alt = target;
    let width: number | undefined;
    const extras = parts.slice(1).filter((p) => p.length > 0);
    if (extras.length === 1) {
      const only = extras[0]!;
      const wm = WIDTH_PARAM_RE.exec(only);
      if (wm && wm[1]) {
        width = Number.parseInt(wm[1], 10);
      } else {
        alt = only;
      }
    } else if (extras.length >= 2) {
      alt = extras[0]!;
      const last = extras[extras.length - 1]!;
      const wm = WIDTH_PARAM_RE.exec(last);
      if (wm && wm[1]) {
        width = Number.parseInt(wm[1], 10);
      }
    }

    const encodedDest = encodeMarkdownImageDest(target);
    const safeAlt = escapeMarkdownAlt(alt);
    if (width && Number.isFinite(width) && width >= 40 && width <= 2400) {
      return `![${safeAlt}](${encodedDest} "muho-w:${width}")`;
    }
    return `![${safeAlt}](${encodedDest})`;
  });
}

function replaceOutsideInlineCode(line: string): string {
  let out = '';
  let i = 0;
  let plainStart = 0;
  while (i < line.length) {
    if (line[i] === '`') {
      if (i > plainStart) {
        out += transformInlineSegment(line.slice(plainStart, i));
      }
      let tickLen = 0;
      while (i + tickLen < line.length && line[i + tickLen] === '`') {
        tickLen += 1;
      }
      const fence = '`'.repeat(tickLen);
      const closeIdx = line.indexOf(fence, i + tickLen);
      if (closeIdx === -1) {
        out += line.slice(i);
        plainStart = line.length;
        break;
      }
      const end = closeIdx + tickLen;
      out += line.slice(i, end);
      i = end;
      plainStart = end;
      continue;
    }
    i += 1;
  }
  if (plainStart < line.length) {
    out += transformInlineSegment(line.slice(plainStart));
  }
  return out;
}

/**
 * Converts Obsidian wikilink raster image embeds (`![[img.png]]`, `![[dir/img.png|600]]`,
 * `![[img.png|alt|600]]`) into standard Markdown image syntax while skipping fenced
 * code blocks and inline code spans.
 */
export function convertObsidianImageEmbeds(markdown: string): string {
  if (!markdown.includes('![[')) return markdown;
  const lines = markdown.split('\n');
  let activeFenceChar: '`' | '~' | null = null;
  let activeFenceLen = 0;

  return lines
    .map((line) => {
      const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (fenceMatch && fenceMatch[1]) {
        const token = fenceMatch[1];
        const ch = token[0] as '`' | '~';
        if (!activeFenceChar) {
          activeFenceChar = ch;
          activeFenceLen = token.length;
          return line;
        }
        if (ch === activeFenceChar && token.length >= activeFenceLen && line.trim() === token) {
          activeFenceChar = null;
          activeFenceLen = 0;
          return line;
        }
      }
      if (activeFenceChar) return line;
      return line.includes('![[') ? replaceOutsideInlineCode(line) : line;
    })
    .join('\n');
}

export function parseMarkdownImageWidthTitle(title?: string): number | undefined {
  if (!title) return undefined;
  const m = MUHO_WIDTH_TITLE_RE.exec(title.trim());
  if (!m || !m[1]) return undefined;
  const width = Number.parseInt(m[1], 10);
  if (!Number.isFinite(width) || width < 40 || width > 2400) return undefined;
  return width;
}

function extractNoteStem(filePath: string): string | null {
  const normalized = filePath.replace(/\\/g, '/');
  const slashIdx = normalized.lastIndexOf('/');
  const filename = slashIdx >= 0 ? normalized.slice(slashIdx + 1) : normalized;
  if (!filename) return null;
  const dotIdx = filename.lastIndexOf('.');
  const stem = dotIdx > 0 ? filename.slice(0, dotIdx) : filename;
  const trimmed = stem.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Builds ordered candidate paths for a relative Markdown image. For bare filenames
 * (typical of Obsidian embeds like `![[diagram.png]]`), appends per-note and common
 * attachment folders (`assets/<note>/`, `<note>.assets/`, `assets/`, `images/`,
 * `attachments/`, etc.) while strictly respecting sandbox bounds.
 */
export function buildImageCandidatePaths(
  src: string,
  currentRelPath: string,
  isExternalFile: boolean,
): string[] {
  const resolveFn = isExternalFile ? resolveRelativeExternalPath : resolveRelativeSandboxPath;
  const trimmed = src.trim();
  const candidates: string[] = [];
  const seen = new Set<string>();
  const push = (p: string | null) => {
    if (p && !seen.has(p)) {
      seen.add(p);
      candidates.push(p);
    }
  };

  push(resolveFn(currentRelPath, trimmed));

  const isBareFilename =
    !trimmed.includes('/') && !trimmed.includes('\\') && !trimmed.startsWith('.');
  if (isBareFilename) {
    const noteStem = extractNoteStem(currentRelPath);
    if (noteStem) {
      for (const dir of [
        `assets/${noteStem}`,
        `${noteStem}.assets`,
        `images/${noteStem}`,
        `attachments/${noteStem}`,
        noteStem,
      ]) {
        push(resolveFn(currentRelPath, `${dir}/${trimmed}`));
      }
    }
    for (const dir of COMMON_IMAGE_FALLBACK_DIRS) {
      push(resolveFn(currentRelPath, `${dir}/${trimmed}`));
    }
  }
  return candidates;
}
