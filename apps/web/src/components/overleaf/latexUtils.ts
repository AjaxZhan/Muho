import type { MissionFileEntry } from '../../types/muho';
import type {
  PaperCompileSource,
  PaperDraftBuffer,
  PaperIncludeItem,
  PaperOutlineItem,
  PaperSidebarTab,
  PaperViewMode,
  PaperWorkspacePersistedState,
  PdfFitMode,
} from './types';

const STORAGE_PREFIX = 'muho_paper_ws_v1:';
const MAX_DRAFT_SCOPES = 24;

/**
 * Purely in-memory draft store keyed by `(missionId, nodeId, generation)`.
 * Survives React unmount/remount (e.g., tab eviction in TopologyConsoleTab)
 * without ever writing document contents to localStorage/sessionStorage or any
 * global persistent storage.
 */
const paperDraftStore = new Map<string, Map<string, PaperDraftBuffer>>();

function cloneDraftBuffer(buf: PaperDraftBuffer): PaperDraftBuffer {
  return {
    ...buf,
    externalConflict: buf.externalConflict ? { ...buf.externalConflict } : null,
  };
}

export function paperDraftScopeKey(
  missionId: string,
  nodeId: string,
  generation: string,
): string {
  return JSON.stringify([missionId, nodeId, generation]);
}

export function isDraftBufferRetainable(buf: PaperDraftBuffer): boolean {
  return buf.content !== buf.baseContent || Boolean(buf.externalConflict);
}

export function getPaperDraftBuffers(
  missionId: string,
  nodeId: string,
  generation: string,
): Record<string, PaperDraftBuffer> {
  const key = paperDraftScopeKey(missionId, nodeId, generation);
  const bucket = paperDraftStore.get(key);
  if (!bucket || bucket.size === 0) return {};
  // Refresh LRU recency
  paperDraftStore.delete(key);
  paperDraftStore.set(key, bucket);
  const result: Record<string, PaperDraftBuffer> = {};
  for (const [path, buf] of bucket.entries()) {
    if (isDraftBufferRetainable(buf)) {
      result[path] = cloneDraftBuffer(buf);
    }
  }
  return result;
}

export function syncPaperDraftBuffers(
  missionId: string,
  nodeId: string,
  generation: string,
  drafts: Record<string, PaperDraftBuffer>,
): void {
  const key = paperDraftScopeKey(missionId, nodeId, generation);
  const nextBucket = new Map<string, PaperDraftBuffer>();
  for (const [rawPath, buf] of Object.entries(drafts)) {
    if (!buf || !isDraftBufferRetainable(buf)) continue;
    const normPath = normalizeRelPath(buf.path || rawPath);
    if (!normPath) continue;
    nextBucket.set(normPath, cloneDraftBuffer({ ...buf, path: normPath }));
  }

  paperDraftStore.delete(key);
  if (nextBucket.size > 0) {
    paperDraftStore.set(key, nextBucket);
    while (paperDraftStore.size > MAX_DRAFT_SCOPES) {
      const oldest = paperDraftStore.keys().next().value;
      if (oldest === undefined) break;
      paperDraftStore.delete(oldest);
    }
  }
}

export function clearPaperDraftBuffers(
  missionId?: string,
  nodeId?: string,
  generation?: string,
): void {
  if (missionId === undefined) {
    paperDraftStore.clear();
    return;
  }
  if (nodeId !== undefined && generation !== undefined) {
    paperDraftStore.delete(paperDraftScopeKey(missionId, nodeId, generation));
    return;
  }
  for (const key of Array.from(paperDraftStore.keys())) {
    try {
      const parsed: unknown = JSON.parse(key);
      if (!Array.isArray(parsed) || parsed.length !== 3) continue;
      if (parsed[0] !== missionId) continue;
      if (nodeId !== undefined && parsed[1] !== nodeId) continue;
      paperDraftStore.delete(key);
    } catch {
      // Ignore malformed keys
    }
  }
}

