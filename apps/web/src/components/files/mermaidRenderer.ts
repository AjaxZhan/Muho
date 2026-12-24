import { tr } from '../../i18n';
import type { MermaidConfig } from 'mermaid';
import type { ThemeId } from '../../types/muho';

export const MAX_MERMAID_SOURCE_BYTES = 64 * 1024;
const MAX_CACHE_ENTRIES = 64;

const VALID_THEME_IDS: ReadonlySet<ThemeId> = new Set([
  'porcelain',
  'paper',
  'obsidian',
  'espresso',
  'nordic',
]);

const MUHO_FONT_FAMILY =
  '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

export function isMermaidLanguage(language?: string | null): boolean {
  if (!language) return false;
  return language.trim().toLowerCase() === 'mermaid';
}

export function normalizeThemeId(raw?: string | null): ThemeId {
  if (raw && VALID_THEME_IDS.has(raw as ThemeId)) {
    return raw as ThemeId;
  }
  return 'porcelain';
}

export function resolveMermaidThemeConfig(theme: ThemeId): MermaidConfig {
  const base: MermaidConfig = {
    startOnLoad: false,
    securityLevel: 'strict',
    suppressErrorRendering: true,
    theme: 'base',
    fontFamily: MUHO_FONT_FAMILY,
    flowchart: {
      htmlLabels: true,
      useMaxWidth: true,
    },
    sequence: {
      useMaxWidth: true,
    },
    gantt: {
      useMaxWidth: true,
    },
    er: {
      useMaxWidth: true,
    },
    class: {
      useMaxWidth: true,
    },
  };

  switch (theme) {
    case 'paper':
      return {
        ...base,
        themeVariables: {
          darkMode: false,
          background: 'transparent',
          fontFamily: MUHO_FONT_FAMILY,
          fontSize: '13.5px',
          primaryColor: '#eee9df',
          primaryTextColor: '#221f1a',
          primaryBorderColor: '#a69a88',
          secondaryColor: '#f4f0e8',
          secondaryTextColor: '#221f1a',
          secondaryBorderColor: '#b7ab98',
          tertiaryColor: '#fbf9f5',
          tertiaryTextColor: '#221f1a',
          tertiaryBorderColor: '#c7bcab',
          lineColor: '#625a4f',
          textColor: '#221f1a',
          mainBkg: '#eee9df',
          nodeBorder: '#a69a88',
          clusterBkg: '#f4f0e8',
          clusterBorder: '#c2b6a3',
          edgeLabelBackground: '#fbf9f5',
          actorBkg: '#eee9df',
          actorBorder: '#8d8476',
          actorTextColor: '#221f1a',
          actorLineColor: '#8d8476',
          signalColor: '#4c453c',
          signalTextColor: '#221f1a',
          labelBoxBkgColor: '#f4f0e8',
          labelBoxBorderColor: '#b7ab98',
          labelTextColor: '#221f1a',
          noteBkgColor: '#f6edd9',
          noteBorderColor: '#c9b382',
          noteTextColor: '#221f1a',
        },
      };

    case 'obsidian':
      return {
        ...base,
        themeVariables: {
          darkMode: true,
          background: 'transparent',
          fontFamily: MUHO_FONT_FAMILY,
          fontSize: '13.5px',
          primaryColor: '#1b1d23',
          primaryTextColor: '#f4f4f6',
          primaryBorderColor: '#474c59',
          secondaryColor: '#16181e',
          secondaryTextColor: '#e4e4e7',
          secondaryBorderColor: '#3a3f4b',
          tertiaryColor: '#121317',
          tertiaryTextColor: '#e4e4e7',
          tertiaryBorderColor: '#343844',
          lineColor: '#8f96a6',
          textColor: '#f4f4f6',
          mainBkg: '#1b1d23',
          nodeBorder: '#474c59',
          clusterBkg: '#14161b',
          clusterBorder: '#323642',
          edgeLabelBackground: '#121317',
          actorBkg: '#1b1d23',
          actorBorder: '#525866',
          actorTextColor: '#f4f4f6',
          actorLineColor: '#6c7280',
          signalColor: '#a1a1aa',
          signalTextColor: '#f4f4f6',
          labelBoxBkgColor: '#16181e',
          labelBoxBorderColor: '#3a3f4b',
          labelTextColor: '#f4f4f6',
          noteBkgColor: '#232018',
          noteBorderColor: '#665a3c',
          noteTextColor: '#f4f4f6',
        },
      };

    case 'espresso':
      return {
        ...base,
        themeVariables: {
          darkMode: true,
          background: 'transparent',
          fontFamily: MUHO_FONT_FAMILY,
          fontSize: '13.5px',
          primaryColor: '#241f1c',
          primaryTextColor: '#eee8e2',
          primaryBorderColor: '#5c4f47',
          secondaryColor: '#1d1816',
          secondaryTextColor: '#eee8e2',
          secondaryBorderColor: '#4a403a',
          tertiaryColor: '#1a1614',
          tertiaryTextColor: '#eee8e2',
          tertiaryBorderColor: '#413832',
          lineColor: '#a89d94',
          textColor: '#eee8e2',
          mainBkg: '#241f1c',
          nodeBorder: '#5c4f47',
          clusterBkg: '#1c1715',
          clusterBorder: '#423933',
          edgeLabelBackground: '#1a1614',
          actorBkg: '#241f1c',
          actorBorder: '#6e5e54',
          actorTextColor: '#eee8e2',
          actorLineColor: '#85776d',
          signalColor: '#c2b3a6',
          signalTextColor: '#eee8e2',
          labelBoxBkgColor: '#1d1816',
          labelBoxBorderColor: '#4a403a',
          labelTextColor: '#eee8e2',
          noteBkgColor: '#2c241b',
          noteBorderColor: '#7a5f42',
          noteTextColor: '#eee8e2',
        },
      };

    case 'nordic':
      return {
        ...base,
        themeVariables: {
          darkMode: true,
          background: 'transparent',
          fontFamily: MUHO_FONT_FAMILY,
          fontSize: '13.5px',
          primaryColor: '#1f2836',
          primaryTextColor: '#e8eef6',
          primaryBorderColor: '#455975',
          secondaryColor: '#18202c',
          secondaryTextColor: '#e8eef6',
          secondaryBorderColor: '#374860',
          tertiaryColor: '#161d28',
          tertiaryTextColor: '#e8eef6',
          tertiaryBorderColor: '#2f3f55',
          lineColor: '#8da2bd',
          textColor: '#e8eef6',
          mainBkg: '#1f2836',
          nodeBorder: '#455975',
          clusterBkg: '#141b25',
          clusterBorder: '#314157',
          edgeLabelBackground: '#161d28',
          actorBkg: '#1f2836',
          actorBorder: '#536b8c',
          actorTextColor: '#e8eef6',
          actorLineColor: '#6f87a8',
          signalColor: '#a4b7d0',
          signalTextColor: '#e8eef6',
          labelBoxBkgColor: '#18202c',
          labelBoxBorderColor: '#374860',
          labelTextColor: '#e8eef6',
          noteBkgColor: '#1d2b38',
          noteBorderColor: '#4b7a8c',
          noteTextColor: '#e8eef6',
        },
      };

    case 'porcelain':
    default:
      return {
        ...base,
        themeVariables: {
          darkMode: false,
          background: 'transparent',
          fontFamily: MUHO_FONT_FAMILY,
          fontSize: '13.5px',
          primaryColor: '#f1f1f3',
          primaryTextColor: '#18181b',
          primaryBorderColor: '#a1a1aa',
          secondaryColor: '#f7f7f8',
          secondaryTextColor: '#18181b',
          secondaryBorderColor: '#c4c4cc',
          tertiaryColor: '#ffffff',
          tertiaryTextColor: '#18181b',
          tertiaryBorderColor: '#d4d4d8',
          lineColor: '#52525b',
          textColor: '#18181b',
          mainBkg: '#f1f1f3',
          nodeBorder: '#a1a1aa',
          clusterBkg: '#f7f7f8',
          clusterBorder: '#d4d4d8',
          edgeLabelBackground: '#ffffff',
          actorBkg: '#f1f1f3',
          actorBorder: '#8b8b94',
          actorTextColor: '#18181b',
          actorLineColor: '#8b8b94',
          signalColor: '#3f3f46',
          signalTextColor: '#18181b',
          labelBoxBkgColor: '#f7f7f8',
          labelBoxBorderColor: '#c4c4cc',
          labelTextColor: '#18181b',
          noteBkgColor: '#fef9c3',
          noteBorderColor: '#d4c36a',
          noteTextColor: '#18181b',
        },
      };
  }
}

