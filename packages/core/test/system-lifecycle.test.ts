import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import {
  buildSelfRelayArgs,
  buildSelfRelayEnv,
  detectRuntimeMode,
  formatUpdateNetworkError,
  getPlatformTarget,
  hasLiveDesktopSupervisor,
  isNewerSemver,
  MuhoDaemon,
  MuhoUpdateService,
  parseMacOsScutilProxy,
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

  test('detects orphaned desktop_sidecar supervisors and builds safe self-relay args/env', () => {
    // Live matching supervisor PID -> safe to exit with code 42
    expect(
      hasLiveDesktopSupervisor(
        { MUHO_MANAGED_BY: 'tauri', MUHO_SUPERVISOR_PID: '4321' },
        4321,
        (pid) => pid === 4321,
      ),
    ).toBe(true);

    // Reparented / mismatched or dead supervisor PID -> must self-relay instead of exiting 42
    expect(
      hasLiveDesktopSupervisor(
        { MUHO_MANAGED_BY: 'tauri', MUHO_SUPERVISOR_PID: '4321' },
        1,
        (pid) => pid === 4321,
      ),
    ).toBe(false);
    expect(
      hasLiveDesktopSupervisor(
        { MUHO_MANAGED_BY: 'tauri', MUHO_SUPERVISOR_PID: '4321' },
        4321,
        () => false,
      ),
    ).toBe(false);

    // Legacy Desktop spawn without MUHO_SUPERVISOR_PID: ppid=1 is orphaned
    expect(hasLiveDesktopSupervisor({ MUHO_MANAGED_BY: 'tauri' }, 1)).toBe(false);
    expect(hasLiveDesktopSupervisor({ MUHO_MANAGED_BY: 'tauri' }, 9876)).toBe(true);
    expect(hasLiveDesktopSupervisor({}, 9876)).toBe(false);

    // Self-relay argv stripping: dev source, compiled /$bunfs/, and compiled non-bun
    expect(
      buildSelfRelayArgs(
        ['bun', '/repo/packages/cli/src/bin.ts', 'serve', '--port', '3721', '--wait-pid', '111'],
        'dev_source',
        '/opt/homebrew/bin/bun',
        999,
      ),
    ).toEqual(['/repo/packages/cli/src/bin.ts', 'serve', '--port', '3721', '--wait-pid', '999']);

    expect(
      buildSelfRelayArgs(
        ['/Applications/Muho.app/Contents/MacOS/muho-daemon', '/$bunfs/root/muho', 'serve', '--wait-pid=222'],
        'desktop_sidecar',
        '/Applications/Muho.app/Contents/MacOS/muho-daemon',
        888,
      ),
    ).toEqual(['serve', '--wait-pid', '888']);

    expect(
      buildSelfRelayArgs(
        ['/usr/local/bin/muho', 'muho', 'serve', '--port', '3721'],
        'desktop_sidecar',
        '/usr/local/bin/muho',
        777,
      ),
    ).toEqual(['serve', '--port', '3721', '--wait-pid', '777']);

    // Env cleanup preserves MUHO_DESKTOP_APP_PATH for bundle-safe updates
    const detachedEnv = buildSelfRelayEnv(
      {
        PATH: '/usr/bin',
        MUHO_MANAGED_BY: 'tauri',
        MUHO_SUPERVISOR_PID: '4321',
        MUHO_DESKTOP_APP_PATH: '/Applications/Muho.app',
      },
      true,
    );
    expect(detachedEnv.MUHO_MANAGED_BY).toBeUndefined();
    expect(detachedEnv.MUHO_SUPERVISOR_PID).toBeUndefined();
    expect(detachedEnv.MUHO_DESKTOP_APP_PATH).toBe('/Applications/Muho.app');
    expect(detachedEnv.PATH).toBe('/usr/bin');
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
    const mockFetch = (async () => {
      fetchCalls += 1;
      return new Response(JSON.stringify({ version: '0.1.25' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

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

  test('macOS system notifications fire on node completion, blocked, error, inbox creation, and respect config/test API', async () => {
    const muhoHome = createTempMuhoHome();
    const hc = new MockHcClient();
    const sent: Array<{ title: string; subtitle: string; body: string; sound: string }> = [];

    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      enableBackgroundLoops: true,
      blockedDebounceMs: 20,
      notificationPlatform: 'darwin',
      notificationSender: async (n) => {
        sent.push(n);
      },
    });
    daemons.push(daemon);
    const info = await daemon.start(0);

    // Create a mission and node
    const createMissionRes = await fetch(`${info.url}/api/ui/missions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mission: {
          version: 1,
          mission: { id: 'exp-alpha', name: 'ICSE 实验', background: '测试通知' },
          nodes: [],
          shared: { dir: 'shared' },
        },
      }),
    });
    expect(createMissionRes.status).toBe(201);

    const addNodeRes = await fetch(`${info.url}/api/ui/missions/exp-alpha/nodes`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'trainer',
        hc: { machine: 'local', space: 'exp-alpha', tag: 'trainer' },
        workspace: { path: muhoHome, isolation: 'none' },
        agent: { client: 'codex', role: '训练节点' },
        spawn: true,
      }),
    });
    expect(addNodeRes.status).toBe(201);
    const { node } = (await addNodeRes.json()) as { node: { hcAddress: string } };
    const addr = node.hcAddress;
    expect(addr).toBeTruthy();

    // 1. working -> done triggers node_completed notification with Mission name & Node ID
    hc.setTerminalStatus(addr, { state: 'working', msg: 'Training epoch 1' });
    await new Promise((r) => setTimeout(r, 40));
    hc.setTerminalStatus(addr, { state: 'done', msg: 'Epoch 10 finished' });
    await new Promise((r) => setTimeout(r, 40));

    // Immediate done -> idle must NOT fire a duplicate completion notification
    hc.setTerminalStatus(addr, { state: 'idle' });
    await new Promise((r) => setTimeout(r, 40));

    expect(sent.length).toBe(1);
    expect(sent[0].title).toContain('任务完成');
    expect(sent[0].subtitle).toBe('ICSE 实验 / trainer');
    expect(sent[0].body).toContain('Epoch 10 finished');
    expect(sent[0].sound).toBe('Glass');

    // 2. blocked & error transitions trigger respective notifications
    hc.setTerminalStatus(addr, { state: 'blocked', msg: 'Approve rm command?' });
    await new Promise((r) => setTimeout(r, 40));
    expect(sent.length).toBe(2);
    expect(sent[1].title).toContain('等待确认');
    expect(sent[1].subtitle).toBe('ICSE 实验 / trainer');

    hc.setTerminalStatus(addr, { state: 'error', msg: 'CUDA OOM' });
    await new Promise((r) => setTimeout(r, 40));
    expect(sent.length).toBe(3);
    expect(sent[2].title).toContain('异常');

    // 3. Updating config persists sound & disables nodeError
    const putRes = await fetch(`${info.url}/api/ui/system/notifications`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sound: 'Ping', events: { nodeError: false } }),
    });
    expect(putRes.status).toBe(200);
    const putBody = (await putRes.json()) as {
      supported: boolean;
      provider: string;
      config: { sound: string; events: { nodeError: boolean } };
    };
    expect(putBody.supported).toBe(true);
    expect(putBody.provider).toBe('macos_osascript');
    expect(putBody.config.sound).toBe('Ping');
    expect(putBody.config.events.nodeError).toBe(false);

    // 4. Test notification endpoint sends immediately using updated sound
    const testRes = await fetch(`${info.url}/api/ui/system/notifications/test`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${info.token}` },
    });
    expect(testRes.status).toBe(200);
    const testBody = (await testRes.json()) as { delivered: boolean };
    expect(testBody.delivered).toBe(true);
    expect(sent[sent.length - 1].title).toContain('测试通知');
    expect(sent[sent.length - 1].sound).toBe('Ping');
  });

  test('Desktop native notification WS subscriber receives missionId/nodeId payload and suppresses osascript fallback', async () => {
    const muhoHome = createTempMuhoHome();
    const hc = new MockHcClient();
    const osascriptFallbackSent: Array<{ title: string; subtitle: string; body: string }> = [];

    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      enableBackgroundLoops: true,
      notificationPlatform: 'darwin',
      notificationSender: async (n) => {
        osascriptFallbackSent.push(n);
      },
    });
    daemons.push(daemon);
    const info = await daemon.start(0);

    // Connect a simulated Tauri Desktop client with desktop_notify=1
    const wsUrl = `${info.url.replace(/^http/, 'ws')}/ws/system/events?desktop_notify=1`;
    const received: Array<Record<string, unknown>> = [];
    const ws = new WebSocket(wsUrl, {
      headers: { Authorization: `Bearer ${info.token}` },
    } as unknown as string[]);

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WS connect timeout')), 3000);
      ws.onmessage = (ev) => {
        const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        received.push(msg);
        if (msg.type === 'connected') {
          clearTimeout(timer);
          resolve();
        }
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error('WS error'));
      };
    });

    try {
      ws.send('null');
      ws.send(JSON.stringify({ type: 'ping', id: 'invalid' }));
      ws.send(JSON.stringify({ type: 'ping', id: 42 }));

      // Provider switches to desktop_native while desktop client is connected
      const statusRes = await fetch(`${info.url}/api/ui/system/notifications`, {
        headers: { Authorization: `Bearer ${info.token}` },
      });
      expect(statusRes.status).toBe(200);
      const statusJson = (await statusRes.json()) as { provider: string; supported: boolean };
      expect(statusJson.supported).toBe(true);
      expect(statusJson.provider).toBe('desktop_native');

      // Fire a notification carrying missionId & nodeId
      const notifRes = await daemon.notifications.notify({
        type: 'node_completed',
        title: 'Muho · 任务完成',
        subtitle: 'Flux运营平台开发 / Dev-node',
        body: '已完成构建',
        missionId: 'flux-lumen',
        nodeId: 'dev_1',
        bypassCooldown: true,
      });
      expect(notifRes.delivered).toBe(true);

      await new Promise((r) => setTimeout(r, 50));

      // Desktop WS client received the structured notification; osascript fallback was NOT invoked!
      expect(received.filter((m) => m.type === 'pong')).toEqual([{ type: 'pong', id: 42 }]);
      const pushed = received.find((m) => m.type === 'system.notification') as
        | {
            notification?: {
              missionId?: string | null;
              nodeId?: string | null;
              title?: string;
              subtitle?: string;
            };
          }
        | undefined;
      expect(pushed?.notification?.missionId).toBe('flux-lumen');
      expect(pushed?.notification?.nodeId).toBe('dev_1');
      expect(pushed?.notification?.subtitle).toBe('Flux运营平台开发 / Dev-node');
      expect(osascriptFallbackSent.length).toBe(0);
    } finally {
      ws.close();
    }
  });

  test('Desktop sidecar self-update selects .app.tar.gz, verifies SHA-256, atomically swaps Muho.app with backup, and waits for explicit relaunch', async () => {
    const muhoHome = createTempMuhoHome();
    const fakeAppsDir = join(muhoHome, 'fake-apps');
    const targetApp = join(fakeAppsDir, 'Muho.app');
    const oldMacOsDir = join(targetApp, 'Contents', 'MacOS');
    mkdirSync(oldMacOsDir, { recursive: true });
    writeFileSync(join(oldMacOsDir, 'muho-desktop'), '#!/bin/sh\necho old-desktop-1.0.0\n');
    writeFileSync(join(oldMacOsDir, 'muho-daemon'), '#!/bin/sh\necho old-daemon-1.0.0\n');

    // Pack new Muho.app v1.3.0 into muho-desktop-1.3.0-darwin-<arch>.app.tar.gz
    const packDir = join(muhoHome, 'desktop-pack');
    const newMacOsDir = join(packDir, 'Muho.app', 'Contents', 'MacOS');
    mkdirSync(newMacOsDir, { recursive: true });
    writeFileSync(join(newMacOsDir, 'muho-desktop'), '#!/bin/sh\necho new-desktop-1.3.0\n');
    writeFileSync(join(newMacOsDir, 'muho-daemon'), '#!/bin/sh\necho new-daemon-1.3.0\n');

    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    const desktopAssetName = `muho-desktop-1.3.0-darwin-${arch}.app.tar.gz`;
    const standaloneAssetName = `muho-1.3.0-darwin-${arch}.tar.gz`;
    const archivePath = join(packDir, desktopAssetName);
    const tar = Bun.spawnSync(['tar', '-czf', archivePath, '-C', packDir, 'Muho.app']);
    expect(tar.exitCode).toBe(0);
    const archiveBytes = readFileSync(archivePath);
    const archiveSha = createHash('sha256').update(archiveBytes).digest('hex');

    let serveBadHash = true;
    const mockFetch: typeof fetch = (async (url: string | URL) => {
      const u = String(url);
      if (u.endsWith('/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v1.3.0',
            name: 'Muho v1.3.0',
            body: 'Desktop self-update release',
            html_url: 'https://github.com/AjaxZhan/muho/releases/tag/v1.3.0',
            assets: [
              {
                name: standaloneAssetName,
                browser_download_url: `https://example.test/dl/${standaloneAssetName}`,
                size: 123,
              },
              {
                name: desktopAssetName,
                browser_download_url: `https://example.test/dl/${desktopAssetName}`,
                size: archiveBytes.byteLength,
              },
              {
                name: 'SHA256SUMS.txt',
                browser_download_url: 'https://example.test/dl/SHA256SUMS.txt',
                size: 128,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (u.includes(desktopAssetName)) {
        return new Response(archiveBytes, {
          status: 200,
          headers: { 'Content-Length': String(archiveBytes.byteLength) },
        });
      }
      if (u.includes('SHA256SUMS.txt')) {
        const hash = serveBadHash ? 'f'.repeat(64) : archiveSha;
        return new Response(`${hash}  ${desktopAssetName}\n`, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const updater = new MuhoUpdateService({
      muhoHome,
      runtimeMode: 'desktop_sidecar',
      currentVersion: '1.0.0',
      platform: 'darwin',
      arch,
      execPath: join(oldMacOsDir, 'muho-daemon'),
      githubApiBaseUrl: 'https://api.example.test',
      fetchFn: mockFetch,
    });

    // 1. Check selects desktop .app.tar.gz (NOT standalone .tar.gz)
    const checked = await updater.checkForUpdates({ force: true });
    expect(checked.updateAvailable).toBe(true);
    expect(checked.release?.asset?.name).toBe(desktopAssetName);

    // 2. Bad SHA-256 is rejected and leaves existing Muho.app untouched
    await expect(updater.startApplyUpdate({ waitForCompletion: true })).rejects.toThrow(
      /SHA-256/,
    );
    expect(readFileSync(join(oldMacOsDir, 'muho-desktop'), 'utf8')).toContain('old-desktop-1.0.0');

    // 3. Valid SHA-256 atomically swaps Muho.app, preserves backup in $MUHO_HOME/updates/backups, reaches 100%
    serveBadHash = false;
    const applied = await updater.startApplyUpdate({ waitForCompletion: true });
    expect(applied.phase).toBe('ready_to_restart');
    expect(applied.progressPercent).toBe(100);
    expect(applied.installedVersion).toBe('1.3.0');
    expect(readFileSync(join(targetApp, 'Contents', 'MacOS', 'muho-desktop'), 'utf8')).toContain(
      'new-desktop-1.3.0',
    );
    expect(
      existsSync(join(muhoHome, 'updates', 'backups', 'Muho.app.bak.1.0.0', 'Contents', 'MacOS', 'muho-desktop')),
    ).toBe(true);
  });

  test('parses macOS scutil --proxy output, formats ECONNRESET cleanly, and resumes downloads across mid-stream ECONNRESET', async () => {
    // 1. macOS system proxy parsing (e.g. Clash/Surge on Finder-launched Muho.app)
    expect(
      parseMacOsScutilProxy(`
        <dictionary> {
          HTTPEnable : 1
          HTTPPort : 7897
          HTTPProxy : 127.0.0.1
          HTTPSEnable : 1
          HTTPSPort : 7897
          HTTPSProxy : 127.0.0.1
          SOCKSEnable : 1
          SOCKSPort : 7897
          SOCKSProxy : 127.0.0.1
        }
      `),
    ).toEqual({
      httpProxy: 'http://127.0.0.1:7897',
      socksProxy: 'socks5h://127.0.0.1:7897',
    });

    expect(
      parseMacOsScutilProxy(`
        HTTPEnable : 0
        HTTPSEnable : 0
        SOCKSEnable : 1
        SOCKSProxy : ::1
        SOCKSPort : 1080
      `),
    ).toEqual({
      socksProxy: 'socks5h://[::1]:1080',
    });

    // 2. Strips Bun verbose fetch boilerplate and explains ECONNRESET clearly
    const formatted = formatUpdateNetworkError(
      new Error(
        "ECONNRESET: The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()",
      ),
    );
    expect(formatted).not.toContain('verbose: true');
    expect(formatted).toContain('ECONNRESET');

    // 3. Resumes a mid-stream ECONNRESET via HTTP Range 206 and retries checkForUpdates once
    const muhoHome = createTempMuhoHome();
    const appsDir = mkdtempSync(join(tmpdir(), 'muho-apps-resume-'));
    tempDirs.push(appsDir);
    const targetApp = join(appsDir, 'Muho.app');
    const oldMacOsDir = join(targetApp, 'Contents', 'MacOS');
    mkdirSync(oldMacOsDir, { recursive: true });
    writeFileSync(join(oldMacOsDir, 'muho-desktop'), '#!/bin/sh\necho old-1.1.5\n');
    writeFileSync(join(oldMacOsDir, 'muho-daemon'), '#!/bin/sh\necho old-daemon\n');

    const bundleSrc = mkdtempSync(join(tmpdir(), 'muho-new-resume-'));
    tempDirs.push(bundleSrc);
    const newMacOsDir = join(bundleSrc, 'Muho.app', 'Contents', 'MacOS');
    mkdirSync(newMacOsDir, { recursive: true });
    writeFileSync(join(newMacOsDir, 'muho-desktop'), '#!/bin/sh\necho new-1.1.10\n');
    writeFileSync(join(newMacOsDir, 'muho-daemon'), '#!/bin/sh\necho new-daemon\n');

    const archivePath = join(bundleSrc, 'muho-desktop.app.tar.gz');
    const tarCreate = Bun.spawnSync(['tar', '-czf', archivePath, '-C', bundleSrc, 'Muho.app']);
    expect(tarCreate.exitCode).toBe(0);
    const archiveBytes = readFileSync(archivePath);
    const archiveSha = createHash('sha256').update(archiveBytes).digest('hex');

    const arch = process.arch;
    const desktopAssetName = `muho-desktop-1.1.10-darwin-${arch}.app.tar.gz`;
    let checkCalls = 0;
    let dlCalls = 0;
    const seenRanges: Array<string | null> = [];

    const mockFetch = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith('/releases/latest')) {
        checkCalls += 1;
        if (checkCalls === 1) {
          throw new Error(
            "ECONNRESET: The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()",
          );
        }
        return new Response(
          JSON.stringify({
            tag_name: 'v1.1.10',
            name: 'v1.1.10',
            body: 'Resume test release',
            assets: [
              {
                name: desktopAssetName,
                browser_download_url: `https://example.test/dl/${desktopAssetName}`,
                size: archiveBytes.byteLength,
              },
              {
                name: 'SHA256SUMS.txt',
                browser_download_url: 'https://example.test/dl/SHA256SUMS.txt',
                size: 128,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (u.includes(desktopAssetName)) {
        dlCalls += 1;
        const headersObj = new Headers(init?.headers);
        const range = headersObj.get('range');
        seenRanges.push(range);
        if (dlCalls === 1) {
          // Simulate mid-stream ECONNRESET after sending first half
          const splitAt = Math.max(1, Math.floor(archiveBytes.byteLength / 2));
          const firstHalf = archiveBytes.subarray(0, splitAt);
          let sent = false;
          const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
              if (!sent) {
                sent = true;
                controller.enqueue(firstHalf);
              } else {
                controller.error(
                  new Error(
                    "ECONNRESET: The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()",
                  ),
                );
              }
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { 'Content-Length': String(archiveBytes.byteLength) },
          });
        }
        // Second call must send Range: bytes=<splitAt>- and receive 206 remainder
        const match = /^bytes=(\d+)-$/.exec(range ?? '');
        const start = match && match[1] ? Number.parseInt(match[1], 10) : 0;
        const rest = archiveBytes.subarray(start);
        return new Response(rest, {
          status: 206,
          headers: {
            'Content-Length': String(rest.byteLength),
            'Content-Range': `bytes ${start}-${archiveBytes.byteLength - 1}/${archiveBytes.byteLength}`,
          },
        });
      }
      if (u.includes('SHA256SUMS.txt')) {
        return new Response(`${archiveSha}  ${desktopAssetName}\n`, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const updater = new MuhoUpdateService({
      muhoHome,
      runtimeMode: 'desktop_sidecar',
      currentVersion: '1.1.5',
      platform: 'darwin',
      arch,
      execPath: join(oldMacOsDir, 'muho-daemon'),
      githubApiBaseUrl: 'https://api.example.test',
      fetchFn: mockFetch,
      retryDelayMs: 0,
    });

    const checked = await updater.checkForUpdates({ force: true });
    expect(checkCalls).toBe(2);
    expect(checked.updateAvailable).toBe(true);
    expect(checked.latestVersion).toBe('1.1.10');

    const applied = await updater.startApplyUpdate({ waitForCompletion: true });
    expect(dlCalls).toBe(2);
    expect(seenRanges[0]).toBeNull();
    expect(seenRanges[1]).toMatch(/^bytes=\d+-$/);
    expect(applied.phase).toBe('ready_to_restart');
    expect(applied.installedVersion).toBe('1.1.10');
    expect(readFileSync(join(targetApp, 'Contents', 'MacOS', 'muho-desktop'), 'utf8')).toContain(
      'new-1.1.10',
    );
  });
});