export function reconcilePaperBufferWithDisk(
  cur: PaperDraftBuffer,
  disk: { content: string; mtimeMs: number; etag?: string; size: number },
): { next: PaperDraftBuffer; changed: boolean } {
  const isDirty = cur.content !== cur.baseContent;
  if (!isDirty) {
    if (
      disk.content === cur.baseContent &&
      disk.mtimeMs === cur.baseMtimeMs &&
      disk.etag === cur.etag &&
      !cur.externalConflict
    ) {
      return { next: cur, changed: false };
    }
    return {
      next: {
        ...cur,
        content: disk.content,
        baseContent: disk.content,
        baseMtimeMs: disk.mtimeMs,
        etag: disk.etag,
        size: disk.size,
        externalConflict: null,
      },
      changed: disk.content !== cur.baseContent || disk.mtimeMs !== cur.baseMtimeMs,
    };
  }

  // User has unsaved edits: if disk already converged to the exact draft content,
  // adopt disk metadata cleanly without losing text.
  if (disk.content === cur.content) {
    return {
      next: {
        ...cur,
        baseContent: disk.content,
        baseMtimeMs: disk.mtimeMs,
        etag: disk.etag,
        size: disk.size,
        externalConflict: null,
      },
      changed: true,
    };
  }

  // Disk diverged from user's editing baseline -> preserve draft & surface conflict
  if (disk.content !== cur.baseContent) {
    const prevConflict = cur.externalConflict;
    if (
      prevConflict &&
      prevConflict.diskContent === disk.content &&
      prevConflict.diskMtimeMs === disk.mtimeMs &&
      prevConflict.diskSize === disk.size
    ) {
      return { next: cur, changed: false };
    }
    return {
      next: {
        ...cur,
        externalConflict: {
          diskMtimeMs: disk.mtimeMs,
          diskSize: disk.size,
          diskContent: disk.content,
        },
      },
      changed: true,
    };
  }

  // Disk matches original baseline; clear any stale external conflict notice
  if (cur.externalConflict) {
    return {
      next: {
        ...cur,
        baseMtimeMs: disk.mtimeMs,
        etag: disk.etag,
        size: disk.size,
        externalConflict: null,
      },
      changed: false,
    };
  }

  return { next: cur, changed: false };
}

export function shouldSkipWorkspaceShortcut(params: {
  defaultPrevented: boolean;
  isComposing: boolean;
  insideRoot: boolean;
  insideTerminal: boolean;
  insideDialog: boolean;
}): boolean {
  return (
    params.defaultPrevented ||
    params.isComposing ||
    !params.insideRoot ||
    params.insideTerminal ||
    params.insideDialog
  );
}

export function formatShortRevision(revision: string): string {
  const trimmed = revision.trim();
  if (!trimmed) return '';
  return trimmed.length > 14 ? `${trimmed.slice(0, 12)}…` : trimmed;
}

const VALID_MODES = new Set<PaperViewMode>([
  'terminal',
  'source',
  'split',
  'terminal-pdf',
  'pdf',
]);

const VALID_SIDEBAR_TABS = new Set<PaperSidebarTab>(['files', 'outline']);
const VALID_SOURCES = new Set<PaperCompileSource>(['local', 'cloud']);
const VALID_FIT_MODES = new Set<PdfFitMode>(['custom', 'width', 'page']);

const BUILD_ARTIFACT_EXTS = new Set([
  'aux',
  'log',
  'fls',
  'fdb_latexmk',
  'out',
  'toc',
  'lof',
  'lot',
  'bbl',
  'blg',
  'bcf',
  'run.xml',
  'nav',
  'snm',
  'vrb',
  'synctex',
  'dvi',
  'xdv',
  'idx',
  'ilg',
  'ind',
  'acn',
  'acr',
  'alg',
  'glg',
  'glo',
  'gls',
  'ist',
]);

const HIDDEN_DIR_NAMES = new Set(['.git', 'node_modules', '.muho', '__pycache__']);

export function normalizeRelPath(input: string): string {
  const trimmed = input.trim().replace(/\\/g, '/');
  const withoutLeading = trimmed.replace(/^(\.\/)+/, '').replace(/^\/+/, '');
  const parts: string[] = [];
  for (const seg of withoutLeading.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length > 0) parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return parts.join('/');
}

export function joinRelPath(dir: string, name: string): string {
  const cleanDir = normalizeRelPath(dir);
  const cleanName = normalizeRelPath(name);
  if (!cleanDir) return cleanName;
  if (!cleanName) return cleanDir;
  return `${cleanDir}/${cleanName}`;
}

