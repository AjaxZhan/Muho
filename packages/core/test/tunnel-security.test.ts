import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import { buildThinClientScript, pushThinClientIfChanged } from '../src/tunnel/thin-client.ts';
import { TunnelManager } from '../src/tunnel/tunnel-manager.ts';

describe('Tunnel & Thin Client Security Hardening', () => {
  test('TunnelManager uses user-private UDS path, hardens SSH flags, and fails closed on untrusted socket dir', async () => {
    const hc = new MockHcClient({
      machines: [{ name: 'gpu1', state: 'connected', target: 'alice@gpu1', via: false }],
    });

    // 1. Fail-closed when remote socket preparation reports untrusted/symlink directory
    hc.execHandler = () => ({
      code: 1,
      signal: null,
      stdout: Buffer.from('ERR\tuntrusted_dir\n').toString('base64'),
      stderr: '',
      truncated: false,
      timed_out: false,
      ms: 1,
    });
    const spawnedWhenFailed: string[][] = [];
    const tmFail = new TunnelManager({
      hc,
      localPort: 3721,
      preferUnixSocket: true,
      spawnSsh: (args) => {
        spawnedWhenFailed.push(args);
        return { kill: () => {}, exited: new Promise(() => {}) };
      },
    });
    const failedRoute = await tmFail.ensureRoute('gpu1');
    expect(failedRoute.active).toBe(false);
    expect(spawnedWhenFailed).toHaveLength(0);

    // 2. Succeeds when remote private dir is verified, passing hardened SSH options
    hc.execHandler = () => ({
      code: 0,
      signal: null,
      stdout: Buffer.from('OK\t/home/alice/.muho/r/gpu1-deadbeef/h.sock\n').toString('base64'),
      stderr: '',
      truncated: false,
      timed_out: false,
      ms: 1,
    });
    const spawnedOk: string[][] = [];
    const tmOk = new TunnelManager({
      hc,
      localPort: 3721,
      preferUnixSocket: true,
      spawnSsh: (args) => {
        spawnedOk.push(args);
        return { kill: () => {}, exited: new Promise(() => {}) };
      },
    });
    const okRoute = await tmOk.ensureRoute('gpu1');
    expect(okRoute.active).toBe(true);
    expect(okRoute.hubSock).toBe('/home/alice/.muho/r/gpu1-deadbeef/h.sock');
    expect(okRoute.hubSock).not.toContain('/tmp/');
    expect(spawnedOk).toHaveLength(1);
    const args = spawnedOk[0] ?? [];
    expect(args).toContain('ForwardAgent=no');
    expect(args).toContain('ForwardX11=no');
    expect(args).toContain('ClearAllForwardings=yes');
    expect(args).toContain('PermitLocalCommand=no');
    expect(args).toContain('Tunnel=no');
    expect(args).toContain('/home/alice/.muho/r/gpu1-deadbeef/h.sock:127.0.0.1:3721');
    tmOk.stopAll();
  });

  test('disabling a machine stops its in-flight SSH allocation and blocks further launches', async () => {
    const hc = new MockHcClient({
      machines: [{ name: 'gpu', state: 'connected', target: 'gpu.invalid' }],
    });
    let disabled = false;
    let launches = 0;
    let killed = false;
    const started = Promise.withResolvers<void>();
    const exit = Promise.withResolvers<number>();
    const tm = new TunnelManager({
      hc, localPort: 3721, preferUnixSocket: false,
      isDisabled: () => disabled,
      spawnSsh: () => {
        launches++;
        started.resolve();
        let pipe!: ReadableStreamDefaultController<Uint8Array>;
        return {
          exited: exit.promise,
          stderr: new ReadableStream<Uint8Array>({ start(controller) { pipe = controller; } }),
          kill() {
            if (killed) return;
            killed = true;
            pipe.close();
            exit.resolve(1);
          },
        };
      },
    });
    const route = tm.ensureRoute('gpu');
    await started.promise;
    disabled = true;
    await tm.stopMachine('gpu');
    expect(killed).toBe(true);
    expect((await route).active).toBe(false);
    await expect(tm.ensureRoute('gpu')).rejects.toThrow('disabled');
    expect(tm.listRoutes()).toHaveLength(0);
    expect(launches).toBe(1);
  });

  test('TunnelManager TCP mode allocates ephemeral port from SSH stderr and aborts on stopAll race', async () => {
    const hc = new MockHcClient({
      machines: [{ name: 'winbox', state: 'connected', target: 'bob@winbox', via: false }],
    });

    const spawned: string[][] = [];
    const tm = new TunnelManager({
      hc,
      localPort: 3721,
      preferUnixSocket: false,
      spawnSsh: (args) => {
        spawned.push(args);
        const stderr = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode('Allocated port 45123 for remote forward to 127.0.0.1:3721\n'),
            );
            controller.close();
          },
        });
        return { kill: () => {}, exited: new Promise(() => {}), stderr };
      },
    });

    const route = await tm.ensureRoute('winbox');
    expect(route.active).toBe(true);
    expect(route.hubUrl).toBe('http://127.0.0.1:45123');
    expect(spawned[0]).toContain('127.0.0.1:0:127.0.0.1:3721');
    tm.stopAll();
  });

  test('thin client keeps token/payload off curl argv, allowlists _hook, validates uints, and avoids globbing', () => {
    const script = buildThinClientScript();
    expect(script).not.toContain('-H "Authorization: Bearer $MUHO_NODE_TOKEN"');
    expect(script).not.toContain('-d "$payload"');
    expect(script).toContain('--data-binary @-');
    expect(script).toContain(' -g ');
    expect(script).toContain('--proto =http,https');
    expect(script).toContain('set -f');

    const dir = mkdtempSync(join(tmpdir(), 'muho-thin-sec-'));
    try {
      const binPath = join(dir, 'muho');
      writeFileSync(binPath, script, { mode: 0o755 });

      const env = {
        ...process.env,
        MUHO_NODE_TOKEN: 'mn1.test.token',
        MUHO_HUB_URL: 'http://127.0.0.1:1',
      };

      // 1. Reject _hook path traversal
      const badHook = Bun.spawnSync(['/bin/sh', binPath, '_hook', '../send'], {
        env,
        stdin: new TextEncoder().encode('{}'),
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect(badHook.exitCode).toBe(2);
      expect(new TextDecoder().decode(badHook.stderr)).toContain('Unsupported hook kind');

      // 2. Reject numeric JSON field injection
      const badNum = Bun.spawnSync(
        ['/bin/sh', binPath, 'terminal', 'read', 'worker1', '--lines', '10,"evil":true'],
        { env, stdout: 'pipe', stderr: 'pipe' },
      );
      expect(badNum.exitCode).toBe(2);
      expect(new TextDecoder().decode(badNum.stderr)).toContain('non-negative integer');

      // 3. Reject invalid MUHO_NODE_TOKEN characters (quotes/newlines)
      const badTok = Bun.spawnSync(['/bin/sh', binPath, 'context'], {
        env: { ...env, MUHO_NODE_TOKEN: 'mn1.bad"quote' },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect(badTok.exitCode).toBe(4);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('pushThinClientIfChanged fails closed when remote safety probe errors', async () => {
    const hc = new MockHcClient();
    hc.execHandler = () => {
      throw new Error('transient ssh disconnect');
    };
    const res = await pushThinClientIfChanged({
      hc,
      machine: 'gpu1',
      remoteBinPath: '/home/alice/.muho/bin/muho',
    });
    expect(res.updated).toBe(false);
  });
});
