import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import { MuhoDaemon } from '../daemon/server.ts';
import {
  buildSshControlSocketPath,
  buildSshStdioForwardArgs,
  ensurePrivateControlDir,
  listRemoteListeningPorts,
  PORT_TUNNEL_CLOSE_REMOTE_REFUSED,
  PORT_TUNNEL_CLOSE_TOKEN_REVOKED,
  parseLsofListeningOutput,
  parseSsListeningOutput,
  SshStdioPortTunnelSession,
  validatePortTunnelParams,
  validateSshTarget,
} from './port-tunnel.ts';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

async function startTestDaemon() {
  const muhoHome = mkdtempSync(join(tmpdir(), 'muho-port-tunnel-test-'));
  const hc = new MockHcClient();
  const daemon = new MuhoDaemon({
    muhoHome,
    hc,
    enableBackgroundLoops: false,
  });
  const info = await daemon.start(0);
  cleanups.push(async () => {
    await daemon.stop();
    rmSync(muhoHome, { recursive: true, force: true });
  });
  return { daemon, info, muhoHome };
}

describe('validatePortTunnelParams', () => {
  test('accepts valid local port and rejects arbitrary host / unsupported machine / self-loop port', () => {
    expect(validatePortTunnelParams(new URLSearchParams('port=5173'), 3721)).toEqual({
      ok: true,
      machine: 'local',
      port: 5173,
    });
    expect(validatePortTunnelParams(new URLSearchParams('machine=local&port=8000'), 3721)).toEqual({
      ok: true,
      machine: 'local',
      port: 8000,
    });

    const hostRes = validatePortTunnelParams(
      new URLSearchParams('port=80&host=169.254.169.254'),
      3721,
    );
    expect(hostRes.ok).toBe(false);
    if (!hostRes.ok) {
      expect(hostRes.status).toBe(400);
      expect(hostRes.code).toBe('forbidden_host');
    }

    const machineRes = validatePortTunnelParams(
      new URLSearchParams('machine=gpu-1&port=6006'),
      3721,
    );
    expect(machineRes).toEqual({
      ok: true,
      machine: 'gpu-1',
      port: 6006,
    });

    const badMachineRes = validatePortTunnelParams(
      new URLSearchParams('machine=-oProxyCommand=id&port=6006'),
      3721,
    );
    expect(badMachineRes.ok).toBe(false);
    if (!badMachineRes.ok) {
      expect(badMachineRes.status).toBe(400);
      expect(badMachineRes.code).toBe('invalid_machine');
    }

    // Remote machine port equal to daemonPort is allowed (different host!)
    expect(validatePortTunnelParams(new URLSearchParams('machine=gpu-1&port=3721'), 3721)).toEqual({
      ok: true,
      machine: 'gpu-1',
      port: 3721,
    });

    // Local Muho loopback proxy range 47200..48199 is forbidden
    const proxyRangeRes = validatePortTunnelParams(
      new URLSearchParams('machine=local&port=47500'),
      3721,
    );
    expect(proxyRangeRes.ok).toBe(false);
    if (!proxyRangeRes.ok) {
      expect(proxyRangeRes.status).toBe(403);
      expect(proxyRangeRes.code).toBe('forbidden_port');
    }

    // Layer 3 SSH args include ForwardAgent=no, ForwardX11=no, Tunnel=no
    const sshArgs = buildSshStdioForwardArgs('gpu-1', '127.0.0.1', 6006, null);
    expect(sshArgs).toContain('ForwardAgent=no');
    expect(sshArgs).toContain('ForwardX11=no');
    expect(sshArgs).toContain('Tunnel=no');

    expect(validateSshTarget('gpu-box')).toBe('gpu-box');
    expect(validateSshTarget('-oProxyCommand=id')).toBeNull();
    expect(validateSshTarget('bad host')).toBeNull();

    const selfRes = validatePortTunnelParams(new URLSearchParams('port=3721'), 3721);
    expect(selfRes.ok).toBe(false);
    if (!selfRes.ok) {
      expect(selfRes.status).toBe(403);
      expect(selfRes.code).toBe('forbidden_port');
    }

    for (const bad of ['', '0', '65536', '-1', '5173abc']) {
      const r = validatePortTunnelParams(new URLSearchParams(`port=${bad}`), 3721);
      expect(r.ok).toBe(false);
    }
  });
});