export function dirnameRelPath(filePath: string): string {
  const norm = normalizeRelPath(filePath);
  const idx = norm.lastIndexOf('/');
  return idx === -1 ? '' : norm.slice(0, idx);
}

export function basenameRelPath(filePath: string): string {
  const norm = normalizeRelPath(filePath);
  const idx = norm.lastIndexOf('/');
  return idx === -1 ? norm : norm.slice(idx + 1);
}

export function shouldHideBuildArtifact(name: string, type: MissionFileEntry['type']): boolean {
  const lower = name.toLowerCase();
  if (type === 'dir' && HIDDEN_DIR_NAMES.has(lower)) return true;
  if (lower.endsWith('.synctex.gz') || lower.endsWith('.run.xml') || lower.endsWith('.fdb_latexmk')) {
    return true;
  }
  const dot = lower.lastIndexOf('.');
  if (dot <= 0 || dot === lower.length - 1) return false;
  const ext = lower.slice(dot + 1);
  return BUILD_ARTIFACT_EXTS.has(ext);
}

export function detectRootTexDoc(
  entries: readonly MissionFileEntry[],
  preferred?: string | null,
): string | null {
  const cleanPref = preferred ? normalizeRelPath(preferred) : '';
  const files = entries.filter((e) => e.type === 'file' || e.symlinkTargetKind === 'file');

  if (cleanPref) {
    const exact = files.find((f) => normalizeRelPath(f.path) === cleanPref);
    if (exact) return normalizeRelPath(exact.path);
  }

  const preferredNames = ['main.tex', 'paper.tex', 'manuscript.tex', 'root.tex', 'index.tex'];
  for (const candidate of preferredNames) {
    const found = files.find((f) => f.name.toLowerCase() === candidate);
    if (found) return normalizeRelPath(found.path);
  }

  const firstTex = files.find((f) => f.name.toLowerCase().endsWith('.tex'));
  if (firstTex) return normalizeRelPath(firstTex.path);

  if (cleanPref) return cleanPref;
  return null;
}

/**
 * Strip unescaped LaTeX comments (`%...`) from a line while preserving `\%`.
 */
function stripLatexLineComment(line: string): string {
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === '%') {
      let backslashes = 0;
      for (let j = i - 1; j >= 0 && line[j] === '\\'; j -= 1) {
        backslashes += 1;
      }
      if (backslashes % 2 === 0) {
        return line.slice(0, i);
      }
    }
  }
  return line;
}

/**
 * Reads a balanced `{...}` group starting at `startIndex` (which must point to `{`).
 */
function readBalancedGroup(text: string, startIndex: number): { value: string; endIndex: number } | null {
  if (text[startIndex] !== '{') return null;
  let depth = 0;
  let out = '';
  for (let i = startIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      if (depth > 0) out += ch + (text[i + 1] ?? '');
      i += 1;
      continue;
    }
    if (ch === '{') {
      if (depth > 0) out += ch;
      depth += 1;
      continue;
    }
    if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return { value: out, endIndex: i };
      }
      out += ch;
      continue;
    }
    if (depth > 0) out += ch;
  }
  return null;
}

/**
 * Cleans common inline LaTeX markup for crisp outline titles.
 */
export function cleanLatexTitle(raw: string): string {
  let out = raw;
  // Unwrap \texorpdfstring{a}{b} -> b (or a)
  out = out.replace(/\\texorpdfstring\{[^{}]*\}\{([^{}]*)\}/g, '$1');
  // Unwrap simple formatting commands like \textbf{...}, \emph{...}, \texttt{...}
  for (let pass = 0; pass < 3; pass += 1) {
    out = out.replace(/\\(?:textbf|textit|texttt|textrm|textsf|emph|underline|textsc|mathrm|mathbf)\{([^{}]*)\}/g, '$1');
  }
  // Remove \label{...} if written inside heading
  out = out.replace(/\\label\{[^{}]*\}/g, '');
  // Replace LaTeX escaped spaces/dashes
  out = out.replace(/\\[,;:! ]/g, ' ').replace(/~/g, ' ').replace(/---/g, '—').replace(/--/g, '–');
  // Strip remaining simple zero-arg macros like \LaTeX -> LaTeX
  out = out.replace(/\\LaTeX\b/g, 'LaTeX').replace(/\\TeX\b/g, 'TeX');
  return out.replace(/\s+/g, ' ').trim();
}

