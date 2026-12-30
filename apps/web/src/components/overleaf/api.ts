import { normalizeRelPath } from './latexUtils';
import type {
  PaperCompileResult,
  PaperCompileSource,
  PaperDiagnostic,
  PaperSynctexResult,
} from './types';

export class PaperApiError extends Error {
  readonly kind: string;
  readonly status?: number;

  constructor(kind: string, message: string, status?: number) {
    super(message);
    this.name = 'PaperApiError';
    this.kind = kind;
    this.status = status;
  }
}

export function overleafBaseUrl(missionId: string): string {
  return `/api/ui/missions/${encodeURIComponent(missionId)}/overleaf`;
}

export function isLocalCompilerMissingError(err: unknown): boolean {
  if (!(err instanceof PaperApiError)) return false;
  const kind = err.kind.toLowerCase();
  if (
    kind === 'compiler_missing' ||
    kind === 'no_local_compiler' ||
    kind === 'engine_unavailable' ||
    kind === 'compiler_unavailable' ||
    kind === 'not_installed' ||
    kind === 'tectonic_not_found'
  ) {
    return true;
  }
  const msg = err.message.toLowerCase();
  return (
    msg.includes('tectonic') &&
    (msg.includes('not found') || msg.includes('missing') || msg.includes('not installed'))
  );
}

export function parsePaperApiError(status: number, body: unknown): PaperApiError {
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const record = body as Record<string, unknown>;
    const errObj =
      record.error && typeof record.error === 'object' && !Array.isArray(record.error)
        ? (record.error as Record<string, unknown>)
        : record;
    const kind =
      typeof errObj.kind === 'string' && errObj.kind.trim()
        ? errObj.kind.trim()
        : `http_${status}`;
    const message =
      typeof errObj.message === 'string' && errObj.message.trim()
        ? errObj.message.trim()
        : `HTTP ${status}`;
    return new PaperApiError(kind, message, status);
  }
  return new PaperApiError(`http_${status}`, `HTTP ${status}`, status);
}

export function normalizeCompileResult(raw: unknown): PaperCompileResult | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const revision = typeof obj.revision === 'string' ? obj.revision : '';
  const source: PaperCompileSource = obj.source === 'cloud' ? 'cloud' : 'local';
  const rootDoc =
    typeof obj.rootDoc === 'string' && obj.rootDoc.trim()
      ? normalizeRelPath(obj.rootDoc)
      : 'main.tex';
  const success = Boolean(obj.success);
  const rawDiagnostics = Array.isArray(obj.diagnostics) ? obj.diagnostics : [];
  const diagnostics: PaperDiagnostic[] = [];
  for (const item of rawDiagnostics) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const d = item as Record<string, unknown>;
    const file =
      typeof d.file === 'string' && d.file.trim() ? normalizeRelPath(d.file) : rootDoc;
    const line =
      typeof d.line === 'number' && Number.isFinite(d.line) && d.line > 0
        ? Math.floor(d.line)
        : 1;
    const message = typeof d.message === 'string' ? d.message.trim() : '';
    if (!message) continue;
    diagnostics.push({ file, line, message });
  }
  const log = typeof obj.log === 'string' ? obj.log : undefined;
  return {
    revision,
    source,
    rootDoc,
    diagnostics,
    success,
    log,
  };
}

export function normalizeSynctexResult(raw: unknown): PaperSynctexResult | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const page = typeof obj.page === 'number' && Number.isFinite(obj.page) ? Math.floor(obj.page) : 0;
  const x = typeof obj.x === 'number' && Number.isFinite(obj.x) ? obj.x : 0;
  const y = typeof obj.y === 'number' && Number.isFinite(obj.y) ? obj.y : 0;
  const file = typeof obj.file === 'string' ? normalizeRelPath(obj.file) : '';
  const line = typeof obj.line === 'number' && Number.isFinite(obj.line) ? Math.floor(obj.line) : 0;
  if (page <= 0 && (!file || line <= 0)) return null;
  return { page: Math.max(1, page), x, y, file, line: Math.max(1, line) };
}

export async function getLastCompile(
  missionId: string,
  generation: string,
  signal?: AbortSignal,
): Promise<PaperCompileResult | null> {
  const qs = new URLSearchParams({ generation });
  const res = await fetch(`${overleafBaseUrl(missionId)}/compile?${qs.toString()}`, {
    method: 'GET',
    credentials: 'include',
    cache: 'no-store',
    signal,
  });
  if (res.status === 404) {
    return null;
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    throw parsePaperApiError(res.status, body);
  }
  return normalizeCompileResult(body);
}

export async function triggerCompile(
  missionId: string,
  params: {
    source: PaperCompileSource;
    rootDoc: string;
    generation: string;
  },
  signal?: AbortSignal,
): Promise<PaperCompileResult> {
  const res = await fetch(`${overleafBaseUrl(missionId)}/compile`, {
    method: 'POST',
    credentials: 'include',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      source: params.source,
      rootDoc: params.rootDoc,
      generation: params.generation,
    }),
  });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    throw parsePaperApiError(res.status, body);
  }
  const normalized = normalizeCompileResult(body);
  if (!normalized) {
    throw new PaperApiError('invalid_response', 'Invalid compile response payload', res.status);
  }
  return normalized;
}

export async function fetchCompiledPdf(
  missionId: string,
  params: {
    revision: string;
    generation: string;
  },
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const qs = new URLSearchParams({
    revision: params.revision,
    generation: params.generation,
  });
  const res = await fetch(`${overleafBaseUrl(missionId)}/pdf?${qs.toString()}`, {
    method: 'GET',
    credentials: 'include',
    cache: 'no-store',
    signal,
  });
  if (!res.ok) {
    const body: unknown = await res.json().catch(() => null);
    throw parsePaperApiError(res.status, body);
  }
  return res.arrayBuffer();
}

export async function synctexForward(
  missionId: string,
  params: {
    revision: string;
    file: string;
    line: number;
    generation: string;
  },
  signal?: AbortSignal,
): Promise<PaperSynctexResult> {
  const res = await fetch(`${overleafBaseUrl(missionId)}/synctex`, {
    method: 'POST',
    credentials: 'include',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      revision: params.revision,
      file: params.file,
      line: params.line,
      generation: params.generation,
    }),
  });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    throw parsePaperApiError(res.status, body);
  }
  const normalized = normalizeSynctexResult(body);
  if (!normalized) {
    throw new PaperApiError('synctex_not_found', 'No SyncTeX match', res.status);
  }
  return normalized;
}

export async function synctexInverse(
  missionId: string,
  params: {
    revision: string;
    page: number;
    x: number;
    y: number;
    generation: string;
  },
  signal?: AbortSignal,
): Promise<PaperSynctexResult> {
  const res = await fetch(`${overleafBaseUrl(missionId)}/synctex`, {
    method: 'POST',
    credentials: 'include',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      revision: params.revision,
      page: params.page,
      x: params.x,
      y: params.y,
      generation: params.generation,
    }),
  });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    throw parsePaperApiError(res.status, body);
  }
  const normalized = normalizeSynctexResult(body);
  if (!normalized) {
    throw new PaperApiError('synctex_not_found', 'No SyncTeX match', res.status);
  }
  return normalized;
}
