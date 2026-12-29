import type { MissionFileScope } from '../../types/muho';

export const MARKDOWN_SCROLL_STORAGE_KEY = 'muho_markdown_scroll_v1';
export const DEFAULT_MAX_SCROLL_ENTRIES = 128;
export const SCROLL_RESTORE_TOLERANCE_PX = 2;
export const SCROLL_RESTORE_TIMEOUT_MS = 2500;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface MarkdownScrollStore {
  get(key: string): number;
  set(key: string, scrollTop: number): void;
  clear(): void;
  flush(): void;
  size(): number;
}

export interface MarkdownScrollStoreOptions {
  storage?: StorageLike | null;
  storageKey?: string;
  maxEntries?: number;
  persistDelayMs?: number;
}

export function buildMarkdownScrollKey(
  missionId: string,
  scope: MissionFileScope,
  currentRelPath: string,
  isExternal = false,
): string {
  return `${missionId}::${scope}::${isExternal ? 'ext' : 'rel'}::${currentRelPath}`;
}

export function isScrollInterruptKey(key: string): boolean {
  return (
    key === 'ArrowDown' ||
    key === 'ArrowUp' ||
    key === 'PageDown' ||
    key === 'PageUp' ||
    key === 'Home' ||
    key === 'End' ||
    key === ' '
  );
}

export function shouldIgnoreScrollEvent(
  container: { readonly clientHeight: number; readonly scrollHeight: number },
  active: boolean,
): boolean {
  if (!active) return true;
  return container.clientHeight === 0 && container.scrollHeight === 0;
}

function getDefaultSessionStorage(): StorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function hydrateEntries(
  storage: StorageLike | null,
  storageKey: string,
  maxEntries: number,
): Map<string, number> {
  const entries = new Map<string, number>();
  if (!storage) return entries;
  let raw: string | null = null;
  try {
    raw = storage.getItem(storageKey);
  } catch {
    return entries;
  }
  if (!raw) return entries;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return entries;
  }
  if (!Array.isArray(parsed)) return entries;
  for (const item of parsed) {
    if (!Array.isArray(item) || item.length !== 2) continue;
    const key = item[0];
    const value = item[1];
    if (
      typeof key !== 'string' ||
      key.length === 0 ||
      typeof value !== 'number' ||
      !Number.isFinite(value)
    ) {
      continue;
    }
    const normalized = Math.round(value);
    if (normalized <= 0) continue;
    entries.delete(key);
    entries.set(key, normalized);
  }
  while (entries.size > maxEntries) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
  return entries;
}

export function createMarkdownScrollStore(
  options: MarkdownScrollStoreOptions = {},
): MarkdownScrollStore {
  const storage = options.storage === undefined ? getDefaultSessionStorage() : options.storage;
  const storageKey = options.storageKey ?? MARKDOWN_SCROLL_STORAGE_KEY;
  const maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_SCROLL_ENTRIES);
  const persistDelayMs = Math.max(0, options.persistDelayMs ?? 120);

  let hydrated = false;
  let entries = new Map<string, number>();
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  let dirty = false;

  const ensureHydrated = () => {
    if (hydrated) return;
    hydrated = true;
    entries = hydrateEntries(storage, storageKey, maxEntries);
  };

  const writeNow = () => {
    if (persistTimer !== null) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    if (!dirty) return;
    dirty = false;
    if (!storage) return;
    try {
      if (entries.size === 0) {
        storage.removeItem(storageKey);
      } else {
        storage.setItem(storageKey, JSON.stringify(Array.from(entries.entries())));
      }
    } catch {
      // Best-effort persistence: ignore QuotaExceededError / SecurityError
    }
  };

  const schedulePersist = () => {
    dirty = true;
    if (!storage) return;
    if (persistDelayMs === 0) {
      writeNow();
      return;
    }
    if (persistTimer !== null) {
      clearTimeout(persistTimer);
    }
    persistTimer = setTimeout(() => {
      persistTimer = null;
      writeNow();
    }, persistDelayMs);
  };

  return {
    get(key: string): number {
      if (!key) return 0;
      ensureHydrated();
      const hit = entries.get(key);
      if (hit === undefined) return 0;
      // Refresh LRU recency
      entries.delete(key);
      entries.set(key, hit);
      return hit;
    },

    set(key: string, scrollTop: number): void {
      if (!key || !Number.isFinite(scrollTop)) return;
      ensureHydrated();
      const normalized = Math.max(0, Math.round(scrollTop));
      if (normalized <= 0) {
        if (entries.delete(key)) {
          schedulePersist();
        }
        return;
      }
      const prev = entries.get(key);
      entries.delete(key);
      entries.set(key, normalized);
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
      if (prev !== normalized) {
        schedulePersist();
      }
    },

    clear(): void {
      hydrated = true;
      entries.clear();
      if (persistTimer !== null) {
        clearTimeout(persistTimer);
        persistTimer = null;
      }
      dirty = false;
      if (!storage) return;
      try {
        storage.removeItem(storageKey);
      } catch {
        // Ignore storage errors
      }
    },

    flush(): void {
      writeNow();
    },

    size(): number {
      ensureHydrated();
      return entries.size;
    },
  };
}

export const defaultMarkdownScrollStore: MarkdownScrollStore = createMarkdownScrollStore();

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pagehide', () => {
    defaultMarkdownScrollStore.flush();
  });
}