const SECTION_KIND_LEVEL: Record<PaperOutlineItem['kind'], number> = {
  part: 0,
  chapter: 1,
  section: 2,
  subsection: 3,
  subsubsection: 4,
  paragraph: 5,
};

const SECTION_RE = /\\(part|chapter|section|subsection|subsubsection|paragraph)\*?(?:\s*\[[^\]]*\])?\s*\{/g;

/**
 * Parses LaTeX section hierarchy from a TeX source file.
 * Supports starred headings, optional `[short]` titles, nested braces, and ignores `%` comments.
 */
export function parseLatexOutline(content: string, filePath: string): PaperOutlineItem[] {
  const items: PaperOutlineItem[] = [];
  const normFile = normalizeRelPath(filePath);
  const lines = content.split(/\r?\n/);

  for (let idx = 0; idx < lines.length; idx += 1) {
    const rawLine = lines[idx] ?? '';
    const line = stripLatexLineComment(rawLine);
    if (!line.includes('\\')) continue;

    SECTION_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = SECTION_RE.exec(line)) !== null) {
      const kind = match[1] as PaperOutlineItem['kind'] | undefined;
      if (!kind) continue;
      const braceStart = match.index + match[0].length - 1;
      const group = readBalancedGroup(line, braceStart);
      // Fallback for multiline heading: take remainder of line up to closing brace if any
      const rawTitle = group
        ? group.value
        : line.slice(braceStart + 1).replace(/\}\s*$/, '');
      const title = cleanLatexTitle(rawTitle);
      if (!title) continue;
      items.push({
        id: `${normFile}:${idx + 1}:${items.length}`,
        level: SECTION_KIND_LEVEL[kind],
        kind,
        title,
        line: idx + 1,
        file: normFile,
      });
    }
  }

  return items;
}

const INCLUDE_RE = /\\(input|include|subfile)\s*\{([^{}\s]+)\}/g;

/**
 * Extracts `\input{}`, `\include{}`, and `\subfile{}` references from LaTeX source.
 */
export function parseLatexIncludes(content: string, currentFile: string): PaperIncludeItem[] {
  const items: PaperIncludeItem[] = [];
  const seen = new Set<string>();
  const baseDir = dirnameRelPath(currentFile);
  const lines = content.split(/\r?\n/);

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = stripLatexLineComment(lines[idx] ?? '');
    if (!line.includes('\\')) continue;
    INCLUDE_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = INCLUDE_RE.exec(line)) !== null) {
      const command = match[1] as PaperIncludeItem['command'] | undefined;
      const target = match[2]?.trim();
      if (!command || !target) continue;
      const base = target.split('/').pop() ?? '';
      const withExt = base.includes('.') ? target : `${target}.tex`;
      const resolvedPath =
        withExt.startsWith('./') || withExt.startsWith('../')
          ? normalizeRelPath(joinRelPath(baseDir, withExt))
          : normalizeRelPath(withExt);
      if (!resolvedPath || seen.has(resolvedPath)) continue;
      seen.add(resolvedPath);
      items.push({
        target,
        resolvedPath,
        line: idx + 1,
        command,
      });
    }
  }

  return items;
}

export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return 0.5;
  return Math.min(0.75, Math.max(0.25, ratio));
}

export function clampPdfZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(3, Math.max(0.5, Math.round(zoom * 100) / 100));
}

export function pdfPointToCss(
  xPt: number,
  yPt: number,
  scale: number,
): { left: number; top: number } {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return {
    left: Math.max(0, xPt * safeScale),
    top: Math.max(0, yPt * safeScale),
  };
}

export function cssToPdfPoint(
  offsetX: number,
  offsetY: number,
  scale: number,
  pageWidthPt?: number,
  pageHeightPt?: number,
): { x: number; y: number } {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  let x = offsetX / safeScale;
  let y = offsetY / safeScale;
  if (typeof pageWidthPt === 'number' && Number.isFinite(pageWidthPt) && pageWidthPt > 0) {
    x = Math.min(pageWidthPt, Math.max(0, x));
  } else {
    x = Math.max(0, x);
  }
  if (typeof pageHeightPt === 'number' && Number.isFinite(pageHeightPt) && pageHeightPt > 0) {
    y = Math.min(pageHeightPt, Math.max(0, y));
  } else {
    y = Math.max(0, y);
  }
  return {
    x: Math.round(x * 100) / 100,
    y: Math.round(y * 100) / 100,
  };
}

