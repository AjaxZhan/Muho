import { syncTr } from './syncI18n';
import {
  normalizeHistoryEntries,
  normalizePublishResponse,
  normalizeSyncPreview,
  normalizeSyncStatus,
  OverleafApiError,
  type OverleafHistoryEntry,
  type OverleafPublishRequest,
  type OverleafPublishResponse,
  type OverleafSyncPreview,
  type OverleafSyncStatus,
} from './syncTypes';

export function overleafBaseUrl(missionId: string): string {
  return `/api/ui/missions/${encodeURIComponent(missionId)}/overleaf`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function parseJsonSafe(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text.trim()) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { rawText: text };
  }
}

function extractApiError(payload: unknown, status: number): OverleafApiError {
  if (isRecord(payload)) {
    const err = payload.error;
    if (isRecord(err)) {
      const kind = typeof err.kind === 'string' && err.kind ? err.kind : 'api_error';
      const message =
        typeof err.message === 'string' && err.message.trim()
          ? err.message
          : syncTr('error.unknown');
      return new OverleafApiError(kind, message, status);
    }
    if (typeof err === 'string' && err.trim()) {
      return new OverleafApiError('api_error', err, status);
    }
    if (typeof payload.message === 'string' && payload.message.trim()) {
      return new OverleafApiError('api_error', payload.message, status);
    }
  }
  return new OverleafApiError(
    status === 401 || status === 403 ? 'expired' : 'http_error',
    `${syncTr('error.unknown')} (${status || 'network'})`,
    status,
  );
}

async function requestOverleafJson(
  url: string,
  init: RequestInit,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      credentials: 'include',
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    if (err instanceof Error && err.name === 'AbortError') {
      throw err;
    }
    throw new OverleafApiError('offline', syncTr('error.network'), 0);
  }

  const payload = await parseJsonSafe(response);
  if (!response.ok) {
    throw extractApiError(payload, response.status);
  }
  return payload;
}

export async function fetchOverleafSyncStatus(
  missionId: string,
  generation: string,
  signal?: AbortSignal,
): Promise<OverleafSyncStatus> {
  const qs = new URLSearchParams({ generation }).toString();
  const payload = await requestOverleafJson(
    `${overleafBaseUrl(missionId)}/sync/status?${qs}`,
    { method: 'GET', ...(signal ? { signal } : {}) },
  );
  return normalizeSyncStatus(payload);
}

export async function dismissOverleafPrompt(
  missionId: string,
  generation: string,
  revision?: number,
): Promise<void> {
  const body: { generation: string; revision?: number } = {
    generation,
    ...(typeof revision === 'number' && Number.isFinite(revision) ? { revision } : {}),
  };
  await requestOverleafJson(`${overleafBaseUrl(missionId)}/sync/dismiss`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export async function previewOverleafSync(
  missionId: string,
  generation: string,
  signal?: AbortSignal,
): Promise<OverleafSyncPreview> {
  const payload = await requestOverleafJson(
    `${overleafBaseUrl(missionId)}/sync/preview`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ generation }),
      ...(signal ? { signal } : {}),
    },
  );
  return normalizeSyncPreview(payload);
}

export async function publishOverleafSync(
  missionId: string,
  request: OverleafPublishRequest,
): Promise<OverleafPublishResponse> {
  const body: OverleafPublishRequest = {
    generation: request.generation,
    revision: request.revision,
    files: request.files,
    ...(!request.schedule && request.resolutions && Object.keys(request.resolutions).length > 0
      ? { resolutions: request.resolutions }
      : {}),
    ...(request.schedule ? { schedule: true } : {}),
  };
  const payload = await requestOverleafJson(
    `${overleafBaseUrl(missionId)}/sync/publish`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  );
  return normalizePublishResponse(payload);
}

export async function cancelOverleafSchedule(
  missionId: string,
  generation: string,
): Promise<void> {
  await requestOverleafJson(`${overleafBaseUrl(missionId)}/sync/cancel`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ generation }),
  });
}

export async function fetchOverleafHistory(
  missionId: string,
  generation: string,
  signal?: AbortSignal,
): Promise<OverleafHistoryEntry[]> {
  const qs = new URLSearchParams({ generation }).toString();
  const payload = await requestOverleafJson(
    `${overleafBaseUrl(missionId)}/sync/history?${qs}`,
    { method: 'GET', ...(signal ? { signal } : {}) },
  );
  return normalizeHistoryEntries(payload);
}

export async function restoreOverleafHistory(
  missionId: string,
  generation: string,
  id: string,
): Promise<OverleafPublishResponse> {
  const payload = await requestOverleafJson(`${overleafBaseUrl(missionId)}/sync/restore`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ generation, id }),
  });
  return normalizePublishResponse(payload);
}

export function dispatchPaperChanged(missionId: string, nodeId: string): void {
  if (typeof window === 'undefined' || typeof CustomEvent === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent('muho:paper-changed', {
      detail: { missionId, nodeId },
    }),
  );
}
