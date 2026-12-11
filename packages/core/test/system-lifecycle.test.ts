import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import {
  detectRuntimeMode,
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
});
