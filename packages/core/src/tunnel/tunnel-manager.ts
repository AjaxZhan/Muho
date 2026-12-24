import type { HcClient, HcMachine } from '@muho/hc-client';

export type TunnelMode = 'direct' | 'ssh-reverse' | 'hc-relay';

export interface MachineTunnelRoute {
  machine: string;
  mode: TunnelMode;
  hubUrl?: string;
  hubSock?: string;
  active: boolean;
}

export interface TunnelManagerOptions {
  hc: HcClient;
  /** Local Central Daemon port on this machine (e.g. 3721). */
  localPort: number;
  /** Optional Tailscale / LAN reachable URL enabling Mode A (`direct`). */
  publicHubUrl?: string;
  /** Prefer Unix Domain Socket forwarding over TCP loopback in Mode B (`ssh-reverse`, default true). */
  preferUnixSocket?: boolean;
  /** Disable actual `ssh` spawning in unit tests. */
  spawnSsh?: (args: string[]) => { kill(): void; exited: Promise<number> };
}

interface SupervisedTunnel {
  route: MachineTunnelRoute;
  stop: () => void;
}

/**
 * Three-mode adaptive cross-machine tunnel manager (docs/architecture/03-comm-mcp-and-tunnel.md §1):
 * - Mode A (`direct`): reachable `publicHubUrl` (Tailscale / LAN) -> zero extra tunnel process.
 * - Mode B (`ssh-reverse`): default for SSH `hc` machines -> supervises `ssh -N -R` (Unix socket
 *   `/tmp/muho-<m>/hub.sock` by default for strict no-network sandboxes, or TCP `127.0.0.1:<rport>`).
 * - Mode C (`hc-relay`): fallback for `--via` non-SSH transports or forwarding-disabled hosts.
 */
export class TunnelManager {
  private readonly hc: HcClient;
  private localPort: number;
  private readonly publicHubUrl?: string;
  private readonly preferUnixSocket: boolean;
  private readonly spawnSsh: (args: string[]) => { kill(): void; exited: Promise<number> };
  private readonly tunnels = new Map<string, SupervisedTunnel>();
  private readonly inflightRoutes = new Map<string, Promise<MachineTunnelRoute>>();

  constructor(options: TunnelManagerOptions) {
    this.hc = options.hc;
    this.localPort = options.localPort;
    this.publicHubUrl = options.publicHubUrl?.replace(/\/$/, '');
    this.preferUnixSocket = options.preferUnixSocket ?? process.platform !== 'win32';
    this.spawnSsh =
      options.spawnSsh ??
      ((args) => {
        const proc = Bun.spawn(['ssh', ...args], {
          stdin: 'ignore',
          stdout: 'ignore',
          stderr: 'ignore',
        });
        return {
          kill: () => proc.kill(),
          exited: proc.exited,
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
      const safeName = machine.name.replace(/[^a-zA-Z0-9_-]/g, '_');
      if (this.preferUnixSocket) {
        return {
          machine: machine.name,
          mode: 'ssh-reverse',
          hubSock: `/tmp/muho-${safeName}/hub.sock`,
          active: false,
        };
      }
      const remotePort = 13721 + (Math.abs(hashString(machine.name)) % 5000);
      return {
        machine: machine.name,
        mode: 'ssh-reverse',
        hubUrl: `http://127.0.0.1:${remotePort}`,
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

    const existing = this.tunnels.get(machineName);
    if (existing) return existing.route;

    const inflight = this.inflightRoutes.get(machineName);
    if (inflight) return inflight;

    const promise = this.establishRoute(machineName).finally(() => {
      this.inflightRoutes.delete(machineName);
    });
    this.inflightRoutes.set(machineName, promise);
    return promise;
  }

  private async establishRoute(machineName: string): Promise<MachineTunnelRoute> {
    const machines = await this.hc.machineList();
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

    const prepareRemoteSocket = async () => {
      if (!route.hubSock) return;
      const sockDir = route.hubSock.slice(0, route.hubSock.lastIndexOf('/'));
      await this.hc
        .machineExec({
          on: machine.name,
          argv: [
            '/bin/sh',
            '-c',
            'mkdir -p "$1" && chmod 700 "$1" && rm -f "$2"',
            '--',
            sockDir,
            route.hubSock,
          ],
          timeout: 10,
        })
        .catch(() => {});
    };

    await prepareRemoteSocket();

    const forwardSpec = route.hubSock
      ? `${route.hubSock}:127.0.0.1:${this.localPort}`
      : `${new URL(route.hubUrl as string).host}:127.0.0.1:${this.localPort}`;

    const sshArgs = [
      '-N',
      '-o',
      'BatchMode=yes',
      '-o',
      'ExitOnForwardFailure=yes',
      '-o',
      'ServerAliveInterval=15',
      '-o',
      'ServerAliveCountMax=3',
      '-R',
      forwardSpec,
      '--',
      machine.target,
    ];

    let stopped = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let backoffMs = 1500;
    let currentProc = this.spawnSsh(sshArgs);
    let spawnedAt = Date.now();
    route.active = true;

    const supervise = () => {
      void currentProc.exited.then(() => {
        if (stopped) return;
        route.active = false;
        // Reset backoff if tunnel stayed alive for at least 30s
        if (Date.now() - spawnedAt >= 30_000) {
          backoffMs = 1500;
        }
        const delay = backoffMs;
        backoffMs = Math.min(30_000, Math.round(backoffMs * 2));
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (stopped) return;
          void prepareRemoteSocket().finally(() => {
            if (stopped) return;
            spawnedAt = Date.now();
            currentProc = this.spawnSsh(sshArgs);
            route.active = true;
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
        currentProc.kill();
      },
    });

    return route;
  }

  stopMachine(machineName: string): void {
    const entry = this.tunnels.get(machineName);
    if (entry) {
      entry.stop();
      this.tunnels.delete(machineName);
    }
  }

  getRoute(machineName: string): MachineTunnelRoute | undefined {
    return this.tunnels.get(machineName)?.route;
  }

  listRoutes(): MachineTunnelRoute[] {
    return Array.from(this.tunnels.values()).map((t) => t.route);
  }

  stopAll(): void {
    for (const entry of this.tunnels.values()) {
      entry.stop();
    }
    this.tunnels.clear();
  }
}

function hashString(input: string): number {
  let h = 0;
  for (let i = 0; i < input.length; i++) {
    h = (h * 31 + input.charCodeAt(i)) | 0;
  }
  return h;
}
