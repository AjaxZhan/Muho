import type { ServerWebSocket, Socket } from 'bun';

export const PORT_TUNNEL_CLOSE_TOKEN_REVOKED = 4001;
export const PORT_TUNNEL_CLOSE_REMOTE_REFUSED = 4020;
export const PORT_TUNNEL_CLOSE_LIMIT_EXCEEDED = 4021;
export const PORT_TUNNEL_CLOSE_BACKPRESSURE = 4022;

export const MAX_GLOBAL_PORT_TUNNELS = 256;
export const MAX_TCP_PENDING_WRITE_BYTES = 2 * 1024 * 1024; // 2 MiB
export const MAX_WS_SOFT_BACKPRESSURE_BYTES = 2 * 1024 * 1024; // 2 MiB soft trip (below Bun 4 MiB hard limit)
export const MAX_WS_BACKPRESSURE_BYTES = 4 * 1024 * 1024; // 4 MiB Bun hard backpressureLimit
export const DEFAULT_DIAL_TIMEOUT_MS = 5_000;
export const LISTENING_PORTS_TIMEOUT_MS = 2_500;

export interface ListeningPortInfo {
  port: number;
  processName: string;
  pid: number | null;
  addresses: string[];
  machine: string;
}

export interface ListeningPortsResult {
  ok: true;
  machine: string;
  supported: boolean;
  ports: ListeningPortInfo[];
}

export type PortTunnelParamValidation =
  | { ok: true; machine: 'local'; port: number }
  | { ok: false; status: number; code: string; message: string };

/**
 * Validates `WS /ws/ports/tunnel` query params with strict Anti-SSRF boundaries (ADR-0014 D4):
 * - Phase 1 only allows `machine=local` (Server host loopback)
 * - Rejects arbitrary `host` parameter to guarantee zero unintended LAN/metadata proxying
 * - Rejects Muho Server's own listening control port to prevent self-loop amplification
 */
export function validatePortTunnelParams(
  searchParams: URLSearchParams,
  daemonPort: number | null,
): PortTunnelParamValidation {
  const rawHost = searchParams.get('host');
  if (rawHost !== null && rawHost.trim() !== '') {
    return {
      ok: false,
      status: 400,
      code: 'forbidden_host',
      message: 'Custom target host is not allowed; port forwarding only dials loopback (127.0.0.1 / ::1)',
    };
  }

  const machine = (searchParams.get('machine') ?? 'local').trim() || 'local';
  if (machine !== 'local') {
    return {
      ok: false,
      status: 400,
      code: 'unsupported_machine',
      message: `Phase 1 port forwarding only supports machine="local" (got "${machine}")`,
    };
  }

  const rawPort = (searchParams.get('port') ?? '').trim();
  if (!/^\d+$/.test(rawPort)) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_port',
      message: 'Query parameter "port" must be an integer between 1 and 65535',
    };
  }
  const port = Number.parseInt(rawPort, 10);
  if (!Number.isFinite(port) || port < 1 || port > 65535) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_port',
      message: 'Query parameter "port" must be between 1 and 65535',
    };
  }

  if (daemonPort !== null && port === daemonPort) {
    return {
      ok: false,
      status: 403,
      code: 'forbidden_port',
      message: 'Refusing to forward Muho Server own control port',
    };
  }

  return { ok: true, machine: 'local', port };
}

export interface PortTunnelSessionOptions {
  port: number;
  dialTimeoutMs?: number;
  maxPendingWriteBytes?: number;
  maxWsBackpressureBytes?: number;
  onDispose?: () => void;
}

type TunnelTcpSocket = Socket<PortTunnelSession>;

/**
 * Bridges one authenticated WebSocket (`/ws/ports/tunnel`) to one loopback TCP socket on the
 * Muho Server host (ADR-0014 D3):
 * - Binary WS frames carry raw TCP stream bytes
 * - Text WS frames carry tiny JSON control signals (`ready`, `eof`, `error`)
 * - Automatically falls back from `127.0.0.1` to `::1` on `ECONNREFUSED` (macOS Vite/Node 18+)
 * - Enforces bounded write queues and WS backpressure caps to prevent OOM
 */
