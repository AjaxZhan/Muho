import type { DocHeading, Theme } from '../types';
import { assetUrl, buildHref, GITHUB_REPO_URL } from './base';

const KNOWN_THEME_ASSETS = new Set([
  'workbench-dark.png',
  'workbench-light.png',
  'workbench-zh-CN-dark.png',
  'workbench-zh-CN-light.png',
  'architecture-dark.svg',
  'architecture-light.svg',
  'architecture-zh-CN-dark.svg',
  'architecture-zh-CN-light.svg',
]);

export function slugifyHeading(raw: string): string {
  const cleaned = raw
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_~]/g, '')
    .trim()
    .toLowerCase();

  const slug = cleaned
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');

  return slug || 'section';
}

export function extractFirstTitle(markdown: string): string | null {
  const lines = markdown.split(/\r?\n/);
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^#\s+(.+?)\s*$/.exec(line);
    if (match && match[1]) {
      return match[1].replace(/`([^`]+)`/g, '$1').trim();
    }
  }
  return null;
}

export function extractHeadings(markdown: string): DocHeading[] {
  const lines = markdown.split(/\r?\n/);
  const headings: DocHeading[] = [];
  const counts = new Map<string, number>();
  let inFence = false;

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const match = /^(#{2,3})\s+(.+?)\s*$/.exec(line);
    if (!match || !match[1] || !match[2]) continue;

    const level = match[1].length === 2 ? 2 : 3;
    const rawText = match[2].replace(/\s+#+\s*$/, '').trim();
    const displayText = rawText
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[*_~]/g, '')
      .trim();

    const baseId = slugifyHeading(displayText);
    const seen = counts.get(baseId) ?? 0;
    counts.set(baseId, seen + 1);
    const id = seen === 0 ? baseId : `${baseId}-${seen}`;

    headings.push({ id, text: displayText, level });
  }

  return headings;
}

export function stripMarkdownToPlainText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, ' $1 ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/[*_~|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function rewriteDocImageSrc(rawSrc: string | undefined, theme: Theme): string {
  if (!rawSrc) return '';
  const trimmed = rawSrc.trim();
  if (/^(https?:|data:|blob:)/i.test(trimmed)) {
    return trimmed;
  }

  // Match relative docs/assets/... or ../../assets/... or ./assets/...
  const assetMatch = /(?:^|\/)assets\/([^/?#]+)$/.exec(trimmed);
  if (assetMatch && assetMatch[1]) {
    let filename = assetMatch[1];
    if (theme === 'dark' && filename.includes('-light.')) {
      const candidate = filename.replace('-light.', '-dark.');
      if (KNOWN_THEME_ASSETS.has(candidate)) {
        filename = candidate;
      }
    } else if (theme === 'light' && filename.includes('-dark.')) {
      const candidate = filename.replace('-dark.', '-light.');
      if (KNOWN_THEME_ASSETS.has(candidate)) {
        filename = candidate;
      }
    }
    return assetUrl(filename);
  }

  if (trimmed.endsWith('icon.svg')) {
    return assetUrl('icon.svg');
  }

  return trimmed;
}

export function rewriteDocLinkHref(
  rawHref: string | undefined,
  knownSlugs: ReadonlySet<string>,
): { href: string; external: boolean; docSlug?: string; hash?: string } {
  if (!rawHref) {
    return { href: '#', external: false };
  }
  const trimmed = rawHref.trim();

  if (trimmed.startsWith('#')) {
    return { href: trimmed, external: false, hash: trimmed.slice(1) };
  }

  if (/^(https?:|mailto:|tel:)/i.test(trimmed)) {
    return { href: trimmed, external: true };
  }

  const [pathPartRaw = '', hashPart] = trimmed.split('#');
  const pathPart = pathPartRaw.replace(/^\.\//, '');

  // Internal doc link like ./quickstart.md or quickstart.md or ../en/quickstart.md
  const mdMatch = /^(?:\.\.\/(?:en|zh-CN)\/)?([a-z0-9-]+)\.md$/i.exec(pathPart);
  if (mdMatch && mdMatch[1]) {
    const slug = mdMatch[1];
    if (knownSlugs.has(slug)) {
      return {
        href: buildHref({ kind: 'docs', slug, hash: hashPart || undefined }),
        external: false,
        docSlug: slug,
        hash: hashPart || undefined,
      };
    }
  }

  // Link to repository files like ../../architecture/04-harness-and-muho-skill.md or ../../../AGENTS.md
  if (pathPart.startsWith('../') || pathPart.endsWith('.md') || pathPart.endsWith('.sh') || pathPart === 'LICENSE') {
    const normalized = pathPart.replace(/^(\.\.\/)+/, '');
    const repoPath = normalized.startsWith('architecture/') || normalized.startsWith('adr/') || normalized === 'GLOSSARY.md' || normalized === 'README.md'
      ? `docs/${normalized}`
      : normalized;
    const hashSuffix = hashPart ? `#${hashPart}` : '';
    return {
      href: `${GITHUB_REPO_URL}/blob/main/${repoPath}${hashSuffix}`,
      external: true,
    };
  }

  return { href: trimmed, external: false };
}

export type AlertKind = 'NOTE' | 'TIP' | 'IMPORTANT' | 'WARNING' | 'CAUTION';

export function detectAlertKind(firstLineText: string): { kind: AlertKind; remainder: string } | null {
  const match = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*([\s\S]*)$/.exec(firstLineText);
  if (!match || !match[1]) return null;
  return {
    kind: match[1] as AlertKind,
    remainder: (match[2] ?? '').trim(),
  };
}
