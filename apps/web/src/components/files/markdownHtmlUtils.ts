import React from 'react';
import { defaultSchema } from 'rehype-sanitize';
import type { Options as RehypeSanitizeSchema } from 'rehype-sanitize';

export type GithubAlertKind = 'note' | 'tip' | 'important' | 'warning' | 'caution';

export interface GithubAlertParsed {
  kind: GithubAlertKind;
  children: React.ReactNode[];
}

export interface PictureSourceDescriptor {
  media?: string;
  srcSet?: string;
}

const ALLOWED_ALIGN_VALUES = new Set(['left', 'center', 'right', 'justify']);
const SAFE_DIMENSION_RE = /^(\d+(?:\.\d+)?)(px|%)?$/i;
const GH_ALERT_LINE_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\r?\n|$)/i;
const DARK_MEDIA_RE = /prefers-color-scheme\s*:\s*dark/i;
const LIGHT_MEDIA_RE = /prefers-color-scheme\s*:\s*light/i;
const UNSAFE_SCHEME_RE = /^(?:javascript|vbscript|data|file):/i;
const BADGE_HOST_RE =
  /^https?:\/\/(?:img\.shields\.io|badgen\.net|flat\.badgen\.net|badge\.fury\.io|codecov\.io|coveralls\.io|github\.com\/[^/]+\/[^/]+\/actions\/workflows\/[^/]+\/badge\.svg)/i;

/**
 * GitHub-compatible HTML sanitization schema for Markdown previews.
 * Extends `rehype-sanitize`'s `defaultSchema` with harmless semantic elements
 * while keeping strict protocol allowlists and stripping executable containers.
 */
export const MARKDOWN_SANITIZE_SCHEMA: RehypeSanitizeSchema = {
  ...defaultSchema,
  tagNames: Array.from(
    new Set([
      ...(defaultSchema.tagNames ?? []),
      'abbr',
      'caption',
      'cite',
      'col',
      'colgroup',
      'figcaption',
      'figure',
      'mark',
      'picture',
      'small',
      'source',
      'time',
      'wbr',
    ]),
  ),
  strip: Array.from(
    new Set([
      ...(defaultSchema.strip ?? []),
      'script',
      'style',
      'iframe',
      'object',
      'embed',
      'noscript',
      'template',
    ]),
  ),
  protocols: {
    ...(defaultSchema.protocols ?? {}),
    href: ['http', 'https', 'mailto'],
    src: ['http', 'https'],
    cite: ['http', 'https'],
    longDesc: ['http', 'https'],
  },
  attributes: {
    ...(defaultSchema.attributes ?? {}),
    source: ['srcSet', 'media', 'type', 'sizes'],
    img: [
      ...(defaultSchema.attributes?.img ?? []),
      'width',
      'height',
      'align',
      'alt',
      'title',
    ],
  },
};

export function sanitizeAlignAttr(value: unknown): 'left' | 'center' | 'right' | 'justify' | undefined {
  if (typeof value !== 'string') return undefined;
  const lower = value.trim().toLowerCase();
  return ALLOWED_ALIGN_VALUES.has(lower)
    ? (lower as 'left' | 'center' | 'right' | 'justify')
    : undefined;
}

/**
 * Parses an HTML `width` or `height` attribute (`"88"`, `88`, `"88px"`, `"100%"`)
 * into a safe CSS length string and optional pixel magnitude.
 */
export function parseSafeHtmlDimension(
  value: string | number | undefined,
): { css: string; px?: number } | null {
  if (value === undefined || value === null) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  const match = SAFE_DIMENSION_RE.exec(raw);
  if (!match || !match[1]) return null;
  const num = Number.parseFloat(match[1]);
  if (!Number.isFinite(num) || num <= 0) return null;
  const unit = (match[2] ?? 'px').toLowerCase();
  if (unit === '%') {
    if (num > 100) return { css: '100%' };
    return { css: `${num}%` };
  }
  const clampedPx = Math.min(num, 4096);
  return { css: `${clampedPx}px`, px: clampedPx };
}

export function isSvgImageSrc(src: string): boolean {
  const clean = src.split('#')[0]?.split('?')[0]?.trim() ?? '';
  return /\.svg$/i.test(clean);
}

export function isBadgeOrIconImage(
  src: string,
  widthPx?: number,
  heightPx?: number,
): boolean {
  if (isSvgImageSrc(src) || BADGE_HOST_RE.test(src.trim())) return true;
  if (widthPx !== undefined && widthPx <= 160) return true;
  if (heightPx !== undefined && heightPx <= 44) return true;
  return false;
}

/**
 * Checks GitHub's `#gh-dark-mode-only` / `#gh-light-mode-only` image fragment hints.
 * Returns false if the image should be hidden under the current theme.
 */
export function matchesGithubThemeFragment(src: string, isDark: boolean): boolean {
  const hashIdx = src.indexOf('#');
  if (hashIdx === -1) return true;
  const frag = src.slice(hashIdx + 1).trim().toLowerCase();
  if (frag === 'gh-dark-mode-only') return isDark;
  if (frag === 'gh-light-mode-only') return !isDark;
  return true;
}