export class PortTunnelSession {
  private readonly ws: ServerWebSocket<unknown>;
  private readonly port: number;
  private readonly dialTimeoutMs: number;
  private readonly maxPendingWriteBytes: number;
  private readonly maxWsBackpressureBytes: number;
  private readonly onDispose?: () => void;

  private tcpSocket: TunnelTcpSocket | null = null;
  private pendingWrites: Uint8Array[] = [];
  private pendingWriteBytes = 0;
  private clientEofReceived = false;
  private clientEofFlushed = false;
  private remoteEofSent = false;
  private closed = false;
  private disposed = false;

  constructor(ws: ServerWebSocket<unknown>, options: PortTunnelSessionOptions) {
    this.ws = ws;
    this.port = options.port;
    this.dialTimeoutMs = options.dialTimeoutMs ?? DEFAULT_DIAL_TIMEOUT_MS;
    this.maxPendingWriteBytes = options.maxPendingWriteBytes ?? MAX_TCP_PENDING_WRITE_BYTES;
    this.maxWsBackpressureBytes = options.maxWsBackpressureBytes ?? MAX_WS_SOFT_BACKPRESSURE_BYTES;
    this.onDispose = options.onDispose;
  }

  async start(): Promise<void> {
    const deadline = Date.now() + this.dialTimeoutMs;
    const hosts: Array<'127.0.0.1' | '::1'> = ['127.0.0.1', '::1'];
    let lastError: Error | null = null;
    let timedOut = false;

    for (const host of hosts) {
      if (this.closed) return;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        timedOut = true;
        break;
      }
      try {
        const sock = await this.dialSingleHost(host, remaining);
        if (this.closed) {
          this.safeTerminateSocket(sock);
          return;
        }
        this.tcpSocket = sock;
        this.sendControl({ type: 'ready', resolvedHost: host });
        this.flushPendingWrites();
        return;
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        lastError = error;
        if (error.message === 'DIAL_TIMEOUT') {
          timedOut = true;
          break;
        }
      }
    }

