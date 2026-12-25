import { createHash } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  closeSync,
  constants as fsConstants,
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { writeAtomicFile } from '../storage/mission-store.ts';
import {
  canSelfUpdateForMode,
  DEFAULT_MUHO_UPDATE_REPO,
  getMuhoBuildInfo,
  isNewerSemver,
  type MuhoRuntimeMode,
} from './runtime-info.ts';

const CHECK_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const SYSTEM_PROXY_CACHE_TTL_MS = 5_000;

export interface ResolvedSystemProxy {
  httpProxy?: string;
  socksProxy?: string;
}

function formatProxyHost(host: string): string {
  const trimmed = host.trim();
  if (!trimmed || /\s/.test(trimmed)) return '';
  if (trimmed.includes(':') && !trimmed.startsWith('[')) {
    return `[${trimmed}]`;
  }
  return trimmed;
}

/**
 * Parses macOS `scutil --proxy` dictionary output into normalized proxy URLs.
 * Finder-launched `.app` bundles do not inherit shell `HTTP_PROXY`/`HTTPS_PROXY` env vars,
 * and Bun's `fetch()` does not read macOS System Proxy settings natively.
 */
export function parseMacOsScutilProxy(output: string): ResolvedSystemProxy {
  const kv = new Map<string, string>();
  for (const rawLine of output.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z0-9_]+)\s*:\s*(.+?)\s*$/.exec(rawLine);
    if (match && match[1] && match[2]) {
      kv.set(match[1], match[2]);
    }
  }

  const pickHostPort = (
    enableKey: string,
    hostKey: string,
    portKey: string,
    scheme: 'http' | 'socks5h',
  ): string | undefined => {
    if (kv.get(enableKey) !== '1') return undefined;
    const host = formatProxyHost(kv.get(hostKey) ?? '');
    const port = Number.parseInt(kv.get(portKey) ?? '', 10);
    if (!host || !Number.isFinite(port) || port < 1 || port > 65535) return undefined;
    return `${scheme}://${host}:${port}`;
  };

  const httpsProxy = pickHostPort('HTTPSEnable', 'HTTPSProxy', 'HTTPSPort', 'http');
  const httpProxy = httpsProxy ?? pickHostPort('HTTPEnable', 'HTTPProxy', 'HTTPPort', 'http');
  const socksProxy = pickHostPort('SOCKSEnable', 'SOCKSProxy', 'SOCKSPort', 'socks5h');
  return {
    ...(httpProxy ? { httpProxy } : {}),
    ...(socksProxy ? { socksProxy } : {}),
  };
}

let cachedMacProxy: { checkedAt: number; value: ResolvedSystemProxy } | null = null;

function isLoopbackOrNoProxyHost(targetUrl: string): boolean {
  let hostname = '';
  try {
    hostname = new URL(targetUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname === '[::1]'
  ) {
    return true;
  }
  const rawNoProxy = (process.env.NO_PROXY ?? process.env.no_proxy ?? '').trim();
  if (!rawNoProxy) return false;
  for (const entry of rawNoProxy.split(',')) {
    const rule = entry.trim().toLowerCase();
    if (!rule) continue;
    if (rule === '*') return true;
    const bare = rule.startsWith('.') ? rule.slice(1) : rule;
    if (hostname === bare || hostname.endsWith(`.${bare}`)) return true;
  }
  return false;
}

/**
 * Resolves live OS system proxy settings when explicit proxy environment variables are absent.
 * Returns `{}` for loopback URLs, `NO_PROXY` hosts, or when `HTTP(S)_PROXY`/`ALL_PROXY` is set.
 */
export function resolveEffectiveSystemProxy(targetUrl: string): ResolvedSystemProxy {
  if (isLoopbackOrNoProxyHost(targetUrl)) return {};
  const hasExplicitEnvProxy = Boolean(
    process.env.HTTPS_PROXY?.trim() ||
      process.env.https_proxy?.trim() ||
      process.env.HTTP_PROXY?.trim() ||
      process.env.http_proxy?.trim() ||
      process.env.ALL_PROXY?.trim() ||
      process.env.all_proxy?.trim(),
  );
  if (hasExplicitEnvProxy) return {};
  if (process.platform !== 'darwin') return {};

  const now = Date.now();
  if (cachedMacProxy && now - cachedMacProxy.checkedAt < SYSTEM_PROXY_CACHE_TTL_MS) {
    return cachedMacProxy.value;
  }
  try {
    const proc = Bun.spawnSync(['/usr/sbin/scutil', '--proxy'], {
      stdout: 'pipe',
      stderr: 'ignore',
    });
    const value =
      proc.exitCode === 0
        ? parseMacOsScutilProxy(Buffer.from(proc.stdout).toString('utf8'))
        : {};
    cachedMacProxy = { checkedAt: now, value };
    return value;
  } catch {
    return {};
  }
}

export function isRetryableNetworkError(err: unknown): boolean {
  if (!err) return false;
  const code =
    typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code ?? '') : '';
  const upperCode = code.toUpperCase();
  if (
    upperCode === 'ECONNRESET' ||
    upperCode === 'ETIMEDOUT' ||
    upperCode === 'EPIPE' ||
    upperCode === 'ECONNABORTED' ||
    upperCode === 'EAI_AGAIN' ||
    upperCode === 'ENETUNREACH' ||
    upperCode === 'UND_ERR_SOCKET'
  ) {
    return true;
  }
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('econnreset') ||
    msg.includes('socket connection was closed unexpectedly') ||
    msg.includes('connection reset') ||
    msg.includes('connection closed') ||
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('epipe') ||
    msg.includes('tls') ||
    msg.includes('unexpected eof')
  );
}

