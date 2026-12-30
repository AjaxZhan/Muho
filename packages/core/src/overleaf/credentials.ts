import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { redactSecrets } from '../storage/redact.ts';
import type {
  OverleafAccountIdentity,
  OverleafCredentialInput,
  OverleafCredentialScope,
  OverleafCredentialSource,
  SanitizedOverleafAccount,
} from './types.ts';

export const DEFAULT_OVERLEAF_COOKIE_NAME = 'overleaf_session2';
export const KNOWN_OVERLEAF_COOKIE_NAMES = [
  'overleaf_session2',
  'overleaf.sid',
  'sharelatex.sid',
] as const;

const OVERLEAF_REDACTION_PATTERNS: Array<[RegExp, string]> = [
  [/\b(overleaf_session2|overleaf\.sid|sharelatex\.sid)=([^;\s"'`]+)/gi, '$1=[REDACTED]'],
  [/\b(OVERLEAF_SESSION|OVERLEAF_PASSWORD)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'`]+)/g, '$1=[REDACTED]'],
  [
    /(["']?(?:sessionCookie|overleaf_session2|overleaf\.sid|csrf)["']?\s*:\s*["'])[^"']+(["'])/gi,
    '$1[REDACTED]$2',
  ],
  [/(X-Csrf-Token\s*:\s*)([^\r\n]+)/gi, '$1[REDACTED]'],
  [/(Cookie\s*:\s*)([^\r\n]+)/gi, '$1[REDACTED]'],
];

export function redactOverleafSecrets(input: string): string {
  let out = redactSecrets(input);
  for (const [pattern, replacement] of OVERLEAF_REDACTION_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export function maskOverleafCookie(value: string): string {
  if (!value) return '[EMPTY]';
  if (value.length < 12) return `**** (${value.length} chars)`;
  return `****${value.slice(-4)} (${value.length} chars)`;
}

export function parseOverleafCookieInput(
  raw: string,
  cookieName: string = DEFAULT_OVERLEAF_COOKIE_NAME,
): string {
  let value = raw.trim().replace(/^cookie:\s*/i, '');
  if (value.includes(';') || value.startsWith(`${cookieName}=`)) {
    const pair = value
      .split(';')
      .map((entry) => entry.trim())
      .find((entry) => entry.startsWith(`${cookieName}=`));
    if (pair) {
      value = pair.slice(cookieName.length + 1);
    }
  }
  value = value.trim();
  if (value.length >= 2 && /^(["']).*\1$/.test(value)) {
    value = value.slice(1, -1);
  }
  return value.trim();
}

export function computeAccountFingerprint(
  instanceUrl: string,
  identity: OverleafAccountIdentity,
  cookieValue?: string,
): string {
  const basis = identity.accountUserId
    ? `uid:${identity.accountUserId}`
    : identity.accountEmail
      ? `email:${identity.accountEmail.trim().toLowerCase()}`
      : `cookie:${cookieValue ?? 'unknown'}`;
  return createHash('sha256')
    .update(`${instanceUrl.toLowerCase()}|${basis}`)
    .digest('hex')
    .slice(0, 16);
}

export function accountsMatch(
  expected: OverleafAccountIdentity,
  actual: OverleafAccountIdentity,
): boolean {
  if (expected.accountUserId && actual.accountUserId) {
    return expected.accountUserId === actual.accountUserId;
  }
  if (expected.accountEmail && actual.accountEmail) {
    return expected.accountEmail.trim().toLowerCase() === actual.accountEmail.trim().toLowerCase();
  }
  // If expected specifies an identity field that actual completely lacks, treat as mismatch to fail closed.
  if (expected.accountUserId || expected.accountEmail) {
    return false;
  }
  return true;
}

export function buildSanitizedAccount(params: {
  instanceUrl: string;
  accountEmail: string | null;
  accountUserId: string | null;
  credential: OverleafCredentialInput;
  configModeOctal?: string | null;
  plaintextRiskNote?: string | null;
}): SanitizedOverleafAccount {
  const cookieName = params.credential.cookieName || DEFAULT_OVERLEAF_COOKIE_NAME;
  return {
    instanceUrl: params.instanceUrl,
    accountEmail: params.accountEmail,
    accountUserId: params.accountUserId,
    accountFingerprint: computeAccountFingerprint(
      params.instanceUrl,
      { accountEmail: params.accountEmail, accountUserId: params.accountUserId },
      params.credential.cookie,
    ),
    maskedCookie: maskOverleafCookie(params.credential.cookie),
    cookieName,
    credentialSource: params.credential.source,
    configPath: params.credential.configPath ?? null,
    configModeOctal: params.configModeOctal ?? null,
    plaintextRiskNote: params.plaintextRiskNote ?? null,
  };
}

export interface InspectOlcliCredentialsOptions {
  /**
   * Explicit path to an `olcli` config.json file.
   * Tests MUST provide an isolated path so the real user's olcli config is never read.
   */
  configPath?: string;
  /**
   * Explicit directory to check for `.olauth`.
   */
  olAuthDir?: string;
  /**
   * Explicit environment map (defaults to `{}` when `allowProcessEnv` is false so tests stay isolated).
   */
  env?: Record<string, string | undefined>;
  /**
   * When true, falls back to standard OS olcli config location and `process.env`.
   * Defaults to false so callers opt in explicitly.
   */
  allowDefaultHostPaths?: boolean;
  platform?: NodeJS.Platform;
  homeDir?: string;
}

export interface ExistingOlcliCredentialDiscovery {
  found: boolean;
  credential: OverleafCredentialInput | null;
  maskedCookie: string | null;
  source: OverleafCredentialSource | null;
  configPath: string | null;
  configModeOctal: string | null;
  parentDirModeOctal: string | null;
  instanceUrlHint: string | null;
  cookieName: string;
  plaintextRiskNote: string | null;
  parseError: string | null;
}

export function defaultOlcliConfigPath(
  platform: NodeJS.Platform = process.platform,
  homeDir: string = homedir(),
  env: Record<string, string | undefined> = process.env,
): string {
  if (platform === 'darwin') {
    return join(homeDir, 'Library', 'Preferences', 'olcli-nodejs', 'config.json');
  }
  if (platform === 'win32') {
    const appData = env.APPDATA || join(homeDir, 'AppData', 'Roaming');
    return join(appData, 'olcli-nodejs', 'Config', 'config.json');
  }
  const xdg = env.XDG_CONFIG_HOME || join(homeDir, '.config');
  return join(xdg, 'olcli-nodejs', 'config.json');
}

function formatOctalMode(mode: number): string {
  return `0${(mode & 0o777).toString(8).padStart(3, '0')}`;
}

function describePlaintextRisk(
  source: OverleafCredentialSource,
  fileModeOctal: string | null,
  parentModeOctal: string | null,
): string {
  const modeInfo = fileModeOctal
    ? `file mode ${fileModeOctal}${parentModeOctal ? `, parent dir ${parentModeOctal}` : ''}`
    : 'process environment';
  if (source === 'existing_olcli_config' || source === 'existing_olauth') {
    const worldOrGroup =
      fileModeOctal && Number.parseInt(fileModeOctal, 8) & 0o077
        ? 'World/group-readable plaintext olcli config; '
        : 'Plaintext olcli config; ';
    return `${worldOrGroup}${modeInfo}. Any Agent running under the same OS user can read plaintext files regardless of 0600—prefer OS keychain or an isolated OS identity for stronger isolation.`;
  }
  return `Credential sourced from ${modeInfo}. Never forward into Agent environments, Mission files, or logs.`;
}

/**
 * Read-only discovery of existing `olcli` session credentials (precedence:
 * `OVERLEAF_SESSION` -> `.olauth` -> `olcli-nodejs/config.json`).
 *
 * Strictly distinguishes ENOENT from corrupt JSON (never modifies or wipes files).
 */
export function inspectExistingOlcliCredentials(
  options: InspectOlcliCredentialsOptions = {},
): ExistingOlcliCredentialDiscovery {
  const env = options.env ?? (options.allowDefaultHostPaths ? process.env : {});
  const configPath =
    options.configPath ??
    (options.allowDefaultHostPaths
      ? defaultOlcliConfigPath(options.platform, options.homeDir, env)
      : undefined);

  let instanceUrlHint: string | null = env.OVERLEAF_BASE_URL?.trim() || null;
  let cookieName = env.OVERLEAF_COOKIE_NAME?.trim() || DEFAULT_OVERLEAF_COOKIE_NAME;
  let configModeOctal: string | null = null;
  let parentDirModeOctal: string | null = null;
  let configParsed: Record<string, unknown> | null = null;
  let parseError: string | null = null;

  if (configPath) {
    try {
      const lstat = lstatSync(configPath);
      if (lstat.isSymbolicLink()) {
        parseError = 'Refusing to read symlinked olcli config file.';
      } else if (lstat.isFile()) {
        configModeOctal = formatOctalMode(lstat.mode);
        try {
          parentDirModeOctal = formatOctalMode(statSync(dirname(configPath)).mode);
        } catch {
          parentDirModeOctal = null;
        }
        const raw = readFileSync(configPath, 'utf8');
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          parseError = 'Existing olcli config is not a JSON object.';
        } else {
          configParsed = parsed as Record<string, unknown>;
          if (
            !instanceUrlHint &&
            typeof configParsed.baseUrl === 'string' &&
            configParsed.baseUrl.trim()
          ) {
            instanceUrlHint = configParsed.baseUrl.trim();
          }
          if (
            !env.OVERLEAF_COOKIE_NAME &&
            typeof configParsed.sessionCookieName === 'string' &&
            configParsed.sessionCookieName.trim()
          ) {
            cookieName = configParsed.sessionCookieName.trim();
          }
        }
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'ENOENT') {
        parseError = 'Failed to read or parse existing olcli config.';
      }
    }
  }

  // 1. OVERLEAF_SESSION environment variable
  const envSession = env.OVERLEAF_SESSION?.trim();
  if (envSession) {
    const cleaned = parseOverleafCookieInput(envSession, cookieName);
    if (cleaned) {
      return {
        found: true,
        credential: { cookie: cleaned, cookieName, source: 'env', configPath: null },
        maskedCookie: maskOverleafCookie(cleaned),
        source: 'env',
        configPath: null,
        configModeOctal: null,
        parentDirModeOctal: null,
        instanceUrlHint,
        cookieName,
        plaintextRiskNote: describePlaintextRisk('env', null, null),
        parseError,
      };
    }
  }

  // 2. .olauth in explicit directory
  if (options.olAuthDir) {
    const olAuthPath = join(options.olAuthDir, '.olauth');
    try {
      const lstat = lstatSync(olAuthPath);
      if (!lstat.isSymbolicLink() && lstat.isFile()) {
        const modeOctal = formatOctalMode(lstat.mode);
        let parentOctal: string | null = null;
        try {
          parentOctal = formatOctalMode(statSync(options.olAuthDir).mode);
        } catch {
          parentOctal = null;
        }
        const raw = readFileSync(olAuthPath, 'utf8').trim();
        const cleaned = parseOverleafCookieInput(raw, cookieName);
        if (cleaned) {
          return {
            found: true,
            credential: {
              cookie: cleaned,
              cookieName,
              source: 'existing_olauth',
              configPath: olAuthPath,
            },
            maskedCookie: maskOverleafCookie(cleaned),
            source: 'existing_olauth',
            configPath: olAuthPath,
            configModeOctal: modeOctal,
            parentDirModeOctal: parentOctal,
            instanceUrlHint,
            cookieName,
            plaintextRiskNote: describePlaintextRisk('existing_olauth', modeOctal, parentOctal),
            parseError,
          };
        }
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'ENOENT') {
        parseError = `Failed to read .olauth: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
  }

  // 3. olcli-nodejs/config.json
  const storedCookie =
    configParsed && typeof configParsed.sessionCookie === 'string'
      ? configParsed.sessionCookie.trim()
      : '';
  if (storedCookie) {
    return {
      found: true,
      credential: {
        cookie: storedCookie,
        cookieName,
        source: 'existing_olcli_config',
        configPath: configPath ?? null,
      },
      maskedCookie: maskOverleafCookie(storedCookie),
      source: 'existing_olcli_config',
      configPath: configPath ?? null,
      configModeOctal,
      parentDirModeOctal,
      instanceUrlHint,
      cookieName,
      plaintextRiskNote: describePlaintextRisk(
        'existing_olcli_config',
        configModeOctal,
        parentDirModeOctal,
      ),
      parseError,
    };
  }

  return {
    found: false,
    credential: null,
    maskedCookie: null,
    source: null,
    configPath: configPath ?? null,
    configModeOctal,
    parentDirModeOctal,
    instanceUrlHint,
    cookieName,
    plaintextRiskNote: null,
    parseError,
  };
}

export interface StoredOverleafSecret {
  machine: string;
  instanceUrl: string;
  accountKey: string;
  cookieName: string;
  cookie: string;
  accountEmail: string | null;
  accountUserId: string | null;
  updatedAt: string;
}

export interface OverleafSecretBackend {
  readAll(): Promise<Record<string, StoredOverleafSecret>>;
  writeAll(records: Record<string, StoredOverleafSecret>): Promise<void>;
  readonly kind: 'keyring' | 'file';
  readonly storagePath: string | null;
}

export function credentialScopeKey(scope: OverleafCredentialScope): string {
  const machine = scope.machine.trim();
  const instance = scope.instanceUrl.trim().replace(/\/+$/, '').toLowerCase();
  const account = (scope.accountKey ?? 'default').trim().toLowerCase();
  return `${machine}::${instance}::${account}`;
}

/**
 * Isolated file-backed secret store obeying Muho disk safety rules
 * (docs/LESSONS_LEARNED.md §2.1 & §2.2):
 * - Private 0700 directory
 * - Exclusive temp file (O_CREAT | O_EXCL, 0600) + fsync + atomic rename (never follows symlinks)
 * - Strictly distinguishes ENOENT from corrupt JSON (never silently overwrites corrupt files with `{}`)
 * - In-process write serialization lock
 */
export class AtomicFileSecretBackend implements OverleafSecretBackend {
  readonly kind = 'file' as const;
  readonly storagePath: string;
  private lock: Promise<void> = Promise.resolve();

  constructor(storagePath: string) {
    this.storagePath = resolve(storagePath);
  }

  async readAll(): Promise<Record<string, StoredOverleafSecret>> {
    let fd: number;
    try {
      if (
        !lstatSync(dirname(this.storagePath)).isDirectory() ||
        !lstatSync(this.storagePath).isFile()
      ) {
        throw new Error('Expected a regular file inside a private directory.');
      }
      fd = openSync(this.storagePath, constants.O_RDONLY | constants.O_NOFOLLOW);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') return {};
      throw new Error(
        `Unable to open Overleaf credential store (${code ?? 'error'}). Refusing to reset.`,
      );
    }
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile()) {
        throw new Error('Overleaf credential store path is not a regular file.');
      }
      const raw = readFileSync(fd, 'utf8');
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new Error('Invalid credential store JSON. Original file preserved.');
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Overleaf credential store JSON is malformed; refusing to overwrite.');
      }
      const container = parsed as { version?: unknown; records?: unknown };
      if (
        container.version !== 1 ||
        !container.records ||
        typeof container.records !== 'object' ||
        Array.isArray(container.records)
      ) {
        throw new Error('Overleaf credential store schema is corrupted; refusing to overwrite.');
      }
      return container.records as Record<string, StoredOverleafSecret>;
    } finally {
      closeSync(fd);
    }
  }

  async writeAll(records: Record<string, StoredOverleafSecret>): Promise<void> {
    const run = this.lock.then(async () => {
      const dir = dirname(this.storagePath);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const parent = lstatSync(dir);
      if (!parent.isDirectory() || (process.platform !== 'win32' && parent.mode & 0o077)) {
        throw new Error('Overleaf credential storage requires a private directory (0700).');
      }

      // Refuse to clobber a symlink at the destination path.
      try {
        const existing = lstatSync(this.storagePath);
        if (existing.isSymbolicLink()) {
          throw new Error('Refusing to overwrite symlinked Overleaf credential store.');
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          throw err;
        }
      }

      const payload = JSON.stringify({ version: 1, records }, null, 2);
      const tmpPath = join(
        dir,
        `.overleaf-creds-${process.pid}-${randomBytes(8).toString('hex')}.tmp`,
      );
      let fd: number | null = null;
      let created = false;
      try {
        fd = openSync(tmpPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
        created = true;
        try {
          fchmodSync(fd, 0o600);
        } catch {
          // Ignore on Windows
        }
        writeFileSync(fd, payload, 'utf8');
        fsyncSync(fd);
        closeSync(fd);
        fd = null;
        renameSync(tmpPath, this.storagePath);
      } catch (err) {
        if (fd !== null) {
          try {
            closeSync(fd);
          } catch {
            // ignore
          }
        }
        try {
          if (created) unlinkSync(tmpPath);
        } catch {
          // ignore
        }
        throw err;
      }
    });
    this.lock = run.catch(() => undefined);
    await run;
  }
}

export class OverleafCredentialStore {
  private readonly backend: OverleafSecretBackend;
  private static readonly mutations = new Map<string | OverleafSecretBackend, Promise<void>>();

  private async mutate(operation: () => Promise<void>): Promise<void> {
    const key = this.backend.storagePath ?? this.backend;
    const queues = OverleafCredentialStore.mutations;
    const pending = (queues.get(key) ?? Promise.resolve()).then(operation);
    const next = pending.catch(() => undefined);
    queues.set(key, next);
    try {
      await pending;
    } finally {
      if (queues.get(key) === next) queues.delete(key);
    }
  }

  constructor(backend: OverleafSecretBackend) {
    this.backend = backend;
  }

  static fromFile(storagePath: string): OverleafCredentialStore {
    return new OverleafCredentialStore(new AtomicFileSecretBackend(storagePath));
  }

  get storageKind(): 'keyring' | 'file' {
    return this.backend.kind;
  }

  get storagePath(): string | null {
    return this.backend.storagePath;
  }

  async get(scope: OverleafCredentialScope): Promise<StoredOverleafSecret | null> {
    const records = await this.backend.readAll();
    return records[credentialScopeKey(scope)] ?? null;
  }

  async set(
    scope: OverleafCredentialScope,
    data: {
      cookie: string;
      cookieName?: string;
      accountEmail?: string | null;
      accountUserId?: string | null;
    },
  ): Promise<void> {
    await this.mutate(async () => {
      const records = await this.backend.readAll();
      const key = credentialScopeKey(scope);
      records[key] = {
        machine: scope.machine.trim(),
        instanceUrl: scope.instanceUrl.trim().replace(/\/+$/, '').toLowerCase(),
        accountKey: (scope.accountKey ?? 'default').trim().toLowerCase(),
        cookieName: data.cookieName || DEFAULT_OVERLEAF_COOKIE_NAME,
        cookie: data.cookie,
        accountEmail: data.accountEmail ?? null,
        accountUserId: data.accountUserId ?? null,
        updatedAt: new Date().toISOString(),
      };
      await this.backend.writeAll(records);
    });
  }

  async delete(scope: OverleafCredentialScope): Promise<boolean> {
    let existed = false;
    await this.mutate(async () => {
      const records = await this.backend.readAll();
      const key = credentialScopeKey(scope);
      if (!(key in records)) return;
      delete records[key];
      existed = true;
      await this.backend.writeAll(records);
    });
    return existed;
  }

  async listSanitized(filter?: {
    machine?: string;
    instanceUrl?: string;
  }): Promise<SanitizedOverleafAccount[]> {
    const records = await this.backend.readAll();
    const results: SanitizedOverleafAccount[] = [];
    for (const rec of Object.values(records)) {
      if (filter?.machine && rec.machine !== filter.machine) continue;
      if (
        filter?.instanceUrl &&
        rec.instanceUrl !== filter.instanceUrl.trim().replace(/\/+$/, '').toLowerCase()
      ) {
        continue;
      }
      results.push(
        buildSanitizedAccount({
          instanceUrl: rec.instanceUrl,
          accountEmail: rec.accountEmail,
          accountUserId: rec.accountUserId,
          credential: {
            cookie: rec.cookie,
            cookieName: rec.cookieName,
            source: 'muho_store',
            configPath: this.backend.storagePath,
          },
          configModeOctal: this.backend.kind === 'file' ? '0600' : null,
          plaintextRiskNote:
            this.backend.kind === 'file'
              ? 'Stored in private 0600 Muho credential file. Prefer OS keychain or a separate OS user when untrusted Agents run on the same host.'
              : null,
        }),
      );
    }
    return results;
  }
}
