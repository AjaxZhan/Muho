import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test('returns 404 (not index.html) for missing hashed JS/CSS assets while keeping SPA fallback for routes', async () => {
    const home = mkdtempSync(join(tmpdir(), 'muho-static-home-'));
    const webDist = mkdtempSync(join(tmpdir(), 'muho-static-dist-'));
    tmpDirs.push(home, webDist);

    mkdirSync(join(webDist, 'assets'), { recursive: true });
    writeFileSync(join(webDist, 'index.html'), '<!doctype html><html><body>MUHO_SPA</body></html>');
    writeFileSync(join(webDist, 'assets', 'FilesTab-new.js'), 'export default 1;\n');

    const daemon = new MuhoDaemon({
      muhoHome: home,
      hc: new MockHcClient(),
      enableBackgroundLoops: false,
      webDistDir: webDist,
    });
    daemons.push(daemon);
    const info = await daemon.start(0);

    const missingChunk = await fetch(`${info.url}/assets/FilesTab-old.js`);
    expect(missingChunk.status).toBe(404);
    expect(missingChunk.headers.get('content-type') ?? '').toContain('text/plain');
    expect(await missingChunk.text()).not.toContain('MUHO_SPA');

    const missingCss = await fetch(`${info.url}/assets/missing.css`);
    expect(missingCss.status).toBe(404);

    const existingChunk = await fetch(`${info.url}/assets/FilesTab-new.js`);
    expect(existingChunk.status).toBe(200);
    expect(existingChunk.headers.get('content-type') ?? '').toContain('javascript');

    const spaRoute = await fetch(`${info.url}/missions/demo`);
    expect(spaRoute.status).toBe(200);
    expect(spaRoute.headers.get('content-type') ?? '').toContain('text/html');
    expect(await spaRoute.text()).toContain('MUHO_SPA');
  });
});