/**
 * Extracts the first safe URL candidate from an HTML `srcset` attribute value.
 * Blocks unsafe URL schemes (`javascript:`, `vbscript:`, `data:`, `file:`, protocol-relative `//`).
 */
export function extractSafeSrcFromSrcSet(srcSet?: string): string | null {
  if (!srcSet) return null;
  const trimmed = srcSet.trim();
  if (!trimmed || UNSAFE_SCHEME_RE.test(trimmed)) return null;
  const entries = trimmed.split(',');
  for (const entry of entries) {
    const token = entry.trim().split(/\s+/)[0]?.trim() ?? '';
    if (!token) continue;
    if (token.startsWith('//') || UNSAFE_SCHEME_RE.test(token) || /[<>"'\s]/.test(token)) {
      continue;
    }
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(token) && !/^https?:\/\//i.test(token)) {
      continue;
    }
    return token;
  }
  return null;
}

/**
 * Evaluates `<picture><source media="..." srcset="..." /></picture>` against Muho's
 * active Light/Dark theme first, falling back to `fallbackSrc`.
 */
export function selectPictureSourceSrc(
  sources: PictureSourceDescriptor[],
  fallbackSrc: string,
  isDark: boolean,
): string {
  for (const source of sources) {
    const candidate = extractSafeSrcFromSrcSet(source.srcSet);
    if (!candidate) continue;
    const media = (source.media ?? '').trim();
    if (!media) {
      return candidate;
    }
    if (DARK_MEDIA_RE.test(media)) {
      if (isDark) return candidate;
      continue;
    }
    if (LIGHT_MEDIA_RE.test(media)) {
      if (!isDark) return candidate;
      continue;
    }
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      try {
        if (window.matchMedia(media).matches) {
          return candidate;
        }
      } catch {
        // Ignore invalid media queries
      }
    }
  }
  return fallbackSrc;
}

/**
 * Defense-in-depth sanitizer for local `.svg` files loaded as `image/svg+xml` Blobs inside `<img>`.
 * Ensures `xmlns` is present so browsers render the SVG Blob reliably and strips executable constructs.
 */
export function sanitizeSvgForImageBlob(rawSvg: string): string | null {
  const trimmed = rawSvg.trim();
  if (!trimmed || !/<svg\b/i.test(trimmed)) return null;

  let cleaned = trimmed
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<script\b[^>]*\/\s*>/gi, '')
    .replace(/<foreignObject\b[^>]*>[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(
      /\b((?:xlink:)?href)\s*=\s*(["'])\s*(?:javascript|vbscript|data|file):[^"']*\2/gi,
      '$1="#"',
    );

  // Ensure XML namespace on root <svg> so browsers decode image/svg+xml Blobs cleanly
  cleaned = cleaned.replace(/<svg\b([^>]*)>/i, (full, attrs: string) => {
    if (/\bxmlns\s*=/i.test(attrs)) return full;
    return `<svg xmlns="http://www.w3.org/2000/svg"${attrs}>`;
  });

  return cleaned;
}

function isEmptyWhitespaceNode(node: React.ReactNode): boolean {
  return typeof node === 'string' && node.trim().length === 0;
}

/**
 * Parses GitHub Alerts syntax inside a rendered blockquote's React children:
 * `> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, `> [!CAUTION]`.
 */
export function parseGithubAlertFromBlockquote(children: React.ReactNode): GithubAlertParsed | null {
  const items = React.Children.toArray(children);
  const firstIdx = items.findIndex((child) => !isEmptyWhitespaceNode(child));
  if (firstIdx === -1) return null;

  const firstChild = items[firstIdx];
  if (!React.isValidElement<{ children?: React.ReactNode }>(firstChild) || firstChild.type !== 'p') {
    return null;
  }

  const pChildren = React.Children.toArray(firstChild.props.children);
  const firstTextIdx = pChildren.findIndex((child) => !isEmptyWhitespaceNode(child));
  if (firstTextIdx === -1) return null;

  const firstText = pChildren[firstTextIdx];
  if (typeof firstText !== 'string') return null;

  const match = GH_ALERT_LINE_RE.exec(firstText);
  if (!match || !match[1]) return null;

  const kind = match[1].toLowerCase() as GithubAlertKind;
  const remainderText = firstText.slice(match[0].length);
  const nextPChildren = [...pChildren];

  if (remainderText.length > 0) {
    nextPChildren[firstTextIdx] = remainderText;
  } else {
    nextPChildren.splice(firstTextIdx, 1);
    // Drop a leading <br /> directly after `[!KIND]  \n`
    const leadingAfter = nextPChildren[firstTextIdx];
    if (React.isValidElement(leadingAfter) && leadingAfter.type === 'br') {
      nextPChildren.splice(firstTextIdx, 1);
    }
  }

  const hasMeaningfulPContent = nextPChildren.some((node) => !isEmptyWhitespaceNode(node));
  const nextItems = [...items];
  if (hasMeaningfulPContent) {
    nextItems[firstIdx] = React.cloneElement(firstChild, undefined, ...nextPChildren);
  } else {
    nextItems.splice(firstIdx, 1);
  }

  return { kind, children: nextItems };
}
