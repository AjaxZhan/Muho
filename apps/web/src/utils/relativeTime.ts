import { tr, getLocale } from '../i18n';
/**
 * Format a millisecond epoch timestamp as a compact relative duration
 * suitable for tight sidebar lists (e.g. "now", "6m", "2h", "1d", "3mo").
 * Returns `null` when the timestamp is missing or invalid.
 */
export function formatCompactRelativeTime(
  timestampMs: number | null | undefined,
  nowMs: number = Date.now(),
): string | null {
  if (typeof timestampMs !== 'number' || !Number.isFinite(timestampMs) || timestampMs <= 0) {
    return null;
  }
  const diffSec = Math.floor((nowMs - timestampMs) / 1000);
  if (diffSec < 60) return 'now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 30) return `${diffDay}d`;
  const diffMonth = Math.floor(diffDay / 30);
  if (diffMonth < 12) return `${diffMonth}mo`;
  const diffYear = Math.floor(diffDay / 365);
  return `${diffYear}y`;
}

export function formatLastActiveTitle(timestampMs: number | null | undefined): string | undefined {
  if (typeof timestampMs !== 'number' || !Number.isFinite(timestampMs) || timestampMs <= 0) {
    return undefined;
  }
  try {
    return tr('上次活跃：{0}', new Date(timestampMs).toLocaleString(getLocale()));
  } catch {
    return undefined;
  }
}
