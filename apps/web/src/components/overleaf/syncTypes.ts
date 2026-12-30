export type OverleafConnectionState = 'ready' | 'offline' | 'expired' | 'unknown';

export type OverleafMissionState = 'ready' | 'paused' | 'error' | 'pending';

/** Canonical Mission.overleaf camelCase shape shared with parent integration. */
export interface MissionOverleafConfig {
  projectUrl: string;
  machine: string;
  directory: string;
  nodeId: string;
  generation: string;
  state: OverleafMissionState;
  projectName?: string;
  error?: string;
  intervalMinutes: number;
  autoSync: boolean;
  rootDoc?: string;
}

export interface OverleafSyncStatus {
  pending: boolean;
  changed: number;
  connection: OverleafConnectionState;
  scheduled: boolean;
  lastCheck?: number;
  autoSync: boolean;
  intervalMinutes: number;
}

export type OverleafFileKind =
  | 'local'
  | 'remote'
  | 'conflict'
  | 'merged'
  | 'binary'
  | 'deleted'
  | 'new';

export interface OverleafPreviewFile {
  path: string;
  kind: OverleafFileKind;
  base?: string;
  local?: string;
  remote?: string;
  merged?: string;
  reason?: string;
}

export interface OverleafSyncPreview {
  revision: string;
  files: OverleafPreviewFile[];
}

export interface OverleafPublishRequest {
  generation: string;
  revision: string;
  files: string[];
  resolutions?: Record<string, string>;
  schedule?: boolean;
}

export interface OverleafPublishFileResult {
  path: string;
  ok: boolean;
  error?: string;
}

export interface OverleafPublishResponse {
  results: OverleafPublishFileResult[];
  scheduled?: boolean;
}

export interface OverleafHistoryFile {
  path: string;
  before?: string;
  after?: string;
}

export interface OverleafHistoryEntry {
  id: string;
  source: string;
  at: number;
  files: OverleafHistoryFile[];
}

export interface OverleafApiErrorPayload {
  kind: string;
  message: string;
}

export class OverleafApiError extends Error {
  readonly kind: string;
  readonly status: number;

  constructor(kind: string, message: string, status = 0) {
    super(message);
    this.name = 'OverleafApiError';
    this.kind = kind;
    this.status = status;
  }
}

const VALID_CONNECTIONS = new Set<OverleafConnectionState>([
  'ready',
  'offline',
  'expired',
  'unknown',
]);