export function formatUpdateNetworkError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const cleaned = raw
    .replace(/\s*For more information,\s*pass\s+[`'"]verbose:\s*true[`'"]\s+in the second argument to fetch\(\)\.?/gi, '')
    .trim();
  if (/econnreset|socket connection was closed unexpectedly|connection reset/i.test(cleaned)) {
    return '与 GitHub 的连接被意外重置（ECONNRESET），请检查网络或代理设置后重试';
  }
  return cleaned || '网络连接异常，请稍后重试';
}

async function hashFileSha256(filePath: string): Promise<string> {
  return new Promise<string>((resolveHash, rejectHash) => {
    const hasher = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hasher.update(chunk));
    stream.on('error', (err) => rejectHash(err));
    stream.on('end', () => resolveHash(hasher.digest('hex').toLowerCase()));
  });
}

export type UpdateChannel = 'stable' | 'prerelease';

export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'ready_to_restart'
  | 'error';

export interface MuhoUpdateConfig {
  autoCheck: boolean;
  channel: UpdateChannel;
  skippedVersion: string | null;
}

export interface MuhoReleaseAsset {
  name: string;
  url: string;
  size: number;
}

export interface MuhoReleaseInfo {
  version: string;
  tagName: string;
  name: string;
  body: string;
  publishedAt: string | null;
  htmlUrl: string;
  prerelease: boolean;
  asset: MuhoReleaseAsset | null;
  checksumAsset: MuhoReleaseAsset | null;
}

export interface MuhoUpdateStatus {
  phase: UpdatePhase;
  progressPercent: number;
  bytesDownloaded: number;
  totalBytes: number;
  currentVersion: string;
  latestVersion: string | null;
  installedVersion: string | null;
  updateAvailable: boolean;
  canSelfUpdate: boolean;
  installerSha256?: string;
  runtimeMode: MuhoRuntimeMode;
  repo: string;
  target: string;
  checkedAt: number | null;
  release: MuhoReleaseInfo | null;
  config: MuhoUpdateConfig;
  message: string | null;
  error: string | null;
}

interface UpdateCacheFile {
  repo: string;
  channel: UpdateChannel;
  runtimeMode?: MuhoRuntimeMode;
  checkedAt: number;
  etag: string | null;
  release: MuhoReleaseInfo | null;
}

interface GithubReleasePayload {
  tag_name?: string;
  name?: string;
  body?: string;
  published_at?: string;
  html_url?: string;
  prerelease?: boolean;
  draft?: boolean;
  assets?: Array<{
    name?: string;
    browser_download_url?: string;
    size?: number;
  }>;
}

export interface MuhoUpdateServiceOptions {
  muhoHome: string;
  runtimeMode: MuhoRuntimeMode;
  currentVersion?: string;
  repo?: string;
  platform?: string;
  arch?: string;
  execPath?: string;
  desktopAppPath?: string;
  githubApiBaseUrl?: string;
  fetchFn?: typeof fetch;
  retryDelayMs?: number;
  onStatusChange?: (status: MuhoUpdateStatus) => void;
}

/** Walks up from a sidecar binary path (e.g. `/Applications/Muho.app/Contents/MacOS/muho-daemon`) to find the `.app` bundle. */
export function detectEnclosingAppBundle(execPath: string): string | null {
  let cursor = resolve(execPath);
  for (let i = 0; i < 6; i += 1) {
    if (cursor.endsWith('.app') && existsSync(cursor)) {
      return cursor;
    }
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return null;
}

function movePathSafe(src: string, dest: string): void {
  try {
    renameSync(src, dest);
    return;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'EXDEV') throw err;
  }
  // Cross-device fallback (e.g. /tmp -> /Applications) preserving symlinks & permissions
  const mv = Bun.spawnSync(['mv', src, dest], { stdout: 'pipe', stderr: 'pipe' });
  if (mv.exitCode !== 0) {
    const errText = Buffer.from(mv.stderr).toString('utf8').trim();
    throw new Error(`移动更新目录失败 (${src} -> ${dest}): ${errText || `exit ${mv.exitCode}`}`);
  }
}

export function getPlatformTarget(platform = process.platform, arch = process.arch): string {
  return `${platform === 'win32' ? 'windows' : platform}-${arch}`;
}

export function parseSha256Sums(content: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^([a-fA-F0-9]{64})\s+\*?(.+)$/.exec(line);
    if (match) {
      const hash = match[1].toLowerCase();
      const file = match[2].trim().replace(/^\.\//, '');
      map.set(file, hash);
    }
  }
  return map;
}

export class MuhoUpdateService {
  private readonly muhoHome: string;
  private readonly configPath: string;
  private readonly cachePath: string;
  private readonly runtimeMode: MuhoRuntimeMode;
  private readonly currentVersion: string;
  private readonly repo: string;
  private readonly target: string;
  private readonly execPath: string;
  private readonly desktopAppPath: string | null;
  private readonly githubApiBaseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly usesCustomFetch: boolean;
  private readonly retryDelayMs: number;
  private readonly onStatusChange?: (status: MuhoUpdateStatus) => void;

  private config: MuhoUpdateConfig;
  private cache: UpdateCacheFile | null = null;
  private state: MuhoUpdateStatus;
  private applyInFlight: Promise<void> | null = null;