    if (this.closed) return;
    const code = timedOut ? 'dial_timeout' : 'connection_refused';
    const message = timedOut
      ? `Timed out connecting to loopback port ${this.port}`
      : `Loopback port ${this.port} refused connection (${lastError?.message ?? 'ECONNREFUSED'})`;
    this.sendControl({ type: 'error', code, message });
    this.closeWith(PORT_TUNNEL_CLOSE_REMOTE_REFUSED, code);
  }

  private dialSingleHost(host: '127.0.0.1' | '::1', timeoutMs: number): Promise<TunnelTcpSocket> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('DIAL_TIMEOUT'));
        }
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();

      const clearTimer = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      };

      Bun.connect<PortTunnelSession>({
        hostname: host,
        port: this.port,
        data: this,
        socket: {
          open: (socket) => {
            clearTimer();
            if (settled) {
              this.safeTerminateSocket(socket);
              return;
            }
            settled = true;
            resolve(socket);
          },
          data: (_socket, chunk) => {
            this.handleTcpData(chunk);
          },
          drain: () => {
            this.flushPendingWrites();
          },
          end: () => {
            this.handleTcpEnd();
          },
          close: () => {
            this.handleTcpClose();
          },
          error: (_socket, err) => {
            clearTimer();
            if (!settled) {
              settled = true;
              reject(err instanceof Error ? err : new Error(String(err)));
              return;
            }
            this.handleTcpError(err);
          },
          connectError: (_socket, err) => {
            clearTimer();
            if (!settled) {
              settled = true;
              reject(err instanceof Error ? err : new Error(String(err)));
            }
          },
        },
      }).catch((err) => {
        clearTimer();
        if (!settled) {
          settled = true;
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    });
  }

  handleWsMessage(message: string | Buffer | Uint8Array): void {
    if (this.closed) return;

    if (typeof message === 'string') {
      try {
        const parsed = JSON.parse(message) as { type?: unknown };
        if (parsed.type === 'eof') {
          this.clientEofReceived = true;
          if (this.tcpSocket && this.pendingWrites.length === 0) {
            this.flushClientEofIfReady();
          }
        }
      } catch {
        // Ignore malformed control frame
      }
      return;
    }

    if (this.clientEofReceived) return;
    const copy = new Uint8Array(message.byteLength);
    copy.set(message);
    if (copy.byteLength === 0) return;

    if (this.pendingWriteBytes + copy.byteLength > this.maxPendingWriteBytes) {
      this.sendControl({
        type: 'error',
        code: 'backpressure_exceeded',
        message: 'Outbound TCP write queue exceeded safety limit',
      });
      this.closeWith(PORT_TUNNEL_CLOSE_BACKPRESSURE, 'backpressure_exceeded');
      return;
    }

    this.pendingWrites.push(copy);
    this.pendingWriteBytes += copy.byteLength;
    this.flushPendingWrites();
  }

  handleWsDrain(): void {
    // Reserved for future explicit TCP pause/resume if Bun exposes pause() on TCPSocket
  }

  handleWsClose(): void {
    this.closed = true;
    this.cleanupSocket(true);
    this.notifyDisposed();
  }

  /** Force-closes both WebSocket and TCP socket (used on token revocation or daemon stop). */
  forceClose(code: number, reason: string): void {
    this.closeWith(code, reason);
  }

  private flushPendingWrites(): void {
    if (this.closed || !this.tcpSocket) return;
    while (this.pendingWrites.length > 0) {
      const head = this.pendingWrites[0];
      if (!head) break;
      let written = 0;
      try {
        written = this.tcpSocket.write(head);
      } catch {
        this.closeWith(PORT_TUNNEL_CLOSE_REMOTE_REFUSED, 'tcp_write_error');
        return;
      }
      if (written <= 0) {
        // Wait for TCP `drain` callback
        return;
      }
      if (written >= head.byteLength) {
        this.pendingWrites.shift();
        this.pendingWriteBytes = Math.max(0, this.pendingWriteBytes - head.byteLength);
      } else {
        this.pendingWrites[0] = head.subarray(written);
        this.pendingWriteBytes = Math.max(0, this.pendingWriteBytes - written);
        return;
      }
    }

    if (this.clientEofReceived && this.tcpSocket && this.pendingWrites.length === 0) {
      this.flushClientEofIfReady();
    }
  }

  private flushClientEofIfReady(): void {
    if (this.closed || !this.clientEofReceived || this.pendingWrites.length > 0) return;
    if (this.tcpSocket && !this.clientEofFlushed) {
      this.clientEofFlushed = true;
      this.halfCloseTcpWrite(this.tcpSocket);
    }
    if (this.remoteEofSent) {
      this.closeWith(1000, 'eof');
    }
  }

  private halfCloseTcpWrite(sock: TunnelTcpSocket): void {
    try {
      if (typeof sock.shutdown === 'function') {
        sock.shutdown();
      } else {
        sock.end();
      }
    } catch {
      // Ignore already closed socket
    }
  }

  private handleTcpData(chunk: Buffer | Uint8Array): void {
    if (this.closed || chunk.byteLength === 0) return;
    if (this.ws.getBufferedAmount() > this.maxWsBackpressureBytes) {
      this.sendControl({
        type: 'error',
        code: 'backpressure_exceeded',
        message: 'WebSocket send buffer exceeded safety limit',
      });
      this.closeWith(PORT_TUNNEL_CLOSE_BACKPRESSURE, 'backpressure_exceeded');
      return;
    }
    try {
      const status = this.ws.sendBinary(chunk);
      if (status === 0) {
        this.sendControl({
          type: 'error',
          code: 'backpressure_exceeded',
          message: 'WebSocket dropped binary frame due to backpressure or closed peer',
        });
        this.closeWith(PORT_TUNNEL_CLOSE_BACKPRESSURE, 'backpressure_exceeded');
      }
    } catch {
      this.handleWsClose();
    }
  }

  private handleTcpEnd(): void {
    if (this.closed) return;
    if (!this.remoteEofSent) {
      this.remoteEofSent = true;
      this.sendControl({ type: 'eof' });
    }
    if (this.clientEofReceived && this.pendingWrites.length === 0) {
      this.closeWith(1000, 'eof');
    }
  }

  private handleTcpClose(): void {
    if (this.closed) return;
    if (!this.remoteEofSent) {
      this.remoteEofSent = true;
      this.sendControl({ type: 'eof' });
    }
    this.closeWith(1000, 'remote_closed');
  }

  private handleTcpError(err: unknown): void {
    if (this.closed) return;
    const message = err instanceof Error ? err.message : String(err);
    this.sendControl({ type: 'error', code: 'tcp_error', message });
    this.closeWith(PORT_TUNNEL_CLOSE_REMOTE_REFUSED, 'tcp_error');
  }

  private sendControl(payload: Record<string, unknown>): void {
    if (this.closed) return;
    try {
      this.ws.sendText(JSON.stringify(payload));
    } catch {
      // Ignore already closed socket
    }
  }

  private closeWith(code: number, reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.cleanupSocket(code !== 1000);
    try {
      this.ws.close(code, reason);
    } catch {
      // Ignore already closed WS
    }
    this.notifyDisposed();
  }

  private cleanupSocket(forceTerminate: boolean): void {
    this.pendingWrites = [];
    this.pendingWriteBytes = 0;
    const sock = this.tcpSocket;
    this.tcpSocket = null;
    if (!sock) return;
    if (forceTerminate) {
      this.safeTerminateSocket(sock);
    } else {
      try {
        sock.end();
      } catch {
        this.safeTerminateSocket(sock);
      }
    }
  }

  private safeTerminateSocket(sock: TunnelTcpSocket): void {
    try {
      sock.terminate();
    } catch {
      try {
        sock.end();
      } catch {
        // Ignore
      }
    }
  }

  private notifyDisposed(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.onDispose?.();
  }
}

