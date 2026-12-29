import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, isIP, type Server, type Socket } from 'node:net';
import tls from 'node:tls';

const DEFAULT_DAEMON_PORT = 3721;
const LOOPBACK_PROXY_START = 47200;
const LOOPBACK_PROXY_END = 48199;
const CLI_SSH_TUNNEL_START = 48200;
const CLI_SSH_TUNNEL_END = 49199;
const MAX_CLI_CONCURRENT_CONNS = 128;
const MAX_CLI_PENDING_WRITE_BYTES = 2 * 1024 * 1024;
const MAX_CLI_WS_HARD_BUFFERED_BYTES = 4 * 1024 * 1024;

export interface CliPortForwardOptions {
  hubUrl: string;
  token: string;
  machine: string;
  targetPort: number;
  requestedLocalPort?: number;
  tlsSha256?: string | null;
  resolveHubUrl?: () => Promise<string>;
  onWarning?: (message: string) => void;
  onAuthError?: (message: string) => void;
}

export interface CliPortForwardHandle {
  localPort: number;
  ipv6Bound: boolean;
  reassignedFrom: number | null;
  reassignedReason: string | null;
  stop: () => void;
}

function isReservedLocalPort(port: number): boolean {
  return (
    port === 0 ||
    port === DEFAULT_DAEMON_PORT ||
    (port >= LOOPBACK_PROXY_START && port <= LOOPBACK_PROXY_END) ||
    (port >= CLI_SSH_TUNNEL_START && port <= CLI_SSH_TUNNEL_END)
  );
}

export function buildCliTunnelWsUrl(hubUrl: string, machine: string, targetPort: number): string {
  const parsed = new URL(hubUrl);
  parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  parsed.pathname = '/ws/ports/tunnel';
  parsed.search = '';
  parsed.searchParams.set('machine', machine);
  parsed.searchParams.set('port', String(targetPort));
  return parsed.toString();
}

function derToPem(der: Buffer): string {
  const b64 = der.toString('base64');
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 64) {
    lines.push(b64.slice(i, i + 64));
  }
  return `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`;
}

/**
 * Verifies the remote HTTPS endpoint's leaf X.509 certificate SHA-256 fingerprint before
 * transmitting any Bearer `client_token` (ADR-0014 P0-3 / STRIDE H-06). Fail-closed on mismatch
 * or plaintext HTTP/WS downgrade. Returns the verified leaf certificate PEM so subsequent live
 * WebSocket & fetch connections enforce `ca: [leafPem], rejectUnauthorized: true` without TOCTOU.
 */
export async function verifyTlsSha256Pin(
  targetUrl: string,
  expectedSha256Hex: string,
  timeoutMs = 5_000,
): Promise<string> {
  const parsed = new URL(targetUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'wss:') {
    throw new Error(
      `Refusing plaintext ${parsed.protocol} connection when tls_sha256 pinning is configured`,
    );
  }
  const normalizedExpected = expectedSha256Hex.replace(/[:\s]/g, '').toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalizedExpected)) {
    throw new Error(`Invalid tls_sha256 pin format: "${expectedSha256Hex}"`);
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const port = parsed.port ? Number.parseInt(parsed.port, 10) : 443;

  return await new Promise<string>((resolve, reject) => {
    let settled = false;
    const finish = (err?: Error, pem?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        sock.destroy();
      } catch {
        // Ignore
      }
      if (err) reject(err);
      else resolve(pem ?? '');
    };

    const sock = tls.connect({
      host,
      port,
      ...(isIP(host) === 0 ? { servername: host } : {}),
      rejectUnauthorized: false,
    });
    const timer = setTimeout(() => {
      finish(new Error(`TLS fingerprint verification timed out (${timeoutMs}ms)`));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    sock.once('secureConnect', () => {
      const cert = sock.getPeerCertificate(false);
      if (!cert || !cert.raw || cert.raw.byteLength === 0) {
        finish(new Error('Remote TLS peer did not present a leaf certificate'));
        return;
      }
      const actualHex = createHash('sha256').update(cert.raw).digest('hex').toLowerCase();
      const a = Buffer.from(actualHex, 'utf8');
      const b = Buffer.from(normalizedExpected, 'utf8');
      if (a.byteLength !== b.byteLength || !timingSafeEqual(a, b)) {
        finish(
          new Error(
            `TLS certificate SHA-256 pin mismatch (expected ${normalizedExpected.slice(0, 16)}..., got ${actualHex.slice(0, 16)}...)`,
          ),
        );
        return;
      }
      finish(undefined, derToPem(cert.raw));
    });
    sock.once('error', (err) => {
      finish(err instanceof Error ? err : new Error(String(err)));
    });
  });
}

function listenNetServer(
  host: '127.0.0.1' | '::1',
  port: number,
  onConnection: (socket: Socket) => void,
): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = createServer({ allowHalfOpen: true }, onConnection);
    const onError = (err: Error) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close();
        reject(new Error('Failed to read bound TCP address'));
        return;
      }
      resolve({ server, port: addr.port });
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen({ host, port, exclusive: true });
  });
}

