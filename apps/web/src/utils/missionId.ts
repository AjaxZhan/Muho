import type { MissionTemplate } from '../types/muho';

export const MISSION_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;
const MAX_SLUG_BASE_LEN = 42;

export function isValidMissionId(id: string): boolean {
  return id.length > 0 && MISSION_ID_PATTERN.test(id);
}

/**
 * Suggests a unique, slug-safe Mission ID (`^[a-zA-Z0-9_-]+$`) from a user-entered Mission name.
 * - Preserves already-valid IDs (e.g. `Muho-Dev`, `acl_rebuttal`) as the base.
 * - Extracts ASCII alphanumeric tokens from mixed names (e.g. `ICSE 2027 论文修订` -> `icse-2027`).
 * - Uses a clean numbered template prefix (`mission-1` / `research-1`) for pure CJK / non-ASCII names.
 * - Always resolves collisions against `existingMissionIds` with numeric suffixes.
 */
export function suggestMissionId(
  name: string,
  existingMissionIds: readonly string[],
  template: MissionTemplate = 'general',
): string {
  const trimmed = name.trim();
  if (!trimmed) return '';

  const existingExact = new Set(existingMissionIds);
  const existingLower = new Set(existingMissionIds.map((id) => id.toLowerCase()));
  const isTaken = (candidate: string) =>
    existingExact.has(candidate) || existingLower.has(candidate.toLowerCase());

  let base = '';
  if (isValidMissionId(trimmed) && /[a-zA-Z0-9]/.test(trimmed)) {
    base = trimmed.slice(0, MAX_SLUG_BASE_LEN).replace(/[-_]+$/g, '') || trimmed.slice(0, MAX_SLUG_BASE_LEN);
  } else {
    const asciiTokens = trimmed.match(/[a-zA-Z0-9]+/g);
    if (asciiTokens && asciiTokens.length > 0) {
      base = asciiTokens
        .join('-')
        .toLowerCase()
        .slice(0, MAX_SLUG_BASE_LEN)
        .replace(/-+$/g, '');
    }
  }

  if (base && isValidMissionId(base)) {
    if (!isTaken(base)) return base;
    for (let n = 2; n < 10_000; n += 1) {
      const candidate = `${base}-${n}`;
      if (!isTaken(candidate)) return candidate;
    }
    return `${base}-${Date.now().toString(36)}`;
  }

  const prefix = template === 'research' ? 'research' : 'mission';
  for (let n = 1; n < 10_000; n += 1) {
    const candidate = `${prefix}-${n}`;
    if (!isTaken(candidate)) return candidate;
  }
  return `${prefix}-${Date.now().toString(36)}`;
}
