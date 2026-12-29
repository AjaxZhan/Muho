import { accessSync, constants as fsConstants, existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { machineShell, windowsHarnessArgv } from './windows.ts';
import { HARNESS_CLIENT_IDS, type HarnessClient } from '@muho/shared';
import { writeAtomicFile } from '../storage/mission-store.ts';
import { isNewerSemver } from './runtime-info.ts';

export const HARNESS_CLIENTS: readonly HarnessClient[] = HARNESS_CLIENT_IDS;

export type HarnessInstallMethod =
  | 'npm'
  | 'pnpm'
  | 'bun'
  | 'homebrew'
  | 'uv'
  | 'native'
  | 'unknown';

export type HarnessVersionCheckSource = 'npm' | 'github' | 'self_managed' | 'none';

export interface StaleHarnessNodeRef {
  kind: 'node' | 'superagent';
  missionId: string | null;
  missionName: string | null;
  nodeId: string;
  nodeName: string;
  client: HarnessClient;
  runningVersion: string;
  installedVersion: string;
  status: string;
}

export interface LocalHarnessProbe {
  client: HarnessClient;
  installed: boolean;
  binaryPath: string | null;
  resolvedPath: string | null;
  installMethod: HarnessInstallMethod;
  currentVersion: string | null;
  rawVersionOutput: string | null;
}

export interface HarnessUpdateEntry {
  client: HarnessClient;
  displayName: string;
  binary: string;
  installed: boolean;
  binaryPath: string | null;
  resolvedPath: string | null;
  installMethod: HarnessInstallMethod;
  currentVersion: string | null;
  latestVersion: string | null;
  versionCheckSource: HarnessVersionCheckSource;
  updateAvailable: boolean;
  canAutoUpdate: boolean;
  updateCommand: string;
  installCommand: string;
  updating: boolean;
  runningNodeCount: number;
  staleNodes: StaleHarnessNodeRef[];
  lastUpdateOutput: string | null;
  lastUpdatedAt: number | null;
  error: string | null;
}

export interface HarnessUpdateCheckResult {
  checkedAt: number;
  harnesses: HarnessUpdateEntry[];
  updateAvailableCount: number;
  staleNodeCount: number;
}

export interface HarnessUpdateApplyResult {
  ok: boolean;
  client: HarnessClient;
  previousVersion: string | null;
  currentVersion: string | null;
  updated: boolean;
  command: string;
  output: string;
  error: string | null;
  entry: HarnessUpdateEntry;
}

interface HarnessSpec {
  client: HarnessClient;
  displayName: string;
  binary: string;
  npmPackage: string | null;
  githubRepo: string | null;
  installCommand: string;
}

const HARNESS_SPECS: Record<HarnessClient, HarnessSpec> = {
  codex: {
    client: 'codex',
    displayName: 'Codex CLI',
    binary: 'codex',
    npmPackage: '@openai/codex',
    githubRepo: 'openai/codex',
    installCommand: 'npm install -g @openai/codex@latest',
  },
  claude: {
    client: 'claude',
    displayName: 'Claude Code',
    binary: 'claude',
    npmPackage: '@anthropic-ai/claude-code',
    githubRepo: null,
    installCommand: 'curl -fsSL https://claude.ai/install.sh | bash',
  },
  agy: {
    client: 'agy',
    displayName: 'Antigravity (AGY)',
    binary: 'agy',
    npmPackage: null,
    githubRepo: null,
    installCommand: 'curl -fsSL https://antigravity.google/install.sh | bash',
  },
  pi: {
    client: 'pi',
    displayName: 'Pi Agent',
    binary: 'pi',
    npmPackage: '@mariozechner/pi-coding-agent',
    githubRepo: null,
    installCommand: 'npm install -g @mariozechner/pi-coding-agent@latest',
  },
  opencode: {
    client: 'opencode',
    displayName: 'OpenCode',
    binary: 'opencode',
    npmPackage: '@opencode/cli',
    githubRepo: 'anomalyco/opencode',
    installCommand: 'npm install -g @opencode/cli@latest',
  },
  kimi: {
    client: 'kimi',
    displayName: 'Kimi Code',
    binary: 'kimi',
    npmPackage: null,
    githubRepo: 'MoonshotAI/kimi-cli',
    installCommand: 'curl -fsSL https://code.kimi.com/install.sh | bash',
  },
  omp: {
    client: 'omp',
    displayName: 'Oh My Pi (OMP)',
    binary: 'omp',
    npmPackage: '@oh-my-pi/pi-coding-agent',
    githubRepo: 'can1357/oh-my-pi',
    installCommand: 'curl -fsSL https://omp.sh/install | sh',
  },
  mcode: {
    client: 'mcode',
    displayName: 'MiniMax Code',
    binary: 'mcode',
    npmPackage: '@minimax-ai/code',
    githubRepo: 'MiniMax-AI/minimax-code',
    installCommand: 'curl -fsSL https://filecdn.minimax.chat/public/install.sh | bash',
  },
};

interface UpstreamCacheEntry {
  checkedAt: number;
  latestVersion: string | null;
  source: HarnessVersionCheckSource;
  packageKey: string;
}

interface HarnessCacheFile {
  entries: Partial<Record<HarnessClient, UpstreamCacheEntry>>;
}

interface ShellCommandResult {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface HarnessUpdateServiceOptions {
  muhoHome: string;
  fetchFn?: typeof fetch;
  probeLocalHarnessesFn?: () => Promise<Record<HarnessClient, LocalHarnessProbe>>;
  runUpdateCommandFn?: (command: string, client: HarnessClient) => Promise<ShellCommandResult>;
  onBeforeUpdate?: (client: HarnessClient, previousVersion: string | null) => Promise<void> | void;
  onAfterUpdate?: (result: {
    client: HarnessClient;
    previousVersion: string | null;
    currentVersion: string | null;
    updated: boolean;
  }) => Promise<void> | void;
  onLocalVersionsProbed?: (versions: Partial<Record<HarnessClient, string>>) => Promise<void> | void;
}

const UPSTREAM_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const LOCAL_PROBE_TTL_MS = 60 * 1000;
const MAX_OUTPUT_BYTES = 64 * 1024;
const PROBE_TIMEOUT_MS = 5_000;
const UPDATE_TIMEOUT_MS = 180_000;
const SHELL_PATH_CACHE_TTL_MS = 120 * 1000;

// biome-ignore lint/suspicious/noControlCharactersInRegex: strip ANSI escape codes from CLI stdout
const ANSI_ESCAPE_RE = /\x1B\[[0-9;?]*[ -/]*[@-~]/g;

export function stripAnsi(raw: string): string {
  return raw.replace(ANSI_ESCAPE_RE, '');
}

/**
 * Extracts a normalized semver string (e.g. `0.177.4`, `2.1.340`, `2.5.1-beta.1`)
 * from CLI `--version` outputs or GitHub release tags (`rust-v0.177.4`, `v2.5.1`).
 */
export function extractSemverFromOutput(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = stripAnsi(raw).trim();
  if (!cleaned) return null;
  const match = /\b(?:rust-)?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/.exec(cleaned);
  return match?.[1] ?? null;
}

export function detectInstallMethod(
  client: HarnessClient,
  binaryPath: string | null,
  resolvedPath: string | null,
): HarnessInstallMethod {
  const combined = `${binaryPath ?? ''}\n${resolvedPath ?? ''}`.toLowerCase().replaceAll('\\', '/');
  if (!combined.trim()) return 'unknown';

  if (
    combined.includes('/.kimi-code/') ||
    combined.includes('/.minimax-code/') ||
    combined.includes('/.local/share/claude/') ||
    combined.includes('/.claude/') ||
    combined.includes('/.gemini/') ||
    combined.includes('/.omp/')
  ) {
    return 'native';
  }
  if (
    combined.includes('/opt/homebrew/') ||
    combined.includes('/cellar/') ||
    combined.includes('/homebrew/') ||
    combined.includes('/linuxbrew/')
  ) {
    return 'homebrew';
  }
  if (combined.includes('/.bun/') || combined.includes('/bun/install/global/')) {
    return 'bun';
  }
  if (combined.includes('/pnpm/') || combined.includes('/.local/share/pnpm/')) {
    return 'pnpm';
  }
  if (
    combined.includes('/.local/share/uv/') ||
    combined.includes('/uv/tools/') ||
    combined.includes('/pipx/') ||
    combined.includes('site-packages')
  ) {
    return 'uv';
  }
  if (
    combined.includes('/node_modules/') ||
    combined.includes('/appdata/roaming/npm/') ||
    combined.includes('/.nvm/') ||
    combined.includes('/.fnm/') ||
    combined.includes('/.volta/') ||
    combined.includes('/.asdf/installs/nodejs/') ||
    combined.includes('/.mise/installs/node/')
  ) {
    return 'npm';
  }
  if (client === 'pi') return 'npm';
  return 'native';
}

function isLegacyOpenCodePackage(
  resolvedPath: string | null,
  currentVersion: string | null,
): boolean {
  if (resolvedPath?.toLowerCase().includes('opencode-ai')) return true;
  if (currentVersion) {
    const major = Number.parseInt(currentVersion.split('.')[0] ?? '', 10);
    if (Number.isFinite(major) && major < 2 && resolvedPath?.toLowerCase().includes('node_modules')) {
      return true;
    }
  }
  return false;
}

export function buildHarnessUpdateCommand(
  client: HarnessClient,
  installMethod: HarnessInstallMethod,
  resolvedPath: string | null = null,
  currentVersion: string | null = null,
): string {
  switch (client) {
    case 'codex':
      if (installMethod === 'npm') return 'npm install -g @openai/codex@latest';
      if (installMethod === 'pnpm') return 'pnpm add -g @openai/codex@latest';
      if (installMethod === 'bun') return 'bun install -g @openai/codex@latest';
      if (installMethod === 'homebrew') return 'brew upgrade codex';
      return 'codex update';

    case 'claude':
      if (installMethod === 'npm') return 'npm install -g @anthropic-ai/claude-code@latest';
      if (installMethod === 'pnpm') return 'pnpm add -g @anthropic-ai/claude-code@latest';
      if (installMethod === 'bun') return 'bun install -g @anthropic-ai/claude-code@latest';
      if (installMethod === 'homebrew') {
        return 'brew upgrade --cask claude-code || brew upgrade claude-code';
      }
      return 'claude update';

    case 'agy':
      return 'agy update';

    case 'pi':
      if (installMethod === 'pnpm') return 'pnpm add -g @mariozechner/pi-coding-agent@latest';
      if (installMethod === 'bun') return 'bun install -g @mariozechner/pi-coding-agent@latest';
      return 'npm install -g @mariozechner/pi-coding-agent@latest';

    case 'opencode': {
      const pkg = isLegacyOpenCodePackage(resolvedPath, currentVersion)
        ? 'opencode-ai'
        : '@opencode/cli';
      if (installMethod === 'npm') return `npm install -g ${pkg}@latest`;
      if (installMethod === 'pnpm') return `pnpm add -g ${pkg}@latest`;
      if (installMethod === 'bun') return `bun install -g ${pkg}@latest`;
      if (installMethod === 'homebrew') {
        return 'brew upgrade anomalyco/tap/opencode-v2 || brew upgrade opencode';
      }
      return 'opencode upgrade';
    }

    case 'kimi':
      if (installMethod === 'uv') return 'uv tool upgrade kimi-cli';
      return 'kimi upgrade --yes';

    case 'omp':
      if (installMethod === 'bun') return 'bun install -g @oh-my-pi/pi-coding-agent@latest';
      if (installMethod === 'npm') return 'npm install -g @oh-my-pi/pi-coding-agent@latest';
      if (installMethod === 'pnpm') return 'pnpm add -g @oh-my-pi/pi-coding-agent@latest';
      if (installMethod === 'homebrew') {
        return 'brew upgrade can1357/tap/omp || brew upgrade omp';
      }
      return 'omp update';

    case 'mcode':
      if (installMethod === 'npm') return 'npm install -g @minimax-ai/code@latest';
      if (installMethod === 'pnpm') return 'pnpm add -g @minimax-ai/code@latest';
      if (installMethod === 'bun') return 'bun install -g @minimax-ai/code@latest';
      return 'curl -fsSL https://filecdn.minimax.chat/public/install.sh | bash';
  }
}

async function readBoundedStream(
  stream: ReadableStream<Uint8Array> | null | undefined,
  maxBytes: number,
): Promise<string> {
  if (!stream) return '';
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (total < maxBytes) {
        const remaining = maxBytes - total;
        if (value.byteLength <= remaining) {
          chunks.push(value);
          total += value.byteLength;
        } else {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
          truncated = true;
        }
      } else {
        truncated = true;
      }
    }
  } catch {
    // Ignore stream close races
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const decoded = new TextDecoder('utf-8', { fatal: false }).decode(merged);
  return truncated ? `${decoded}\n… (output truncated)` : decoded;
}

async function spawnBounded(
  argv: string[],
  options: { timeoutMs: number; env?: Record<string, string | undefined>; cwd?: string },
): Promise<ShellCommandResult> {
  let timedOut = false;
  let killEscalation: ReturnType<typeof setTimeout> | null = null;
  try {
    const proc = Bun.spawn(argv, {
      cwd: options.cwd,
      stdout: 'pipe',
      stderr: 'pipe',
      stdin: 'ignore',
      env: options.env,
    });
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        proc.kill('SIGTERM');
      } catch {
        // Ignore race
      }
      killEscalation = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          // Ignore race
        }
      }, 1500);
    }, options.timeoutMs);

    const [stdout, stderr, exitCode] = await Promise.all([
      readBoundedStream(proc.stdout, MAX_OUTPUT_BYTES),
      readBoundedStream(proc.stderr, MAX_OUTPUT_BYTES),
      proc.exited,
    ]);
    clearTimeout(timer);
    if (killEscalation) clearTimeout(killEscalation);
    return {
      ok: !timedOut && exitCode === 0,
      exitCode,
      stdout,
      stderr,
      timedOut,
    };
  } catch (err) {
    if (killEscalation) clearTimeout(killEscalation);
    return {
      ok: false,
      exitCode: null,
      stdout: '',
      stderr: err instanceof Error ? err.message : String(err),
      timedOut: false,
    };
  }
}