  constructor(options: MuhoUpdateServiceOptions) {
    this.muhoHome = options.muhoHome;
    this.configPath = join(this.muhoHome, 'update-config.json');
    this.cachePath = join(this.muhoHome, 'update-cache.json');
    this.runtimeMode = options.runtimeMode;
    const build = getMuhoBuildInfo();
    this.currentVersion = options.currentVersion ?? build.version;
    this.repo = (options.repo ?? build.repo ?? DEFAULT_MUHO_UPDATE_REPO).trim();
    this.target = getPlatformTarget(
      options.platform as NodeJS.Platform | undefined,
      options.arch as NodeJS.Architecture | undefined,
    );
    this.execPath = options.execPath ?? process.execPath;
    this.desktopAppPath =
      options.desktopAppPath?.trim() ||
      process.env.MUHO_DESKTOP_APP_PATH?.trim() ||
      process.env.APPIMAGE?.trim() ||
      detectEnclosingAppBundle(this.execPath);
    this.githubApiBaseUrl = (options.githubApiBaseUrl ?? 'https://api.github.com').replace(
      /\/+$/,
      '',
    );
    this.fetchFn = options.fetchFn ?? fetch;
    this.usesCustomFetch = Boolean(options.fetchFn);
    this.retryDelayMs = options.retryDelayMs ?? 500;
    this.onStatusChange = options.onStatusChange;

    this.config = this.loadConfig();
    this.cache = this.loadCache();

    const cachedRelease = this.cache?.release ?? null;
    const updateAvailable = Boolean(
      cachedRelease && isNewerSemver(cachedRelease.version, this.currentVersion),
    );

    this.state = {
      phase: updateAvailable ? 'available' : 'idle',
      progressPercent: 0,
      bytesDownloaded: 0,
      totalBytes: 0,
      currentVersion: this.currentVersion,
      latestVersion: cachedRelease?.version ?? null,
      installedVersion: null,
      updateAvailable,
      canSelfUpdate: canSelfUpdateForMode(this.runtimeMode) &&
        (!this.target.startsWith('windows-') || this.runtimeMode === 'desktop_sidecar'),
      runtimeMode: this.runtimeMode,
      repo: this.repo,
      target: this.target,
      checkedAt: this.cache?.checkedAt ?? null,
      release: cachedRelease,
      config: { ...this.config },
      message: null,
      error: null,
    };
  }

  private loadConfig(): MuhoUpdateConfig {
    const defaults: MuhoUpdateConfig = {
      autoCheck: true,
      channel: 'stable',
      skippedVersion: null,
    };
    try {
      if (!existsSync(this.configPath)) return defaults;
      const parsed = JSON.parse(readFileSync(this.configPath, 'utf8')) as Partial<MuhoUpdateConfig>;
      return {
        autoCheck: typeof parsed.autoCheck === 'boolean' ? parsed.autoCheck : defaults.autoCheck,
        channel: parsed.channel === 'prerelease' ? 'prerelease' : 'stable',
        skippedVersion: typeof parsed.skippedVersion === 'string' ? parsed.skippedVersion : null,
      };
    } catch {
      return defaults;
    }
  }

  private saveConfig(): void {
    try {
      writeAtomicFile(this.configPath, `${JSON.stringify(this.config, null, 2)}\n`);
    } catch {
      // Best-effort persistence
    }
  }

  private loadCache(): UpdateCacheFile | null {
    try {
      if (!existsSync(this.cachePath)) return null;
      const parsed = JSON.parse(readFileSync(this.cachePath, 'utf8')) as Partial<UpdateCacheFile>;
      if (
        parsed.repo === this.repo &&
        parsed.channel === this.config.channel &&
        parsed.runtimeMode === this.runtimeMode &&
        typeof parsed.checkedAt === 'number'
      ) {
        return {
          repo: parsed.repo,
          channel: parsed.channel,
          runtimeMode: parsed.runtimeMode,
          checkedAt: parsed.checkedAt,
          etag: typeof parsed.etag === 'string' ? parsed.etag : null,
          release: parsed.release ?? null,
        };
      }
    } catch {
      // Ignore corrupt cache
    }
    return null;
  }

  private saveCache(cache: UpdateCacheFile): void {
    try {
      writeAtomicFile(this.cachePath, `${JSON.stringify(cache, null, 2)}\n`);
    } catch {
      // Best-effort persistence
    }
  }

  private patchState(patch: Partial<MuhoUpdateStatus>): MuhoUpdateStatus {
    this.state = {
      ...this.state,
      ...patch,
      config: { ...this.config },
    };
    this.onStatusChange?.(this.getStatus());
    return this.getStatus();
  }

  getStatus(): MuhoUpdateStatus {
    return {
      ...this.state,
      config: { ...this.config },
    };
  }

  updateConfig(patch: Partial<MuhoUpdateConfig>): MuhoUpdateStatus {
    const channelChanged = patch.channel !== undefined && patch.channel !== this.config.channel;
    this.config = {
      autoCheck: typeof patch.autoCheck === 'boolean' ? patch.autoCheck : this.config.autoCheck,
      channel:
        patch.channel === 'prerelease' || patch.channel === 'stable'
          ? patch.channel
          : this.config.channel,
      skippedVersion:
        patch.skippedVersion !== undefined ? patch.skippedVersion : this.config.skippedVersion,
    };
    this.saveConfig();
    if (channelChanged) {
      this.cache = null;
    }
    return this.patchState({ config: { ...this.config } });
  }

