import { createHash } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HcClient } from '@muho/hc-client';
import type { ServerWebSocket, Socket } from 'bun';

export const PORT_TUNNEL_CLOSE_TOKEN_REVOKED = 4001;
export const PORT_TUNNEL_CLOSE_REMOTE_REFUSED = 4020;
export const PORT_TUNNEL_CLOSE_LIMIT_EXCEEDED = 4021;
export const PORT_TUNNEL_CLOSE_BACKPRESSURE = 4022;

export const MAX_GLOBAL_PORT_TUNNELS = 256;
export const MAX_PORT_TUNNELS_PER_TOKEN = 64;
export const MAX_GLOBAL_SSH_PORT_TUNNELS = 64;
export const MAX_SSH_PORT_TUNNELS_PER_TOKEN = 16;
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
  | { ok: true; machine: string; port: number }
  | { ok: false; status: number; code: string; message: string };

const SAFE_MACHINE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function isValidMachineName(name: string): boolean {
  return SAFE_MACHINE_NAME_RE.test(name);
}

export function validateSshTarget(raw: string): string | null {
  const target = raw.trim();
  if (!target || target.startsWith('-')) return null;
  if (/[\s\0-\x1f\x7f]/.test(target)) return null;
  return target;
}

/**
 * Validates `WS /ws/ports/tunnel` query params with strict Anti-SSRF boundaries (ADR-0014 D4 & Phase 2):
 * - Allows `machine=local` (Server host loopback) or a valid Execution Machine name (Layer 3)
 * - Rejects arbitrary `host` parameter to guarantee zero unintended LAN/metadata proxying
 * - Rejects Muho Server's own listening control port when `machine=local` to prevent self-loop amplification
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
  if (machine !== 'local' && !isValidMachineName(machine)) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_machine',
      message: `Invalid execution machine name "${machine}"`,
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

  if (machine === 'local' && daemonPort !== null && port === daemonPort) {
    return {
      ok: false,
      status: 403,
      code: 'forbidden_port',
      message: 'Refusing to forward Muho Server own control port',
    };
  }
  if (machine === 'local' && port >= 47200 && port <= 48199) {
    return {
      ok: false,
      status: 403,
      code: 'forbidden_port',
      message: 'Refusing to forward Muho reserved loopback proxy port range (47200-48199)',
    };
  }

  return { ok: true, machine, port };
}

export interface PortTunnelController {
  start(): Promise<void>;
  handleWsMessage(message: string | Buffer | Uint8Array): void;
  handleWsDrain(): void;
  handleWsClose(): void;
  forceClose(code: number, reason: string): void;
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
export class PortTunnelSession implements PortTunnelController {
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

  if (platform === 'win32') {
    const result = await runBoundedCommand(['netstat.exe', '-ano'], timeoutMs);
    return {
      ok: true,
      machine: 'local',
      supported: result.ok,
      ports: parseWindowsListeningOutput(result.stdout, excludePorts),
    };
  }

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
      const ssRes = await runBoundedCommand([ssBin, '-tlnp'], timeoutMs);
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

export function parseWindowsListeningOutput(stdout: string, excludePorts: ReadonlySet<number>): ListeningPortInfo[] {
  const fields: string[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^\s*TCP\s+(\S+:\d+)\s+(?:0\.0\.0\.0|\[::\]):0\s+LISTENING\s+(\d+)\s*$/i.exec(line);
    if (match) fields.push('p' + match[2], 'n' + match[1]);
  }
  return parseLsofListeningOutput(fields.join('\n'), excludePorts);
}

export interface SshStdioChild {
  stdin: {
    write(chunk: Uint8Array): number | Promise<number>;
    flush?(): unknown;
    end(): unknown;
  };
  stdout: ReadableStream<Uint8Array>;
  stderr: ReadableStream<Uint8Array>;
  exited: Promise<number>;
  kill(signal?: number | NodeJS.Signals): void;
}

export type SpawnSshStdioFn = (argv: string[]) => SshStdioChild;

export interface SshStdioPortTunnelOptions {
  machine: string;
  sshTarget: string;
  port: number;
  probeGraceMs?: number;
  maxPendingWriteBytes?: number;
  maxWsBackpressureBytes?: number;
  spawnSsh?: SpawnSshStdioFn;
  onDispose?: () => void;
}

/**
 * Ensures a private `0700` directory owned by the current UID for SSH ControlMaster sockets.
 * Uses `/tmp/muho-pf-<uid>` whenever `os.tmpdir()` would risk exceeding macOS's 104-byte
 * `sun_path` limit (accounting for OpenSSH's 17-byte atomic `.XXXXXXXXXXXXXXXX` suffix, ADR-0014 P0-2).
 */
