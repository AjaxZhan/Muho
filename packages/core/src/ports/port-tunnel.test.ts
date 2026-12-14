import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import { MuhoDaemon } from '../daemon/server.ts';
import {
  PORT_TUNNEL_CLOSE_REMOTE_REFUSED,
  PORT_TUNNEL_CLOSE_TOKEN_REVOKED,
  parseLsofListeningOutput,
  parseSsListeningOutput,
  validatePortTunnelParams,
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
    expect(machineRes.ok).toBe(false);
    if (!machineRes.ok) {
      expect(machineRes.status).toBe(400);
      expect(machineRes.code).toBe('unsupported_machine');
    }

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
});