const VALID_FILE_KINDS = new Set<OverleafFileKind>([
  'local',
  'remote',
  'conflict',
  'merged',
  'binary',
  'deleted',
  'new',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asFiniteNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function normalizeConnectionState(value: unknown): OverleafConnectionState {
  if (typeof value === 'string' && VALID_CONNECTIONS.has(value as OverleafConnectionState)) {
    return value as OverleafConnectionState;
  }
  return 'unknown';
}

export function normalizeFileKind(value: unknown): OverleafFileKind {
  if (typeof value === 'string' && VALID_FILE_KINDS.has(value as OverleafFileKind)) {
    return value as OverleafFileKind;
  }
  return 'local';
}

export function normalizeSyncStatus(raw: unknown): OverleafSyncStatus {
  const obj = isRecord(raw) ? raw : {};
  const lastCheck =
    typeof obj.lastCheck === 'number' && Number.isFinite(obj.lastCheck)
      ? obj.lastCheck
      : undefined;
  return {
    pending: Boolean(obj.pending),
    changed: Math.max(0, Math.floor(asFiniteNumber(obj.changed, 0))),
    connection: normalizeConnectionState(obj.connection),
    scheduled: Boolean(obj.scheduled),
    ...(lastCheck !== undefined ? { lastCheck } : {}),
    autoSync: Boolean(obj.autoSync),
    intervalMinutes: Math.max(0, Math.floor(asFiniteNumber(obj.intervalMinutes, 0))),
  };
}

export function normalizeSyncPreview(raw: unknown): OverleafSyncPreview {
  const obj = isRecord(raw) ? raw : {};
  const rawFiles = Array.isArray(obj.files) ? obj.files : [];
  const files: OverleafPreviewFile[] = [];
  for (const item of rawFiles) {
    if (!isRecord(item) || typeof item.path !== 'string' || !item.path.trim()) continue;
    const base = asOptionalString(item.base);
    const local = asOptionalString(item.local);
    const remote = asOptionalString(item.remote);
    const merged = asOptionalString(item.merged);
    const reason = asOptionalString(item.reason);
    files.push({
      path: item.path,
      kind: normalizeFileKind(item.kind),
      ...(base !== undefined ? { base } : {}),
      ...(local !== undefined ? { local } : {}),
      ...(remote !== undefined ? { remote } : {}),
      ...(merged !== undefined ? { merged } : {}),
      ...(reason !== undefined ? { reason } : {}),
    });
  }
  return {
    revision: typeof obj.revision === 'string' ? obj.revision : '',
    files,
  };
}

export function normalizePublishResponse(raw: unknown): OverleafPublishResponse {
  const obj = isRecord(raw) ? raw : {};
  const rawResults = Array.isArray(obj.results) ? obj.results : [];
  const results: OverleafPublishFileResult[] = [];
  for (const item of rawResults) {
    if (!isRecord(item) || typeof item.path !== 'string') continue;
    const error = asOptionalString(item.error);
    results.push({
      path: item.path,
      ok: Boolean(item.ok),
      ...(error !== undefined ? { error } : {}),
    });
  }
  return {
    results,
    ...(typeof obj.scheduled === 'boolean' ? { scheduled: obj.scheduled } : {}),
  };
}

export function normalizeHistoryEntries(raw: unknown): OverleafHistoryEntry[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.entries)
      ? raw.entries
      : isRecord(raw) && Array.isArray(raw.history)
        ? raw.history
        : [];
  const entries: OverleafHistoryEntry[] = [];
  for (const item of list) {
    if (!isRecord(item) || typeof item.id !== 'string' || !item.id) continue;
    const rawFiles = Array.isArray(item.files) ? item.files : [];
    const files: OverleafHistoryFile[] = [];
    for (const file of rawFiles) {
      if (!isRecord(file) || typeof file.path !== 'string' || !file.path) continue;
      const before = asOptionalString(file.before);
      const after = asOptionalString(file.after);
      files.push({
        path: file.path,
        ...(before !== undefined ? { before } : {}),
        ...(after !== undefined ? { after } : {}),
      });
    }
    entries.push({
      id: item.id,
      source: typeof item.source === 'string' && item.source.trim() ? item.source : 'local',
      at: asFiniteNumber(item.at, 0),
      files,
    });
  }
  return entries;
}

/** Policy helpers shared by UI and tests. */
export function canScheduleSync(status: Pick<OverleafSyncStatus, 'autoSync' | 'intervalMinutes'>): boolean {
  return status.autoSync && status.intervalMinutes > 0;
}

export function requiresExplicitConfirm(kind: OverleafFileKind): boolean {
  return kind === 'binary' || kind === 'deleted';
}

export function isDefaultSelectedKind(kind: OverleafFileKind): boolean {
  return kind === 'local' || kind === 'new' || kind === 'merged' || kind === 'conflict';
}

export function isDirectSyncEligible(files: readonly OverleafPreviewFile[]): boolean {
  if (files.length === 0) return false;
  let hasPublishable = false;
  for (const file of files) {
    if (file.kind === 'conflict' || file.kind === 'binary' || file.kind === 'deleted') {
      return false;
    }
    if (file.kind === 'local' || file.kind === 'new' || file.kind === 'merged') {
      hasPublishable = true;
    }
  }
  return hasPublishable;
}
