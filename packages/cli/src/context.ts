import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseMissionYaml } from '@muho/shared';

export type CliMode = 'node' | 'operator';

export interface ResolvedCliContext {
  mode: CliMode;
  missionId: string | null;
  nodeId: string | null;
  /** Active Server Profile ID in Operator mode (e.g. 'local', 'mac-mini'); always null in Node mode. */
  serverId: string | null;
  /** True when invoked from inside the Global SuperAgent Router terminal (`MUHO_SUPERAGENT=1` in Operator mode). */
  isSuperAgent?: boolean;
  originEntryIds?: string[];
  transport:
    | { kind: 'unix'; socketPath: string }
    | { kind: 'http'; url: string }
    | { kind: 'hc-relay' }
    | { kind: 'none' };
  token: string | null;
}

export const CLI_EXIT_CODES = {
  OK: 0,
  INVALID_ARGS: 2,
  NOT_FOUND: 3,
  FORBIDDEN: 4,
  CONFLICT: 5,
  RATE_LIMITED: 6,
  DAEMON_UNREACHABLE: 7,
  HC_OFFLINE: 8,
} as const;

export interface CliErrorPayload {
  error: {
    kind: string;
    message: string;
    hint?: string;
  };
}

export function formatCliError(kind: string, message: string, hint?: string): CliErrorPayload {
  return { error: hint ? { kind, message, hint } : { kind, message } };
}

/**
 * Walk upward from `cwd` looking for `mission.yaml` so a Meta Agent opened inside
 * `.muho/missions/<id>/` automatically infers the active Mission without `-m`.
 */
export function inferMissionFromCwd(cwd: string): string | null {
  let current = resolve(cwd);
  for (let depth = 0; depth < 8; depth++) {
    const candidate = join(current, 'mission.yaml');
    if (existsSync(candidate)) {
      try {
        const parsed = parseMissionYaml(readFileSync(candidate, 'utf8'));
        return parsed.mission.id;
      } catch {
        return null;
      }
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

/**
 * Resolve CLI mode (Node vs Operator), Mission ID, and Server transport according to
 * docs/architecture/07-cli-spec.md §1 and ADR-0010 D4.
 *
 * Security invariant: in Managed Node mode (`MUHO_NODE_TOKEN` present), `resolvedServer`
 * and `MUHO_SERVER` are STRICTLY IGNORED so switching Operator profiles never misroutes Agents.
 */
export function resolveCliContext(options: {
  explicitMission?: string;
  explicitServer?: string;
  cwd: string;
  env: Record<string, string | undefined>;
  daemonInfo?: { url: string; token: string } | null;
  resolvedServer?: { id: string; url: string; token: string | null } | null;
}): ResolvedCliContext {
  const { explicitMission, cwd, env, daemonInfo, resolvedServer } = options;
  const nodeToken = env.MUHO_NODE_TOKEN?.trim() || null;
  const mode: CliMode = nodeToken ? 'node' : 'operator';

  const missionId =
    explicitMission?.trim() ||
    env.MUHO_MISSION?.trim() ||
    (mode === 'operator' ? inferMissionFromCwd(cwd) : null);

  let transport: ResolvedCliContext['transport'] = { kind: 'none' };
  let token: string | null = null;
  let serverId: string | null = null;

  const superagentToken = mode === 'operator' ? env.MUHO_SUPERAGENT_TOKEN?.trim() || null : null;

  if (mode === 'node') {
    if (env.MUHO_HUB_SOCK?.trim()) {
      transport = { kind: 'unix', socketPath: env.MUHO_HUB_SOCK.trim() };
    } else if (env.MUHO_HUB_URL?.trim()) {
      transport = { kind: 'http', url: env.MUHO_HUB_URL.trim() };
    } else if (daemonInfo?.url) {
      transport = { kind: 'http', url: daemonInfo.url };
    } else if (env.MUHO_TRANSPORT === 'hc-relay') {
      transport = { kind: 'hc-relay' };
    }
    token = nodeToken;
  } else if (superagentToken) {
    // SuperAgent Router mode: always bind to the local hub with its scoped msa1_* token
    // so profile switching or daemon.json fallback never elevates to master uiToken.
    if (env.MUHO_HUB_SOCK?.trim()) {
      transport = { kind: 'unix', socketPath: env.MUHO_HUB_SOCK.trim() };
    } else if (env.MUHO_HUB_URL?.trim()) {
      transport = { kind: 'http', url: env.MUHO_HUB_URL.trim() };
    } else if (daemonInfo?.url) {
      transport = { kind: 'http', url: daemonInfo.url };
    } else if (env.MUHO_TRANSPORT === 'hc-relay') {
      transport = { kind: 'hc-relay' };
    }
    token = superagentToken;
    serverId = 'local';
  } else {
    // Operator mode precedence (ADR-0010 P1-5):
    // Explicit --server > MUHO_HUB_SOCK > MUHO_HUB_URL > active/MUHO_SERVER profile > local daemon.json
    // Never attach a remote Server Profile token to an unrelated MUHO_HUB_URL!
    const explicitSrv = options.explicitServer?.trim();
    if (explicitSrv === 'local' && daemonInfo?.url) {
      transport = { kind: 'http', url: daemonInfo.url };
      token = daemonInfo.token;
      serverId = 'local';
    } else if (explicitSrv && resolvedServer && resolvedServer.id !== 'local') {
      transport = { kind: 'http', url: resolvedServer.url };
      token = resolvedServer.token;
      serverId = resolvedServer.id;
    } else if (env.MUHO_HUB_SOCK?.trim()) {
      transport = { kind: 'unix', socketPath: env.MUHO_HUB_SOCK.trim() };
      token = daemonInfo?.token ?? null;
      serverId = 'local';
    } else if (env.MUHO_HUB_URL?.trim()) {
      transport = { kind: 'http', url: env.MUHO_HUB_URL.trim() };
      token = daemonInfo?.token ?? null;
      serverId = 'local';
    } else if (resolvedServer && resolvedServer.id !== 'local') {
      transport = { kind: 'http', url: resolvedServer.url };
      token = resolvedServer.token;
      serverId = resolvedServer.id;
    } else if (daemonInfo?.url) {
      transport = { kind: 'http', url: daemonInfo.url };
      token = daemonInfo.token;
      serverId = 'local';
    } else if (env.MUHO_TRANSPORT === 'hc-relay') {
      transport = { kind: 'hc-relay' };
      serverId = 'local';
    }
  }

  return {
    mode,
    missionId,
    nodeId: mode === 'node' ? (env.MUHO_NODE?.trim() ?? null) : null,
    serverId,
    isSuperAgent: mode === 'operator' && (Boolean(superagentToken) || env.MUHO_SUPERAGENT === '1'),
    transport,
    token,
  };
}
