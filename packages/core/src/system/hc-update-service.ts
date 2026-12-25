import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HcClient } from '@muho/hc-client';
import type { MachineService } from '../machines/machine-service.ts';
import { writeAtomicFile } from '../storage/mission-store.ts';
import { isNewerSemver } from './runtime-info.ts';
import { formatUpdateNetworkError, resolveEffectiveSystemProxy } from './update-service.ts';

export const DEFAULT_HERDR_RELEASES_URL = 'https://releases.herdr.dev';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

export interface HcRemoteMachineVersion {
  name: string;
  state: 'connecting' | 'connected' | 'needs_login' | 'unreachable';
  hcVersion: string | null;
  outdated: boolean;
}

export interface HcUpdateCheckResult {
  checkedAt: number;
  releasesUrl: string;
  currentVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  liveTerminals: number;
  finishedTerminals: number;
  updating: boolean;
  remoteMachines: HcRemoteMachineVersion[];
  error: string | null;
}

export interface HcUpdateApplyResult {
  ok: boolean;
  previousVersion: string | null;
  currentVersion: string | null;
  rawResult: unknown;
  remoteResults: Array<{
    machine: string;
    ok: boolean;
    hcVersion?: string | null;
    error?: string;
  }>;
}

interface HcCacheFile {
  checkedAt: number;
  latestVersion: string | null;
  releasesUrl: string;
}

export interface HcUpdateServiceOptions {
  muhoHome: string;
  hc: HcClient;
  machines: MachineService;
  releasesUrl?: string;
  fetchFn?: typeof fetch;
}

function extractManifestVersion(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  for (const key of ['version', 'latest', 'tag_name', 'tag']) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim().replace(/^v/i, '');
    }
  }
  return null;
}

export class HcUpdateService {
  private readonly cachePath: string;
  private readonly hc: HcClient;
  private readonly machines: MachineService;
  private readonly releasesUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly usesCustomFetch: boolean;
  private cached: HcCacheFile | null = null;
  private updateInFlight = false;

  constructor(options: HcUpdateServiceOptions) {
    this.cachePath = join(options.muhoHome, 'hc-update-cache.json');
    this.hc = options.hc;
    this.machines = options.machines;
    this.releasesUrl = (
      options.releasesUrl ??
      process.env.HERDR_RELEASES_URL ??
      DEFAULT_HERDR_RELEASES_URL
    ).replace(/\/+$/, '');
    this.fetchFn = options.fetchFn ?? fetch;
    this.usesCustomFetch = Boolean(options.fetchFn);
    this.loadCacheFromDisk();
  }

  private loadCacheFromDisk(): void {
    try {
      if (!existsSync(this.cachePath)) return;
      const parsed = JSON.parse(readFileSync(this.cachePath, 'utf8')) as Partial<HcCacheFile>;
      if (
        typeof parsed.checkedAt === 'number' &&
        parsed.releasesUrl === this.releasesUrl
      ) {
        this.cached = {
          checkedAt: parsed.checkedAt,
          latestVersion: typeof parsed.latestVersion === 'string' ? parsed.latestVersion : null,
          releasesUrl: this.releasesUrl,
        };
      }
    } catch {
      // Ignore corrupt cache
    }
  }

  private saveCacheToDisk(cache: HcCacheFile): void {
    try {
      writeAtomicFile(this.cachePath, `${JSON.stringify(cache, null, 2)}\n`);
    } catch {
      // Best-effort cache persistence
    }
  }

