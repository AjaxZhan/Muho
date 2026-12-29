import { describe, expect, test } from 'bun:test';
import {
  MARKDOWN_SCROLL_STORAGE_KEY,
  type StorageLike,
  buildMarkdownScrollKey,
  createMarkdownScrollStore,
  isScrollInterruptKey,
  shouldIgnoreScrollEvent,
} from './markdownScrollStore';

function createMemoryStorage(initial?: Record<string, string>): StorageLike & {
  dump: () => Record<string, string>;
} {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    getItem(key) {
      return map.get(key) ?? null;
    },
    setItem(key, value) {
      map.set(key, value);
    },
    removeItem(key) {
      map.delete(key);
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

describe('markdownScrollStore', () => {
  test('isolates scroll positions per document, scope, mission, and external flag', () => {
    const store = createMarkdownScrollStore({ storage: null });
    const keyA = buildMarkdownScrollKey('m1', 'node:dev', 'docs/a.md', false);
    const keyB = buildMarkdownScrollKey('m1', 'node:dev', 'docs/b.md', false);
    const keyOtherScope = buildMarkdownScrollKey('m1', 'shared', 'docs/a.md', false);
    const keyOtherMission = buildMarkdownScrollKey('m2', 'node:dev', 'docs/a.md', false);
    const keyExternal = buildMarkdownScrollKey('m1', 'node:dev', '/tmp/a.md', true);

    store.set(keyA, 640);
    expect(store.get(keyA)).toBe(640);
    expect(store.get(keyB)).toBe(0);
    expect(store.get(keyOtherScope)).toBe(0);
    expect(store.get(keyOtherMission)).toBe(0);
    expect(store.get(keyExternal)).toBe(0);

    store.set(keyB, 180);
    expect(store.get(keyA)).toBe(640);
    expect(store.get(keyB)).toBe(180);
  });

  test('clears stored offset when scrolled back to top and ignores invalid values', () => {
    const storage = createMemoryStorage();
    const store = createMarkdownScrollStore({ storage, persistDelayMs: 0 });
    const keyA = buildMarkdownScrollKey('m1', 'shared', 'README.md');

    store.set(keyA, 412.6);
    expect(store.get(keyA)).toBe(413);
    expect(store.size()).toBe(1);

    // Non-finite values should not corrupt saved state
    store.set(keyA, Number.NaN);
    store.set(keyA, Number.POSITIVE_INFINITY);
    expect(store.get(keyA)).toBe(413);

    // Scrolling back to top removes entry and clears storage when empty
    store.set(keyA, 0);
    expect(store.get(keyA)).toBe(0);
    expect(store.size()).toBe(0);
    expect(storage.getItem(MARKDOWN_SCROLL_STORAGE_KEY)).toBeNull();
  });

  test('evicts least-recently-used documents while promoting active ones on get', () => {
    const store = createMarkdownScrollStore({ storage: null, maxEntries: 2 });
    const keyA = buildMarkdownScrollKey('m1', 'shared', 'a.md');
    const keyB = buildMarkdownScrollKey('m1', 'shared', 'b.md');
    const keyC = buildMarkdownScrollKey('m1', 'shared', 'c.md');

    store.set(keyA, 100);
    store.set(keyB, 200);
    // Touch keyA so keyB becomes the oldest
    expect(store.get(keyA)).toBe(100);

    store.set(keyC, 300);
    expect(store.size()).toBe(2);
    expect(store.get(keyA)).toBe(100);
    expect(store.get(keyB)).toBe(0);
    expect(store.get(keyC)).toBe(300);
  });

  test('persists to storage on flush and hydrates cleanly into a new store instance', () => {
    const storage = createMemoryStorage();
    const store1 = createMarkdownScrollStore({ storage, persistDelayMs: 500 });
    const keyA = buildMarkdownScrollKey('m1', 'node:n1', 'guide.md');
    const keyB = buildMarkdownScrollKey('m1', 'node:n1', 'notes.md');

    store1.set(keyA, 920);
    store1.set(keyB, 315);
    store1.flush();

    const store2 = createMarkdownScrollStore({ storage, persistDelayMs: 0 });
    expect(store2.get(keyA)).toBe(920);
    expect(store2.get(keyB)).toBe(315);

    store2.clear();
    expect(store2.size()).toBe(0);
    expect(storage.getItem(MARKDOWN_SCROLL_STORAGE_KEY)).toBeNull();
  });

  test('handles null, corrupt, and partially invalid storage payloads safely', () => {
    const nullStorage = createMemoryStorage({ [MARKDOWN_SCROLL_STORAGE_KEY]: 'null' });
    expect(createMarkdownScrollStore({ storage: nullStorage }).size()).toBe(0);

    const objectStorage = createMemoryStorage({ [MARKDOWN_SCROLL_STORAGE_KEY]: '{"a":100}' });
    expect(createMarkdownScrollStore({ storage: objectStorage }).size()).toBe(0);

    const badJsonStorage = createMemoryStorage({ [MARKDOWN_SCROLL_STORAGE_KEY]: '{broken' });
    expect(createMarkdownScrollStore({ storage: badJsonStorage }).size()).toBe(0);

    const mixedStorage = createMemoryStorage({
      [MARKDOWN_SCROLL_STORAGE_KEY]: JSON.stringify([
        ['', 100],
        ['neg', -20],
        ['zero', 0],
        ['bad-val', '500'],
        ['only-one'],
        ['valid-a', 250.4],
      ]),
    });
    const store = createMarkdownScrollStore({ storage: mixedStorage });
    expect(store.size()).toBe(1);
    expect(store.get('valid-a')).toBe(250);
    expect(store.get('neg')).toBe(0);
  });

  test('degrades gracefully when storage throws on read or write', () => {
    const throwingStorage: StorageLike = {
      getItem() {
        throw new Error('SecurityError');
      },
      setItem() {
        throw new Error('QuotaExceededError');
      },
      removeItem() {
        throw new Error('SecurityError');
      },
    };
    const store = createMarkdownScrollStore({ storage: throwingStorage, persistDelayMs: 0 });
    const key = buildMarkdownScrollKey('m1', 'shared', 'a.md');
    store.set(key, 512);
    expect(store.get(key)).toBe(512);
    store.clear();
    expect(store.get(key)).toBe(0);
  });

  test('classifies scroll interrupt keys and hidden/collapsed scroll events', () => {
    expect(isScrollInterruptKey('ArrowDown')).toBe(true);
    expect(isScrollInterruptKey('PageUp')).toBe(true);
    expect(isScrollInterruptKey(' ')).toBe(true);
    expect(isScrollInterruptKey('a')).toBe(false);
    expect(isScrollInterruptKey('Escape')).toBe(false);

    expect(shouldIgnoreScrollEvent({ clientHeight: 600, scrollHeight: 2000 }, false)).toBe(true);
    expect(shouldIgnoreScrollEvent({ clientHeight: 0, scrollHeight: 0 }, true)).toBe(true);
    expect(shouldIgnoreScrollEvent({ clientHeight: 600, scrollHeight: 2000 }, true)).toBe(false);
  });
});
