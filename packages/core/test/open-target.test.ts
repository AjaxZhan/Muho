import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MockHcClient } from '@muho/hc-client';
import {
  MuhoDaemon,
  OpenTargetError,
  type ResolvedOpenTarget,
  resolveOpenTarget,
} from '../src/index.ts';

describe('resolveOpenTarget & POST /api/ui/open', () => {
  test('resolves external URLs, file:// URIs, ~ paths, relative paths, :line:col, and fallbackTarget', () => {
    const root = mkdtempSync(join(tmpdir(), 'muho-open-unit-'));
    const fakeHome = join(root, 'home');
    const workspace = join(root, 'workspace');
    const showcaseDir = join(fakeHome, '.gemini', 'brain', 'scratch');
    mkdirSync(showcaseDir, { recursive: true });
    mkdirSync(join(workspace, 'src'), { recursive: true });

    const htmlFile = join(showcaseDir, 'showcase.html');
    const tsFile = join(workspace, 'src', 'app.ts');
    const spaceFile = join(workspace, 'my report.html');
    writeFileSync(htmlFile, '<h1>ok</h1>');
    writeFileSync(tsFile, 'export const ok = true;\n');
    writeFileSync(spaceFile, '<h1>spaced</h1>');

    try {
      expect(resolveOpenTarget({ target: 'https://example.com/docs?q=1#top' })).toEqual({
        kind: 'url',
        url: 'https://example.com/docs?q=1#top',
        display: 'https://example.com/docs?q=1#top',
      });

      expect(
        resolveOpenTarget(
          { target: '~/.gemini/brain/scratch/showcase.html' },
          { homeDir: fakeHome, defaultBaseDir: workspace },
        ),
      ).toEqual({
        kind: 'path',
        path: htmlFile,
        display: htmlFile,
        line: undefined,
        column: undefined,
      });

      expect(
        resolveOpenTarget(
          { target: `${pathToFileURL(spaceFile).toString()}#L12C4` },
          { homeDir: fakeHome, defaultBaseDir: workspace },
        ),
      ).toEqual({
        kind: 'path',
        path: spaceFile,
        display: spaceFile,
        line: 12,
        column: 4,
      });

      expect(
        resolveOpenTarget(
          { target: 'src/app.ts:42:7', cwd: workspace },
          { homeDir: fakeHome, defaultBaseDir: fakeHome },
        ),
      ).toEqual({
        kind: 'path',
        path: tsFile,
        display: tsFile,
        line: 42,
        column: 7,
      });

      expect(
        resolveOpenTarget(
          {
            target: 'src/app.ts_spurious_joined',
            fallbackTarget: 'src/app.ts',
            cwd: workspace,
          },
          { homeDir: fakeHome, defaultBaseDir: fakeHome },
        ),
      ).toEqual({
        kind: 'path',
        path: tsFile,
        display: tsFile,
        line: undefined,
        column: undefined,
      });

      expect(() => resolveOpenTarget({ target: 'javascript:alert(1)' })).toThrow(OpenTargetError);
      expect(() =>
        resolveOpenTarget({ target: '/home/ubuntu/out.html', machine: 'gpu-box' }),
      ).toThrow(OpenTargetError);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('POST /api/ui/open validates auth, resolves targets, and invokes externalOpener', async () => {
    const muhoHome = mkdtempSync(join(tmpdir(), 'muho-open-daemon-'));
    const fakeHome = join(muhoHome, 'fake-home');
    mkdirSync(join(fakeHome, 'docs'), { recursive: true });
    const docPath = join(fakeHome, 'docs', 'preview.html');
    writeFileSync(docPath, '<p>preview</p>');

    const openedTargets: ResolvedOpenTarget[] = [];
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      port: 0,
      enableBackgroundLoops: false,
      localHomeDir: fakeHome,
      externalOpener: async (resolved) => {
        openedTargets.push(resolved);
      },
    });
    const info = await daemon.start(0);

    try {
      const base = info.url;
      const headers = {
        Authorization: `Bearer ${info.token}`,
        'Content-Type': 'application/json',
      };

      // Unauthenticated request rejected
      const unauth = await fetch(`${base}/api/ui/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: 'https://example.com' }),
      });
      expect(unauth.status).toBe(401);

      // Open HTTPS URL
      const urlRes = await fetch(`${base}/api/ui/open`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ target: 'https://muho.dev/docs' }),
      });
      expect(urlRes.status).toBe(200);
      expect(await urlRes.json()).toEqual({
        ok: true,
        kind: 'url',
        opened: 'https://muho.dev/docs',
      });

      // Open ~ path
      const pathRes = await fetch(`${base}/api/ui/open`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ target: '~/docs/preview.html' }),
      });
      expect(pathRes.status).toBe(200);
      expect(await pathRes.json()).toEqual({
        ok: true,
        kind: 'path',
        opened: docPath,
      });

      // Remote machine path returns 422 remote_path
      const remoteRes = await fetch(`${base}/api/ui/open`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ target: '/home/user/out.html', machine: 'gpu-1' }),
      });
      expect(remoteRes.status).toBe(422);
      expect(((await remoteRes.json()) as { error: { kind: string } }).error.kind).toBe(
        'remote_path',
      );

      // Missing local path returns 404 not_found
      const missingRes = await fetch(`${base}/api/ui/open`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ target: '~/docs/does-not-exist.html' }),
      });
      expect(missingRes.status).toBe(404);
      expect(((await missingRes.json()) as { error: { kind: string } }).error.kind).toBe(
        'not_found',
      );

      // Unsafe scheme rejected with 400
      const badSchemeRes = await fetch(`${base}/api/ui/open`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ target: 'javascript:alert(1)' }),
      });
      expect(badSchemeRes.status).toBe(400);

      expect(openedTargets).toEqual([
        { kind: 'url', url: 'https://muho.dev/docs', display: 'https://muho.dev/docs' },
        { kind: 'path', path: docPath, display: docPath, line: undefined, column: undefined },
      ]);
    } finally {
      await daemon.stop();
      rmSync(muhoHome, { recursive: true, force: true });
    }
  });
});