  private mapGithubRelease(raw: GithubReleasePayload): MuhoReleaseInfo | null {
    const tag = raw.tag_name?.trim();
    if (!tag) return null;
    const version = tag.replace(/^v/i, '');
    const assets = (raw.assets ?? [])
      .filter((a): a is { name: string; browser_download_url: string; size?: number } =>
        Boolean(a.name && a.browser_download_url),
      )
      .map((a) => ({
        name: a.name,
        url: a.browser_download_url,
        size: typeof a.size === 'number' ? a.size : 0,
      }));

    let asset: MuhoReleaseAsset | null = null;
    // Always pick Desktop bundle assets when running inside a packaged Muho.app / AppImage
    // (even if invoked directly from terminal without MUHO_MANAGED_BY=tauri)
    const isDesktopBundle = this.runtimeMode === 'desktop_sidecar' || this.desktopAppPath !== null;
    if (isDesktopBundle) {
      if (this.target.startsWith('darwin-')) {
        const suffix = `-${this.target}.app.tar.gz`;
        asset =
          assets.find((a) => a.name.startsWith('muho-desktop-') && a.name.endsWith(suffix)) ?? null;
      } else if (this.target.startsWith('windows-')) {
        asset = assets.find((a) => a.name === `muho-desktop-${version}-${this.target}-setup.exe`) ?? null;
      } else if (this.target.startsWith('linux-')) {
        const appImageSuffix = `-${this.target}.AppImage`;
        asset =
          assets.find((a) => a.name.startsWith('muho-desktop-') && a.name.endsWith(appImageSuffix)) ??
          null;
      }
    } else {
      const targetSuffix = `-${this.target}.${this.target.startsWith('windows-') ? 'zip' : 'tar.gz'}`;
      asset =
        assets.find(
          (a) =>
            a.name.startsWith('muho-') &&
            !a.name.startsWith('muho-desktop-') &&
            a.name.endsWith(targetSuffix),
        ) ?? null;
    }
    const checksumAsset =
      assets.find(
        (a) => a.name === 'SHA256SUMS.txt' || a.name.toLowerCase().includes('sha256sums'),
      ) ?? null;

    return {
      version,
      tagName: tag,
      name: raw.name?.trim() || tag,
      body: raw.body?.trim() || '',
      publishedAt: raw.published_at ?? null,
      htmlUrl: raw.html_url ?? `https://github.com/${this.repo}/releases/tag/${tag}`,
      prerelease: Boolean(raw.prerelease),
      asset,
      checksumAsset,
    };
  }

  async checkForUpdates(options?: { force?: boolean }): Promise<MuhoUpdateStatus> {
    if (this.applyInFlight || this.state.phase === 'ready_to_restart') {
      return this.getStatus();
    }

    const now = Date.now();
    const cacheValid =
      !options?.force &&
      this.cache !== null &&
      this.cache.repo === this.repo &&
      this.cache.channel === this.config.channel &&
      now - this.cache.checkedAt < CHECK_CACHE_TTL_MS;

    if (cacheValid && this.cache) {
      const release = this.cache.release;
      const updateAvailable = Boolean(
        release && isNewerSemver(release.version, this.currentVersion),
      );
      return this.patchState({
        phase: updateAvailable ? 'available' : 'up_to_date',
        latestVersion: release?.version ?? this.currentVersion,
        updateAvailable,
        release,
        checkedAt: this.cache.checkedAt,
        error: null,
      });
    }

    this.patchState({ phase: 'checking', error: null, message: '正在检查 GitHub Releases…' });

    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': `muho/${this.currentVersion}`,
    };
    const token = process.env.GITHUB_TOKEN?.trim() || process.env.MUHO_GITHUB_TOKEN?.trim();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (this.cache?.etag && !options?.force) {
      headers['If-None-Match'] = this.cache.etag;
    }

    const endpoint =
      this.config.channel === 'prerelease'
        ? `${this.githubApiBaseUrl}/repos/${this.repo}/releases?per_page=10`
        : `${this.githubApiBaseUrl}/repos/${this.repo}/releases/latest`;

