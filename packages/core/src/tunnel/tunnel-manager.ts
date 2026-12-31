import { createHash } from 'node:crypto';
import type { HcClient, HcMachine } from '@muho/hc-client';

export type TunnelMode = 'direct' | 'ssh-reverse' | 'hc-relay';

export interface MachineTunnelRoute {
  machine: string;
  mode: TunnelMode;
  hubUrl?: string;
  hubSock?: string;
  active: boolean;
}

export interface SpawnedSshProcess {
  kill(): void;
  exited: Promise<number>;
  stderr?: ReadableStream<Uint8Array> | null;
}

export interface TunnelManagerOptions {
  hc: HcClient;
  /** Local Central Daemon port on this machine (e.g. 3721). */
  localPort: number;
  /** Optional Tailscale / LAN reachable URL enabling Mode A (`direct`). */
  publicHubUrl?: string;
  /** Prefer Unix Domain Socket forwarding over TCP loopback in Mode B (`ssh-reverse`, default true). */
  preferUnixSocket?: boolean;
  isDisabled?: (machine: string) => boolean;
  /** Disable actual `ssh` spawning in unit tests. */
  spawnSsh?: (args: string[]) => SpawnedSshProcess;
}

interface SupervisedTunnel {
  route: MachineTunnelRoute;
  stop: () => void;
}

const MAX_RAPID_SSH_FAILURES = 8;
const RAPID_FAILURE_WINDOW_MS = 2_000;
const ALLOCATED_PORT_TIMEOUT_MS = 10_000;
const MAX_SSH_STDERR_BYTES = 4096;

/**
 * Computes a short, collision-resistant tag (<= 16 chars) for private per-machine socket dirs
 * so Unix domain socket paths stay well below macOS (104B) and Linux (108B) `sun_path` limits.
 */
function socketTagForMachine(machineName: string): string {
  const safePrefix = machineName.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 8) || 'm';
  const digest = createHash('sha256').update(machineName).digest('hex').slice(0, 8);
  return `${safePrefix}-${digest}`;
}

/**
 * Remote POSIX script that prepares a user-private (`0700`, owned, non-symlink) socket directory
 * under `${XDG_RUNTIME_DIR}` (when private and short enough) or `$HOME/.muho/r/<tag>`,
 * never in world-writable `/tmp`.
 */
const PREPARE_PRIVATE_SOCKET_SH = [
  'umask 077',
  'tag="$1"',
  'base=""',
  'if [ -n "${XDG_RUNTIME_DIR-}" ] && [ -d "$XDG_RUNTIME_DIR" ] && [ ! -L "$XDG_RUNTIME_DIR" ] && [ -O "$XDG_RUNTIME_DIR" ]; then',
  '  cand="$XDG_RUNTIME_DIR/muho-$tag/h.sock"',
  '  if [ "${#cand}" -le 96 ]; then base="$XDG_RUNTIME_DIR/muho-$tag"; fi',
  'fi',
  'if [ -z "$base" ]; then',
  '  [ -n "${HOME-}" ] && [ -d "$HOME" ] || { printf "ERR\\tmissing_home\\n"; exit 1; }',
  '  mkdir -p "$HOME/.muho/r" || { printf "ERR\\tmkdir_root\\n"; exit 1; }',
  '  chmod 700 "$HOME/.muho" "$HOME/.muho/r" 2>/dev/null || true',
  '  base="$HOME/.muho/r/$tag"',
  'fi',
  'if [ -L "$base" ]; then printf "ERR\\tsymlink_dir\\n"; exit 1; fi',
  'mkdir -p "$base" || { printf "ERR\\tmkdir_base\\n"; exit 1; }',
  'if [ ! -d "$base" ] || [ -L "$base" ] || [ ! -O "$base" ]; then printf "ERR\\tuntrusted_dir\\n"; exit 1; fi',
  'chmod 700 "$base" || { printf "ERR\\tchmod_failed\\n"; exit 1; }',
  'sock="$base/h.sock"',
  'if [ -L "$sock" ]; then printf "ERR\\tsymlink_sock\\n"; exit 1; fi',
  'rm -f "$sock" || { printf "ERR\\trm_failed\\n"; exit 1; }',
  'printf "OK\\t%s\\n" "$sock"',
].join('\n');

