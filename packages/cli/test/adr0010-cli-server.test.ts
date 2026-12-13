import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MuhoDaemon } from '@muho/core';
import type { HcClient, HcMachine } from '@muho/hc-client';
import { CLI_EXIT_CODES, resolveCliContext } from '../src/context.ts';
import { type CliIo, parseArgv, runCli } from '../src/runner.ts';
import {
  deterministicPortForServer,
  loadServersConfig,
  posixSingleQuote,
  renderServiceTemplate,
  serverCredentialsPath,
  validateSshHost,
} from '../src/servers-store.ts';

function createTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function makeCliIo(env: Record<string, string | undefined>): {
  io: CliIo;
  getOut: () => string;
  getErr: () => string;
} {
  let out = '';
  let err = '';
  return {
    io: {
      cwd: process.cwd(),
      env,
      isTty: false,
      readStdin: async () => '',
      stdout: (t) => {
        out += t;
      },
      stderr: (t) => {
        err += t;
      },
    },
    getOut: () => out,
    getErr: () => err,
  };
}

function createFakeHc(): HcClient {
  return {
    serverStatus: async () => ({ running: true, version: '0.1.23', pid: 42 }),
    machineList: async (): Promise<HcMachine[]> => [
      { name: 'local', state: 'connected' } as unknown as HcMachine,
    ],
    terminalList: async () => [],
    eventsSubscribe: async () => ({ onEvent: () => {}, close: () => {} }),
  } as unknown as HcClient;
}