const MAX_CONTROL_SOCKET_SUN_PATH_BYTES = 103;
const OPENSSH_MUX_SUFFIX_BYTES = 17; // OpenSSH appends `.XXXXXXXXXXXXXXXX` (17B) during bind/rename
const CONTROL_SOCKET_FILENAME_BYTES = 15; // `/<12-hex>.s`

function tryEnsureOwnedPrivateDir(dir: string, uid: number | null): string | null {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const st = lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) return null;
    if (uid !== null && st.uid !== uid) return null;
    chmodSync(dir, 0o700);
    return dir;
  } catch {
    return null;
  }
}

export function ensurePrivateControlDir(preferredTmpDir?: string): string | null {
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  const uidLabel = uid !== null ? String(uid) : 'user';
  const rawTmp = preferredTmpDir ?? tmpdir();

  const candidates: string[] = [];
  const preferredDir = join(rawTmp, `muho-pf-${uidLabel}`);
  // Reserve room for `/<12-hex>.s` (15B) + OpenSSH 17B mux suffix + NUL (< 103B macOS sun_path limit).
  // macOS `$TMPDIR` values like `/var/folders/xx/<30-char>/T` are 48-49B, so fall back to `/tmp` at >= 48B.
  const preferredSocketLen =
    Buffer.byteLength(preferredDir, 'utf8') +
    CONTROL_SOCKET_FILENAME_BYTES +
    OPENSSH_MUX_SUFFIX_BYTES;
  if (
    Buffer.byteLength(rawTmp, 'utf8') < 48 &&
    preferredSocketLen < MAX_CONTROL_SOCKET_SUN_PATH_BYTES
  ) {
    candidates.push(preferredDir);
  }
  const fallbackDir = join('/tmp', `muho-pf-${uidLabel}`);
  if (!candidates.includes(fallbackDir)) {
    candidates.push(fallbackDir);
  }

  for (const dir of candidates) {
    const ok = tryEnsureOwnedPrivateDir(dir, uid);
    if (ok) return ok;
  }
  return null;
}

export function buildSshControlSocketPath(controlDir: string, sshTarget: string): string {
  const hash12 = createHash('sha256').update(sshTarget).digest('hex').slice(0, 12);
  return join(controlDir, `${hash12}.s`);
}