    try {
      const res = await this.fetchWithProxyAndRetry(
        endpoint,
        { headers },
        { maxAttempts: 3, timeoutMs: 12_000 },
      );

      if (res.status === 304 && this.cache) {
        this.cache.checkedAt = Date.now();
        this.saveCache(this.cache);
        const release = this.cache.release;
        const updateAvailable = Boolean(
          release && isNewerSemver(release.version, this.currentVersion),
        );
        return this.patchState({
          phase: updateAvailable ? 'available' : 'up_to_date',
          latestVersion: release?.version ?? this.currentVersion,
          updateAvailable,
          release,
          checkedAt: this.cache.checkedAt,
          message: null,
          error: null,
        });
      }

      if (res.status === 404) {
        const emptyCache: UpdateCacheFile = {
          repo: this.repo,
          channel: this.config.channel,
          runtimeMode: this.runtimeMode,
          checkedAt: Date.now(),
          etag: null,
          release: null,
        };
        this.cache = emptyCache;
        this.saveCache(emptyCache);
        return this.patchState({
          phase: 'up_to_date',
          latestVersion: this.currentVersion,
          updateAvailable: false,
          release: null,
          checkedAt: emptyCache.checkedAt,
          message: '仓库尚未发布正式 Release',
          error: null,
        });
      }

      if (!res.ok) {
        throw new Error(`GitHub API HTTP ${res.status}`);
      }

      const raw = (await res.json()) as GithubReleasePayload | GithubReleasePayload[];
      let chosen: GithubReleasePayload | undefined;
      if (Array.isArray(raw)) {
        chosen = raw.find((r) => !r.draft);
      } else {
        chosen = raw.draft ? undefined : raw;
      }

      const release = chosen ? this.mapGithubRelease(chosen) : null;
      const etag = res.headers.get('etag');
      const nextCache: UpdateCacheFile = {
        repo: this.repo,
        channel: this.config.channel,
        runtimeMode: this.runtimeMode,
        checkedAt: Date.now(),
        etag,
        release,
      };
      this.cache = nextCache;
      this.saveCache(nextCache);

      const updateAvailable = Boolean(
        release && isNewerSemver(release.version, this.currentVersion),
      );
      return this.patchState({
        phase: updateAvailable ? 'available' : 'up_to_date',
        latestVersion: release?.version ?? this.currentVersion,
        updateAvailable,
        release,
        checkedAt: nextCache.checkedAt,
        message: updateAvailable
          ? `发现新版本 v${release?.version}`
          : `当前已是最新版本 (v${this.currentVersion})`,
        error: null,
      });
    } catch (err) {
      const msg = formatUpdateNetworkError(err);
      return this.patchState({
        phase: 'error',
        error: `检查更新失败: ${msg}`,
        message: null,
      });
    }
  }

  private buildFetchInit(
    url: string,
    init: RequestInit,
    timeoutMs: number,
  ): RequestInit & { proxy?: string } {
    const out: RequestInit & { proxy?: string } = {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    };
    if (!this.usesCustomFetch) {
      const sysProxy = resolveEffectiveSystemProxy(url);
      if (sysProxy.httpProxy) {
        out.proxy = sysProxy.httpProxy;
      }
    }
    return out;
  }

  private async sleepRetry(attempt: number): Promise<void> {
    if (this.retryDelayMs <= 0) return;
    const delay = this.retryDelayMs * attempt;
    await new Promise<void>((r) => setTimeout(r, delay));
  }

  private async fetchWithProxyAndRetry(
    url: string,
    init: RequestInit,
    opts?: { maxAttempts?: number; timeoutMs?: number },
  ): Promise<Response> {
    const maxAttempts = opts?.maxAttempts ?? 3;
    const timeoutMs = opts?.timeoutMs ?? 15_000;
    let lastErr: unknown = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const res = await this.fetchFn(url, this.buildFetchInit(url, init, timeoutMs));
        if ((res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) && attempt < maxAttempts) {
          await this.sleepRetry(attempt);
          continue;
        }
        return res;
      } catch (err) {
        lastErr = err;
        if (attempt < maxAttempts && isRetryableNetworkError(err)) {
          await this.sleepRetry(attempt);
          continue;
        }
        throw err;
      }
    }
    throw lastErr ?? new Error('网络请求失败');
  }

  private async downloadWithCurlFallback(
    url: string,
    destPartPath: string,
    headers: Record<string, string>,
    proxyUrl?: string,
  ): Promise<void> {
    const curlBin = process.platform === 'win32' ? 'curl.exe' : 'curl';
    const args = [
      '-fSL',
      '--connect-timeout',
      '20',
      '--retry',
      '3',
      '--retry-delay',
      '1',
      '--continue-at',
      '-',
      '-A',
      headers['User-Agent'] ?? `muho/${this.currentVersion}`,
      '-o',
      destPartPath,
    ];
    if (proxyUrl) {
      args.push('--proxy', proxyUrl);
    }
    if (headers.Authorization) {
      args.push('-H', `Authorization: ${headers.Authorization}`);
    }
    args.push(url);

    const proc = Bun.spawn([curlBin, ...args], {
      stdout: 'ignore',
      stderr: 'pipe',
    });
    const [exitCode, stderrText] = await Promise.all([
      proc.exited,
      new Response(proc.stderr).text().catch(() => ''),
    ]);
    if (exitCode !== 0) {
      throw new Error(stderrText.trim() || `curl exit ${exitCode}`);
    }
  }

  /**
   * Starts downloading, verifying (SHA-256), and atomically staging the new Muho
   * binary + web-dist. Stops at `ready_to_restart` (100%) so the user explicitly
   * decides whether to restart immediately or later.
   */
  async startApplyUpdate(options?: { version?: string; waitForCompletion?: boolean }): Promise<MuhoUpdateStatus> {
    if (this.runtimeMode === 'dev_source') {
      throw new Error('当前处于源码开发模式，请使用 git pull 更新代码');
    }
    if (this.applyInFlight) {
      if (options?.waitForCompletion) {
        await this.applyInFlight;
      }
      return this.getStatus();
    }

    if (!this.state.release || (options?.version && this.state.release.version !== options.version)) {
      await this.checkForUpdates({ force: true });
    }
    const release = this.state.release;
    if (!release) {
      throw new Error('未检测到可用的 GitHub Release');
    }
    if (!release.asset) {
      throw new Error(`当前发布 v${release.version} 缺少适配 ${this.target} 平台的安装包`);
    }
    if (!this.state.canSelfUpdate) {
      throw new Error(`Stop Muho Server and install the Windows ZIP from ${release.htmlUrl}`);
    }

    const isDesktopBundle = this.runtimeMode === 'desktop_sidecar' || this.desktopAppPath !== null;
    const runner = isDesktopBundle
      ? this.runDesktopUpdate(release, release.asset)
      : this.runStandaloneUpdate(release, release.asset);
    const task = runner.finally(() => {
      this.applyInFlight = null;
    });
    this.applyInFlight = task;

    if (options?.waitForCompletion) {
      await task;
    }
    return this.getStatus();
  }

  private async downloadAndVerifyAsset(
    release: MuhoReleaseInfo,
    asset: MuhoReleaseAsset,
    archivePath: string,
  ): Promise<string> {
    // 1. Download archive with streaming progress, system proxy support, and HTTP Range resume (5% -> 85%)
    this.patchState({
      phase: 'downloading',
      progressPercent: 5,
      bytesDownloaded: 0,
      totalBytes: asset.size || 0,
      message: `正在下载 ${asset.name}…`,
      error: null,
    });

    const headers: Record<string, string> = {
      'User-Agent': `muho/${this.currentVersion}`,
    };
    const token = process.env.GITHUB_TOKEN?.trim() || process.env.MUHO_GITHUB_TOKEN?.trim();
    if (token) headers.Authorization = `Bearer ${token}`;

    const partPath = `${archivePath}.part`;
    rmSync(partPath, { force: true });

    const maxAttempts = 4;
    let totalBytes = asset.size || 0;
    let downloaded = 0;
    let lastReportedPct = 5;
    let lastErr: unknown = null;
    let completed = false;

    const sysProxy = this.usesCustomFetch ? {} : resolveEffectiveSystemProxy(asset.url);
    const socksOnlyMacProxy = Boolean(!this.usesCustomFetch && !sysProxy.httpProxy && sysProxy.socksProxy);

    if (!socksOnlyMacProxy) {
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const reqHeaders: Record<string, string> = { ...headers };
        if (downloaded > 0) {
          reqHeaders.Range = `bytes=${downloaded}-`;
        }

        let res: Response;
        try {
          res = await this.fetchFn(
            asset.url,
            this.buildFetchInit(asset.url, { headers: reqHeaders }, 10 * 60 * 1000),
          );
        } catch (fetchErr) {
          lastErr = fetchErr;
          if (attempt < maxAttempts && isRetryableNetworkError(fetchErr)) {
            this.patchState({
              phase: 'downloading',
              progressPercent: lastReportedPct,
              bytesDownloaded: downloaded,
              totalBytes,
              message: `连接重置，正在第 ${attempt + 1}/${maxAttempts} 次续传 ${asset.name}…`,
            });
            await this.sleepRetry(attempt);
            continue;
          }
          break;
        }

        if ((res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) && attempt < maxAttempts) {
          lastErr = new Error(`下载失败: HTTP ${res.status}`);
          await this.sleepRetry(attempt);
          continue;
        }
        if (!res.ok || !res.body) {
          throw new Error(`下载失败: HTTP ${res.status}`);
        }

        const resuming = downloaded > 0 && res.status === 206;
        if (!resuming) {
          downloaded = 0;
        }
        if (resuming) {
          const contentRange = res.headers.get('content-range') ?? '';
          const totalMatch = /\/(\d+)$/.exec(contentRange);
          if (totalMatch && totalMatch[1]) {
            const parsedTotal = Number.parseInt(totalMatch[1], 10);
            if (Number.isFinite(parsedTotal) && parsedTotal > 0) totalBytes = parsedTotal;
          }
        } else {
          const headerLen = Number.parseInt(res.headers.get('content-length') ?? '0', 10) || 0;
          if (headerLen > 0) totalBytes = headerLen;
        }

        const fd = openSync(partPath, resuming ? 'a' : 'w');
        const reader = res.body.getReader();

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || value.byteLength === 0) continue;
            writeSync(fd, value);
            downloaded += value.byteLength;
            const pct =
              totalBytes > 0
                ? Math.min(85, Math.max(5, Math.floor(5 + (downloaded / totalBytes) * 80)))
                : Math.min(85, lastReportedPct + 2);
            if (pct > lastReportedPct) {
              lastReportedPct = pct;
              this.patchState({
                phase: 'downloading',
                progressPercent: pct,
                bytesDownloaded: downloaded,
                totalBytes,
                message: `正在下载 ${asset.name} (${pct}%)…`,
              });
            }
          }
          completed = true;
          break;
        } catch (streamErr) {
          lastErr = streamErr;
          try {
            await reader.cancel();
          } catch {
            // Ignore cancel errors
          }
          if (existsSync(partPath)) {
            try {
              downloaded = statSync(partPath).size;
            } catch {
              downloaded = 0;
            }
          }
          if (attempt < maxAttempts && isRetryableNetworkError(streamErr)) {
            this.patchState({
              phase: 'downloading',
              progressPercent: lastReportedPct,
              bytesDownloaded: downloaded,
              totalBytes,
              message: `下载中断，正在断点续传 ${asset.name} (${attempt + 1}/${maxAttempts})…`,
            });
            await this.sleepRetry(attempt);
            continue;
          }
          break;
        } finally {
          try {
            closeSync(fd);
          } catch {
            // Ignore close errors
          }
        }
      }
    }

    if (!completed && !this.usesCustomFetch && (socksOnlyMacProxy || isRetryableNetworkError(lastErr))) {
      try {
        this.patchState({
          phase: 'downloading',
          progressPercent: Math.max(10, lastReportedPct),
          bytesDownloaded: downloaded,
          totalBytes,
          message: `正在通过系统代理续传 ${asset.name}…`,
        });
        await this.downloadWithCurlFallback(
          asset.url,
          partPath,
          headers,
          sysProxy.httpProxy ?? sysProxy.socksProxy,
        );
        if (existsSync(partPath)) {
          downloaded = statSync(partPath).size;
        }
        completed = true;
      } catch (curlErr) {
        if (!lastErr) lastErr = curlErr;
      }
    }

    if (!completed) {
      rmSync(partPath, { force: true });
      throw lastErr ?? new Error('下载失败');
    }

    renameSync(partPath, archivePath);
    const actualSha256 = await hashFileSha256(archivePath);

    // 2. Verify SHA-256 (85% -> 92%)
    this.patchState({
      phase: 'verifying',
      progressPercent: 88,
      bytesDownloaded: downloaded,
      totalBytes: totalBytes || downloaded,
      message: '正在校验 SHA-256 完整性…',
    });

    if (!release.checksumAsset) {
      throw new Error('Release 缺少 SHA256SUMS.txt 校验文件，已拒绝安装未校验的包');
    }
    const sumRes = await this.fetchWithProxyAndRetry(
      release.checksumAsset.url,
      { headers },
      { maxAttempts: 3, timeoutMs: 30_000 },
    );
    if (!sumRes.ok) {
      throw new Error(`无法下载校验文件 SHA256SUMS.txt (HTTP ${sumRes.status})`);
    }
    const sums = parseSha256Sums(await sumRes.text());
    const expectedSha256 = sums.get(asset.name);
    if (!expectedSha256) {
      throw new Error(`SHA256SUMS.txt 中未找到 ${asset.name} 的校验值`);
    }
    if (expectedSha256 !== actualSha256) {
      throw new Error(
        `SHA-256 校验不匹配 (expected ${expectedSha256.slice(0, 12)}…, got ${actualSha256.slice(0, 12)}…)`,
      );
    }
    return actualSha256;
  }

  private async runDesktopUpdate(
    release: MuhoReleaseInfo,
    asset: MuhoReleaseAsset,
  ): Promise<void> {
    const targetAppPath = this.desktopAppPath;
    if (!targetAppPath || !existsSync(targetAppPath)) {
      throw new Error(
        '未定位到当前桌面端应用包路径（请先将 Muho.app 拖入应用程序目录，或从 GitHub Release 手动安装）',
      );
    }
    if (targetAppPath.includes('/AppTranslocation/') || targetAppPath.startsWith('/Volumes/')) {
      throw new Error(
        '当前应用正运行在只读磁盘映像或临时隔离路径中，请先将 Muho.app 拖入 /Applications 后再升级',
      );
    }
    try {
      accessSync(dirname(targetAppPath), fsConstants.W_OK);
    } catch {
      throw new Error(
        `应用所在目录无写入权限 (${dirname(targetAppPath)})，请检查目录权限或手动安装新版本`,
      );
    }

    const windows = this.target.startsWith('windows-');
    const stagingDir = join(this.muhoHome, 'updates', 'staging', windows ? 'windows' : `desktop-${release.version}`);
    const archivePath = join(stagingDir, asset.name);
    const extractDir = join(stagingDir, 'extract');

    try {
      rmSync(stagingDir, { recursive: true, force: true });
      mkdirSync(extractDir, { recursive: true });

      if (windows) {
        // NSIS must run outside the Desktop process after the user confirms a restart.
        if (asset.name !== `muho-desktop-${release.version}-${this.target}-setup.exe`) {
          throw new Error('Unexpected Windows installer name');
        }
        const temp = join(stagingDir, 'setup.tmp');
        const digest = await this.downloadAndVerifyAsset(release, asset, temp);
        renameSync(temp, join(stagingDir, 'setup.exe'));
        this.patchState({
          installerSha256: digest,
          phase: 'ready_to_restart',
          progressPercent: 100,
          installedVersion: release.version,
          updateAvailable: false,
          message: `v${release.version} 安装包已校验，重启 Muho 时将打开 Windows 安装程序`,
          error: null,
        });
        return;
      }
      await this.downloadAndVerifyAsset(release, asset, archivePath);

      this.patchState({
        phase: 'installing',
        progressPercent: 93,
        message: '校验通过，正在解压并替换 Muho 桌面端应用…',
      });

      const backupsDir = join(this.muhoHome, 'updates', 'backups');
      mkdirSync(backupsDir, { recursive: true });

      if (asset.name.endsWith('.app.tar.gz')) {
        const tarProc = Bun.spawn(['tar', '-xzf', archivePath, '-C', extractDir], {
          stdout: 'ignore',
          stderr: 'pipe',
        });
        const [tarExit, errText] = await Promise.all([
          tarProc.exited,
          new Response(tarProc.stderr).text().catch(() => ''),
        ]);
        if (tarExit !== 0) {
          throw new Error(`解压桌面端更新包失败 (tar exit ${tarExit}): ${errText.trim()}`);
        }

        const directCandidate = join(extractDir, 'Muho.app');
        const extractedApp = existsSync(directCandidate)
          ? directCandidate
          : readdirSync(extractDir)
              .map((entry) => join(extractDir, entry))
              .find((p) => p.endsWith('.app') && existsSync(p));
        if (!extractedApp || !existsSync(join(extractedApp, 'Contents', 'MacOS'))) {
          throw new Error('桌面端更新包内未找到有效的 Muho.app');
        }

        // Best-effort clear quarantine attribute on macOS so relaunch isn't blocked
        if (process.platform === 'darwin') {
          try {
            Bun.spawnSync(['xattr', '-dr', 'com.apple.quarantine', extractedApp], {
              stdout: 'ignore',
              stderr: 'ignore',
            });
          } catch {
            // Non-fatal
          }
        }

        // Stage inside the same parent directory as targetAppPath (e.g. /Applications) for atomic rename
        const appParent = dirname(targetAppPath);
        const stagedApp = join(appParent, `.Muho.update.${release.version}.app`);
        const backupApp = join(backupsDir, `Muho.app.bak.${this.currentVersion}`);
        rmSync(stagedApp, { recursive: true, force: true });
        rmSync(backupApp, { recursive: true, force: true });

        movePathSafe(extractedApp, stagedApp);
        movePathSafe(targetAppPath, backupApp);
        try {
          renameSync(stagedApp, targetAppPath);
        } catch (swapErr) {
          if (existsSync(backupApp) && !existsSync(targetAppPath)) {
            movePathSafe(backupApp, targetAppPath);
          }
          rmSync(stagedApp, { recursive: true, force: true });
          throw swapErr;
        }
        this.pruneOldBackups(backupsDir, backupApp);
      } else if (asset.name.endsWith('.AppImage')) {
        const stagedImg = `${targetAppPath}.new.${release.version}`;
        const backupImg = join(backupsDir, `Muho.AppImage.bak.${this.currentVersion}`);
        rmSync(stagedImg, { force: true });
        copyFileSync(archivePath, stagedImg);
        chmodSync(stagedImg, 0o755);
        rmSync(backupImg, { force: true });
        movePathSafe(targetAppPath, backupImg);
        try {
          renameSync(stagedImg, targetAppPath);
        } catch (swapErr) {
          if (existsSync(backupImg) && !existsSync(targetAppPath)) {
            movePathSafe(backupImg, targetAppPath);
          }
          rmSync(stagedImg, { force: true });
          throw swapErr;
        }
        this.pruneOldBackups(backupsDir, backupImg);
      } else {
        throw new Error(`不支持的桌面端更新包格式: ${asset.name}`);
      }

      rmSync(stagingDir, { recursive: true, force: true });

      this.patchState({
        phase: 'ready_to_restart',
        progressPercent: 100,
        installedVersion: release.version,
        updateAvailable: false,
        message: `v${release.version} 桌面端已下载并安装完成，请选择立即重启或稍后自行重启`,
        error: null,
      });
    } catch (err) {
      rmSync(stagingDir, { recursive: true, force: true });
      const msg = formatUpdateNetworkError(err);
      this.patchState({
        phase: 'error',
        progressPercent: 0,
        error: msg,
        message: null,
      });
      throw new Error(msg);
    }
  }

  private async runStandaloneUpdate(
    release: MuhoReleaseInfo,
    asset: MuhoReleaseAsset,
  ): Promise<void> {
    const stagingDir = join(this.muhoHome, 'updates', 'staging', release.version);
    const archivePath = join(stagingDir, asset.name);
    const extractDir = join(stagingDir, 'extract');

    try {
      rmSync(stagingDir, { recursive: true, force: true });
      mkdirSync(extractDir, { recursive: true });

      await this.downloadAndVerifyAsset(release, asset, archivePath);

      // 3. Extract & atomically install (92% -> 100%)
      this.patchState({
        phase: 'installing',
        progressPercent: 93,
        message: '校验通过，正在解压并替换二进制与前端资源…',
      });

      const tarProc = Bun.spawn(['tar', '-xzf', archivePath, '-C', extractDir], {
        stdout: 'ignore',
        stderr: 'pipe',
      });
      const [tarExit, errText] = await Promise.all([
        tarProc.exited,
        new Response(tarProc.stderr).text().catch(() => ''),
      ]);
      if (tarExit !== 0) {
        throw new Error(`解压更新包失败 (tar exit ${tarExit}): ${errText.trim()}`);
      }

      const newBinaryCandidate = [
        join(extractDir, 'muho'),
        join(extractDir, 'bin', 'muho'),
      ].find((p) => existsSync(p));
      if (!newBinaryCandidate) {
        throw new Error('更新包内未找到 muho 可执行文件');
      }

      // Guard: never run standalone binary replacement inside a packaged .app bundle
      const targetBin = this.execPath;
      if (detectEnclosingAppBundle(targetBin) !== null) {
        throw new Error('当前二进制位于 Muho.app 包内，请通过桌面端更新流程升级');
      }
      const stagedBin = `${targetBin}.new.${release.version}`;
      const backupBin = `${targetBin}.bak.${this.currentVersion}`;
      rmSync(stagedBin, { force: true });
      copyFileSync(newBinaryCandidate, stagedBin);
      chmodSync(stagedBin, 0o755);
      if (existsSync(targetBin)) {
        rmSync(backupBin, { force: true });
        renameSync(targetBin, backupBin);
      }
      try {
        renameSync(stagedBin, targetBin);
      } catch (swapErr) {
        // Rollback binary if final rename fails
        if (existsSync(backupBin) && !existsSync(targetBin)) {
          renameSync(backupBin, targetBin);
        }
        rmSync(stagedBin, { force: true });
        throw swapErr;
      }

      // Atomic web-dist swap with rollback if bundled inside archive
      const newWebDistCandidate = join(extractDir, 'web-dist');
      if (existsSync(newWebDistCandidate)) {
        const destWebDist = join(this.muhoHome, 'web-dist');
        const backupWebDist = join(this.muhoHome, `web-dist.bak.${this.currentVersion}`);
        rmSync(backupWebDist, { recursive: true, force: true });
        if (existsSync(destWebDist)) {
          renameSync(destWebDist, backupWebDist);
        }
        try {
          renameSync(newWebDistCandidate, destWebDist);
        } catch (webSwapErr) {
          if (existsSync(backupWebDist) && !existsSync(destWebDist)) {
            renameSync(backupWebDist, destWebDist);
          }
          throw webSwapErr;
        }
      }

      rmSync(stagingDir, { recursive: true, force: true });

      // 4. Ready to restart (100%) — user explicitly chooses Restart Now vs Later
      this.patchState({
        phase: 'ready_to_restart',
        progressPercent: 100,
        installedVersion: release.version,
        updateAvailable: false,
        message: `v${release.version} 已下载并安装完成，请选择立即重启或稍后自行重启`,
        error: null,
      });
    } catch (err) {
      rmSync(stagingDir, { recursive: true, force: true });
      const msg = formatUpdateNetworkError(err);
      this.patchState({
        phase: 'error',
        progressPercent: 0,
        error: msg,
        message: null,
      });
      throw new Error(msg);
    }
  }

  private pruneOldBackups(backupsDir: string, keepPath: string): void {
    try {
      const keepAbs = resolve(keepPath);
      const entries = readdirSync(backupsDir)
        .map((name) => {
          const full = resolve(backupsDir, name);
          let mtimeMs = 0;
          try {
            mtimeMs = statSync(full).mtimeMs;
          } catch {
            // ignore
          }
          return { full, mtimeMs };
        })
        .filter((e) => e.full !== keepAbs)
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (const stale of entries) {
        rmSync(stale.full, { recursive: true, force: true });
      }
    } catch {
      // Best-effort backup pruning
    }
  }
}
