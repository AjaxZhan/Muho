import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MuhoDaemon } from '@muho/core';
import { MockHcClient } from '@muho/hc-client';
import { CLI_EXIT_CODES } from '../src/context.ts';
import { startCliPortForward, verifyTlsSha256Pin } from '../src/port-forward.ts';
import { loadServersConfigStrict } from '../src/servers-store.ts';
import { type CliIo, runCli } from '../src/runner.ts';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

function createIo(env: Record<string, string | undefined> = {}): {
  io: CliIo;
  stdout: string[];
  stderr: string[];
} {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    io: {
      cwd: process.cwd(),
      env,
      isTty: false,
      readStdin: async () => '',
      stdout: (t) => stdout.push(t),
      stderr: (t) => stderr.push(t),
    },
  };
}

describe('muho port CLI & startCliPortForward (ADR-0014 Phase 2)', () => {
  test('blocks `muho port` in Managed Node mode with exit code 4 (forbidden) and renders --help in Operator mode', async () => {
    const nodeIo = createIo({
      MUHO_NODE_TOKEN: 'node-secret-tok',
      MUHO_MISSION: 'm-1',
      MUHO_NODE: 'worker',
    });
    const nodeCode = await runCli(['port', 'listening'], nodeIo.io);
    expect(nodeCode).toBe(CLI_EXIT_CODES.FORBIDDEN);
    expect(nodeIo.stderr.join('')).toContain('forbidden');

    const opHelp = createIo({});
    const helpCode = await runCli(['port', '--help'], opHelp.io);
    expect(helpCode).toBe(CLI_EXIT_CODES.OK);
    expect(opHelp.stdout.join('')).toContain('muho [--server <id>] port forward');
    expect(opHelp.stdout.join('')).toContain('--machine <name>');
  });

  test('refuses local -> local self-loop forward and queries remote listening ports cleanly', async () => {
    const muhoHome = mkdtempSync(join(tmpdir(), 'muho-cli-port-test-'));
    const hc = new MockHcClient({
      machines: [{ name: 'gpu-box', state: 'connected', target: 'user@gpu-box', via: false }],
    });
    hc.execHandler = (params) => {
      if (params.on === 'gpu-box') {
        return {
          stdout: 'FMT=SS\nLISTEN 0 128 127.0.0.1:6006 0.0.0.0:* users:(("tensorboard",pid=77,fd=3))\n',
          stderr: '',
          code: 0,
          signal: null,
          truncated: false,
          timed_out: false,
          ms: 5,
        };
      }
      return {
        stdout: 'FMT=NONE\n',
        stderr: '',
        code: 0,
        signal: null,
        truncated: false,
        timed_out: false,
        ms: 2,
      };
    };
    const daemon = new MuhoDaemon({ muhoHome, hc, enableBackgroundLoops: false });
    await daemon.start(0);
    cleanups.push(async () => {
      await daemon.stop();
      rmSync(muhoHome, { recursive: true, force: true });
    });

    // Local Server -> local machine self-loop refused
    const selfLoopIo = createIo({ MUHO_HOME: muhoHome });
    const selfCode = await runCli(['port', 'forward', '5173'], selfLoopIo.io);
    expect(selfCode).toBe(CLI_EXIT_CODES.INVALID_ARGS);
    expect(selfLoopIo.stderr.join('')).toContain('Cannot forward local Server port');

    // Invalid machine name rejected before binding
    const badMachineIo = createIo({ MUHO_HOME: muhoHome });
    const badMachineCode = await runCli(
      ['port', 'forward', '6006', '--machine', '-oProxyCommand=id'],
      badMachineIo.io,
    );
    expect(badMachineCode).toBe(CLI_EXIT_CODES.INVALID_ARGS);

    // Missing machine rejected before binding (exit code 3 NOT_FOUND)
    const missingIo = createIo({ MUHO_HOME: muhoHome });
    const missingCode = await runCli(
      ['port', 'forward', '6006', '--machine', 'nonexistent-gpu'],
      missingIo.io,
    );
    expect(missingCode).toBe(CLI_EXIT_CODES.NOT_FOUND);

    // Layer 3 listening ports query via CLI
    const listIo = createIo({ MUHO_HOME: muhoHome });
    const listCode = await runCli(
      ['port', 'listening', '--machine', 'gpu-box', '--json'],
      listIo.io,
    );
    expect(listCode).toBe(CLI_EXIT_CODES.OK);
    const parsed = JSON.parse(listIo.stdout.join('')) as {
      ok: boolean;
      machine: string;
      ports: Array<{ port: number; processName: string }>;
    };
    expect(parsed.ok).toBe(true);
    expect(parsed.machine).toBe('gpu-box');
    expect(parsed.ports).toEqual([
      expect.objectContaining({ port: 6006, processName: 'tensorboard' }),
    ]);
  });

  test('startCliPortForward relays raw TCP + half-close through live MuhoDaemon and reassigns reserved ports', async () => {
    const muhoHome = mkdtempSync(join(tmpdir(), 'muho-cli-pf-e2e-'));
    const daemon = new MuhoDaemon({ muhoHome, hc: new MockHcClient(), enableBackgroundLoops: false });
    const info = await daemon.start(0);
    cleanups.push(async () => {
      await daemon.stop();
      rmSync(muhoHome, { recursive: true, force: true });
    });

    // Echo-on-FIN dev server
    const devServer = Bun.listen<{ chunks: Uint8Array[] }>({
      hostname: '127.0.0.1',
      port: 0,
      socket: {
        open(s) {
          s.data = { chunks: [] };
        },
        data(s, c) {
          s.data.chunks.push(new Uint8Array(c));
        },
        end(s) {
          s.write(Buffer.concat([Buffer.from('CLI_OK:'), Buffer.concat(s.data.chunks)]));
          s.end();
        },
      },
    });
    cleanups.push(() => devServer.stop(true));

    // Request reserved port 3721 -> auto-reassigned cleanly
    const handle = await startCliPortForward({
      hubUrl: info.url,
      token: info.token,
      machine: 'local',
      targetPort: devServer.port,
      requestedLocalPort: 3721,
    });
    cleanups.push(() => handle.stop());

    expect(handle.localPort).not.toBe(3721);
    expect(handle.reassignedFrom).toBe(3721);

    // Connect over TCP to localPort, write + half-close FIN, read complete response
    const reply = await new Promise<string>((resolve, reject) => {
      const received: Uint8Array[] = [];
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve(new TextDecoder().decode(Buffer.concat(received)));
      };
      void Bun.connect({
        hostname: '127.0.0.1',
        port: handle.localPort,
        socket: {
          open(sock) {
            sock.write(Buffer.from('ping-via-cli'));
            sock.shutdown();
          },
          data(_sock, chunk) {
            received.push(new Uint8Array(chunk));
          },
          end: finish,
          close: finish,
          error(_sock, err) {
            if (!done) {
              done = true;
              reject(err);
            }
          },
        },
      });
    });

    expect(reply).toBe('CLI_OK:ping-via-cli');
  });

  test('verifyTlsSha256Pin rejects plaintext http:// downgrade and loadServersConfigStrict refuses corrupt YAML', async () => {
    await expect(
      verifyTlsSha256Pin('http://127.0.0.1:3721', 'a'.repeat(64)),
    ).rejects.toThrow(/Refusing plaintext/);

    const dir = mkdtempSync(join(tmpdir(), 'muho-cli-corrupt-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    Bun.write(join(dir, 'servers.yaml'), 'servers: [unterminated');
    expect(() => loadServersConfigStrict(dir)).toThrow(/Refusing to overwrite corrupted/);
  });
});