/** A detached ControlPersist master can outlive every forwarding WebSocket. */
export async function closePortControlMaster(target: string): Promise<void> {
  if (process.platform === 'win32') return;
  const dir = ensurePrivateControlDir();
  if (!dir) return;
  const path = buildSshControlSocketPath(dir, target);
  if (!lstatSync(path, { throwIfNoEntry: false })?.isSocket()) return;

  // Address only our local multiplex socket. Never load host configuration or dial a host.
  const proc = Bun.spawn([
    'ssh', '-F', '/dev/null', '-S', path, '-O', 'exit', '-o', 'ProxyCommand=false', 'localhost',
  ], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
  const timeout = setTimeout(() => proc.kill(), 3000);
  try {
    const code = await proc.exited;
    if (code !== 0 && lstatSync(path, { throwIfNoEntry: false })?.isSocket()) {
      throw new Error('无法确认 SSH 端口转发已退出，请重试关闭连接。');
    }
  } finally {
    clearTimeout(timeout);
  }
}

export function buildSshStdioForwardArgs(
  sshTarget: string,
  host: '127.0.0.1' | '::1',
  port: number,
  controlDir: string | null,
): string[] {
  const forwardSpec = host === '::1' ? `[::1]:${port}` : `127.0.0.1:${port}`;
  const args = [
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=8',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=3',
    '-o',
    'StrictHostKeyChecking=accept-new',
    '-o',
    'ClearAllForwardings=yes',
    '-o',
    'ForwardAgent=no',
    '-o',
    'ForwardX11=no',
    '-o',
    'PermitLocalCommand=no',
    '-o',
    'RequestTTY=no',
    '-o',
    'Tunnel=no',
    '-o',
    'EscapeChar=none',
  ];
  if (controlDir) {
    const controlPath = buildSshControlSocketPath(controlDir, sshTarget);
    // Double-check sun_path safety margin (103B macOS limit minus 17B OpenSSH mux suffix = 86B)
    if (Buffer.byteLength(controlPath, 'utf8') + 17 < 103) {
      args.push(
        '-o',
        'ControlMaster=auto',
        '-o',
        'ControlPersist=60s',
        '-o',
        `ControlPath=${controlPath}`,
      );
    }
  }
  args.push('-W', forwardSpec, '--', sshTarget);
  return args;
}

/**
 * Layer 3 downstream Execution Machine port tunnel using `ssh -W <loopback>:<port>` over stdio
 * (ADR-0014 Phase 2):
 * - Zero listening ports allocated on the Muho Server host
 * - Reuses compact `0700` SSH ControlMaster multiplexing (`<hash12>.s`) safe under macOS 104B sun_path
 * - Automatically falls back from `127.0.0.1` to `[::1]` on connection refused (even when stdout EOF
 *   races ahead of `child.exited` on real OS pipes!)
 * - Preserves TCP half-close via `stdin.end()` and enforces 2 MiB bounded write/backpressure limits
 */
export class SshStdioPortTunnelSession implements PortTunnelController {
  private readonly ws: ServerWebSocket<unknown>;
  private readonly machine: string;
  private readonly sshTarget: string;
  private readonly port: number;
  private readonly probeGraceMs: number;
  private readonly maxPendingWriteBytes: number;
  private readonly maxWsBackpressureBytes: number;
  private readonly spawnSsh: SpawnSshStdioFn;
  private readonly onDispose?: () => void;

  private proc: SshStdioChild | null = null;
  private childExited = false;
  private pendingWrites: Uint8Array[] = [];
  private pendingWriteBytes = 0;
  private flushing = false;
  private ready = false;
  private receivedAnyRemoteBytes = false;
  private clientEofReceived = false;
  private clientEofFlushed = false;
  private remoteEofSent = false;
  private closed = false;
  private disposed = false;

  constructor(ws: ServerWebSocket<unknown>, options: SshStdioPortTunnelOptions) {
    this.ws = ws;
    this.machine = options.machine;
    this.sshTarget = options.sshTarget;
    this.port = options.port;
    this.probeGraceMs = options.probeGraceMs ?? 250;
    this.maxPendingWriteBytes = options.maxPendingWriteBytes ?? MAX_TCP_PENDING_WRITE_BYTES;
    this.maxWsBackpressureBytes = options.maxWsBackpressureBytes ?? MAX_WS_SOFT_BACKPRESSURE_BYTES;
    this.onDispose = options.onDispose;
    this.spawnSsh =
      options.spawnSsh ??
      ((args) => {
        const child = Bun.spawn(['ssh', ...args], {
          stdin: 'pipe',
          stdout: 'pipe',
          stderr: 'pipe',
        });
        return {
          stdin: child.stdin as SshStdioChild['stdin'],
          stdout: child.stdout as ReadableStream<Uint8Array>,
          stderr: child.stderr as ReadableStream<Uint8Array>,
          exited: child.exited,
          kill: (sig) => child.kill(sig),
        };
      });
  }

  async start(): Promise<void> {
    const controlDir = process.platform === 'win32' ? null : ensurePrivateControlDir();
    const hosts: Array<'127.0.0.1' | '::1'> = ['127.0.0.1', '::1'];
    let lastErrMsg = 'Connection refused';

    for (const host of hosts) {
      if (this.closed) return;
      const args = buildSshStdioForwardArgs(this.sshTarget, host, this.port, controlDir);
      let child: SshStdioChild;
      try {
        child = this.spawnSsh(args);
      } catch (err) {
        lastErrMsg = err instanceof Error ? err.message : String(err);
        break;
      }

      // Track child immediately so early handleWsClose/forceClose kills in-flight probes (ADR-0014 P1-3)
      this.proc = child;
      this.childExited = false;
      const exitPromise = child.exited.then((code) => {
        if (this.proc === child) {
          this.childExited = true;
        }
        return code;
      });

      // Continuously drain stderr into bounded tail so ssh never pipe-deadlocks
      let stderrTail = '';
      const stderrDone = (async () => {
        const reader = child.stderr.getReader();
        const dec = new TextDecoder();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            stderrTail += dec.decode(value, { stream: true });
            if (stderrTail.length > 2048) {
              stderrTail = stderrTail.slice(-2048);
            }
          }
        } catch {
          // Ignore
        } finally {
          try {
            reader.releaseLock();
          } catch {
            // Ignore
          }
        }
      })();

      const stdoutReader = child.stdout.getReader();
      const firstReadPromise = stdoutReader
        .read()
        .catch(() => ({ done: true, value: undefined as Uint8Array | undefined }));
      const gracePromise = new Promise<'grace'>((resolve) => {
        const t = setTimeout(() => resolve('grace'), this.probeGraceMs);
        if (typeof t.unref === 'function') t.unref();
      });

      const race = await Promise.race([
        exitPromise.then((code) => ({ kind: 'exited' as const, code })),
        firstReadPromise.then((res) => ({ kind: 'read' as const, res })),
        gracePromise.then(() => ({ kind: 'grace' as const })),
      ]);

      if (this.closed) {
        try {
          await stdoutReader.cancel();
        } catch {
          // Ignore
        }
        this.terminateChild(child, exitPromise);
        return;
      }

      // Check immediate exit OR stdout EOF racing ahead of child.exited on real OS pipes (ADR-0014 P0-1!)
      let earlyExitCode: number | null = null;
      if (race.kind === 'exited') {
        earlyExitCode = race.code;
      } else if (
        race.kind === 'read' &&
        race.res.done &&
        (!race.res.value || race.res.value.byteLength === 0)
      ) {
        const settled = await Promise.race([
          exitPromise,
          new Promise<null>((r) => {
            const t = setTimeout(() => r(null), 500);
            if (typeof t.unref === 'function') t.unref();
          }),
        ]);
        earlyExitCode = settled;
      }

      if (earlyExitCode !== null && earlyExitCode !== 0) {
        try {
          await stdoutReader.cancel();
        } catch {
          // Ignore
        }
        await Promise.race([stderrDone, new Promise((r) => setTimeout(r, 150))]);
        lastErrMsg = stderrTail.trim() || `ssh exited with code ${earlyExitCode}`;
        this.proc = null;
        if (host === '127.0.0.1') {
          continue;
        }
        break;
      }

      // Channel is open (either data arrived, clean empty EOF, or ssh stayed alive past grace window)
      this.ready = true;
      this.sendControl({ type: 'ready', resolvedHost: host });
      void this.flushPendingWrites();

      const getStderrTail = async () => {
        await Promise.race([stderrDone, new Promise((r) => setTimeout(r, 120))]);
        return stderrTail.trim();
      };

      if (race.kind === 'read') {
        if (race.res.value && race.res.value.byteLength > 0) {
          this.receivedAnyRemoteBytes = true;
          this.forwardStdoutChunk(race.res.value);
        }
        if (race.res.done) {
          void this.handleStdoutDone(exitPromise, getStderrTail);
          return;
        }
        void this.pumpStdout(stdoutReader, null, exitPromise, getStderrTail);
      } else {
        void this.pumpStdout(stdoutReader, firstReadPromise, exitPromise, getStderrTail);
      }

      void exitPromise.then(async (code) => {
        if (this.closed) return;
        const msg = (await getStderrTail()) || `Remote machine ${this.machine}:${this.port} closed`;
        if (this.closed) return;
        if (code !== 0 && !this.receivedAnyRemoteBytes) {
          this.sendControl({ type: 'error', code: 'connection_refused', message: msg });
          this.closeWith(PORT_TUNNEL_CLOSE_REMOTE_REFUSED, 'connection_refused');
        } else if (!this.remoteEofSent) {
          this.remoteEofSent = true;
          this.sendControl({ type: 'eof' });
          if (this.clientEofFlushed && !this.flushing) {
            this.closeWith(1000, 'eof');
          }
        } else if (!this.flushing && this.pendingWrites.length === 0) {
          // Ensure clean remote exit does not leak open WS slots when client has not sent EOF
          this.closeWith(1000, 'remote_closed');
        }
      });
      return;
    }

    if (this.closed) return;
    this.sendControl({
      type: 'error',
      code: 'connection_refused',
      message: `Execution machine "${this.machine}" port ${this.port} refused connection (${lastErrMsg})`,
    });
    this.closeWith(PORT_TUNNEL_CLOSE_REMOTE_REFUSED, 'connection_refused');
  }

  private async handleStdoutDone(
    exitPromise: Promise<number>,
    getStderrTail: () => Promise<string>,
  ): Promise<void> {
    if (this.closed) return;
    // Wait briefly for child.exited before treating empty stdout EOF as clean EOF (ADR-0014 P0-1)
    if (!this.receivedAnyRemoteBytes) {
      const code = await Promise.race([
        exitPromise,
        new Promise<null>((r) => {
          const t = setTimeout(() => r(null), 200);
          if (typeof t.unref === 'function') t.unref();
        }),
      ]);
      if (this.closed) return;
      if (code !== null && code !== 0) {
        const msg =
          (await getStderrTail()) ||
          `Execution machine "${this.machine}" port ${this.port} refused connection`;
        this.sendControl({ type: 'error', code: 'connection_refused', message: msg });
        this.closeWith(PORT_TUNNEL_CLOSE_REMOTE_REFUSED, 'connection_refused');
        return;
      }
    }
    this.handleRemoteEnd();
  }

  private async pumpStdout(
    reader: ReadableStreamDefaultReader<Uint8Array>,
    pendingFirst: Promise<{ done: boolean; value?: Uint8Array }> | null,
    exitPromise: Promise<number>,
    getStderrTail: () => Promise<string>,
  ): Promise<void> {
    try {
      if (pendingFirst) {
        const first = await pendingFirst;
        if (this.closed) return;
        if (first.value && first.value.byteLength > 0) {
          this.receivedAnyRemoteBytes = true;
          this.forwardStdoutChunk(first.value);
        }
        if (first.done) {
          await this.handleStdoutDone(exitPromise, getStderrTail);
          return;
        }
      }
      while (!this.closed) {
        const { done, value } = await reader.read();
        if (this.closed) break;
        if (value && value.byteLength > 0) {
          this.receivedAnyRemoteBytes = true;
          this.forwardStdoutChunk(value);
        }
        if (done) {
          await this.handleStdoutDone(exitPromise, getStderrTail);
          break;
        }
      }
    } catch {
      if (!this.closed) {
        await this.handleStdoutDone(exitPromise, getStderrTail);
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Ignore
      }
    }
  }

  private forwardStdoutChunk(chunk: Uint8Array): void {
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
          message: 'WebSocket dropped binary frame due to backpressure',
        });
        this.closeWith(PORT_TUNNEL_CLOSE_BACKPRESSURE, 'backpressure_exceeded');
      }
    } catch {
      this.handleWsClose();
    }
  }

  private handleRemoteEnd(): void {
    if (this.closed) return;
    if (!this.remoteEofSent) {
      this.remoteEofSent = true;
      this.sendControl({ type: 'eof' });
    }
    if (this.clientEofFlushed && !this.flushing && this.pendingWrites.length === 0) {
      this.closeWith(1000, 'eof');
    }
  }

  handleWsMessage(message: string | Buffer | Uint8Array): void {
    if (this.closed) return;
    if (typeof message === 'string') {
      try {
        const parsed = JSON.parse(message) as { type?: unknown };
        if (parsed.type === 'eof') {
          this.clientEofReceived = true;
          if (this.ready) {
            void this.flushPendingWrites();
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
        message: 'Outbound SSH write queue exceeded safety limit',
      });
      this.closeWith(PORT_TUNNEL_CLOSE_BACKPRESSURE, 'backpressure_exceeded');
      return;
    }

    this.pendingWrites.push(copy);
    this.pendingWriteBytes += copy.byteLength;
    if (this.ready) {
      void this.flushPendingWrites();
    }
  }

  handleWsDrain(): void {
    // No-op
  }

  handleWsClose(): void {
    this.closed = true;
    this.cleanupChild();
    this.notifyDisposed();
  }

  forceClose(code: number, reason: string): void {
    this.closeWith(code, reason);
  }

  async shutdown(): Promise<void> {
    const child = this.proc;
    this.forceClose(1001, 'machine_disabled');
    await child?.exited;
  }

  private async flushPendingWrites(): Promise<void> {
    if (this.closed || !this.proc || this.flushing) return;
    this.flushing = true;
    try {
      while (!this.closed && this.proc && this.pendingWrites.length > 0) {
        const head = this.pendingWrites[0];
        if (!head) break;
        try {
          await this.proc.stdin.write(head);
          if (typeof this.proc.stdin.flush === 'function') {
            await this.proc.stdin.flush();
          }
        } catch {
          this.closeWith(PORT_TUNNEL_CLOSE_REMOTE_REFUSED, 'ssh_write_error');
          return;
        }
        this.pendingWrites.shift();
        this.pendingWriteBytes = Math.max(0, this.pendingWriteBytes - head.byteLength);
      }
      if (!this.closed && this.clientEofReceived && this.pendingWrites.length === 0) {
        if (this.proc && !this.clientEofFlushed) {
          try {
            await this.proc.stdin.end();
          } catch {
            // Ignore
          }
          this.clientEofFlushed = true;
        }
        if (this.remoteEofSent) {
          this.closeWith(1000, 'eof');
        }
      }
    } finally {
      this.flushing = false;
    }
  }

  private sendControl(payload: Record<string, unknown>): void {
    if (this.closed) return;
    try {
      this.ws.sendText(JSON.stringify(payload));
    } catch {
      // Ignore
    }
  }

  private closeWith(code: number, reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.cleanupChild();
    try {
      this.ws.close(code, reason);
    } catch {
      // Ignore
    }
    this.notifyDisposed();
  }

  private cleanupChild(): void {
    this.pendingWrites = [];
    this.pendingWriteBytes = 0;
    const child = this.proc;
    this.proc = null;
    if (child && !this.childExited) {
      this.terminateChild(child, child.exited);
    }
  }

  private terminateChild(child: SshStdioChild, exitPromise: Promise<number>): void {
    try {
      child.kill('SIGTERM');
    } catch {
      // Ignore
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore
      }
    }, 300);
    if (typeof timer.unref === 'function') timer.unref();
    void exitPromise.finally(() => clearTimeout(timer));
  }

  private notifyDisposed(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.onDispose?.();
  }
}

