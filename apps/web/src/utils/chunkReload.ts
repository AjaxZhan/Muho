import React from 'react';

const STALE_CHUNK_RELOAD_KEY = 'muho_stale_chunk_reload_at';
const STALE_CHUNK_RELOAD_TTL_MS = 15_000;

export function isStaleChunkError(err: unknown): boolean {
  const msg =
    err instanceof Error
      ? `${err.name}: ${err.message}`
      : typeof err === 'string'
        ? err
        : '';
  return (
    /is not a valid JavaScript MIME type/i.test(msg) ||
    /Failed to fetch dynamically imported module/i.test(msg) ||
    /Importing a module script failed/i.test(msg) ||
    /error loading dynamically imported module/i.test(msg) ||
    /Loading chunk [\w-]+ failed/i.test(msg)
  );
}

/**
 * Reloads the page once when a lazy Vite chunk fails due to a stale `index.html`
 * after the Daemon/Web bundle was rebuilt or updated. Guarded by a short TTL in
 * `sessionStorage` so genuine server errors never cause an infinite reload loop.
 */
export function tryReloadOnceForStaleChunk(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.sessionStorage.getItem(STALE_CHUNK_RELOAD_KEY);
    const lastAt = raw ? Number(raw) : 0;
    if (
      Number.isFinite(lastAt) &&
      lastAt > 0 &&
      Date.now() - lastAt < STALE_CHUNK_RELOAD_TTL_MS
    ) {
      return false;
    }
    window.sessionStorage.setItem(STALE_CHUNK_RELOAD_KEY, String(Date.now()));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyWithChunkReload<T extends React.ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
): React.LazyExoticComponent<T> {
  return React.lazy(async () => {
    try {
      return await factory();
    } catch (err) {
      if (isStaleChunkError(err) && tryReloadOnceForStaleChunk()) {
        return new Promise<{ default: T }>(() => {});
      }
      throw err;
    }
  });
}
