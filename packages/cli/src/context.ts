import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseMissionYaml } from '@muho/shared';

export type CliMode = 'node' | 'operator';

export interface ResolvedCliContext {
  mode: CliMode;
  missionId: string | null;
  nodeId: string | null;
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
 * Resolve CLI mode (Node vs Operator), Mission ID, and Hub transport according to
 * docs/architecture/07-cli-spec.md §1.
 */
export function resolveCliContext(options: {
  explicitMission?: string;
  cwd: string;
  env: Record<string, string | undefined>;
  daemonInfo?: { url: string; token: string } | null;
}): ResolvedCliContext {
  const { explicitMission, cwd, env, daemonInfo } = options;
  const nodeToken = env.MUHO_NODE_TOKEN?.trim() || null;
  const mode: CliMode = nodeToken ? 'node' : 'operator';

  const missionId =
    explicitMission?.trim() ||
    env.MUHO_MISSION?.trim() ||
    (mode === 'operator' ? inferMissionFromCwd(cwd) : null);

  let transport: ResolvedCliContext['transport'] = { kind: 'none' };
  if (env.MUHO_HUB_SOCK?.trim()) {
    transport = { kind: 'unix', socketPath: env.MUHO_HUB_SOCK.trim() };
  } else if (env.MUHO_HUB_URL?.trim()) {
    transport = { kind: 'http', url: env.MUHO_HUB_URL.trim() };
  } else if (daemonInfo?.url) {
    transport = { kind: 'http', url: daemonInfo.url };
  } else if (env.MUHO_TRANSPORT === 'hc-relay') {
    transport = { kind: 'hc-relay' };
  }

  return {
    mode,
    missionId,
    nodeId: mode === 'node' ? (env.MUHO_NODE?.trim() ?? null) : null,
    transport,
    token: mode === 'node' ? nodeToken : (daemonInfo?.token ?? null),
  };
}