const REMOTE_LISTENING_PORTS_SCRIPT = [
  'SS_BIN="$(command -v ss || ([ -x /usr/sbin/ss ] && echo /usr/sbin/ss) || ([ -x /sbin/ss ] && echo /sbin/ss) || true)"',
  'if [ -n "$SS_BIN" ]; then',
  '  printf "FMT=SS\\n"',
  '  "$SS_BIN" -tlnp 2>/dev/null || true',
  '  exit 0',
  'fi',
  'LSOF_BIN="$(command -v lsof || ([ -x /usr/sbin/lsof ] && echo /usr/sbin/lsof) || ([ -x /usr/bin/lsof ] && echo /usr/bin/lsof) || true)"',
  'if [ -n "$LSOF_BIN" ]; then',
  '  printf "FMT=LSOF\\n"',
  '  "$LSOF_BIN" -nP -iTCP -sTCP:LISTEN -F pcn 2>/dev/null || true',
  '  exit 0',
  'fi',
  'printf "FMT=NONE\\n"',
].join('\n');

/**
 * Discovers listening loopback TCP ports on a downstream Execution Machine via `hc.machineExec`
 * (ADR-0014 Phase 2).
 */
export async function listRemoteListeningPorts(
  hc: HcClient,
  machineName: string,
  timeoutSec = 5,
): Promise<ListeningPortsResult> {
  try {
    const res = await hc.machineExec({
      on: machineName,
      argv: ['/bin/sh', '-c', REMOTE_LISTENING_PORTS_SCRIPT],
      timeout: timeoutSec,
    });
    const out = res.stdout ?? '';
    const nl = out.indexOf('\n');
    const header = (nl === -1 ? out : out.slice(0, nl)).trim();
    const body = nl === -1 ? '' : out.slice(nl + 1);
    const emptyExclude = new Set<number>();
    if (header === 'FMT=SS') {
      return {
        ok: true,
        machine: machineName,
        supported: true,
        ports: parseSsListeningOutput(body, emptyExclude, machineName),
      };
    }
    if (header === 'FMT=LSOF') {
      return {
        ok: true,
        machine: machineName,
        supported: true,
        ports: parseLsofListeningOutput(body, emptyExclude, machineName),
      };
    }
    return { ok: true, machine: machineName, supported: false, ports: [] };
  } catch {
    return { ok: true, machine: machineName, supported: false, ports: [] };
  }
}