describe('listening port output parsers', () => {
  test('parses macOS lsof -F pcn output, deduplicates IPv4/IPv6, filters Muho & noise', () => {
    const sample = [
      'p101',
      'cControlCenter',
      'n*:5000',
      'p202',
      'cmuho-daemon',
      'n127.0.0.1:3721',
      'p303',
      'cnode',
      'n127.0.0.1:5173',
      'n[::1]:5173',
      'p404',
      'cpython3',
      'n127.0.0.1:8000',
      'p505',
      'cpostgres',
      'n192.168.1.50:5432',
      'p606',
      'cnext-server',
      'n*:3000',
    ].join('\n');

    const parsed = parseLsofListeningOutput(sample, new Set([3721]));
    expect(parsed).toEqual([
      { port: 3000, processName: 'next-server', pid: 606, addresses: ['0.0.0.0'], machine: 'local' },
      { port: 5173, processName: 'node', pid: 303, addresses: ['127.0.0.1', '::1'], machine: 'local' },
      { port: 8000, processName: 'python3', pid: 404, addresses: ['127.0.0.1'], machine: 'local' },
    ]);
  });

  test('parses Linux ss -tlnpH output cleanly including %lo zone suffix and IPv4-mapped IPv6', () => {
    const sample = [
      'LISTEN 0 511 127.0.0.1%lo:5173 0.0.0.0:* users:(("vite",pid=1122,fd=19))',
      'LISTEN 0 511 [::1%lo]:5173 [::]:* users:(("vite",pid=1122,fd=20))',
      'LISTEN 0 128 [::ffff:127.0.0.1]:9090 [::]:* users:(("goapp",pid=5566,fd=11))',
      'LISTEN 0 128 127.0.0.1:3721 0.0.0.0:* users:(("bun",pid=2233,fd=10))',
      'LISTEN 0 128 0.0.0.0:8080 0.0.0.0:* users:(("uvicorn",pid=3344,fd=7))',
      'LISTEN 0 128 10.0.0.5:9000 0.0.0.0:* users:(("internal",pid=4455,fd=8))',
    ].join('\n');

    const parsed = parseSsListeningOutput(sample, new Set([3721]));
    expect(parsed).toEqual([
      { port: 5173, processName: 'vite', pid: 1122, addresses: ['127.0.0.1', '::1'], machine: 'local' },
      { port: 8080, processName: 'uvicorn', pid: 3344, addresses: ['0.0.0.0'], machine: 'local' },
      { port: 9090, processName: 'goapp', pid: 5566, addresses: ['127.0.0.1'], machine: 'local' },
    ]);
  });
});