function buildLoginShellArgv(script: string): string[] {
  if (process.platform === 'win32') return [machineShell('local'), '-c', script];
  const shell = process.env.SHELL?.trim() || '';
  const home = homedir();
  const fallbackDirs = [
    join(home, '.local', 'bin'),
    join(home, '.kimi-code', 'bin'),
    join(home, '.bun', 'bin'),
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
  ].join(':');
  const ensurePathTail = `export PATH="$PATH:${fallbackDirs}"; ${script}`;

  if (/(^|\/)zsh$/.test(shell)) {
    return [
      shell,
      '-lc',
      `[ -f "$HOME/.zshrc" ] && source "$HOME/.zshrc" >/dev/null 2>&1 || true; ${ensurePathTail}`,
    ];
  }
  if (/(^|\/)bash$/.test(shell)) {
    return [
      shell,
      '-lc',
      `[ -f "$HOME/.bashrc" ] && source "$HOME/.bashrc" >/dev/null 2>&1 || true; ${ensurePathTail}`,
    ];
  }
  if (existsSync('/bin/zsh')) {
    return [
      '/bin/zsh',
      '-lc',
      `[ -f "$HOME/.zshrc" ] && source "$HOME/.zshrc" >/dev/null 2>&1 || true; ${ensurePathTail}`,
    ];
  }
  if (existsSync('/bin/bash')) {
    return [
      '/bin/bash',
      '-lc',
      `[ -f "$HOME/.bashrc" ] && source "$HOME/.bashrc" >/dev/null 2>&1 || true; ${ensurePathTail}`,
    ];
  }
  return [
    '/bin/sh',
    '-c',
    `[ -f "$HOME/.profile" ] && . "$HOME/.profile" >/dev/null 2>&1 || true; ${ensurePathTail}`,
  ];
}