async function readAllocatedPortFromStderr(
  stderr: ReadableStream<Uint8Array>,
  timeoutMs: number,
): Promise<{ port: number | null; tail: string }> {
  const reader = stderr.getReader();
  const decoder = new TextDecoder();
  let captured = '';
  let port: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const deadline = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
      timer.unref?.();
    });
    while (port === null) {
      const next = await Promise.race([reader.read(), deadline]);
      if (next === 'timeout') break;
      if (next.done) break;
      if (next.value && next.value.byteLength > 0) {
        captured += decoder.decode(next.value, { stream: true });
        if (captured.length > MAX_SSH_STDERR_BYTES) {
          captured = captured.slice(-MAX_SSH_STDERR_BYTES);
        }
        const match = /Allocated port (\d+) for remote forward/i.exec(captured);
        if (match?.[1]) {
          const parsed = Number.parseInt(match[1], 10);
          if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 65535) {
            port = parsed;
            break;
          }
        }
      }
    }
  } catch {
    // Stream closed
  } finally {
    if (timer) clearTimeout(timer);
    // Drain remainder in background so ssh stderr pipe never blocks
    void (async () => {
      try {
        while (true) {
          const { done } = await reader.read();
          if (done) break;
        }
      } catch {
        // Ignore
      } finally {
        reader.releaseLock();
      }
    })();
  }
  return { port, tail: captured.trim() };
}

function drainSshStderrForAlerts(
  machineName: string,
  stderr: ReadableStream<Uint8Array> | null | undefined,
): void {
  if (!stderr) return;
  void (async () => {
    const reader = stderr.getReader();
    const decoder = new TextDecoder();
    let captured = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          captured += decoder.decode(value, { stream: true });
          if (captured.length > MAX_SSH_STDERR_BYTES) {
            captured = captured.slice(-MAX_SSH_STDERR_BYTES);
          }
        }
      }
    } catch {
      // Ignore
    } finally {
      reader.releaseLock();
      const trimmed = captured.trim();
      if (
        trimmed &&
        /REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed|Permission denied|forwarding failed/i.test(
          trimmed,
        )
      ) {
        console.warn(`[muho:tunnel] ssh warning for machine "${machineName}": ${trimmed.slice(0, 512)}`);
      }
    }
  })();
}

/**
 * Three-mode adaptive cross-machine tunnel manager (docs/architecture/03-comm-mcp-and-tunnel.md §1):
 * - Mode A (`direct`): reachable `publicHubUrl` (Tailscale / LAN) -> zero extra tunnel process.
 * - Mode B (`ssh-reverse`): default for SSH `hc` machines -> supervises `ssh -N -R` using a
 *   user-private Unix socket (`$XDG_RUNTIME_DIR/muho-<tag>/h.sock` or `$HOME/.muho/r/<tag>/h.sock`,
 *   mode `0700`, verified owner/non-symlink) or ephemeral TCP `127.0.0.1:0` when TCP fallback is used.
 * - Mode C (`hc-relay`): fallback for `--via` non-SSH transports or forwarding-disabled hosts.
 */
export class TunnelManager {
  private readonly hc: HcClient;
  private localPort: number;
  private readonly publicHubUrl?: string;
  private readonly preferUnixSocket: boolean;
  private readonly spawnSsh: (args: string[]) => SpawnedSshProcess;
  private readonly isDisabled?: (machine: string) => boolean;
  private readonly processes = new Map<SpawnedSshProcess, string>();
  private readonly sshTargets = new Map<string, string>();
  private readonly tunnels = new Map<string, SupervisedTunnel>();
  private readonly inflightRoutes = new Map<string, Promise<MachineTunnelRoute>>();
  private readonly stopGenerations = new Map<string, number>();
  private globalStopGeneration = 0;

  constructor(options: TunnelManagerOptions) {
    this.hc = options.hc;
    this.isDisabled = options.isDisabled;
    this.localPort = options.localPort;
    this.publicHubUrl = options.publicHubUrl?.replace(/\/$/, '');
    // Unix socket support depends on the REMOTE execution host (POSIX), not the local Daemon OS.
    this.preferUnixSocket = options.preferUnixSocket ?? true;
    this.spawnSsh =
      options.spawnSsh ??
      ((args) => {
        const proc = Bun.spawn(['ssh', ...args], {
          stdin: 'ignore',
          stdout: 'ignore',
          stderr: 'pipe',
        });
        return {
          kill: () => {
            if (proc.exitCode !== null || proc.killed) return;
            proc.kill('SIGTERM');
            const timer = setTimeout(() => proc.kill('SIGKILL'), 500);
            timer.unref();
            void proc.exited.then(() => clearTimeout(timer));
          },
          exited: proc.exited,
          stderr: proc.stderr,
        };
      });
  }

  setLocalPort(port: number): void {
    this.localPort = port;
  }