  async checkForUpdates(options?: { force?: boolean }): Promise<HcUpdateCheckResult> {
    const now = Date.now();
    const [status, machineList] = await Promise.all([
      this.hc.serverStatus().catch(() => null),
      this.machines.listMachines({ refresh: Boolean(options?.force) }).catch(() => []),
    ]);

    const currentVersion = status?.version ?? null;
    let latestVersion = this.cached?.latestVersion ?? null;
    let checkedAt = this.cached?.checkedAt ?? now;
    let fetchError: string | null = null;

    const cacheFresh =
      !options?.force &&
      this.cached !== null &&
      now - this.cached.checkedAt < CACHE_TTL_MS &&
      this.cached.latestVersion !== null;

    if (!cacheFresh) {
      const manifestUrl = `${this.releasesUrl}/core/latest.json`;
      try {
        const init: RequestInit & { proxy?: string } = {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(10_000),
        };
        if (!this.usesCustomFetch) {
          const sysProxy = resolveEffectiveSystemProxy(manifestUrl);
          if (sysProxy.httpProxy) {
            init.proxy = sysProxy.httpProxy;
          }
        }
        const res = await this.fetchFn(manifestUrl, init);
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} fetching ${manifestUrl}`);
        }
        const json = (await res.json()) as unknown;
        const parsed = extractManifestVersion(json);
        if (!parsed) {
          throw new Error('Manifest did not contain a valid hc-core version');
        }
        latestVersion = parsed;
        checkedAt = Date.now();
        this.cached = {
          checkedAt,
          latestVersion,
          releasesUrl: this.releasesUrl,
        };
        this.saveCacheToDisk(this.cached);
      } catch (err) {
        fetchError = formatUpdateNetworkError(err);
      }
    }

    const updateAvailable = Boolean(
      currentVersion && latestVersion && isNewerSemver(latestVersion, currentVersion),
    );

    const targetVersion =
      latestVersion && currentVersion && isNewerSemver(latestVersion, currentVersion)
        ? latestVersion
        : currentVersion ?? latestVersion;

    const remoteMachines: HcRemoteMachineVersion[] = machineList
      .filter((m) => !m.is_hub)
      .map((m) => {
        const outdated = Boolean(
          m.hc_version && targetVersion && isNewerSemver(targetVersion, m.hc_version),
        );
        return {
          name: m.name,
          state: m.state,
          hcVersion: m.hc_version ?? null,
          outdated,
        };
      });

    return {
      checkedAt,
      releasesUrl: this.releasesUrl,
      currentVersion,
      latestVersion,
      updateAvailable,
      liveTerminals: status?.live ?? 0,
      finishedTerminals: status?.finished ?? 0,
      updating: this.updateInFlight,
      remoteMachines,
      error: fetchError,
    };
  }

  async updateLocal(options?: {
    version?: string;
    force?: boolean;
    syncRemotes?: boolean;
  }): Promise<HcUpdateApplyResult> {
    if (this.updateInFlight) {
      throw new Error('An hc-core update is already in progress');
    }
    if (!this.hc.updateLocal) {
      throw new Error('Current hc client does not support local hc update');
    }

    this.updateInFlight = true;
    try {
      const before = await this.hc.serverStatus().catch(() => null);
      const rawResult = await this.hc.updateLocal({
        version: options?.version,
        force: options?.force,
      });

      // Wait briefly for hc-core to finish restarting and reconnect
      let after = await this.hc.serverStatus().catch(() => null);
      if (!after) {
        for (let i = 0; i < 15; i += 1) {
          await new Promise((r) => setTimeout(r, 400));
          after = await this.hc.serverStatus().catch(() => null);
          if (after) break;
        }
      }

      const remoteResults: HcUpdateApplyResult['remoteResults'] = [];
      if (options?.syncRemotes) {
        const all = await this.machines.listMachines({ refresh: true }).catch(() => []);
        const newLocalVersion = after?.version ?? null;
        for (const m of all) {
          if (m.is_hub || m.state !== 'connected') continue;
          const needsUpdate =
            !newLocalVersion ||
            !m.hc_version ||
            isNewerSemver(newLocalVersion, m.hc_version);
          if (!needsUpdate) continue;
          try {
            const res = await this.machines.updateMachineHc(m.name);
            remoteResults.push({
              machine: m.name,
              ok: true,
              hcVersion: res.overview?.hc_version ?? null,
            });
          } catch (err) {
            remoteResults.push({
              machine: m.name,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
      }

      return {
        ok: true,
        previousVersion: before?.version ?? null,
        currentVersion: after?.version ?? null,
        rawResult,
        remoteResults,
      };
    } finally {
      this.updateInFlight = false;
    }
  }

  async restartLocal(): Promise<{ ok: boolean; version: string | null; rawResult: unknown }> {
    if (!this.hc.serverRestart) {
      throw new Error('Current hc client does not support hc server restart');
    }
    const rawResult = await this.hc.serverRestart();
    let after = await this.hc.serverStatus().catch(() => null);
    if (!after) {
      for (let i = 0; i < 15; i += 1) {
        await new Promise((r) => setTimeout(r, 400));
        after = await this.hc.serverStatus().catch(() => null);
        if (after) break;
      }
    }
    return {
      ok: true,
      version: after?.version ?? null,
      rawResult,
    };
  }
}
