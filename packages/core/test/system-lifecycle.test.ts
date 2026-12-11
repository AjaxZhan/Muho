import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import {
  detectRuntimeMode,
  getPlatformTarget,
  isNewerSemver,
  MuhoDaemon,
} from '../src/index.ts';

const tempDirs: string[] = [];
const daemons: MuhoDaemon[] = [];

function createTempMuhoHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'muho-sys-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (daemons.length > 0) {
    const d = daemons.pop();
    if (d) await d.stop().catch(() => {});
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('Phase 1: System runtime info & graceful daemon restart', () => {
  test('detectRuntimeMode classifies desktop_sidecar, supervised, standalone_binary, and dev_source', () => {
    expect(detectRuntimeMode({ MUHO_MANAGED_BY: 'tauri' }, '/usr/bin/muho', ['muho'])).toBe(
      'desktop_sidecar',
    );
    expect(detectRuntimeMode({ INVOCATION_ID: 'abc' }, '/usr/local/bin/muho', ['muho'])).toBe(
      'supervised',
    );
    expect(detectRuntimeMode({ MUHO_SUPERVISED: '1' }, '/usr/local/bin/muho', ['muho'])).toBe(
      'supervised',
    );
    expect(
      detectRuntimeMode({}, '/Users/u/.local/bin/muho', ['muho', 'serve'], 'file:///$bunfs/root/bin.ts'),
    ).toBe('standalone_binary');
    expect(
      detectRuntimeMode({}, '/opt/homebrew/bin/bun', ['bun', 'packages/cli/src/bin.ts', 'serve'], 'file:///repo/runtime-info.ts'),
    ).toBe('dev_source');
  });

  test('isNewerSemver compares major, minor, patch, and prerelease tags accurately', () => {
    expect(isNewerSemver('1.0.1', '1.0.0')).toBe(true);
    expect(isNewerSemver('v1.2.0', '1.1.9')).toBe(true);
    expect(isNewerSemver('1.0.0', '1.0.0')).toBe(false);
    expect(isNewerSemver('0.9.9', '1.0.0')).toBe(false);
    expect(isNewerSemver('1.0.0', '1.0.0-beta.1')).toBe(true);
    expect(isNewerSemver('1.0.0-beta.1', '1.0.0')).toBe(false);
    expect(isNewerSemver('1.0.0-beta.2', '1.0.0-beta.1')).toBe(true);
  });

  test('exposes /api/ui/system/info and /api/ui/system/daemon/restart with strict operator auth', async () => {
    const muhoHome = createTempMuhoHome();
    const hc = new MockHcClient();
    let restartReason: string | undefined;
    let restartCalls = 0;

    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      enableBackgroundLoops: false,
      runtimeMode: 'standalone_binary',
      onRestartRequested: ({ reason }) => {
        restartCalls += 1;
        restartReason = reason;
      },
    });
    daemons.push(daemon);
    const info = await daemon.start(0);

    // 1. Operator can query /api/ui/system/info
    const infoRes = await fetch(`${info.url}/api/ui/system/info`, {
      headers: { Authorization: `Bearer ${info.token}` },
    });
    expect(infoRes.status).toBe(200);
    const sysInfo = (await infoRes.json()) as {
      version: string;
      runtimeMode: string;
      pid: number;
      port: number;
      canRestart: boolean;
      canSelfUpdate: boolean;
    };
    expect(sysInfo.runtimeMode).toBe('standalone_binary');
    expect(sysInfo.pid).toBe(info.pid);
    expect(sysInfo.port).toBe(info.port);
    expect(sysInfo.canRestart).toBe(true);
    expect(sysInfo.canSelfUpdate).toBe(true);

    // 2. Managed Node token is rejected on /api/ui/system/*
    const nodeToken = daemon.auth.issueNodeToken('demo', 'worker1');
    const unauthRes = await fetch(`${info.url}/api/ui/system/daemon/restart`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${nodeToken}` },
    });
    expect(unauthRes.status).toBe(403);

    // 3. Operator triggers graceful restart -> 202 Accepted and callback fires once
    const restartRes = await fetch(`${info.url}/api/ui/system/daemon/restart`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${info.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reason: 'test_restart' }),
    });
    expect(restartRes.status).toBe(202);
    const restartBody = (await restartRes.json()) as {
      ok: boolean;
      restarting: boolean;
      oldPid: number;
    };
    expect(restartBody.ok).toBe(true);
    expect(restartBody.restarting).toBe(true);
    expect(restartBody.oldPid).toBe(info.pid);

    // Duplicate call returns alreadyScheduled
    const dupRes = await fetch(`${info.url}/api/ui/system/daemon/restart`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${info.token}` },
    });
    expect(dupRes.status).toBe(202);
    const dupBody = (await dupRes.json()) as { alreadyScheduled?: boolean };
    expect(dupBody.alreadyScheduled).toBe(true);

    await new Promise((r) => setTimeout(r, 200));
    expect(restartCalls).toBe(1);
    expect(restartReason).toBe('test_restart');
  });

  test('Phase 2: checks hc-core updates, updates local & remote machines, and restarts hc-core', async () => {
    const muhoHome = createTempMuhoHome();
    const hc = new MockHcClient();
    hc.setMockVersion('0.1.20');
    await hc.machineAdd({ name: 'gpu-1', target: 'user@gpu-1' });

    let fetchCalls = 0;
    const mockFetch: typeof fetch = (async () => {
      fetchCalls += 1;
      return new Response(JSON.stringify({ version: '0.1.25' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      enableBackgroundLoops: false,
      hcReleasesUrl: 'https://releases.herdr.test',
      updateFetchFn: mockFetch,
    });
    daemons.push(daemon);
    const info = await daemon.start(0);

    // 1. Check updates -> detects 0.1.25 > 0.1.20
    const checkRes = await fetch(`${info.url}/api/ui/system/hc/check`, {
      headers: { Authorization: `Bearer ${info.token}` },
    });
    expect(checkRes.status).toBe(200);
    const checkBody = (await checkRes.json()) as {
      currentVersion: string;
      latestVersion: string;
      updateAvailable: boolean;
      remoteMachines: Array<{ name: string }>;
    };
    expect(checkBody.currentVersion).toBe('0.1.20');
    expect(checkBody.latestVersion).toBe('0.1.25');
    expect(checkBody.updateAvailable).toBe(true);
    expect(checkBody.remoteMachines.some((m) => m.name === 'gpu-1')).toBe(true);
    expect(fetchCalls).toBe(1);

    // Second check without force uses cache
    const cachedRes = await fetch(`${info.url}/api/ui/system/hc/check`, {
      headers: { Authorization: `Bearer ${info.token}` },
    });
    expect(cachedRes.status).toBe(200);
    expect(fetchCalls).toBe(1);

    // 2. Update local hc-core to 0.1.25 and sync remotes
    const updateRes = await fetch(`${info.url}/api/ui/system/hc/update`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${info.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ version: '0.1.25', syncRemotes: true }),
    });
    expect(updateRes.status).toBe(200);
    const updateBody = (await updateRes.json()) as {
      ok: boolean;
      previousVersion: string;
      currentVersion: string;
      remoteResults: Array<{ machine: string; ok: boolean }>;
    };
    expect(updateBody.ok).toBe(true);
    expect(updateBody.previousVersion).toBe('0.1.20');
    expect(updateBody.currentVersion).toBe('0.1.25');
    expect(updateBody.remoteResults.length).toBe(1);
    expect(updateBody.remoteResults[0]).toMatchObject({ machine: 'gpu-1', ok: true });

    // 3. Restart hc-core
    const hcRestartRes = await fetch(`${info.url}/api/ui/system/hc/restart`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${info.token}` },
    });
    expect(hcRestartRes.status).toBe(200);
    expect(hc.serverRestartCount).toBe(1);
  });

  test('Phase 3: GitHub Releases self-update verifies SHA-256, swaps binary & web-dist atomically, and stops at 100% ready_to_restart', async () => {
    const muhoHome = createTempMuhoHome();
    const binDir = createTempMuhoHome();
    const fakeExecPath = join(binDir, 'muho');
    writeFileSync(fakeExecPath, '#!/bin/sh\necho old-1.0.0\n', { mode: 0o755 });

    // Build a real .tar.gz release bundle for the current platform target
    const target = getPlatformTarget();
    const assetName = `muho-1.2.0-${target}.tar.gz`;
    const packDir = createTempMuhoHome();
    writeFileSync(join(packDir, 'muho'), '#!/bin/sh\necho new-1.2.0\n', { mode: 0o755 });
    mkdirSync(join(packDir, 'web-dist'), { recursive: true });
    writeFileSync(join(packDir, 'web-dist', 'index.html'), '<h1>Muho 1.2.0</h1>');
    const archivePath = join(packDir, assetName);
    const tar = Bun.spawnSync(['tar', '-czf', archivePath, '-C', packDir, 'muho', 'web-dist']);
    expect(tar.exitCode).toBe(0);

    const archiveBytes = readFileSync(archivePath);
    const archiveSha = createHash('sha256').update(archiveBytes).digest('hex');
    let serveBadHash = false;
    let restartTriggered = false;

    const mockFetch: typeof fetch = (async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v1.2.0',
            name: 'Muho v1.2.0',
            body: 'Release notes for v1.2.0',
            published_at: '2026-12-11T00:00:00Z',
            html_url: 'https://github.com/AjaxZhan/muho/releases/tag/v1.2.0',
            prerelease: false,
            assets: [
              {
                name: assetName,
                browser_download_url: `https://downloads.test/${assetName}`,
                size: archiveBytes.byteLength,
              },
              {
                name: 'SHA256SUMS.txt',
                browser_download_url: 'https://downloads.test/SHA256SUMS.txt',
                size: 128,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json', etag: '"v120"' } },
        );
      }
      if (url.endsWith(assetName)) {
        return new Response(archiveBytes, {
          status: 200,
          headers: { 'Content-Length': String(archiveBytes.byteLength) },
        });
      }
      if (url.endsWith('SHA256SUMS.txt')) {
        const hash = serveBadHash ? '0'.repeat(64) : archiveSha;
        return new Response(`${hash}  ${assetName}\n`, { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      enableBackgroundLoops: false,
      runtimeMode: 'standalone_binary',
      currentVersionOverride: '1.0.0',
      selfUpdateExecPath: fakeExecPath,
      githubApiBaseUrl: 'https://api.github.test',
      updateFetchFn: mockFetch,
      onRestartRequested: () => {
        restartTriggered = true;
      },
    });
    daemons.push(daemon);
    const info = await daemon.start(0);

    // 1. Check update detects v1.2.0
    const checkRes = await fetch(`${info.url}/api/ui/system/update/check`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: true }),
    });
    expect(checkRes.status).toBe(200);
    const checkBody = (await checkRes.json()) as {
      phase: string;
      latestVersion: string;
      updateAvailable: boolean;
    };
    expect(checkBody.phase).toBe('available');
    expect(checkBody.latestVersion).toBe('1.2.0');
    expect(checkBody.updateAvailable).toBe(true);

    // 2. Bad SHA-256 is rejected without modifying original binary
    serveBadHash = true;
    const badRes = await fetch(`${info.url}/api/ui/system/update/apply`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ wait: true }),
    });
    expect(badRes.status).toBe(400);
    expect(readFileSync(fakeExecPath, 'utf8')).toContain('old-1.0.0');

    // 3. Valid SHA-256 installs atomically, reaches 100% ready_to_restart, does NOT auto-restart
    serveBadHash = false;
    const okRes = await fetch(`${info.url}/api/ui/system/update/apply`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ wait: true }),
    });
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as {
      phase: string;
      progressPercent: number;
      installedVersion: string;
    };
    expect(okBody.phase).toBe('ready_to_restart');
    expect(okBody.progressPercent).toBe(100);
    expect(okBody.installedVersion).toBe('1.2.0');
    expect(restartTriggered).toBe(false);

    // Verify atomic binary swap + backup + web-dist swap
    expect(readFileSync(fakeExecPath, 'utf8')).toContain('new-1.2.0');
    expect(existsSync(`${fakeExecPath}.bak.1.0.0`)).toBe(true);
    expect(readFileSync(join(muhoHome, 'web-dist', 'index.html'), 'utf8')).toContain('Muho 1.2.0');
  });
});
