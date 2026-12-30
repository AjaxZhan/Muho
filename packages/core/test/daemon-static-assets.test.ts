import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import { MuhoDaemon } from '../src/daemon/server.ts';

describe('Daemon static Web Workbench serving', () => {
  const tmpDirs: string[] = [];
  const daemons: MuhoDaemon[] = [];

  afterEach(async () => {
    while (daemons.length > 0) {
      await daemons.pop()?.stop();
    }
    // Windows cannot unlink SQLite files until the last statement handle is released.
    if (process.platform === 'win32') Bun.gc(true);
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop();
      if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    }
  });

  test('returns 404 (not index.html) for missing hashed JS/CSS assets while keeping SPA fallback for routes', async () => {
    const home = mkdtempSync(join(tmpdir(), 'muho-static-home-'));
    const webDist = mkdtempSync(join(tmpdir(), 'muho-static-dist-'));
    tmpDirs.push(home, webDist);

    mkdirSync(join(webDist, 'assets'), { recursive: true });
    writeFileSync(join(webDist, 'index.html'), '<!doctype html><html><body>MUHO_SPA</body></html>');
    writeFileSync(join(webDist, 'assets', 'FilesTab-new.js'), 'export default 1;\n');
    writeFileSync(join(webDist, 'assets', 'pdf.worker.mjs'), 'export default 1;\n');
    writeFileSync(
      join(webDist, 'assets', 'mission-templates-abc123.webp'),
      Buffer.from('RIFF0000WEBP'),
    );

    const daemon = new MuhoDaemon({
      muhoHome: home,
      hc: new MockHcClient(),
      enableBackgroundLoops: false,
      webDistDir: webDist,
    });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const worker = await fetch(`${info.url}/assets/pdf.worker.mjs`);
    expect(worker.headers.get('content-type')).toContain('application/javascript');
    await worker.text();

    const art = await fetch(`${info.url}/assets/mission-templates-abc123.webp`);
    expect(art.status).toBe(200);
    expect(art.headers.get('content-type')).toBe('image/webp');
    expect(art.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(await art.text()).toBe('RIFF0000WEBP');

    const artRetry = await fetch(`${info.url}/assets/mission-templates-abc123.webp?retry=1`);
    expect(artRetry.status).toBe(200);
    expect(artRetry.headers.get('content-type')).toBe('image/webp');
    expect(artRetry.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(await artRetry.text()).toBe('RIFF0000WEBP');

    const missingChunk = await fetch(`${info.url}/assets/FilesTab-old.js`);
    expect(missingChunk.status).toBe(404);
    expect(missingChunk.headers.get('content-type') ?? '').toContain('text/plain');
    expect(await missingChunk.text()).not.toContain('MUHO_SPA');

    const missingCss = await fetch(`${info.url}/assets/missing.css`);
    expect(missingCss.status).toBe(404);
    expect(await missingCss.text()).not.toContain('MUHO_SPA');

    const existingChunk = await fetch(`${info.url}/assets/FilesTab-new.js`);
    expect(existingChunk.status).toBe(200);
    expect(existingChunk.headers.get('content-type') ?? '').toContain('javascript');
    expect(await existingChunk.text()).toBe('export default 1;\n');

    const spaRoute = await fetch(`${info.url}/missions/demo`);
    expect(spaRoute.status).toBe(200);
    expect(spaRoute.headers.get('content-type') ?? '').toContain('text/html');
    expect(await spaRoute.text()).toContain('MUHO_SPA');
  });
});