describe('ADR-0010 CLI: --server context, zero --workspace collision, pairing & Node isolation', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  test('parseArgv preserves --server and --workspace independently without collision', () => {
    const parsed = parseArgv([
      '--server',
      'mac-mini',
      'node',
      'add',
      'n1',
      '--machine',
      'gpu1',
      '--workspace',
      '/data/repo',
    ]);
    expect(parsed.flags.server).toBe('mac-mini');
    expect(parsed.flags.workspace).toBe('/data/repo');
    expect(parsed.flags.machine).toBe('gpu1');
    expect(parsed.positionals).toEqual(['node', 'add', 'n1']);

    const shortParsed = parseArgv(['-S', 'office', 'mission', 'ls']);
    expect(shortParsed.flags.S).toBe('office');
  });

  test('Node mode strictly ignores MUHO_SERVER and resolvedServer, and blocks muho server commands', async () => {
    const ctx = resolveCliContext({
      explicitServer: 'mac-mini',
      cwd: '/tmp',
      env: {
        MUHO_NODE_TOKEN: 'mn1.payload.sig',
        MUHO_HUB_URL: 'http://127.0.0.1:9999',
        MUHO_SERVER: 'mac-mini',
        MUHO_MISSION: 'm1',
        MUHO_NODE: 'n1',
      },
      resolvedServer: { id: 'mac-mini', url: 'https://remote.example:3721', token: 'mct1_xxx' },
    });
    expect(ctx.mode).toBe('node');
    expect(ctx.serverId).toBeNull();
    expect(ctx.transport).toEqual({ kind: 'http', url: 'http://127.0.0.1:9999' });
    expect(ctx.token).toBe('mn1.payload.sig');

    const { io, getErr } = makeCliIo({
      MUHO_NODE_TOKEN: 'mn1.payload.sig',
      MUHO_HUB_URL: 'http://127.0.0.1:9999',
    });
    const code = await runCli(['server', 'ls'], io);
    expect(code).toBe(CLI_EXIT_CODES.FORBIDDEN);
    expect(getErr()).toContain('forbidden');
  });

  test('end-to-end muho server pair -> add --pair -> info -> token ls/revoke -> rm', async () => {
    const serverHome = createTempDir('muho-srv-');
    const clientHome = createTempDir('muho-cli-');
    const daemon = new MuhoDaemon({
      muhoHome: serverHome,
      hc: createFakeHc(),
      enableBackgroundLoops: false,
      displayName: 'home-mac-mini',
    });
    const info = await daemon.start(0);
    cleanups.push(async () => {
      await daemon.stop();
      rmSync(serverHome, { recursive: true, force: true });
      rmSync(clientHome, { recursive: true, force: true });
    });

    // 1. On Server home, generate pairing URI via CLI
    const pairRun = makeCliIo({ MUHO_HOME: serverHome });
    expect(await runCli(['server', 'pair', '--json'], pairRun.io)).toBe(0);
    const pairOut = JSON.parse(pairRun.getOut()) as { pairing_uri: string };
    expect(pairOut.pairing_uri).toStartWith('muho-pair://');

    // 2. On Client home, add Server Profile via --pair --use
    const addRun = makeCliIo({ MUHO_HOME: clientHome });
    expect(
      await runCli(
        ['server', 'add', 'mac-mini', '--pair', pairOut.pairing_uri, '--use', '--json'],
        addRun.io,
      ),
    ).toBe(0);
    const credMode = statSync(serverCredentialsPath(clientHome)).mode & 0o777;
    expect(credMode).toBe(0o600);

    const cfg = loadServersConfig(clientHome);
    expect(cfg.active_server).toBe('mac-mini');
    expect(cfg.servers.some((s) => s.id === 'mac-mini')).toBe(true);

    // 3. Query remote Server info via active Server Profile (zero local daemon on clientHome!)
    const infoRun = makeCliIo({ MUHO_HOME: clientHome });
    expect(await runCli(['server', 'info', '--json'], infoRun.io)).toBe(0);
    const infoJson = JSON.parse(infoRun.getOut()) as {
      identity: { server_id: string; display_name: string };
      serverProfile: string;
    };
    expect(infoJson.identity.server_id).toBe(daemon.identity.server_id);
    expect(infoJson.identity.display_name).toBe('home-mac-mini');
    expect(infoJson.serverProfile).toBe('mac-mini');

    // 4. List & revoke token on remote Server, verify client loses access
    const lsTokRun = makeCliIo({ MUHO_HOME: clientHome });
    expect(await runCli(['server', 'token', 'ls', '--json'], lsTokRun.io)).toBe(0);
    const tokens = (JSON.parse(lsTokRun.getOut()) as { tokens: Array<{ id: string }> }).tokens;
    expect(tokens.length).toBe(1);

    const revRun = makeCliIo({ MUHO_HOME: serverHome });
    expect(await runCli(['server', 'token', 'revoke', tokens[0].id, '--json'], revRun.io)).toBe(0);

    const deniedRun = makeCliIo({ MUHO_HOME: clientHome });
    const deniedCode = await runCli(['server', 'info', '--json'], deniedRun.io);
    expect(deniedCode).not.toBe(0);

    // 5. Remove profile on clientHome -> falls back to active_server: local
    const rmRun = makeCliIo({ MUHO_HOME: clientHome });
    expect(await runCli(['server', 'rm', 'mac-mini', '--json'], rmRun.io)).toBe(0);
    expect(loadServersConfig(clientHome).active_server).toBe('local');
  });

  test('deterministicPortForServer and renderServiceTemplate produce valid macOS/Linux configs', () => {
    const p1 = deterministicPortForServer('mac-mini');
    const p2 = deterministicPortForServer('mac-mini');
    expect(p1).toBe(p2);
    expect(p1).toBeGreaterThanOrEqual(47200);
    expect(p1).toBeLessThan(48200);

    const mac = renderServiceTemplate({
      platform: 'darwin',
      muhoBin: '/usr/local/bin/muho',
      muhoHome: '/Users/alice/.muho',
      host: '127.0.0.1',
      port: 3721,
    });
    expect(mac.filename).toBe('dev.muho.server.plist');
    expect(mac.content).toContain('--headless');
    expect(mac.content).toContain('MUHO_SUPERVISED');

    const linux = renderServiceTemplate({
      platform: 'linux',
      muhoBin: '/usr/local/bin/muho',
      muhoHome: '/home/alice/.muho',
      host: '100.64.0.10',
      port: 3721,
      publicUrl: 'https://srv.ts.net:3721',
    });
    expect(linux.filename).toBe('muho-server.service');
    expect(linux.content).toContain('ExecStart=/usr/local/bin/muho serve --headless');
    expect(linux.content).toContain('--public-url https://srv.ts.net:3721');

    // P0-2 & P1-8 regressions: SSH option/shell injection guards & XML/systemd escaping
    expect(() => validateSshHost('-oProxyCommand=evil')).toThrow();
    expect(() => validateSshHost('host with space')).toThrow();
    expect(validateSshHost('user@mac-mini.ts.net')).toBe('user@mac-mini.ts.net');
    expect(posixSingleQuote(`$(id)'foo`)).toBe(`'$(id)'\\''foo'`);

    const linuxBindAll = renderServiceTemplate({
      platform: 'linux',
      muhoBin: '/usr/local/bin/muho',
      muhoHome: '/home/a b/.muho',
      host: '0.0.0.0',
      port: 3721,
    });
    expect(linuxBindAll.content).toContain('--allow-insecure-bind');
    expect(linuxBindAll.content).toContain('Environment="MUHO_HOME=/home/a b/.muho"');

    // P1-5 regression: MUHO_HUB_URL never leaks an unrelated Server Profile token, and explicit --server wins!
    const ctxHubUrl = resolveCliContext({
      cwd: '/tmp',
      env: { MUHO_HUB_URL: 'http://127.0.0.1:4444' },
      daemonInfo: { url: 'http://127.0.0.1:3721', token: 'local_tok' },
      resolvedServer: { id: 'office', url: 'https://office.internal:3721', token: 'office_secret' },
    });
    expect(ctxHubUrl.transport).toEqual({ kind: 'http', url: 'http://127.0.0.1:4444' });
    expect(ctxHubUrl.token).toBe('local_tok');

    const ctxExplicitSrv = resolveCliContext({
      explicitServer: 'office',
      cwd: '/tmp',
      env: { MUHO_HUB_URL: 'http://127.0.0.1:4444' },
      daemonInfo: { url: 'http://127.0.0.1:3721', token: 'local_tok' },
      resolvedServer: { id: 'office', url: 'https://office.internal:3721', token: 'office_secret' },
    });
    expect(ctxExplicitSrv.transport).toEqual({ kind: 'http', url: 'https://office.internal:3721' });
    expect(ctxExplicitSrv.token).toBe('office_secret');
  });
});