describe('MuhoDaemon WS /ws/ports/tunnel & GET /api/ui/ports/listening', () => {
  test('relays raw TCP bytes and preserves TCP half-close (eof) over IPv4 loopback', async () => {
    const { info } = await startTestDaemon();

    // Echo-on-EOF TCP server (only replies after client sends FIN half-close!)
    const echoServer = Bun.listen<{ chunks: Uint8Array[] }>({
      hostname: '127.0.0.1',
      port: 0,
      socket: {
        open(socket) {
          socket.data = { chunks: [] };
        },
        data(socket, chunk) {
          socket.data.chunks.push(new Uint8Array(chunk));
        },
        end(socket) {
          const all = Buffer.concat(socket.data.chunks);
          const reply = Buffer.concat([Buffer.from('ECHO:'), all]);
          socket.write(reply);
          socket.end();
        },
      },
    });
    cleanups.push(() => echoServer.stop(true));

    const wsUrl = `${info.url.replace(/^http/, 'ws')}/ws/ports/tunnel?machine=local&port=${echoServer.port}`;
    const ws = new WebSocket(wsUrl, {
      headers: { Authorization: `Bearer ${info.token}` },
    } as never);
    ws.binaryType = 'arraybuffer';

    const controlEvents: Array<Record<string, unknown>> = [];
    const binaryChunks: Uint8Array[] = [];
    const closed = new Promise<{ code: number; reason: string }>((resolve) => {
      ws.addEventListener('close', (ev) => resolve({ code: ev.code, reason: ev.reason }));
    });
    const ready = new Promise<void>((resolve, reject) => {
      ws.addEventListener('error', () => reject(new Error('WS error')));
      ws.addEventListener('message', (ev) => {
        if (typeof ev.data === 'string') {
          const parsed = JSON.parse(ev.data) as Record<string, unknown>;
          controlEvents.push(parsed);
          if (parsed.type === 'ready') resolve();
        } else if (ev.data instanceof ArrayBuffer) {
          binaryChunks.push(new Uint8Array(ev.data));
        }
      });
    });

    await ready;
    expect(controlEvents[0]).toEqual({ type: 'ready', resolvedHost: '127.0.0.1' });

    ws.send(new TextEncoder().encode('hello-port-forward'));
    ws.send(JSON.stringify({ type: 'eof' }));

    const closeInfo = await closed;
    expect(closeInfo.code).toBe(1000);
    const fullReply = new TextDecoder().decode(Buffer.concat(binaryChunks));
    expect(fullReply).toBe('ECHO:hello-port-forward');
    expect(controlEvents.some((e) => e.type === 'eof')).toBe(true);
  });

  test('falls back to IPv6 ::1 when dev server only listens on IPv6 loopback', async () => {
    const { info } = await startTestDaemon();

    let ipv6Server: import('bun').TCPSocketListener<undefined> | null = null;
    try {
      ipv6Server = Bun.listen({
        hostname: '::1',
        port: 0,
        socket: {
          data(socket, chunk) {
            socket.write(Buffer.concat([Buffer.from('V6:'), Buffer.from(chunk)]));
            socket.end();
          },
        },
      });
    } catch {
      // Skip cleanly on environments without IPv6 loopback
      return;
    }
    const v6 = ipv6Server;
    cleanups.push(() => v6.stop(true));

    const wsUrl = `${info.url.replace(/^http/, 'ws')}/ws/ports/tunnel?machine=local&port=${v6.port}`;
    const ws = new WebSocket(wsUrl, {
      headers: { Authorization: `Bearer ${info.token}` },
    } as never);
    ws.binaryType = 'arraybuffer';

    const readyHost = await new Promise<string>((resolve, reject) => {
      ws.addEventListener('error', () => reject(new Error('WS error')));
      ws.addEventListener('message', (ev) => {
        if (typeof ev.data === 'string') {
          const parsed = JSON.parse(ev.data) as { type?: string; resolvedHost?: string };
          if (parsed.type === 'ready' && parsed.resolvedHost) {
            resolve(parsed.resolvedHost);
          }
        }
      });
    });
    expect(readyHost).toBe('::1');

    const reply = await new Promise<string>((resolve) => {
      ws.addEventListener('message', (ev) => {
        if (ev.data instanceof ArrayBuffer) {
          resolve(new TextDecoder().decode(new Uint8Array(ev.data)));
        }
      });
      ws.send(new TextEncoder().encode('vite-hmr'));
    });
    expect(reply).toBe('V6:vite-hmr');
    ws.close();
  });

  test('returns close code 4020 when remote loopback port is not listening', async () => {
    const { info } = await startTestDaemon();

    // Reserve and immediately close an ephemeral port so nothing listens on it
    const temp = Bun.listen({
      hostname: '127.0.0.1',
      port: 0,
      socket: { data() {} },
    });
    const unusedPort = temp.port;
    temp.stop(true);

    const wsUrl = `${info.url.replace(/^http/, 'ws')}/ws/ports/tunnel?machine=local&port=${unusedPort}`;
    const ws = new WebSocket(wsUrl, {
      headers: { Authorization: `Bearer ${info.token}` },
    } as never);

    const events: Array<Record<string, unknown>> = [];
    const closeInfo = await new Promise<{ code: number; reason: string }>((resolve) => {
      ws.addEventListener('message', (ev) => {
        if (typeof ev.data === 'string') {
          events.push(JSON.parse(ev.data) as Record<string, unknown>);
        }
      });
      ws.addEventListener('close', (ev) => resolve({ code: ev.code, reason: ev.reason }));
    });

    expect(closeInfo.code).toBe(PORT_TUNNEL_CLOSE_REMOTE_REFUSED);
    expect(events.some((e) => e.type === 'error' && e.code === 'connection_refused')).toBe(true);
  });

  test('immediately disconnects active port tunnels with 4001 when client_token is revoked', async () => {
    const { daemon, info } = await startTestDaemon();
    const created = daemon.auth.createClientToken({
      name: 'MacBook Air',
      clientMachineId: 'm_air_test',
    });

    const holdServer = Bun.listen({
      hostname: '127.0.0.1',
      port: 0,
      socket: { data() {} },
    });
    cleanups.push(() => holdServer.stop(true));

    const wsUrl = `${info.url.replace(/^http/, 'ws')}/ws/ports/tunnel?machine=local&port=${holdServer.port}`;
    const ws = new WebSocket(wsUrl, {
      headers: { Authorization: `Bearer ${created.token}` },
    } as never);

    const closed = new Promise<{ code: number; reason: string }>((resolve) => {
      ws.addEventListener('close', (ev) => resolve({ code: ev.code, reason: ev.reason }));
    });
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('error', () => reject(new Error('WS error')));
      ws.addEventListener('message', (ev) => {
        if (typeof ev.data === 'string' && JSON.parse(ev.data).type === 'ready') {
          resolve();
        }
      });
    });

    const revoked = daemon.revokeClientTokenAndDisconnect(created.id);
    expect(revoked).toBe(true);
    const closeInfo = await closed;
    expect(closeInfo.code).toBe(PORT_TUNNEL_CLOSE_TOKEN_REVOKED);
  });

  test('blocks MUHO_NODE_TOKEN on /ws/ports/tunnel and /api/ui/ports/listening, and rejects self-loop port', async () => {
    const { daemon, info } = await startTestDaemon();
    const nodeToken = daemon.auth.issueNodeToken('m-test', 'worker-1');

    // Node token rejected on listening ports endpoint (uiGuard returns 403 for node tokens)
    const listeningDenied = await fetch(`${info.url}/api/ui/ports/listening`, {
      headers: { Authorization: `Bearer ${nodeToken}` },
    });
    expect(listeningDenied.status).toBe(403);

    // Node token rejected with explicit 403 on tunnel upgrade (ADR-0014 D3 §1)
    const tunnelDenied = await fetch(`${info.url}/ws/ports/tunnel?machine=local&port=5173`, {
      headers: { Authorization: `Bearer ${nodeToken}` },
    });
    expect(tunnelDenied.status).toBe(403);

    // P0-1: Browser Cookie auth & Origin header strictly rejected on /ws/ports/tunnel (Bearer-only, non-browser)
    const cookieTunnelDenied = await fetch(`${info.url}/ws/ports/tunnel?machine=local&port=5173`, {
      headers: {
        Cookie: `muho_session=${info.token}`,
        Origin: info.url,
      },
    });
    expect(cookieTunnelDenied.status).toBe(403);

    const originTunnelDenied = await fetch(`${info.url}/ws/ports/tunnel?machine=local&port=5173`, {
      headers: {
        Authorization: `Bearer ${info.token}`,
        Origin: info.url,
      },
    });
    expect(originTunnelDenied.status).toBe(403);

    // P0-1: Forwarded Vite dev server origin (http://localhost:5173) is NOT trusted in production
    expect(daemon.auth.isOriginAllowed('http://localhost:5173', true)).toBe(false);
    expect(daemon.auth.isOriginAllowed('http://127.0.0.1:5173', true)).toBe(false);

    // Operator rejected when trying to forward daemon's own control port
    const selfLoop = await fetch(`${info.url}/ws/ports/tunnel?machine=local&port=${info.port}`, {
      headers: { Authorization: `Bearer ${info.token}` },
    });
    expect(selfLoop.status).toBe(403);

    // Operator rejected when trying to pass arbitrary host (Anti-SSRF)
    const ssrf = await fetch(`${info.url}/ws/ports/tunnel?port=80&host=169.254.169.254`, {
      headers: { Authorization: `Bearer ${info.token}` },
    });
    expect(ssrf.status).toBe(400);

    // Operator succeeds on GET /api/ui/ports/listening
    const listeningOk = await fetch(`${info.url}/api/ui/ports/listening`, {
      headers: { Authorization: `Bearer ${info.token}` },
    });
    expect(listeningOk.status).toBe(200);
    const body = (await listeningOk.json()) as { ok: boolean; machine: string; ports: unknown[] };
    expect(body.ok).toBe(true);
    expect(body.machine).toBe('local');
    expect(Array.isArray(body.ports)).toBe(true);
  });

  test('Phase 2 Layer 3: SshStdioPortTunnelSession relays bytes, falls back to ::1, and preserves half-close', async () => {
    const sentTexts: string[] = [];
    const sentBins: Uint8Array[] = [];
    let closedCode: number | null = null;
    const fakeWs = {
      sendText(s: string) {
        sentTexts.push(s);
        return s.length;
      },
      sendBinary(b: Uint8Array) {
        sentBins.push(new Uint8Array(b));
        return b.byteLength;
      },
      getBufferedAmount() {
        return 0;
      },
      close(code?: number) {
        closedCode = code ?? 1000;
      },
    } as unknown as import('bun').ServerWebSocket<unknown>;

    const spawnedArgs: string[][] = [];
    const session = new SshStdioPortTunnelSession(fakeWs, {
      machine: 'gpu-box',
      sshTarget: 'user@gpu-box',
      port: 6006,
      probeGraceMs: 25,
      spawnSsh: (argv) => {
        spawnedArgs.push(argv);
        // Simulate 127.0.0.1 failing with Connection refused, and [::1] succeeding!
        if (argv.includes('127.0.0.1:6006')) {
          return {
            stdin: { write: () => 0, end: () => {} },
            stdout: new ReadableStream({ start: (c) => c.close() }),
            stderr: new ReadableStream({
              start(c) {
                c.enqueue(new TextEncoder().encode('channel 0: open failed: Connection refused'));
                c.close();
              },
            }),
            exited: Promise.resolve(255),
            kill: () => {},
          };
        }

        const receivedStdin: Uint8Array[] = [];
        let stdoutCtrl!: ReadableStreamDefaultController<Uint8Array>;
        let resolveExit!: (code: number) => void;
        const exited = new Promise<number>((r) => {
          resolveExit = r;
        });
        return {
          stdin: {
            write(chunk) {
              receivedStdin.push(new Uint8Array(chunk));
              return chunk.byteLength;
            },
            end() {
              const all = Buffer.concat(receivedStdin);
              stdoutCtrl.enqueue(Buffer.concat([Buffer.from('GPU:'), all]));
              stdoutCtrl.close();
              resolveExit(0);
            },
          },
          stdout: new ReadableStream({
            start(c) {
              stdoutCtrl = c;
            },
          }),
          stderr: new ReadableStream({ start: (c) => c.close() }),
          exited,
          kill: () => resolveExit(0),
        };
      },
    });

    await session.start();
    expect(spawnedArgs.length).toBe(2);
    expect(spawnedArgs[0]).toContain('127.0.0.1:6006');
    expect(spawnedArgs[1]).toContain('[::1]:6006');
    expect(JSON.parse(sentTexts[0] ?? '{}')).toEqual({ type: 'ready', resolvedHost: '::1' });

    session.handleWsMessage(new TextEncoder().encode('tensorboard-ping'));
    session.handleWsMessage(JSON.stringify({ type: 'eof' }));
    await new Promise((r) => setTimeout(r, 40));

    expect(new TextDecoder().decode(Buffer.concat(sentBins))).toBe('GPU:tensorboard-ping');
    expect(sentTexts.some((t) => JSON.parse(t).type === 'eof')).toBe(true);
    expect(closedCode === 1000).toBe(true);

    // Also verify SSH argv builder uses `--` terminator, hardened options, and macOS sun_path safety (<103B)
    const longTmp = '/var/folders/q3/jph0hr454nv92551_6bq897h0000gn/T';
    const safeDir = ensurePrivateControlDir(longTmp);
    expect(safeDir).not.toBeNull();
    expect(safeDir?.startsWith('/tmp/')).toBe(true);
    const ctrlPath = buildSshControlSocketPath(safeDir as string, 'very-long-user@gpu-box.cluster.internal');
    expect(Buffer.byteLength(ctrlPath, 'utf8') + 17).toBeLessThan(103);
    const args = buildSshStdioForwardArgs('gpu-box', '127.0.0.1', 6006, safeDir);
    expect(args).toContain('ClearAllForwardings=yes');
    expect(args).toContain('PermitLocalCommand=no');
    expect(args).toContain('RequestTTY=no');
    expect(args).toContain('EscapeChar=none');
    expect(args.slice(-4)).toEqual(['-W', '127.0.0.1:6006', '--', 'gpu-box']);
  });

  test('Phase 2 P0-1 regression: SshStdioPortTunnelSession handles stdout EOF racing ahead of child.exited(255) on real OS pipes', async () => {
    const sentTexts: string[] = [];
    let closedCode: number | null = null;
    const fakeWs = {
      sendText(s: string) {
        sentTexts.push(s);
        return s.length;
      },
      sendBinary(b: Uint8Array) {
        return b.byteLength;
      },
      getBufferedAmount() {
        return 0;
      },
      close(code?: number) {
        closedCode = code ?? 1000;
      },
    } as unknown as import('bun').ServerWebSocket<unknown>;

    const spawnedHosts: string[] = [];
    const session = new SshStdioPortTunnelSession(fakeWs, {
      machine: 'gpu-box',
      sshTarget: 'user@gpu-box',
      port: 6006,
      probeGraceMs: 50,
      spawnSsh: (argv) => {
        const spec = argv[argv.indexOf('-W') + 1] ?? '';
        spawnedHosts.push(spec);
        // Real-subprocess reproduction: stdout closes immediately, exited(255) resolves 15ms later!
        return {
          stdin: { write: () => 0, end: () => {} },
          stdout: new ReadableStream({ start: (c) => c.close() }),
          stderr: new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode('Connection refused'));
              c.close();
            },
          }),
          exited: new Promise<number>((r) => setTimeout(() => r(255), 15)),
          kill: () => {},
        };
      },
    });

    await session.start();
    // MUST attempt both 127.0.0.1 and [::1], NEVER emit false ready, and close with 4020!
    expect(spawnedHosts).toEqual(['127.0.0.1:6006', '[::1]:6006']);
    expect(sentTexts.some((t) => JSON.parse(t).type === 'ready')).toBe(false);
    expect(sentTexts.some((t) => JSON.parse(t).type === 'error' && JSON.parse(t).code === 'connection_refused')).toBe(true);
    expect(closedCode === PORT_TUNNEL_CLOSE_REMOTE_REFUSED).toBe(true);
  });

  test('Phase 2 Layer 3: daemon validates downstream machine existence/state/transport and discovers remote listening ports', async () => {
    const muhoHome = mkdtempSync(join(tmpdir(), 'muho-port-l3-test-'));
    const hc = new MockHcClient({
      machines: [
        { name: 'gpu-box', state: 'connected', target: 'user@gpu-box', via: false },
        { name: 'offline-box', state: 'unreachable', target: 'user@offline', via: false },
        { name: 'via-box', state: 'connected', target: null, via: true },
      ],
    });
    hc.execHandler = (params) => {
      if (params.on === 'gpu-box') {
        return {
          stdout:
            'FMT=SS\nLISTEN 0 128 127.0.0.1:6006 0.0.0.0:* users:(("tensorboard",pid=999,fd=5))\n',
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
    const info = await daemon.start(0);
    cleanups.push(async () => {
      await daemon.stop();
      rmSync(muhoHome, { recursive: true, force: true });
    });

    // Missing machine -> 404
    const notFound = await fetch(`${info.url}/ws/ports/tunnel?machine=ghost&port=6006`, {
      headers: { Authorization: `Bearer ${info.token}` },
    });
    expect(notFound.status).toBe(404);

    // Offline machine -> 503
    const offline = await fetch(`${info.url}/ws/ports/tunnel?machine=offline-box&port=6006`, {
      headers: { Authorization: `Bearer ${info.token}` },
    });
    expect(offline.status).toBe(503);

    // Non-SSH --via machine -> 400
    const viaDenied = await fetch(`${info.url}/ws/ports/tunnel?machine=via-box&port=6006`, {
      headers: { Authorization: `Bearer ${info.token}` },
    });
    expect(viaDenied.status).toBe(400);

    // Remote listening ports discovery via hc.machineExec
    const remoteListResp = await fetch(`${info.url}/api/ui/ports/listening?machine=gpu-box`, {
      headers: { Authorization: `Bearer ${info.token}` },
    });
    expect(remoteListResp.status).toBe(200);
    const remoteBody = (await remoteListResp.json()) as {
      ok: boolean;
      machine: string;
      supported: boolean;
      ports: Array<{
        port: number;
        processName: string;
        pid: number | null;
        addresses: string[];
        machine: string;
      }>;
    };
    expect(remoteBody.ok).toBe(true);
    expect(remoteBody.supported).toBe(true);
    expect(remoteBody.ports).toEqual([
      {
        port: 6006,
        processName: 'tensorboard',
        pid: 999,
        addresses: ['127.0.0.1'],
        machine: 'gpu-box',
      },
    ]);

    // Direct helper check
    const directRes = await listRemoteListeningPorts(hc, 'gpu-box');
    expect(directRes.ports.length).toBe(1);
  });
});