const NOISE_PROCESS_NAMES = new Set([
  'controlcenter',
  'controlce',
  'rapportd',
  'sharingd',
  'airplayxpchelper',
  'mdnsresponder',
  'hc',
  'hc-core',
  'herdr',
  'muho-daemon',
  'muho',
]);

function normalizeLoopbackBindAddress(rawHost: string): string | null {
  // Strip Linux zone suffix such as `127.0.0.1%lo` or `[::1%lo]`
  const cleaned = rawHost.trim().toLowerCase().replace(/%[a-z0-9_.-]+/g, '');
  if (
    cleaned === '127.0.0.1' ||
    cleaned === 'localhost' ||
    cleaned === '[::ffff:127.0.0.1]' ||
    cleaned === '::ffff:127.0.0.1'
  ) {
    return '127.0.0.1';
  }
  if (cleaned === '[::1]' || cleaned === '::1') return '::1';
  if (cleaned === '0.0.0.0' || cleaned === '*') return '0.0.0.0';
  if (cleaned === '[::]' || cleaned === '::' || cleaned === '[*]') return '::';
  return null;
}

function isFilteredProcess(processName: string): boolean {
  const normalized = processName.trim().toLowerCase();
  if (!normalized) return false;
  return NOISE_PROCESS_NAMES.has(normalized);
}

/**
 * Parses `lsof -nP -iTCP -sTCP:LISTEN -F pcn` field output (macOS & BSD/Linux).
 * Keeps only ports reachable via loopback (`127.0.0.1`, `::1`, `0.0.0.0`, `::`, `*`),
 * deduplicated by port number and excluding Muho Server & system desktop noise.
 */
