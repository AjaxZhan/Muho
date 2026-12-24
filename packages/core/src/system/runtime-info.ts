import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

/**
 * Exit code used by MuhoDaemon when running under the Tauri desktop sidecar
 * supervisor to request an immediate clean restart.
 */
export const MUHO_RESTART_EXIT_CODE = 42;

export const DEFAULT_MUHO_UPDATE_REPO = 'AjaxZhan/muho';

export type MuhoRuntimeMode =
  | 'desktop_sidecar'
  | 'standalone_binary'
  | 'supervised'
  | 'dev_source';

export interface MuhoBuildInfo {
  version: string;
  commitSha: string | null;
  buildTime: string | null;
  repo: string;
}

export interface SystemInfoResponse {
  version: string;
  commitSha: string | null;
  buildTime: string | null;
  repo: string;
  platform: string;
  arch: string;
  runtimeMode: MuhoRuntimeMode;
  pid: number;
  startedAt: number;
  uptimeSec: number;
  host: string;
  port: number;
  url: string;
  publicUrl?: string | null;
  headless: boolean;
  serverId: string;
  serverMachineId: string;
  serverDisplayName: string;
  muhoHome: string;
  webDistDir: string | null;
  execPath: string;
  canRestart: boolean;
  canSelfUpdate: boolean;
}

declare const __MUHO_VERSION__: string | undefined;
declare const __MUHO_COMMIT_SHA__: string | undefined;
declare const __MUHO_BUILD_TIME__: string | undefined;

let cachedPackageVersion: string | null = null;

function readPackageVersionFallback(): string {
  if (cachedPackageVersion) return cachedPackageVersion;
  const candidates = [
    resolve(import.meta.dir, '..', '..', '..', '..', 'package.json'),
    resolve(process.cwd(), 'package.json'),
  ];
  for (const candidate of candidates) {
    try {
      if (!existsSync(candidate)) continue;
      const parsed = JSON.parse(readFileSync(candidate, 'utf8')) as {
        name?: string;
        version?: string;
      };
      if (parsed.version && typeof parsed.version === 'string') {
        cachedPackageVersion = parsed.version.trim();
        return cachedPackageVersion;
      }
    } catch {
      // Ignore unreadable package.json
    }
  }
  cachedPackageVersion = '1.0.0';
  return cachedPackageVersion;
}

export function getMuhoBuildInfo(env: Record<string, string | undefined> = process.env): MuhoBuildInfo {
  const definedVersion =
    typeof __MUHO_VERSION__ === 'string' && __MUHO_VERSION__.trim().length > 0
      ? __MUHO_VERSION__.trim()
      : null;
  const definedCommit =
    typeof __MUHO_COMMIT_SHA__ === 'string' && __MUHO_COMMIT_SHA__.trim().length > 0
      ? __MUHO_COMMIT_SHA__.trim()
      : null;
  const definedBuildTime =
    typeof __MUHO_BUILD_TIME__ === 'string' && __MUHO_BUILD_TIME__.trim().length > 0
      ? __MUHO_BUILD_TIME__.trim()
      : null;

  const version =
    definedVersion ?? env.MUHO_VERSION?.trim() ?? readPackageVersionFallback();
  const commitSha = definedCommit ?? env.MUHO_COMMIT_SHA?.trim() ?? null;
  const buildTime = definedBuildTime ?? env.MUHO_BUILD_TIME?.trim() ?? null;
  const repo = env.MUHO_UPDATE_REPO?.trim() || DEFAULT_MUHO_UPDATE_REPO;

  return { version, commitSha, buildTime, repo };
}

/**
 * Classifies how the current MuhoDaemon process was launched so restart and
 * self-update choose the safe lifecycle strategy.
 */
export function detectRuntimeMode(
  env: Record<string, string | undefined> = process.env,
  execPath: string = process.execPath,
  argv: string[] = process.argv,
  metaUrl: string = import.meta.url,
): MuhoRuntimeMode {
  if (env.MUHO_MANAGED_BY === 'tauri') {
    return 'desktop_sidecar';
  }
  const xpcName = typeof env.XPC_SERVICE_NAME === 'string' ? env.XPC_SERVICE_NAME.toLowerCase() : '';
  const isSupervisedXpc =
    xpcName.includes('muho') && !xpcName.startsWith('application.dev.muho.desktop');
  if (env.MUHO_SUPERVISED === '1' || Boolean(env.INVOCATION_ID) || isSupervisedXpc) {
    return 'supervised';
  }
  if (metaUrl.startsWith('file:///$bunfs/') || metaUrl.includes('/$bunfs/')) {
    return 'standalone_binary';
  }
  const exeBase = basename(execPath).toLowerCase();
  const isBunInterpreter = exeBase === 'bun' || exeBase === 'bun.exe';
  const entryArg = argv[1] ?? '';
  if (!isBunInterpreter) {
    return 'standalone_binary';
  }
  if (entryArg.endsWith('.ts') || entryArg.endsWith('.js') || entryArg.endsWith('.mjs')) {
    return 'dev_source';
  }
  // Fallback: if running inside repo directory with package.json
  const parentDir = dirname(execPath);
  if (parentDir && isBunInterpreter) {
    return 'dev_source';
  }
  return 'standalone_binary';
}