function findExecutableInPath(binary: string, pathStr: string): string | null {
  if (process.platform === 'win32') return Bun.which(binary, { PATH: pathStr });
  const seen = new Set<string>();
  for (const dir of pathStr.split(':')) {
    const trimmed = dir.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    const candidate = join(trimmed, binary);
    try {
      accessSync(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // Not present or not executable
    }
  }
  return null;
}

export class HarnessUpdateService {
  private readonly cachePath: string;
  private readonly fetchFn: typeof fetch;
  private readonly probeLocalHarnessesFn?: () => Promise<Record<HarnessClient, LocalHarnessProbe>>;
  private readonly runUpdateCommandFn?: (
    command: string,
    client: HarnessClient,
  ) => Promise<ShellCommandResult>;
  private readonly onBeforeUpdate?: HarnessUpdateServiceOptions['onBeforeUpdate'];
  private readonly onAfterUpdate?: HarnessUpdateServiceOptions['onAfterUpdate'];
  private readonly onLocalVersionsProbed?: HarnessUpdateServiceOptions['onLocalVersionsProbed'];

  private upstreamCache: Partial<Record<HarnessClient, UpstreamCacheEntry>> = {};
  private localProbes = new Map<HarnessClient, LocalHarnessProbe>();
  private lastLocalProbeAt = 0;
  private cachedLoginPath: { value: string; fetchedAt: number } | null = null;
  private readonly updatingClients = new Set<HarnessClient>();
  private readonly lastUpdateOutputs = new Map<HarnessClient, { output: string; at: number }>();
  private warmPromise: Promise<void> | null = null;

  constructor(options: HarnessUpdateServiceOptions) {
    this.cachePath = join(options.muhoHome, 'harness-update-cache.json');
    this.fetchFn = options.fetchFn ?? fetch;
    this.probeLocalHarnessesFn = options.probeLocalHarnessesFn;
    this.runUpdateCommandFn = options.runUpdateCommandFn;
    this.onBeforeUpdate = options.onBeforeUpdate;
    this.onAfterUpdate = options.onAfterUpdate;
    this.onLocalVersionsProbed = options.onLocalVersionsProbed;
    this.loadCacheFromDisk();
  }

  private loadCacheFromDisk(): void {
    try {
      if (!existsSync(this.cachePath)) return;
      const raw = JSON.parse(readFileSync(this.cachePath, 'utf8')) as Partial<HarnessCacheFile>;
      if (raw && typeof raw === 'object' && raw.entries && typeof raw.entries === 'object') {
        for (const client of HARNESS_CLIENTS) {
          const item = raw.entries[client];
          if (
            item &&
            typeof item === 'object' &&
            typeof item.checkedAt === 'number' &&
            typeof item.packageKey === 'string'
          ) {
            this.upstreamCache[client] = {
              checkedAt: item.checkedAt,
              latestVersion: typeof item.latestVersion === 'string' ? item.latestVersion : null,
              source:
                item.source === 'npm' ||
                item.source === 'github' ||
                item.source === 'self_managed' ||
                item.source === 'none'
                  ? item.source
                  : 'none',
              packageKey: item.packageKey,
            };
          }
        }
      }
    } catch {
      // Ignore corrupt cache file
    }
  }

  private saveCacheToDisk(): void {
    try {
      const payload: HarnessCacheFile = { entries: this.upstreamCache };
      writeAtomicFile(this.cachePath, `${JSON.stringify(payload, null, 2)}\n`);
    } catch {
      // Best-effort persistence
    }
  }

  private async resolveLoginPath(force = false): Promise<string> {
    const now = Date.now();
    if (
      !force &&
      this.cachedLoginPath &&
      now - this.cachedLoginPath.fetchedAt < SHELL_PATH_CACHE_TTL_MS
    ) {
      return this.cachedLoginPath.value;
    }
    const home = homedir();
    const fallback = [
      process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      join(home, '.local', 'bin'),
      join(home, '.kimi-code', 'bin'),
      join(home, '.minimax-code', 'bin'),
      join(home, '.bun', 'bin'),
      ...(process.platform === 'win32' ? [] : ['/opt/homebrew/bin', '/usr/local/bin']),
    ]
      .filter(Boolean)
      .join(delimiter);

    if (process.platform === 'win32') return fallback;

    const res = await spawnBounded(buildLoginShellArgv('printf "%s" "$PATH"'), {
      timeoutMs: 4_000,
      env: { ...process.env, NO_COLOR: '1' },
    });
    const baseResolved = res.ok && res.stdout.trim() ? res.stdout.trim() : fallback;
    const mcodeBin = join(home, '.minimax-code', 'bin');
    const resolved = baseResolved.split(delimiter).includes(mcodeBin)
      ? baseResolved
      : `${baseResolved}${delimiter}${mcodeBin}`;
    this.cachedLoginPath = { value: resolved, fetchedAt: Date.now() };
    return resolved;
  }

  private async probeAllLocalHarnessesDefault(
    force = false,
  ): Promise<Record<HarnessClient, LocalHarnessProbe>> {
    const pathStr = await this.resolveLoginPath(force);
    const probeEnv = { ...process.env, PATH: pathStr, NO_COLOR: '1' };

    const entries = await Promise.all(
      HARNESS_CLIENTS.map(async (client): Promise<[HarnessClient, LocalHarnessProbe]> => {
        const spec = HARNESS_SPECS[client];
        const binaryPath = findExecutableInPath(spec.binary, pathStr);
        if (!binaryPath) {
          return [
            client,
            {
              client,
              installed: false,
              binaryPath: null,
              resolvedPath: null,
              installMethod: 'unknown',
              currentVersion: null,
              rawVersionOutput: null,
            },
          ];
        }
        let resolvedPath = binaryPath;
        try {
          resolvedPath = realpathSync(binaryPath);
        } catch {
          // Keep original path
        }
        const installMethod = detectInstallMethod(client, binaryPath, resolvedPath);
        const argv = process.platform === 'win32'
          ? windowsHarnessArgv([spec.binary, '--version'], pathStr)
          : [binaryPath, '--version'];
        const verRes = await spawnBounded(argv, {
          timeoutMs: PROBE_TIMEOUT_MS,
          env: probeEnv,
        });
        const combinedOut = `${verRes.stdout}\n${verRes.stderr}`.trim();
        const currentVersion = extractSemverFromOutput(combinedOut);
        return [
          client,
          {
            client,
            installed: true,
            binaryPath,
            resolvedPath,
            installMethod,
            currentVersion,
            rawVersionOutput: combinedOut ? stripAnsi(combinedOut).split('\n')[0] ?? null : null,
          },
        ];
      }),
    );

    return Object.fromEntries(entries) as Record<HarnessClient, LocalHarnessProbe>;
  }

  async probeLocalHarnesses(options?: {
    force?: boolean;
  }): Promise<Record<HarnessClient, LocalHarnessProbe>> {
    const now = Date.now();
    if (
      !options?.force &&
      this.localProbes.size === HARNESS_CLIENTS.length &&
      now - this.lastLocalProbeAt < LOCAL_PROBE_TTL_MS
    ) {
      return Object.fromEntries(this.localProbes.entries()) as Record<
        HarnessClient,
        LocalHarnessProbe
      >;
    }

    const result = this.probeLocalHarnessesFn
      ? await this.probeLocalHarnessesFn()
      : await this.probeAllLocalHarnessesDefault(Boolean(options?.force));

    const detectedVersions: Partial<Record<HarnessClient, string>> = {};
    for (const client of HARNESS_CLIENTS) {
      const probe = result[client];
      if (probe) {
        this.localProbes.set(client, probe);
        if (probe.installed && probe.currentVersion) {
          detectedVersions[client] = probe.currentVersion;
        }
      }
    }
    this.lastLocalProbeAt = Date.now();

    if (this.onLocalVersionsProbed && Object.keys(detectedVersions).length > 0) {
      await Promise.resolve(this.onLocalVersionsProbed(detectedVersions)).catch(() => {});
    }

    return result;
  }

  /** Non-blocking startup warm-up so node launches & mission responses immediately know local versions. */
  warmLocalVersions(): Promise<void> {
    if (this.localProbes.size === HARNESS_CLIENTS.length) {
      return Promise.resolve();
    }
    if (!this.warmPromise) {
      this.warmPromise = this.probeLocalHarnesses({ force: false })
        .then(() => {})
        .catch(() => {})
        .finally(() => {
          this.warmPromise = null;
        });
    }
    return this.warmPromise;
  }

  getCachedInstalledVersion(client: HarnessClient): string | null {
    const probe = this.localProbes.get(client);
    return probe?.installed ? probe.currentVersion : null;
  }

  getCachedLatestVersion(client: HarnessClient): string | null {
    return this.upstreamCache[client]?.latestVersion ?? null;
  }

  async getInstalledVersion(client: HarnessClient): Promise<string | null> {
    if (this.localProbes.size < HARNESS_CLIENTS.length) {
      await this.warmLocalVersions();
    }
    return this.getCachedInstalledVersion(client);
  }

  private async fetchNpmLatest(pkgName: string): Promise<string | null> {
    const url = `https://registry.npmjs.org/${pkgName}/latest`;
    const res = await this.fetchFn(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} querying npm ${pkgName}`);
    }
    const json = (await res.json()) as { version?: unknown };
    if (typeof json?.version === 'string' && json.version.trim()) {
      return extractSemverFromOutput(json.version) ?? json.version.trim();
    }
    return null;
  }

  private async fetchGithubLatest(repo: string): Promise<string | null> {
    const url = `https://api.github.com/repos/${repo}/releases/latest`;
    const res = await this.fetchFn(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'muho-harness-updater',
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} querying GitHub ${repo}`);
    }
    const json = (await res.json()) as { tag_name?: unknown };
    if (typeof json?.tag_name === 'string' && json.tag_name.trim()) {
      return extractSemverFromOutput(json.tag_name);
    }
    return null;
  }

  private resolveUpstreamTarget(
    client: HarnessClient,
    probe: LocalHarnessProbe,
  ): {
    source: HarnessVersionCheckSource;
    npmPackage: string | null;
    githubRepo: string | null;
    packageKey: string;
  } {
    const spec = HARNESS_SPECS[client];
    if (client === 'opencode') {
      const legacy = isLegacyOpenCodePackage(probe.resolvedPath, probe.currentVersion);
      const pkg = legacy ? 'opencode-ai' : '@opencode/cli';
      return {
        source: 'npm',
        npmPackage: pkg,
        githubRepo: legacy ? null : spec.githubRepo,
        packageKey: `npm:${pkg}`,
      };
    }
    if (client === 'kimi') {
      if (probe.installMethod === 'uv') {
        return {
          source: 'github',
          npmPackage: null,
          githubRepo: spec.githubRepo,
          packageKey: `gh:${spec.githubRepo}`,
        };
      }
      return {
        source: 'self_managed',
        npmPackage: null,
        githubRepo: null,
        packageKey: 'self_managed:kimi-code',
      };
    }
    if (spec.npmPackage) {
      return {
        source: 'npm',
        npmPackage: spec.npmPackage,
        githubRepo: spec.githubRepo,
        packageKey: `npm:${spec.npmPackage}`,
      };
    }
    return {
      source: 'self_managed',
      npmPackage: null,
      githubRepo: null,
      packageKey: `self_managed:${client}`,
    };
  }

  private async checkUpstreamVersion(
    client: HarnessClient,
    probe: LocalHarnessProbe,
    force: boolean,
  ): Promise<{
    latestVersion: string | null;
    source: HarnessVersionCheckSource;
    error: string | null;
  }> {
    if (!probe.installed) {
      const cached = this.upstreamCache[client];
      return {
        latestVersion: cached?.latestVersion ?? null,
        source: cached?.source ?? (HARNESS_SPECS[client].npmPackage ? 'npm' : 'self_managed'),
        error: null,
      };
    }

    const target = this.resolveUpstreamTarget(client, probe);
    if (target.source === 'self_managed' || target.source === 'none') {
      return {
        latestVersion: null,
        source: target.source,
        error: null,
      };
    }

    const now = Date.now();
    const cached = this.upstreamCache[client];
    if (
      !force &&
      cached &&
      cached.packageKey === target.packageKey &&
      cached.latestVersion &&
      now - cached.checkedAt < UPSTREAM_CACHE_TTL_MS
    ) {
      return {
        latestVersion: cached.latestVersion,
        source: cached.source,
        error: null,
      };
    }

    let latestVersion: string | null = null;
    let usedSource: HarnessVersionCheckSource = target.source;
    let error: string | null = null;

    if (target.npmPackage) {
      try {
        latestVersion = await this.fetchNpmLatest(target.npmPackage);
        usedSource = 'npm';
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
    }

    if (!latestVersion && target.githubRepo) {
      try {
        latestVersion = await this.fetchGithubLatest(target.githubRepo);
        usedSource = 'github';
        error = null;
      } catch (err) {
        if (!error) error = err instanceof Error ? err.message : String(err);
      }
    }

    if (latestVersion) {
      this.upstreamCache[client] = {
        checkedAt: Date.now(),
        latestVersion,
        source: usedSource,
        packageKey: target.packageKey,
      };
      this.saveCacheToDisk();
    } else if (cached && cached.packageKey === target.packageKey && cached.latestVersion) {
      latestVersion = cached.latestVersion;
    }

    return { latestVersion, source: usedSource, error };
  }

  private buildEntry(
    client: HarnessClient,
    probe: LocalHarnessProbe,
    upstream: {
      latestVersion: string | null;
      source: HarnessVersionCheckSource;
      error: string | null;
    },
    runtimeInfo?: {
      runningNodeCount?: number;
      staleNodes?: StaleHarnessNodeRef[];
    },
  ): HarnessUpdateEntry {
    const spec = HARNESS_SPECS[client];
    const updateCommand = buildHarnessUpdateCommand(
      client,
      probe.installMethod,
      probe.resolvedPath,
      probe.currentVersion,
    );
    const updateAvailable = Boolean(
      probe.installed &&
        probe.currentVersion &&
        upstream.latestVersion &&
        isNewerSemver(upstream.latestVersion, probe.currentVersion),
    );
    const lastUp = this.lastUpdateOutputs.get(client);
    return {
      client,
      displayName: spec.displayName,
      binary: spec.binary,
      installed: probe.installed,
      binaryPath: probe.binaryPath,
      resolvedPath: probe.resolvedPath,
      installMethod: probe.installMethod,
      currentVersion: probe.currentVersion,
      latestVersion: upstream.latestVersion,
      versionCheckSource: upstream.source,
      updateAvailable,
      canAutoUpdate: probe.installed,
      updateCommand,
      installCommand: spec.installCommand,
      updating: this.updatingClients.has(client),
      runningNodeCount: runtimeInfo?.runningNodeCount ?? 0,
      staleNodes: runtimeInfo?.staleNodes ?? [],
      lastUpdateOutput: lastUp?.output ?? null,
      lastUpdatedAt: lastUp?.at ?? null,
      error: upstream.error,
    };
  }

  async checkForUpdates(options?: {
    force?: boolean;
    runtimeByClient?: Partial<
      Record<HarnessClient, { runningNodeCount: number; staleNodes: StaleHarnessNodeRef[] }>
    >;
  }): Promise<HarnessUpdateCheckResult> {
    const force = Boolean(options?.force);
    const probes = await this.probeLocalHarnesses({ force });

    const upstreamResults = await Promise.all(
      HARNESS_CLIENTS.map(async (client) => {
        const probe = probes[client];
        const up = await this.checkUpstreamVersion(client, probe, force);
        return [client, up] as const;
      }),
    );
    const upstreamMap = Object.fromEntries(upstreamResults) as Record<
      HarnessClient,
      { latestVersion: string | null; source: HarnessVersionCheckSource; error: string | null }
    >;

    const harnesses = HARNESS_CLIENTS.map((client) =>
      this.buildEntry(client, probes[client], upstreamMap[client], options?.runtimeByClient?.[client]),
    );

    const updateAvailableCount = harnesses.filter((h) => h.updateAvailable).length;
    const staleNodeCount = harnesses.reduce((sum, h) => sum + h.staleNodes.length, 0);

    return {
      checkedAt: Date.now(),
      harnesses,
      updateAvailableCount,
      staleNodeCount,
    };
  }

  async updateHarness(
    client: HarnessClient,
    options?: {
      resolveRuntimeAfter?: () =>
        | Promise<{ runningNodeCount: number; staleNodes: StaleHarnessNodeRef[] }>
        | { runningNodeCount: number; staleNodes: StaleHarnessNodeRef[] };
    },
  ): Promise<HarnessUpdateApplyResult> {
    if (this.updatingClients.has(client)) {
      throw new Error(`Harness "${client}" update is already in progress`);
    }

    const probesBefore = await this.probeLocalHarnesses({ force: true });
    const before = probesBefore[client];
    if (!before?.installed) {
      throw new Error(`Harness "${client}" is not installed on this machine`);
    }

    const previousVersion = before.currentVersion;
    const command = buildHarnessUpdateCommand(
      client,
      before.installMethod,
      before.resolvedPath,
      before.currentVersion,
    );

    this.updatingClients.add(client);
    try {
      if (this.onBeforeUpdate) {
        await Promise.resolve(this.onBeforeUpdate(client, previousVersion));
      }

      const cmdRes = this.runUpdateCommandFn
        ? await this.runUpdateCommandFn(command, client)
        : await spawnBounded(buildLoginShellArgv(command), {
            timeoutMs: UPDATE_TIMEOUT_MS,
            env: {
              ...process.env,
              NO_COLOR: '1',
              CI: '1',
              npm_config_yes: 'true',
            },
          });

      const combinedOutput = stripAnsi(
        [cmdRes.stdout.trim(), cmdRes.stderr.trim()].filter(Boolean).join('\n'),
      ).trim();

      // Re-probe local binaries unconditionally after update attempt
      this.cachedLoginPath = null;
      const probesAfter = await this.probeLocalHarnesses({ force: true });
      const after = probesAfter[client];
      const currentVersion = after?.currentVersion ?? previousVersion;

      const updated = Boolean(
        currentVersion &&
          (!previousVersion || isNewerSemver(currentVersion, previousVersion)),
      );

      let error: string | null = null;
      if (cmdRes.timedOut) {
        error = `更新命令超时（${Math.round(UPDATE_TIMEOUT_MS / 1000)}s）：${command}`;
      } else if (!cmdRes.ok) {
        const lastLine = combinedOutput.split('\n').filter(Boolean).slice(-3).join(' · ');
        error = lastLine || `命令退出码 ${cmdRes.exitCode ?? 'unknown'}`;
      }

      this.lastUpdateOutputs.set(client, {
        output: combinedOutput || (cmdRes.ok ? 'Completed' : error ?? 'Failed'),
        at: Date.now(),
      });

      if (this.onAfterUpdate) {
        await Promise.resolve(
          this.onAfterUpdate({
            client,
            previousVersion,
            currentVersion,
            updated,
          }),
        ).catch(() => {});
      }

      const upstream = await this.checkUpstreamVersion(client, after, false);
      const runtimeAfter = options?.resolveRuntimeAfter
        ? await Promise.resolve(options.resolveRuntimeAfter())
        : undefined;
      const entry = this.buildEntry(client, after, upstream, runtimeAfter);

      return {
        ok: cmdRes.ok && !cmdRes.timedOut,
        client,
        previousVersion,
        currentVersion,
        updated,
        command,
        output: combinedOutput,
        error,
        entry,
      };
    } finally {
      this.updatingClients.delete(client);
    }
  }
}