/**
 * Defense-in-depth sanitizer on top of Mermaid's `securityLevel: 'strict'` (DOMPurify).
 * Strips any `<script>` tags, inline `on*` event handler attributes, and unsafe URL schemes
 * (`javascript:`, `vbscript:`) while preserving SVG styling, markers, and `<foreignObject>` labels.
 */
export function sanitizeMermaidSvg(rawSvg: string): string {
  const trimmed = rawSvg.trim();
  if (!trimmed || !/<svg\b/i.test(trimmed)) {
    throw new Error(tr('Mermaid 返回了无效的 SVG 内容'));
  }

  return trimmed
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<script\b[^>]*\/\s*>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(
      /\b((?:xlink:)?href)\s*=\s*(["'])\s*(?:javascript|vbscript):[^"']*\2/gi,
      '$1="#"',
    );
}

/**
 * Extracts natural width (px) from an SVG's `viewBox` attribute so zoom controls
 * can scale the diagram cleanly with real scrollbars rather than CSS transform clipping.
 */
export function extractSvgViewBoxWidth(svg: string): number | null {
  const viewBoxMatch = /\bviewBox\s*=\s*["']\s*[-\d.]+\s+[-\d.]+\s+([\d.]+)\s+([\d.]+)\s*["']/i.exec(
    svg,
  );
  if (viewBoxMatch && viewBoxMatch[1]) {
    const w = Number.parseFloat(viewBoxMatch[1]);
    if (Number.isFinite(w) && w > 0) return w;
  }
  const widthMatch = /<svg\b[^>]*\bwidth\s*=\s*["']([\d.]+)(?:px)?["']/i.exec(svg);
  if (widthMatch && widthMatch[1]) {
    const w = Number.parseFloat(widthMatch[1]);
    if (Number.isFinite(w) && w > 0) return w;
  }
  return null;
}

type MermaidModule = (typeof import('mermaid'))['default'];

let mermaidLoaderPromise: Promise<MermaidModule> | null = null;
let lastInitializedTheme: ThemeId | null = null;
let renderCounter = 0;
let renderQueue: Promise<void> = Promise.resolve();
const svgCache = new Map<string, string>();

function loadMermaid(): Promise<MermaidModule> {
  if (!mermaidLoaderPromise) {
    mermaidLoaderPromise = import('mermaid')
      .then((mod) => mod.default)
      .catch((err) => {
        mermaidLoaderPromise = null;
        throw err;
      });
  }
  return mermaidLoaderPromise;
}

function cacheSet(key: string, svg: string): void {
  if (svgCache.has(key)) {
    svgCache.delete(key);
  }
  svgCache.set(key, svg);
  if (svgCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = svgCache.keys().next().value;
    if (oldestKey !== undefined) {
      svgCache.delete(oldestKey);
    }
  }
}

function cleanupStrayMermaidNodes(renderId: string): void {
  if (typeof document === 'undefined') return;
  for (const id of [renderId, `d${renderId}`]) {
    const stray = document.getElementById(id);
    if (stray && stray.parentNode === document.body) {
      stray.remove();
    }
  }
}

export function renderMermaidDiagram(source: string, theme: ThemeId): Promise<string> {
  const trimmed = source.trim();
  if (!trimmed) {
    return Promise.reject(new Error(tr('Mermaid 代码块为空')));
  }

  const byteLength = new TextEncoder().encode(trimmed).length;
  if (byteLength > MAX_MERMAID_SOURCE_BYTES) {
    return Promise.reject(
      new Error(tr('Mermaid 源码超过 {0} KiB 预览上限', Math.round(MAX_MERMAID_SOURCE_BYTES / 1024))),
    );
  }

  const cacheKey = `${theme}\0${trimmed}`;
  const cached = svgCache.get(cacheKey);
  if (cached) {
    return Promise.resolve(cached);
  }

  const task = renderQueue.then(async () => {
    const cachedAfterWait = svgCache.get(cacheKey);
    if (cachedAfterWait) {
      return cachedAfterWait;
    }

    const mermaid = await loadMermaid();
    if (lastInitializedTheme !== theme) {
      mermaid.initialize(resolveMermaidThemeConfig(theme));
      lastInitializedTheme = theme;
    }

    const renderId = `muho-mermaid-${++renderCounter}`;
    try {
      const { svg } = await mermaid.render(renderId, trimmed);
      const safeSvg = sanitizeMermaidSvg(svg);
      cacheSet(cacheKey, safeSvg);
      return safeSvg;
    } finally {
      cleanupStrayMermaidNodes(renderId);
    }
  });

  // Keep queue healthy even when a single diagram fails to parse
  renderQueue = task.then(
    () => undefined,
    () => undefined,
  );

  return task;
}
