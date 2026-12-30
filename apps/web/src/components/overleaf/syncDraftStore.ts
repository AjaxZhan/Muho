import type { OverleafPreviewFile } from './syncTypes';

export interface ConflictDraftKey {
  missionId: string;
  generation: string;
  path: string;
  baseline: string;
}

export interface ConflictDraftEntry {
  text: string;
  resolved: boolean;
  updatedAt: number;
}

const MAX_CONFLICT_DRAFTS = 64;
const draftMap = new Map<string, ConflictDraftEntry>();

function fnv1a32(input: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Deterministic baseline fingerprint for a conflict file.
 * Ties a saved merge draft to the exact base/local/remote/merged snapshot
 * so drafts survive hide/unmount/remount and unrelated preview refreshes,
 * while never restoring stale text when the underlying conflict changes.
 */
export function computeConflictBaseline(
  file: Pick<OverleafPreviewFile, 'base' | 'local' | 'remote' | 'merged'>,
): string {
  const payload = JSON.stringify([
    file.base ?? null,
    file.local ?? null,
    file.remote ?? null,
    file.merged ?? null,
  ]);
  const h1 = fnv1a32(payload, 0x811c9dc5).toString(16).padStart(8, '0');
  const h2 = fnv1a32(payload, 0x9e3779b9).toString(16).padStart(8, '0');
  return `${payload.length}:${h1}${h2}`;
}

function serializeKey(key: ConflictDraftKey): string {
  return `${key.missionId}\0${key.generation}\0${key.path}\0${key.baseline}`;
}

function pathPrefix(missionId: string, generation: string, path: string): string {
  return `${missionId}\0${generation}\0${path}\0`;
}

export function getConflictDraft(key: ConflictDraftKey): ConflictDraftEntry | undefined {
  if (!key.missionId || !key.generation || !key.path) return undefined;
  const serialized = serializeKey(key);
  const existing = draftMap.get(serialized);
  if (!existing) return undefined;
  // Refresh LRU order on read
  draftMap.delete(serialized);
  draftMap.set(serialized, existing);
  return existing;
}

export function setConflictDraft(
  key: ConflictDraftKey,
  draft: { text: string; resolved: boolean },
): void {
  if (!key.missionId || !key.generation || !key.path) return;
  const serialized = serializeKey(key);
  // Prune older baselines for the same mission/generation/path so stale drafts don't linger
  const prefix = pathPrefix(key.missionId, key.generation, key.path);
  for (const existingKey of draftMap.keys()) {
    if (existingKey.startsWith(prefix) && existingKey !== serialized) {
      draftMap.delete(existingKey);
    }
  }
  draftMap.delete(serialized);
  draftMap.set(serialized, {
    text: draft.text,
    resolved: draft.resolved,
    updatedAt: Date.now(),
  });
  while (draftMap.size > MAX_CONFLICT_DRAFTS) {
    const oldest = draftMap.keys().next().value;
    if (oldest === undefined) break;
    draftMap.delete(oldest);
  }
}

export function deleteConflictDraftsForPath(
  missionId: string,
  generation: string,
  path: string,
): void {
  if (!missionId || !generation || !path) return;
  const prefix = pathPrefix(missionId, generation, path);
  for (const existingKey of draftMap.keys()) {
    if (existingKey.startsWith(prefix)) {
      draftMap.delete(existingKey);
    }
  }
}

export function clearAllConflictDrafts(): void {
  draftMap.clear();
}