export function canSelfUpdateForMode(mode: MuhoRuntimeMode): boolean {
  return mode === 'standalone_binary' || mode === 'supervised' || mode === 'desktop_sidecar';
}

function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists under another user
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

/**
 * Determines whether a `desktop_sidecar` daemon still has its owning Tauri
 * supervisor attached as its parent process. Only when true is it safe to exit
 * with `MUHO_RESTART_EXIT_CODE` (42) and rely on the parent to respawn.
 */
export function hasLiveDesktopSupervisor(
  env: Record<string, string | undefined> = process.env,
  ppid: number = process.ppid,
  isPidAlive: (pid: number) => boolean = defaultIsPidAlive,
): boolean {
  if (env.MUHO_MANAGED_BY !== 'tauri') {
    return false;
  }
  const raw = env.MUHO_SUPERVISOR_PID?.trim();
  if (raw) {
    const supervisorPid = Number.parseInt(raw, 10);
    if (!Number.isInteger(supervisorPid) || supervisorPid <= 0) {
      return false;
    }
    return ppid === supervisorPid && isPidAlive(supervisorPid);
  }
  // Legacy Desktop spawn without MUHO_SUPERVISOR_PID: treat reparenting to PID 1
  // (init/launchd) as orphaned so restart falls back to self-relay instead of dying.
  return Number.isInteger(ppid) && ppid > 1;
}

/**
 * Builds argv for a detached self-relay restart process, stripping Bun virtual
 * entry paths (`/$bunfs/`, `B:/~BUN/`) and any previous `--wait-pid` flag.
 */
export function buildSelfRelayArgs(
  argv: string[],
  runtimeMode: MuhoRuntimeMode,
  execPath: string,
  currentPid: number,
): string[] {
  const rawSlice = argv.slice(1);
  const exeBase = basename(execPath).toLowerCase();
  const isBunInterpreter = exeBase === 'bun' || exeBase === 'bun.exe';
  const isVirtualBunEntry =
    rawSlice[0]?.startsWith('/$bunfs/') || /^B:[\\/]~BUN[\\/]/i.test(rawSlice[0] ?? '');
  const origArgs = isVirtualBunEntry
    ? rawSlice.slice(1)
    : runtimeMode === 'standalone_binary' || !isBunInterpreter
      ? argv.slice(2)
      : rawSlice;

  const nextArgs: string[] = [];
  for (let i = 0; i < origArgs.length; i += 1) {
    const arg = origArgs[i];
    if (arg === undefined) continue;
    if (arg === '--wait-pid') {
      i += 1;
      continue;
    }
    if (arg.startsWith('--wait-pid=')) continue;
    nextArgs.push(arg);
  }
  nextArgs.push('--wait-pid', String(currentPid));
  return nextArgs;
}

/**
 * Builds the environment for a detached self-relay restart process. When an
 * orphaned `desktop_sidecar` falls back to self-relay, clears supervisor ownership
 * flags while preserving `MUHO_DESKTOP_APP_PATH` so updates remain bundle-safe.
 */
export function buildSelfRelayEnv(
  env: Record<string, string | undefined>,
  detachedFromSupervisor: boolean,
): Record<string, string | undefined> {
  if (!detachedFromSupervisor) {
    return { ...env };
  }
  const next: Record<string, string | undefined> = { ...env };
  delete next.MUHO_MANAGED_BY;
  delete next.MUHO_SUPERVISOR_PID;
  return next;
}

export function isNewerSemver(candidate: string, current: string): boolean {
  const parse = (raw: string) => {
    const cleaned = raw.trim().replace(/^v/i, '');
    const [core, pre] = cleaned.split('-', 2);
    const parts = core.split('.').map((p) => Number.parseInt(p, 10) || 0);
    return {
      major: parts[0] ?? 0,
      minor: parts[1] ?? 0,
      patch: parts[2] ?? 0,
      pre: pre ?? '',
    };
  };
  const a = parse(candidate);
  const b = parse(current);
  if (a.major !== b.major) return a.major > b.major;
  if (a.minor !== b.minor) return a.minor > b.minor;
  if (a.patch !== b.patch) return a.patch > b.patch;
  // Release > prerelease for same major.minor.patch
  if (!a.pre && b.pre) return true;
  if (a.pre && !b.pre) return false;
  if (a.pre && b.pre) return a.pre.localeCompare(b.pre) > 0;
  return false;
}