export function defaultPaperWorkspaceState(rootDoc?: string): PaperWorkspacePersistedState {
  const cleanRoot = rootDoc ? normalizeRelPath(rootDoc) : undefined;
  return {
    mode: 'split',
    splitRatio: 0.5,
    sidebarOpen: true,
    sidebarTab: 'files',
    activeFile: cleanRoot ?? null,
    rootDoc: cleanRoot,
    compileSource: 'local',
    softWrap: true,
    showBuildArtifacts: false,
    pdfZoom: 1,
    pdfFitMode: 'width',
    pdfPage: 1,
    pdfScrollTop: 0,
  };
}

export function paperWorkspaceStorageKey(missionId: string, nodeId: string): string {
  return `${STORAGE_PREFIX}${missionId}:${nodeId}`;
}

export function loadPaperWorkspaceState(
  missionId: string,
  nodeId: string,
  rootDoc?: string,
): PaperWorkspacePersistedState {
  const defaults = defaultPaperWorkspaceState(rootDoc);
  if (typeof window === 'undefined') return defaults;
  try {
    const raw = window.localStorage.getItem(paperWorkspaceStorageKey(missionId, nodeId));
    if (!raw) return defaults;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults;
    const obj = parsed as Record<string, unknown>;
    return {
      mode:
        typeof obj.mode === 'string' && VALID_MODES.has(obj.mode as PaperViewMode)
          ? (obj.mode as PaperViewMode)
          : defaults.mode,
      splitRatio:
        typeof obj.splitRatio === 'number'
          ? clampSplitRatio(obj.splitRatio)
          : defaults.splitRatio,
      sidebarOpen:
        typeof obj.sidebarOpen === 'boolean' ? obj.sidebarOpen : defaults.sidebarOpen,
      sidebarTab:
        typeof obj.sidebarTab === 'string' &&
        VALID_SIDEBAR_TABS.has(obj.sidebarTab as PaperSidebarTab)
          ? (obj.sidebarTab as PaperSidebarTab)
          : defaults.sidebarTab,
      activeFile:
        typeof obj.activeFile === 'string' && obj.activeFile.trim()
          ? normalizeRelPath(obj.activeFile)
          : defaults.activeFile,
      rootDoc:
        typeof obj.rootDoc === 'string' && obj.rootDoc.trim()
          ? normalizeRelPath(obj.rootDoc)
          : defaults.rootDoc,
      compileSource:
        typeof obj.compileSource === 'string' &&
        VALID_SOURCES.has(obj.compileSource as PaperCompileSource)
          ? (obj.compileSource as PaperCompileSource)
          : defaults.compileSource,
      softWrap: typeof obj.softWrap === 'boolean' ? obj.softWrap : defaults.softWrap,
      showBuildArtifacts:
        typeof obj.showBuildArtifacts === 'boolean'
          ? obj.showBuildArtifacts
          : defaults.showBuildArtifacts,
      pdfZoom:
        typeof obj.pdfZoom === 'number' ? clampPdfZoom(obj.pdfZoom) : defaults.pdfZoom,
      pdfFitMode:
        typeof obj.pdfFitMode === 'string' &&
        VALID_FIT_MODES.has(obj.pdfFitMode as PdfFitMode)
          ? (obj.pdfFitMode as PdfFitMode)
          : defaults.pdfFitMode,
      pdfPage:
        typeof obj.pdfPage === 'number' && Number.isFinite(obj.pdfPage) && obj.pdfPage >= 1
          ? Math.floor(obj.pdfPage)
          : defaults.pdfPage,
      pdfScrollTop:
        typeof obj.pdfScrollTop === 'number' &&
        Number.isFinite(obj.pdfScrollTop) &&
        obj.pdfScrollTop >= 0
          ? obj.pdfScrollTop
          : defaults.pdfScrollTop,
    };
  } catch {
    return defaults;
  }
}

export function savePaperWorkspaceState(
  missionId: string,
  nodeId: string,
  state: PaperWorkspacePersistedState,
): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      paperWorkspaceStorageKey(missionId, nodeId),
      JSON.stringify(state),
    );
  } catch {
    // Storage may be unavailable in private browsing
  }
}
