import { describe, expect, test } from 'bun:test';
import { isStaleChunkError } from './chunkReload';

describe('isStaleChunkError', () => {
  test('matches WebKit/Chromium/Firefox stale dynamic import errors', () => {
    expect(
      isStaleChunkError(new TypeError("'text/html' is not a valid JavaScript MIME type.")),
    ).toBe(true);
    expect(
      isStaleChunkError(
        new TypeError('Failed to fetch dynamically imported module: http://127.0.0.1:47775/assets/FilesTab-old.js'),
      ),
    ).toBe(true);
    expect(isStaleChunkError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isStaleChunkError(new Error('Loading chunk FilesTab failed.'))).toBe(true);
  });

  test('ignores unrelated runtime errors', () => {
    expect(isStaleChunkError(new TypeError("Cannot read properties of undefined (reading 'id')"))).toBe(
      false,
    );
    expect(isStaleChunkError(new Error('Network offline'))).toBe(false);
    expect(isStaleChunkError(null)).toBe(false);
  });
});