export function parseLsofListeningOutput(
  stdout: string,
  excludePorts: ReadonlySet<number>,
  machine = 'local',
): ListeningPortInfo[] {
  const byPort = new Map<number, ListeningPortInfo>();
  let currentPid: number | null = null;
  let currentCmd = 'unknown';

  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const tag = line[0];
    const value = line.slice(1);
    if (tag === 'p') {
      const parsed = Number.parseInt(value, 10);
      currentPid = Number.isFinite(parsed) && parsed > 0 ? parsed : null;
      currentCmd = 'unknown';
    } else if (tag === 'c') {
      currentCmd = value.trim() || 'unknown';
    } else if (tag === 'n') {
      if (isFilteredProcess(currentCmd)) continue;
      // Examples: "127.0.0.1:5173", "[::1]:5173", "*:3000", "127.0.0.1:5173 (LISTEN)"
      const endpoint = value.replace(/\s*\(LISTEN\)\s*$/i, '').trim();
      const lastColon = endpoint.lastIndexOf(':');
      if (lastColon <= 0) continue;
      const hostPart = endpoint.slice(0, lastColon);
      const portPart = endpoint.slice(lastColon + 1);
      if (!/^\d+$/.test(portPart)) continue;
      const port = Number.parseInt(portPart, 10);
      if (port < 1 || port > 65535 || excludePorts.has(port)) continue;
      const normalizedAddr = normalizeLoopbackBindAddress(hostPart);
      if (!normalizedAddr) continue;

      const existing = byPort.get(port);
      if (existing) {
        if (!existing.addresses.includes(normalizedAddr)) {
          existing.addresses.push(normalizedAddr);
        }
      } else {
        byPort.set(port, {
          port,
          processName: currentCmd,
          pid: currentPid,
          addresses: [normalizedAddr],
          machine,
        });
      }
    }
  }

  return [...byPort.values()].sort((a, b) => a.port - b.port);
}

/**
 * Parses `ss -tlnpH` output (Linux).
 * Example line:
 * `LISTEN 0 511 127.0.0.1:5173 0.0.0.0:* users:(("node",pid=12345,fd=21))`
 */
export function parseSsListeningOutput(
  stdout: string,
  excludePorts: ReadonlySet<number>,
  machine = 'local',
): ListeningPortInfo[] {
  const byPort = new Map<number, ListeningPortInfo>();

  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.trim();
    if (!line || !line.startsWith('LISTEN')) continue;
    const cols = line.split(/\s+/);
    const localAddr = cols[3];
    if (!localAddr) continue;
    const lastColon = localAddr.lastIndexOf(':');
    if (lastColon <= 0) continue;
    const hostPart = localAddr.slice(0, lastColon);
    const portPart = localAddr.slice(lastColon + 1);
    if (!/^\d+$/.test(portPart)) continue;
    const port = Number.parseInt(portPart, 10);
    if (port < 1 || port > 65535 || excludePorts.has(port)) continue;
    const normalizedAddr = normalizeLoopbackBindAddress(hostPart);
    if (!normalizedAddr) continue;

    let processName = 'unknown';
    let pid: number | null = null;
    const procMatch = /users:\(\("([^"]+)",pid=(\d+)/.exec(line);
    if (procMatch) {
      processName = procMatch[1] || 'unknown';
      const parsedPid = Number.parseInt(procMatch[2] ?? '', 10);
      pid = Number.isFinite(parsedPid) && parsedPid > 0 ? parsedPid : null;
    }
    if (isFilteredProcess(processName)) continue;

    const existing = byPort.get(port);
    if (existing) {
      if (!existing.addresses.includes(normalizedAddr)) {
        existing.addresses.push(normalizedAddr);
      }
    } else {
      byPort.set(port, {
        port,
        processName,
        pid,
        addresses: [normalizedAddr],
        machine,
      });
    }
  }

  return [...byPort.values()].sort((a, b) => a.port - b.port);
}