async function tryBindDualStack(
  port: number,
  onConnection: (socket: Socket) => void,
): Promise<{ v4: Server; v6: Server | null; port: number }> {
  const v4 = await listenNetServer('127.0.0.1', port, onConnection);
  try {
    const v6 = await listenNetServer('::1', v4.port, onConnection);
    return { v4: v4.server, v6: v6.server, port: v4.port };
  } catch (err) {
    const code = (err as { code?: string })?.code ?? '';
    const msg = err instanceof Error ? err.message : String(err);
    if (code === 'EADDRINUSE' || msg.includes('EADDRINUSE') || msg.includes('in use')) {
      v4.server.close();
      throw err;
    }
    return { v4: v4.server, v6: null, port: v4.port };
  }
}

/**
 * Starts a client-side loopback TCP listener (`127.0.0.1` + best-effort `::1`) with
 * `allowHalfOpen: true` that tunnels connections over `WS /ws/ports/tunnel` to a Muho Server
 * (Layer 2) or downstream Execution Machine (Layer 3) (ADR-0014 Phase 2).
 */
export async function startCliPortForward(
  options: CliPortForwardOptions,
): Promise<CliPortForwardHandle> {
  let pinnedLeafPem: string | null = null;
  if (options.tlsSha256) {
    pinnedLeafPem = await verifyTlsSha256Pin(options.hubUrl, options.tlsSha256);
  }
  let currentHubUrl = options.hubUrl;
  const activeSockets = new Set<Socket>();
  const activeWebSockets = new Set<WebSocket>();
  let stopped = false;

  const probeAuthOnFailure = async (hubUrl: string) => {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2000);
      const fetchInit: Record<string, unknown> = {
        headers: { Authorization: `Bearer ${options.token}` },
        signal: controller.signal,
      };
      if (pinnedLeafPem && hubUrl.startsWith('https://')) {
        fetchInit.tls = { ca: [pinnedLeafPem], rejectUnauthorized: true };
      }
      const res = await fetch(`${hubUrl.replace(/\/$/, '')}/api/ui/system/info`, fetchInit as RequestInit);
      clearTimeout(timer);
      if (res.status === 401) {
        options.onAuthError?.('Client token rejected or revoked (HTTP 401)');
      }
    } catch {
      // Transport unreachable; attempt dynamic SSH tunnel refresh on next connection
      if (options.resolveHubUrl) {
        try {
          const nextUrl = await options.resolveHubUrl();
          if (options.tlsSha256) {
            pinnedLeafPem = await verifyTlsSha256Pin(nextUrl, options.tlsSha256);
          }
          currentHubUrl = nextUrl;
        } catch {
          // Ignore refresh failure
        }
      }
    }
  };

  const handleConnection = (socket: Socket) => {
    if (stopped || activeSockets.size >= MAX_CLI_CONCURRENT_CONNS) {
      socket.destroy();
      return;
    }
    socket.setNoDelay(true);

    const dialHubUrl = currentHubUrl;
    const wsUrl = buildCliTunnelWsUrl(dialHubUrl, options.machine, options.targetPort);
    if (options.tlsSha256 && !wsUrl.startsWith('wss://')) {
      options.onWarning?.('Refusing plaintext ws:// tunnel when tls_sha256 pinning is configured');
      socket.destroy();
      return;
    }
    const wsOpts: Record<string, unknown> = {
      headers: { Authorization: `Bearer ${options.token}` },
    };
    if (options.tlsSha256 && pinnedLeafPem && wsUrl.startsWith('wss://')) {
      wsOpts.tls = { ca: [pinnedLeafPem], rejectUnauthorized: true };
    }
    const ws = new WebSocket(wsUrl, wsOpts as never);
    ws.binaryType = 'arraybuffer';

    let wsOpen = false;
    let pendingToWs: Uint8Array[] = [];
    let pendingToWsBytes = 0;
    let clientEof = false;
    let clientEofSent = false;
    let remoteEof = false;
    let closed = false;
    let drainTimer: ReturnType<typeof setInterval> | null = null;

    activeSockets.add(socket);
    activeWebSockets.add(ws);

    const stopDrainTimer = () => {
      if (drainTimer) {
        clearInterval(drainTimer);
        drainTimer = null;
      }
    };

    const cleanup = (wsCode?: number, wsReason?: string, destroyTcp = false) => {
      if (closed) return;
      closed = true;
      stopDrainTimer();
      pendingToWs = [];
      pendingToWsBytes = 0;
      activeSockets.delete(socket);
      activeWebSockets.delete(ws);
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          if (wsCode) {
            ws.close(wsCode, wsReason);
          } else {
            ws.close();
          }
        }
      } catch {
        // Ignore
      }
      try {
        if (destroyTcp) {
          socket.destroy();
        } else {
          socket.end();
        }
      } catch {
        // Ignore
      }
    };

    const flushToWs = () => {
      if (closed || !wsOpen || ws.readyState !== WebSocket.OPEN) return;
      while (pendingToWs.length > 0) {
        if (ws.bufferedAmount > MAX_CLI_WS_HARD_BUFFERED_BYTES) {
          cleanup(4022, 'backpressure_exceeded', true);
          return;
        }
        if (ws.bufferedAmount > MAX_CLI_PENDING_WRITE_BYTES) {
          socket.pause();
          if (!drainTimer) {
            drainTimer = setInterval(() => {
              if (closed) {
                stopDrainTimer();
                return;
              }
              if (ws.bufferedAmount <= MAX_CLI_PENDING_WRITE_BYTES / 2) {
                stopDrainTimer();
                socket.resume();
                flushToWs();
              }
            }, 25);
            if (typeof drainTimer.unref === 'function') drainTimer.unref();
          }
          return;
        }
        const head = pendingToWs.shift();
        if (!head) break;
        pendingToWsBytes = Math.max(0, pendingToWsBytes - head.byteLength);
        try {
          ws.send(head);
        } catch {
          cleanup(undefined, undefined, true);
          return;
        }
      }
      if (clientEof && !clientEofSent) {
        clientEofSent = true;
        try {
          ws.send(JSON.stringify({ type: 'eof' }));
        } catch {
          cleanup(undefined, undefined, true);
        }
      }
    };

    ws.addEventListener('open', () => {
      if (closed) return;
      wsOpen = true;
      flushToWs();
    });

    ws.addEventListener('message', (ev) => {
      if (closed) return;
      if (typeof ev.data === 'string') {
        try {
          const msg = JSON.parse(ev.data) as { type?: string; code?: string; message?: string };
          if (msg.type === 'eof') {
            remoteEof = true;
            socket.end();
            if (clientEof) {
              cleanup(1000, 'eof', false);
            }
          } else if (msg.type === 'error') {
            if (msg.code === 'connection_refused' || msg.code === 'dial_timeout') {
              options.onWarning?.(
                `Remote ${options.machine}:${options.targetPort} is not listening yet (${msg.code})`,
              );
            } else if (msg.message) {
              options.onWarning?.(msg.message);
            }
          }
        } catch {
          // Ignore malformed control frame
        }
        return;
      }

      const chunk =
        ev.data instanceof ArrayBuffer
          ? new Uint8Array(ev.data)
          : ev.data instanceof Uint8Array
            ? new Uint8Array(ev.data)
            : null;
      if (!chunk || chunk.byteLength === 0) return;
      if (socket.writableLength + chunk.byteLength > MAX_CLI_PENDING_WRITE_BYTES) {
        cleanup(4022, 'backpressure_exceeded', true);
        return;
      }
      socket.write(chunk);
    });

    ws.addEventListener('close', (ev) => {
      if (ev.code === 4001) {
        options.onAuthError?.('Client token revoked (4001)');
      }
      // On abnormal close or unfinished half-open socket, destroy TCP so keep-alive sockets never leak (ADR-0014 P1-2)
      const abrupt = ev.code !== 1000 || !remoteEof || !clientEof;
      cleanup(undefined, undefined, abrupt);
    });

    ws.addEventListener('error', () => {
      if (!wsOpen) {
        options.onWarning?.(
          `Failed to open tunnel to ${options.machine}:${options.targetPort} via ${dialHubUrl}`,
        );
        void probeAuthOnFailure(dialHubUrl);
      }
      cleanup(undefined, undefined, true);
    });

    socket.on('data', (chunk: Buffer) => {
      if (closed || clientEof || chunk.byteLength === 0) return;
      const copy = new Uint8Array(chunk.byteLength);
      copy.set(chunk);
      if (pendingToWsBytes + copy.byteLength > MAX_CLI_PENDING_WRITE_BYTES) {
        cleanup(4022, 'backpressure_exceeded', true);
        return;
      }
      pendingToWs.push(copy);
      pendingToWsBytes += copy.byteLength;
      flushToWs();
    });

    socket.on('end', () => {
      if (closed) return;
      clientEof = true;
      flushToWs();
    });

    socket.on('close', () => {
      cleanup(undefined, undefined, false);
    });

    socket.on('error', () => {
      cleanup(undefined, undefined, true);
    });
  };

  const preferredPort = options.requestedLocalPort ?? options.targetPort;
  let reassignedFrom: number | null = null;
  let reassignedReason: string | null = null;
  let bound: { v4: Server; v6: Server | null; port: number } | null = null;

  if (isReservedLocalPort(preferredPort)) {
    reassignedFrom = preferredPort;
    reassignedReason = `Port ${preferredPort} is reserved by Muho`;
  } else {
    try {
      bound = await tryBindDualStack(preferredPort, handleConnection);
    } catch (err) {
      const code = (err as { code?: string })?.code ?? '';
      const msg = err instanceof Error ? err.message : String(err);
      reassignedFrom = preferredPort;
      reassignedReason =
        code === 'EACCES' || msg.includes('EACCES') || msg.includes('Permission')
          ? `Port ${preferredPort} requires privileged access`
          : `Port ${preferredPort} is already in use locally`;
    }
  }

  if (!bound) {
    const candidates = [preferredPort + 10_000, preferredPort + 20_000].filter(
      (p) => p >= 1024 && p <= 65535 && !isReservedLocalPort(p),
    );
    for (const cand of candidates) {
      try {
        bound = await tryBindDualStack(cand, handleConnection);
        break;
      } catch {
        // Try next candidate
      }
    }
  }

  if (!bound) {
    for (let i = 0; i < 16; i += 1) {
      try {
        const attempt = await tryBindDualStack(0, handleConnection);
        if (!isReservedLocalPort(attempt.port)) {
          bound = attempt;
          break;
        }
        attempt.v4.close();
        attempt.v6?.close();
      } catch {
        // Retry ephemeral
      }
    }
  }

  if (!bound) {
    throw new Error('Failed to bind an available local loopback port');
  }

  const finalBound = bound;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    try {
      finalBound.v4.close();
    } catch {
      // Ignore
    }
    try {
      finalBound.v6?.close();
    } catch {
      // Ignore
    }
    for (const sock of [...activeSockets]) {
      try {
        sock.destroy();
      } catch {
        // Ignore
      }
    }
    for (const ws of [...activeWebSockets]) {
      try {
        ws.close(1000, 'cli_stopped');
      } catch {
        // Ignore
      }
    }
    activeSockets.clear();
    activeWebSockets.clear();
  };

  return {
    localPort: finalBound.port,
    ipv6Bound: finalBound.v6 !== null,
    reassignedFrom,
    reassignedReason,
    stop,
  };
}