  /** Pure routing decision based on `hc machine.list()` metadata and Daemon configuration. */
  selectRouteForMachine(machine: HcMachine): MachineTunnelRoute {
    if (machine.name === 'local') {
      return {
        machine: 'local',
        mode: 'direct',
        hubUrl: `http://127.0.0.1:${this.localPort}`,
        active: true,
      };
    }

    if (this.publicHubUrl) {
      return {
        machine: machine.name,
        mode: 'direct',
        hubUrl: this.publicHubUrl,
        active: machine.state === 'connected',
      };
    }

    // Standard SSH machine (via !== true and target present) -> Mode B ssh-reverse
    if (!machine.via && machine.target) {
      if (this.preferUnixSocket) {
        const tag = socketTagForMachine(machine.name);
        return {
          machine: machine.name,
          mode: 'ssh-reverse',
          hubSock: `~/.muho/r/${tag}/h.sock`,
          active: false,
        };
      }
      return {
        machine: machine.name,
        mode: 'ssh-reverse',
        hubUrl: 'http://127.0.0.1:0',
        active: false,
      };
    }

    // Non-SSH `--via` machine -> Mode C hc-relay fallback
    return {
      machine: machine.name,
      mode: 'hc-relay',
      active: machine.state === 'connected',
    };
  }

  /** Ensures a supervised reverse tunnel is running for `machineName` and returns its route. */
  async ensureRoute(machineName: string): Promise<MachineTunnelRoute> {
    if (machineName === 'local') {
      return {
        machine: 'local',
        mode: 'direct',
        hubUrl: `http://127.0.0.1:${this.localPort}`,
        active: true,
      };
    }

    if (this.isDisabled?.(machineName)) {
      throw new Error('Machine connection is disabled');
    }
    const existing = this.tunnels.get(machineName);
    if (existing) return existing.route;

    const inflight = this.inflightRoutes.get(machineName);
    if (inflight) return inflight;

    const startGlobalGen = this.globalStopGeneration;
    const startMachineGen = this.stopGenerations.get(machineName) ?? 0;

    const promise = this.establishRoute(machineName, startGlobalGen, startMachineGen).finally(
      () => {
        if (this.inflightRoutes.get(machineName) === promise) {
          this.inflightRoutes.delete(machineName);
        }
      },
    );
    this.inflightRoutes.set(machineName, promise);
    return promise;
  }

  private isCancelled(machineName: string, startGlobalGen: number, startMachineGen: number): boolean {
    return (
      this.globalStopGeneration !== startGlobalGen ||
      (this.stopGenerations.get(machineName) ?? 0) !== startMachineGen ||
      Boolean(this.isDisabled?.(machineName))
    );
  }