async function runBoundedCommand(
  cmd: string[],
  timeoutMs: number,
  maxBytes = 256 * 1024,
): Promise<{ ok: boolean; stdout: string }> {
  let proc: ReturnType<typeof Bun.spawn> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    proc = Bun.spawn(cmd, {
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'ignore',
    });

    const readBounded = async (
      stream: ReadableStream<Uint8Array> | null | undefined,
    ): Promise<{ stdout: string; truncated: boolean }> => {
      if (!stream) return { stdout: '', truncated: false };
      const reader = stream.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      let truncated = false;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          const remain = maxBytes - total;
          if (remain <= 0) {
            truncated = true;
            break;
          }
          if (value.byteLength <= remain) {
            chunks.push(value);
            total += value.byteLength;
          } else {
            chunks.push(value.subarray(0, remain));
            total += remain;
            truncated = true;
            break;
          }
        }
      } catch {
        // Ignore abort
      } finally {
        try {
          await reader.cancel();
        } catch {
          // Ignore
        }
      }
      return { stdout: new TextDecoder().decode(Buffer.concat(chunks)), truncated };
    };

    const timeoutPromise = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
    });

    const stdoutPromise = readBounded(proc.stdout as ReadableStream<Uint8Array> | null);
    const race = await Promise.race([
      Promise.all([proc.exited, stdoutPromise]).then(([code, out]) => ({
        code,
        stdout: out.stdout,
        truncated: out.truncated,
      })),
      timeoutPromise,
    ]);

    if (timer) {
      clearTimeout(timer);
      timer = null;
    }

    if (race === 'timeout') {
      try {
        proc.kill('SIGTERM');
      } catch {
        // Ignore
      }
      const killTimer = setTimeout(() => {
        try {
          proc?.kill('SIGKILL');
        } catch {
          // Ignore
        }
      }, 300);
      if (typeof killTimer.unref === 'function') killTimer.unref();
      return { ok: false, stdout: '' };
    }

    // If truncated at maxBytes, reader.cancel() can trigger SIGPIPE on the child; still parse captured lines
    return { ok: race.code === 0 || (race.truncated && race.stdout.length > 0), stdout: race.stdout };
  } catch {
    if (timer) clearTimeout(timer);
    if (proc) {
      try {
        proc.kill('SIGKILL');
      } catch {
        // Ignore
      }
    }
    return { ok: false, stdout: '' };
  }
}

/**
 * Best-effort read-only discovery of listening loopback TCP ports on the Muho Server host.
 * Always degrades gracefully to `{ supported: false, ports: [] }` if OS tooling is unavailable.
 */
export async function listLocalListeningPorts(
  excludePorts: ReadonlySet<number>,
  options?: { platform?: NodeJS.Platform; timeoutMs?: number },
): Promise<ListeningPortsResult> {
  const platform = options?.platform ?? process.platform;
  const timeoutMs = options?.timeoutMs ?? LISTENING_PORTS_TIMEOUT_MS;

  if (platform === 'darwin') {
    for (const lsofBin of ['lsof', '/usr/sbin/lsof']) {
      const res = await runBoundedCommand(
        [lsofBin, '-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pcn'],
        timeoutMs,
      );
      if (res.ok) {
        return {
          ok: true,
          machine: 'local',
          supported: true,
          ports: parseLsofListeningOutput(res.stdout, excludePorts, 'local'),
        };
      }
    }
    return { ok: true, machine: 'local', supported: false, ports: [] };
  }

  if (platform === 'linux') {
    for (const ssBin of ['ss', '/usr/sbin/ss', '/sbin/ss', '/bin/ss']) {
      const ssRes = await runBoundedCommand([ssBin, '-tlnpH'], timeoutMs);
      if (ssRes.ok) {
        return {
          ok: true,
          machine: 'local',
          supported: true,
          ports: parseSsListeningOutput(ssRes.stdout, excludePorts, 'local'),
        };
      }
    }
    for (const lsofBin of ['lsof', '/usr/bin/lsof', '/usr/sbin/lsof']) {
      const lsofRes = await runBoundedCommand(
        [lsofBin, '-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pcn'],
        timeoutMs,
      );
      if (lsofRes.ok) {
        return {
          ok: true,
          machine: 'local',
          supported: true,
          ports: parseLsofListeningOutput(lsofRes.stdout, excludePorts, 'local'),
        };
      }
    }
  }

  return { ok: true, machine: 'local', supported: false, ports: [] };
}