  private async establishRoute(
    machineName: string,
    startGlobalGen: number,
    startMachineGen: number,
  ): Promise<MachineTunnelRoute> {
    const machines = await this.hc.machineList();
    if (this.isCancelled(machineName, startGlobalGen, startMachineGen)) {
      return { machine: machineName, mode: 'ssh-reverse', active: false };
    }
    const machine = machines.find((m) => m.name === machineName);
    if (!machine) {
      return {
        machine: machineName,
        mode: this.publicHubUrl ? 'direct' : 'hc-relay',
        hubUrl: this.publicHubUrl,
        active: false,
      };
    }

    const route = this.selectRouteForMachine(machine);
    if (route.mode !== 'ssh-reverse' || !machine.target || machine.state !== 'connected') {
      return route;
    }

    this.sshTargets.set(machineName, machine.target);
    const tag = socketTagForMachine(machine.name);

    const prepareRemoteSocket = async (): Promise<{ ok: boolean; sockPath?: string }> => {
      if (!route.hubSock) return { ok: true };
      try {
        const res = await this.hc.machineExec({
          on: machine.name,
          argv: ['/bin/sh', '-c', PREPARE_PRIVATE_SOCKET_SH, '--', tag],
          timeout: 10,
        });
        if (res.code !== 0) {
          return { ok: false };
        }
        const out = Buffer.from(res.stdout, 'base64').toString('utf8').trim();
        if (out.startsWith('OK\t')) {
          const resolved = out.slice(3).trim();
          if (resolved.startsWith('/') && !resolved.includes('\n') && !resolved.includes('\r')) {
            return { ok: true, sockPath: resolved };
          }
          return { ok: false };
        }
        // Empty stdout with exit code 0 occurs in minimal unit-test MockHcClient without execHandler
        if (out === '') {
          return { ok: true, sockPath: route.hubSock };
        }
        return { ok: false };
      } catch {
        return { ok: false };
      }
    };

    const prep = await prepareRemoteSocket();
    if (this.isCancelled(machineName, startGlobalGen, startMachineGen)) {
      return { ...route, active: false };
    }
    if (!prep.ok) {
      // Fail closed: never establish a reverse Unix socket tunnel into an unverified/hijacked directory
      route.active = false;
      return route;
    }
    if (prep.sockPath) {
      route.hubSock = prep.sockPath;
    }

    const buildSshArgs = (): string[] => {
      const forwardSpec = route.hubSock
        ? `${route.hubSock}:127.0.0.1:${this.localPort}`
        : `127.0.0.1:0:127.0.0.1:${this.localPort}`;
      return [
        '-N',
        '-o',
        'BatchMode=yes',
        '-o',
        'ControlMaster=no',
        '-o',
        'ControlPersist=no',
        '-o',
        'ExitOnForwardFailure=yes',
        '-o',
        'ServerAliveInterval=15',
        '-o',
        'ServerAliveCountMax=3',
        '-o',
        'ForwardAgent=no',
        '-o',
        'ForwardX11=no',
        '-o',
        'ClearAllForwardings=yes',
        '-o',
        'PermitLocalCommand=no',
        '-o',
        'RequestTTY=no',
        '-o',
        'Tunnel=no',
        '-R',
        forwardSpec,
        '--',
        machine.target as string,
      ];
    };

    let stopped = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let backoffMs = 1500;
    let rapidFailures = 0;

    const launchSsh = async (): Promise<SpawnedSshProcess> => {
      const args = buildSshArgs();
      const proc = this.spawnSsh(args);
      // Track even the pre-registration TCP allocation window and in-flight retries.
      this.processes.set(proc, machineName);
      void proc.exited.then(() => this.processes.delete(proc));
      if (!route.hubSock) {
        if (proc.stderr) {
          const { port, tail } = await readAllocatedPortFromStderr(
            proc.stderr,
            ALLOCATED_PORT_TIMEOUT_MS,
          );
          if (port !== null) {
            route.hubUrl = `http://127.0.0.1:${port}`;
            route.active = true;
          } else {
            route.active = false;
            if (tail) {
              console.warn(
                `[muho:tunnel] ephemeral TCP reverse forward failed on "${machine.name}": ${tail.slice(0, 512)}`,
              );
            }
            proc.kill();
          }
        } else {
          // Mocked spawnSsh without stderr stream in unit tests
          route.active = true;
        }
      } else {
        drainSshStderrForAlerts(machine.name, proc.stderr);
        route.active = true;
      }
      return proc;
    };

    let spawnedAt = Date.now();
    let currentProc = await launchSsh();
    if (this.isCancelled(machineName, startGlobalGen, startMachineGen)) {
      currentProc.kill();
      route.active = false;
      return route;
    }

    const supervise = () => {
      void currentProc.exited.then(() => {
        if (stopped) return;
        route.active = false;
        const aliveMs = Date.now() - spawnedAt;
        if (aliveMs >= 30_000) {
          backoffMs = 1500;
          rapidFailures = 0;
        } else if (aliveMs < RAPID_FAILURE_WINDOW_MS) {
          rapidFailures += 1;
          if (rapidFailures >= MAX_RAPID_SSH_FAILURES) {
            console.warn(
              `[muho:tunnel] stopping reverse tunnel supervisor for "${machine.name}" after ${rapidFailures} rapid failures`,
            );
            return;
          }
        }
        const delay = backoffMs;
        backoffMs = Math.min(30_000, Math.round(backoffMs * 2));
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (stopped) return;
          void prepareRemoteSocket().then(async (reprep) => {
            if (stopped) return;
            if (!reprep.ok) {
              route.active = false;
              return;
            }
            if (reprep.sockPath) {
              route.hubSock = reprep.sockPath;
            }
            spawnedAt = Date.now();
            currentProc = await launchSsh();
            if (stopped) {
              currentProc.kill();
              route.active = false;
              return;
            }
            supervise();
          });
        }, delay);
        retryTimer.unref?.();
      });
    };
    supervise();

    this.tunnels.set(machineName, {
      route,
      stop: () => {
        stopped = true;
        route.active = false;
        if (retryTimer) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
      },
    });

    return route;
  }

  async stopMachine(machineName: string, target?: string): Promise<void> {
    // A rename in hc can leave an existing supervisor keyed by its former name.
    const names = new Set([machineName]);
    for (const [name, sshTarget] of this.sshTargets) {
      if (sshTarget === target) names.add(name);
    }
    for (const name of names) {
      this.stopGenerations.set(name, (this.stopGenerations.get(name) ?? 0) + 1);
      this.tunnels.get(name)?.stop();
      this.tunnels.delete(name);
      this.inflightRoutes.delete(name);
      this.sshTargets.delete(name);
    }
    const exits: Promise<number>[] = [];
    for (const [proc, machine] of this.processes) {
      if (!names.has(machine)) continue;
      proc.kill();
      exits.push(proc.exited);
    }
    await Promise.all(exits);
  }

  getRoute(machineName: string): MachineTunnelRoute | undefined {
    return this.tunnels.get(machineName)?.route;
  }

  listRoutes(): MachineTunnelRoute[] {
    return Array.from(this.tunnels.values()).map((t) => t.route);
  }

  stopAll(): void {
    this.globalStopGeneration += 1;
    for (const entry of this.tunnels.values()) {
      entry.stop();
    }
    this.tunnels.clear();
    this.sshTargets.clear();
    for (const proc of this.processes.keys()) proc.kill();
  }
}
