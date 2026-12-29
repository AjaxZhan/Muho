import type { Database } from 'bun:sqlite';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import type { ClientTokenInfo, PairingPayload } from '@muho/shared';
import { writeAtomicFile } from '../storage/mission-store.ts';
import { PairingPayloadSchema } from '@muho/shared';

export interface AuthSecrets {
  uiToken: string;
  cookieSecret: string;
  superagentToken: string;
  createdAt: number;
}

export interface DaemonRuntimeInfo {
  pid: number;
  host: string;
  port: number;
  url: string;
  publicUrl?: string;
  token: string;
  bootstrapCode: string;
  startedAt: number;
}

export interface NodeTokenIdentity {
  missionId: string;
  nodeId: string;
  generation: number;
  token: string;
  issuedAt: number;
}

export interface OperatorAuthDetail {
  mode: 'bearer' | 'cookie';
  tokenId: string | null;
  isLegacyMaster: boolean;
  role: 'operator' | 'superagent';
}

export interface PairingSessionResult {
  code: string;
  pairingUri: string;
  expiresAt: number;
}

export type ConsumePairingResult =
  | {
      ok: true;
      tokenId: string;
      token: string;
      record: ClientTokenInfo;
    }
  | {
      ok: false;
      status: 400 | 401 | 403 | 429;
      kind: 'invalid_argument' | 'unauthorized' | 'forbidden' | 'rate_limited';
      message: string;
    };

interface ActivePairingEntry {
  code: string;
  expiresAt: number;
  failedAttempts: number;
}

interface StoredClientTokenRow {
  id: string;
  name: string;
  client_machine_id: string | null;
  token_hash: string;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.byteLength !== bufB.byteLength) return false;
  return timingSafeEqual(bufA, bufB);
}

export function hashClientToken(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function encodePairingUri(payload: PairingPayload): string {
  const valid = PairingPayloadSchema.parse(payload);
  const encoded = Buffer.from(JSON.stringify(valid), 'utf8').toString('base64url');
  return `muho-pair://${encoded}`;
}

export function parsePairingUri(raw: string): PairingPayload {
  const trimmed = raw.trim();
  const prefix = 'muho-pair://';
  if (!trimmed.startsWith(prefix)) {
    throw new Error('Pairing string must start with muho-pair://');
  }
  const encoded = trimmed.slice(prefix.length).trim();
  if (!encoded) {
    throw new Error('Empty muho-pair payload');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    throw new Error('Malformed base64url JSON in muho-pair:// string');
  }
  return PairingPayloadSchema.parse(parsed);
}

export function isLoopbackOrTailscaleHost(hostRaw: string): boolean {
  const host = hostRaw
    .trim()
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
  if (!host) return false;
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return true;
  if (host.startsWith('127.')) return true;
  // Tailscale MagicDNS suffix or CGNAT 100.64.0.0/10 (100.64.0.0 - 100.127.255.255)
  if (host.endsWith('.ts.net')) return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const a = Number.parseInt(ipv4[1], 10);
    const b = Number.parseInt(ipv4[2], 10);
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

export function normalizeIpAddress(raw: string | null | undefined): string {
  const s = (raw ?? '')
    .trim()
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
  if (s.startsWith('::ffff:')) return s.slice('::ffff:'.length);
  return s;
}

export function isLoopbackIp(raw: string | null | undefined): boolean {
  const ip = normalizeIpAddress(raw);
  return ip === '127.0.0.1' || ip === '::1' || ip.startsWith('127.');
}

export function isSecurePairingRequest(
  requestUrl: string,
  options?: {
    peerIp?: string | null;
    allowInsecureHttp?: boolean;
    forwardedProto?: string | null;
    hasForwardedFor?: boolean;
  },
): boolean {
  if (options?.allowInsecureHttp) return true;
  const peerIp = normalizeIpAddress(options?.peerIp);
  const peerIsLoopback = isLoopbackIp(peerIp);

  // Only trust X-Forwarded-Proto when the direct TCP peer is a local reverse proxy (loopback).
  // If the local proxy reports plaintext HTTP — or forwards X-Forwarded-For/X-Real-IP without
  // asserting X-Forwarded-Proto=https — fail closed instead of treating it as direct loopback.
  if (peerIsLoopback) {
    if (options?.forwardedProto) {
      return options.forwardedProto.trim().toLowerCase() === 'https';
    }
    if (options?.hasForwardedFor) {
      return false;
    }
  }

  // If we have a real socket peer IP, check it directly (never trust spoofable Host header!)
  if (peerIp) {
    if (isLoopbackOrTailscaleHost(peerIp)) return true;
    try {
      const u = new URL(requestUrl);
      return u.protocol === 'https:';
    } catch {
      return false;
    }
  }

  // Fallback for synthetic unit-test calls without peerIp
  try {
    const u = new URL(requestUrl);
    if (u.protocol === 'https:') return true;
    return isLoopbackOrTailscaleHost(u.hostname);
  } catch {
    return false;
  }
}

/**
 * Manages Muho Central Daemon authentication, CSWSH Origin protection,
 * revocable per-client Bearer tokens, and high-entropy pairing (ADR-0010 D2):
 * - High-entropy `uiToken` persisted in `$MUHO_HOME/auth.json` (mode `0600`)
 * - Revocable per-client `client_tokens` (SHA-256 hashed in SQLite)
 * - One-time `?bootstrap=<code>` exchange -> `HttpOnly; SameSite=Strict` session cookie
 * - Per-node `MUHO_NODE_TOKEN` strictly scoped to `(missionId, nodeId)`
 * - Strict `Origin` allowlist for all `/api/ui/*` cookie mutations & `/ws/*` upgrades
 */
export class DaemonAuthManager {
  readonly muhoHome: string;
  readonly secrets: AuthSecrets;
  readonly allowedOrigins: Set<string>;
  private readonly host?: string;
  private readonly sqlite?: Database;
  private bootstrapCodes = new Map<string, number>();
  private static readonly BOOTSTRAP_CODE_TTL_MS = 10 * 60_000;
  private static readonly MAX_BOOTSTRAP_CODES = 128;
  private readonly nodeTokens = new Map<string, NodeTokenIdentity>();
  private readonly tokenByNodeKey = new Map<string, string>();
  private readonly memoryClientTokens = new Map<string, StoredClientTokenRow>();
  private readonly lastUsedWriteAt = new Map<string, number>();
  private readonly pairingSessions = new Map<string, ActivePairingEntry>();
  private readonly pairIpAttempts = new Map<string, number[]>();
  private static readonly MAX_PAIR_ATTEMPTS_PER_CODE = 3;
  private static readonly PAIR_RATE_WINDOW_MS = 60_000;
  private static readonly PAIR_RATE_LIMIT_PER_IP = 10;
  private static readonly MAX_PAIR_IP_BUCKETS = 4096;

  constructor(options: {
    muhoHome: string;
    port: number;
    host?: string;
    publicHubUrl?: string;
    sqlite?: Database;
  }) {
    this.muhoHome = options.muhoHome;
    this.host = options.host;
    this.sqlite = options.sqlite;
    this.secrets = this.loadOrCreateSecrets();

    this.allowedOrigins = new Set<string>([
      `http://127.0.0.1:${options.port}`,
      `http://localhost:${options.port}`,
      // Tauri v2 desktop webview origins
      'tauri://localhost',
      'http://tauri.localhost',
      'https://tauri.localhost',
    ]);
    // Gate Vite dev origins behind explicit opt-in so forwarded remote dev servers on
    // localhost:5173/4173 cannot inherit cross-port CSWSH trust in production (ADR-0014 P0-1).
    if (process.env.MUHO_ALLOW_DEV_ORIGINS === '1') {
      this.allowedOrigins.add('http://127.0.0.1:5173');
      this.allowedOrigins.add('http://localhost:5173');
      this.allowedOrigins.add('http://127.0.0.1:4173');
      this.allowedOrigins.add('http://localhost:4173');
    }
    if (
      options.host &&
      options.host !== '127.0.0.1' &&
      options.host !== 'localhost' &&
      options.host !== '0.0.0.0'
    ) {
      this.allowedOrigins.add(`http://${options.host}:${options.port}`);
    }
    if (options.publicHubUrl) {
      try {
        this.allowedOrigins.add(new URL(options.publicHubUrl).origin);
      } catch {
        // Ignore malformed public URL
      }
    }
  }

  /** Replaces initial speculative port origins when the HTTP server binds a different port. */
  replacePortOrigins(oldPort: number, newPort: number): void {
    if (oldPort !== newPort) {
      this.allowedOrigins.delete(`http://127.0.0.1:${oldPort}`);
      this.allowedOrigins.delete(`http://localhost:${oldPort}`);
      if (
        this.host &&
        this.host !== '127.0.0.1' &&
        this.host !== 'localhost' &&
        this.host !== '0.0.0.0'
      ) {
        this.allowedOrigins.delete(`http://${this.host}:${oldPort}`);
      }
    }
    this.allowedOrigins.add(`http://127.0.0.1:${newPort}`);
    this.allowedOrigins.add(`http://localhost:${newPort}`);
    if (
      this.host &&
      this.host !== '127.0.0.1' &&
      this.host !== 'localhost' &&
      this.host !== '0.0.0.0'
    ) {
      this.allowedOrigins.add(`http://${this.host}:${newPort}`);
    }
  }

  private loadOrCreateSecrets(): AuthSecrets {
    const authPath = join(this.muhoHome, 'auth.json');
    if (existsSync(authPath)) {
      let parsed: Partial<AuthSecrets>;
      try {
        parsed = JSON.parse(readFileSync(authPath, 'utf8')) as Partial<AuthSecrets>;
      } catch (err) {
        throw new Error(
          `Refusing to overwrite corrupted ${authPath}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      if (!parsed || typeof parsed.uiToken !== 'string' || !parsed.uiToken || typeof parsed.cookieSecret !== 'string' || !parsed.cookieSecret) {
        throw new Error(
          `Refusing to overwrite invalid ${authPath}: missing uiToken or cookieSecret`,
        );
      }
      if (process.platform !== 'win32') {
        try {
          chmodSync(authPath, 0o600);
        } catch {
          // Best-effort permission tightening
        }
      }
      if (typeof parsed.superagentToken === 'string' && parsed.superagentToken.startsWith('msa1_')) {
        return {
          uiToken: parsed.uiToken,
          cookieSecret: parsed.cookieSecret,
          superagentToken: parsed.superagentToken,
          createdAt: parsed.createdAt ?? Date.now(),
        };
      }
      const upgraded: AuthSecrets = {
        uiToken: parsed.uiToken,
        cookieSecret: parsed.cookieSecret,
        superagentToken: `msa1_${randomBytes(32).toString('hex')}`,
        createdAt: parsed.createdAt ?? Date.now(),
      };
      writeAtomicFile(authPath, `${JSON.stringify(upgraded, null, 2)}\n`, { mode: 0o600 });
      return upgraded;
    }
    const fresh: AuthSecrets = {
      uiToken: randomBytes(32).toString('hex'),
      cookieSecret: randomBytes(32).toString('hex'),
      superagentToken: `msa1_${randomBytes(32).toString('hex')}`,
      createdAt: Date.now(),
    };
    writeAtomicFile(authPath, `${JSON.stringify(fresh, null, 2)}\n`, { mode: 0o600 });
    return fresh;
  }

  /** Issues a one-time bootstrap code for Web UI login (exchanged for HttpOnly cookie). */
  createBootstrapCode(): string {
    const now = Date.now();
    for (const [k, exp] of this.bootstrapCodes) {
      if (exp <= now) this.bootstrapCodes.delete(k);
    }
    while (this.bootstrapCodes.size >= DaemonAuthManager.MAX_BOOTSTRAP_CODES) {
      const oldest = this.bootstrapCodes.keys().next().value;
      if (!oldest) break;
      this.bootstrapCodes.delete(oldest);
    }
    const code = randomBytes(24).toString('hex');
    this.bootstrapCodes.set(code, now + DaemonAuthManager.BOOTSTRAP_CODE_TTL_MS);
    return code;
  }

  consumeBootstrapCode(code: string): boolean {
    const now = Date.now();
    for (const [candidate, exp] of this.bootstrapCodes) {
      if (exp <= now) {
        this.bootstrapCodes.delete(candidate);
        continue;
      }
      if (constantTimeEquals(candidate, code)) {
        this.bootstrapCodes.delete(candidate);
        return true;
      }
    }
    return false;
  }

  writeDaemonJson(info: DaemonRuntimeInfo): string {
    const daemonPath = join(this.muhoHome, 'daemon.json');
    writeAtomicFile(daemonPath, `${JSON.stringify(info, null, 2)}\n`, { mode: 0o600 });
    return daemonPath;
  }

  // -------------------------------------------------------------------------
  // ADR-0010 D2: Revocable Per-Client Tokens & High-Entropy Pairing
  // -------------------------------------------------------------------------

  private rowToTokenInfo(row: StoredClientTokenRow): ClientTokenInfo {
    return {
      id: row.id,
      name: row.name,
      client_machine_id: row.client_machine_id,
      created_at: row.created_at,
      last_used_at: row.last_used_at,
      revoked_at: row.revoked_at,
      active: row.revoked_at === null,
    };
  }

  createClientToken(input: { name: string; clientMachineId?: string | null }): {
    id: string;
    token: string;
    record: ClientTokenInfo;
  } {
    const cleanName = input.name.trim() || 'Remote Client';
    const id = `ct_${randomBytes(8).toString('hex')}`;
    const token = `mct1_${randomBytes(32).toString('hex')}`;
    const tokenHash = hashClientToken(token);
    const createdAt = Date.now();
    const clientMachineId = input.clientMachineId?.trim() || null;

    const row: StoredClientTokenRow = {
      id,
      name: cleanName,
      client_machine_id: clientMachineId,
      token_hash: tokenHash,
      created_at: createdAt,
      last_used_at: null,
      revoked_at: null,
    };

    if (this.sqlite) {
      this.sqlite
        .query(
          `INSERT INTO client_tokens (id, name, client_machine_id, token_hash, created_at, last_used_at, revoked_at)
           VALUES (?, ?, ?, ?, ?, NULL, NULL)`,
        )
        .run(row.id, row.name, row.client_machine_id, row.token_hash, row.created_at);
    } else {
      this.memoryClientTokens.set(row.id, row);
    }

    return { id, token, record: this.rowToTokenInfo(row) };
  }

  listClientTokens(): ClientTokenInfo[] {
    if (this.sqlite) {
      const rows = this.sqlite
        .query(
          `SELECT id, name, client_machine_id, token_hash, created_at, last_used_at, revoked_at
           FROM client_tokens ORDER BY created_at DESC`,
        )
        .all() as StoredClientTokenRow[];
      return rows.map((r) => this.rowToTokenInfo(r));
    }
    return [...this.memoryClientTokens.values()]
      .sort((a, b) => b.created_at - a.created_at)
      .map((r) => this.rowToTokenInfo(r));
  }

  revokeClientToken(id: string): boolean {
    const now = Date.now();
    if (this.sqlite) {
      const res = this.sqlite
        .query(`UPDATE client_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`)
        .run(now, id);
      return res.changes > 0;
    }
    const existing = this.memoryClientTokens.get(id);
    if (!existing || existing.revoked_at !== null) return false;
    existing.revoked_at = now;
    return true;
  }

  private lookupActiveClientToken(rawToken: string): StoredClientTokenRow | null {
    if (!rawToken.startsWith('mct1_')) return null;
    const tokenHash = hashClientToken(rawToken);
    let row: StoredClientTokenRow | null = null;
    if (this.sqlite) {
      row =
        (this.sqlite
          .query(
            `SELECT id, name, client_machine_id, token_hash, created_at, last_used_at, revoked_at
             FROM client_tokens WHERE token_hash = ? AND revoked_at IS NULL`,
          )
          .get(tokenHash) as StoredClientTokenRow | null) ?? null;
    } else {
      for (const candidate of this.memoryClientTokens.values()) {
        if (candidate.revoked_at === null && constantTimeEquals(candidate.token_hash, tokenHash)) {
          row = candidate;
          break;
        }
      }
    }
    if (!row) return null;

    // Throttle `last_used_at` writes to at most once every 30s per token
    const now = Date.now();
    const prevWrite = this.lastUsedWriteAt.get(row.id) ?? 0;
    if (now - prevWrite > 30_000) {
      this.lastUsedWriteAt.set(row.id, now);
      if (this.sqlite) {
        try {
          this.sqlite
            .query(`UPDATE client_tokens SET last_used_at = ? WHERE id = ?`)
            .run(now, row.id);
        } catch {
          // Best-effort touch
        }
      } else {
        row.last_used_at = now;
      }
    }
    return row;
  }

  createPairingSession(input: {
    publicUrl: string;
    serverId: string;
    displayName?: string;
    tlsSha256?: string;
    ttlMs?: number;
  }): PairingSessionResult {
    const now = Date.now();
    this.pruneExpiredPairings(now);
    while (this.pairingSessions.size >= 32) {
      const oldest = this.pairingSessions.keys().next().value;
      if (!oldest) break;
      this.pairingSessions.delete(oldest);
    }
    const code = randomBytes(24).toString('base64url'); // 192-bit entropy
    const ttlMs = Math.max(30_000, Math.min(30 * 60_000, input.ttlMs ?? 5 * 60_000));
    const expiresAt = now + ttlMs;
    this.pairingSessions.set(code, { code, expiresAt, failedAttempts: 0 });
    const pairingUri = encodePairingUri({
      url: input.publicUrl,
      code,
      server_id: input.serverId,
      ...(input.displayName ? { display_name: input.displayName } : {}),
      ...(input.tlsSha256 ? { tls_sha256: input.tlsSha256 } : {}),
    });
    return { code, pairingUri, expiresAt };
  }

  private pruneExpiredPairings(now: number): void {
    for (const [k, entry] of this.pairingSessions) {
      if (entry.expiresAt <= now) {
        this.pairingSessions.delete(k);
      }
    }
  }

  consumePairingCode(input: {
    code: string;
    clientName: string;
    clientMachineId?: string | null;
    clientIp: string;
    peerIp?: string | null;
    requestUrl: string;
    forwardedProto?: string | null;
    hasForwardedFor?: boolean;
    allowInsecureHttp?: boolean;
  }): ConsumePairingResult {
    const now = Date.now();
    this.pruneExpiredPairings(now);

    if (
      !isSecurePairingRequest(input.requestUrl, {
        peerIp: input.peerIp,
        allowInsecureHttp: input.allowInsecureHttp,
        forwardedProto: input.forwardedProto,
        hasForwardedFor: input.hasForwardedFor,
      })
    ) {
      return {
        ok: false,
        status: 403,
        kind: 'forbidden',
        message:
          'Insecure HTTP pairing is disabled. Use HTTPS, loopback, or Tailscale, or start the server with --allow-insecure-http.',
      };
    }

    // Prune stale IP rate-limit buckets to prevent unbounded memory growth
    for (const [k, timestamps] of this.pairIpAttempts) {
      const fresh = timestamps.filter((ts) => now - ts < DaemonAuthManager.PAIR_RATE_WINDOW_MS);
      if (fresh.length === 0) {
        this.pairIpAttempts.delete(k);
      } else if (fresh.length !== timestamps.length) {
        this.pairIpAttempts.set(k, fresh);
      }
    }

    // Per-IP sliding window rate limit (bounded total bucket count)
    const ipKey = normalizeIpAddress(input.clientIp) || 'unknown';
    if (!this.pairIpAttempts.has(ipKey)) {
      while (this.pairIpAttempts.size >= DaemonAuthManager.MAX_PAIR_IP_BUCKETS) {
        const oldest = this.pairIpAttempts.keys().next().value;
        if (!oldest) break;
        this.pairIpAttempts.delete(oldest);
      }
    }
    const recent = (this.pairIpAttempts.get(ipKey) ?? []).filter(
      (ts) => now - ts < DaemonAuthManager.PAIR_RATE_WINDOW_MS,
    );
    if (recent.length >= DaemonAuthManager.PAIR_RATE_LIMIT_PER_IP) {
      this.pairIpAttempts.set(ipKey, recent);
      return {
        ok: false,
        status: 429,
        kind: 'rate_limited',
        message: 'Too many pairing attempts from this IP. Wait 60 seconds and retry.',
      };
    }
    recent.push(now);
    this.pairIpAttempts.set(ipKey, recent);

    const provided = input.code.trim();
    if (!provided) {
      return {
        ok: false,
        status: 400,
        kind: 'invalid_argument',
        message: 'Pairing code is required',
      };
    }

    let matchedKey: string | null = null;
    for (const [k, entry] of this.pairingSessions) {
      if (entry.expiresAt > now && constantTimeEquals(entry.code, provided)) {
        matchedKey = k;
        break;
      }
    }

    if (!matchedKey) {
      // Increment failure counter on all active pairing sessions; lock out & purge after 3 misses
      for (const [k, entry] of this.pairingSessions) {
        entry.failedAttempts += 1;
        if (entry.failedAttempts >= DaemonAuthManager.MAX_PAIR_ATTEMPTS_PER_CODE) {
          this.pairingSessions.delete(k);
        }
      }
      return {
        ok: false,
        status: 401,
        kind: 'unauthorized',
        message: 'Invalid, expired, or locked-out pairing code',
      };
    }

    // Single-use consumption
    this.pairingSessions.delete(matchedKey);
    const issued = this.createClientToken({
      name: input.clientName,
      clientMachineId: input.clientMachineId,
    });
    return {
      ok: true,
      tokenId: issued.id,
      token: issued.token,
      record: issued.record,
    };
  }

  /**
   * Issues an HMAC-signed per-node bearer token bound to `(missionId, nodeId, generation)`.
   * Generation 1 uses `mn1` for backward compatibility with running nodes across upgrades;
   * rotated generations (>1) use `mn2` so archived/deleted nodes' tokens are permanently invalidated.
   */
  issueNodeToken(missionId: string, nodeId: string, generation = 1): string {
    const gen = Math.max(1, Math.trunc(generation));
    const key = `${missionId}:${nodeId}:${gen}`;
    const existing = this.tokenByNodeKey.get(key);
    if (existing) return existing;
    const token =
      gen === 1
        ? `mn1.${Buffer.from(`${missionId}:${nodeId}`).toString('base64url')}.${createHmac(
            'sha256',
            this.secrets.cookieSecret,
          )
            .update(`${missionId}:${nodeId}`)
            .digest('base64url')}`
        : `mn2.${Buffer.from(`${missionId}:${nodeId}:${gen}`).toString('base64url')}.${createHmac(
            'sha256',
            this.secrets.cookieSecret,
          )
            .update(`mn2:${missionId}:${nodeId}:${gen}`)
            .digest('base64url')}`;
    this.tokenByNodeKey.set(key, token);
    this.nodeTokens.set(token, {
      missionId,
      nodeId,
      generation: gen,
      token,
      issuedAt: Date.now(),
    });
    return token;
  }

  /** Evicts cached node tokens for `(missionId, nodeId)` upon node deletion or archive. */
  revokeNodeTokens(missionId: string, nodeId: string): void {
    const prefix = `${missionId}:${nodeId}:`;
    for (const [k, tok] of this.tokenByNodeKey) {
      if (k.startsWith(prefix)) {
        this.tokenByNodeKey.delete(k);
        this.nodeTokens.delete(tok);
      }
    }
    for (const [tok, id] of this.nodeTokens) {
      if (id.missionId === missionId && id.nodeId === nodeId) {
        this.nodeTokens.delete(tok);
      }
    }
  }

  verifyNodeToken(authHeader: string | null | undefined): NodeTokenIdentity | null {
    if (!authHeader) return null;
    const m = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
    if (!m) return null;
    const provided = m[1];
    for (const [stored, identity] of this.nodeTokens) {
      if (constantTimeEquals(stored, provided)) {
        return identity;
      }
    }
    // Verify HMAC-signed token issued before a daemon restart
    const parts = provided.split('.');
    if (parts.length === 3 && (parts[0] === 'mn1' || parts[0] === 'mn2')) {
      try {
        const decoded = Buffer.from(parts[1], 'base64url').toString('utf8');
        if (parts[0] === 'mn1') {
          const colon = decoded.indexOf(':');
          if (colon > 0 && colon < decoded.length - 1 && decoded.indexOf(':', colon + 1) === -1) {
            const missionId = decoded.slice(0, colon);
            const nodeId = decoded.slice(colon + 1);
            const expectedSig = createHmac('sha256', this.secrets.cookieSecret)
              .update(`${missionId}:${nodeId}`)
              .digest('base64url');
            if (constantTimeEquals(parts[2], expectedSig)) {
              const identity: NodeTokenIdentity = {
                missionId,
                nodeId,
                generation: 1,
                token: provided,
                issuedAt: Date.now(),
              };
              this.nodeTokens.set(provided, identity);
              this.tokenByNodeKey.set(`${missionId}:${nodeId}:1`, provided);
              return identity;
            }
          }
        } else {
          const segs = decoded.split(':');
          if (segs.length === 3 && segs[0] && segs[1] && /^\d+$/.test(segs[2])) {
            const [missionId, nodeId, genStr] = segs;
            const generation = Number.parseInt(genStr, 10);
            if (Number.isFinite(generation) && generation >= 1) {
              const expectedSig = createHmac('sha256', this.secrets.cookieSecret)
                .update(`mn2:${missionId}:${nodeId}:${generation}`)
                .digest('base64url');
              if (constantTimeEquals(parts[2], expectedSig)) {
                const identity: NodeTokenIdentity = {
                  missionId,
                  nodeId,
                  generation,
                  token: provided,
                  issuedAt: Date.now(),
                };
                this.nodeTokens.set(provided, identity);
                this.tokenByNodeKey.set(`${missionId}:${nodeId}:${generation}`, provided);
                return identity;
              }
            }
          }
        }
      } catch {
        return null;
      }
    }
    return null;
  }

  /** Verifies Operator/Web UI credentials and returns detailed token identity. */
  verifyOperatorOrUiAuthDetail(req: {
    cookieHeader?: string | null;
    authHeader?: string | null;
  }): OperatorAuthDetail | null {
    if (req.authHeader) {
      const m = /^Bearer\s+(\S+)$/i.exec(req.authHeader.trim());
      if (m) {
        const token = m[1];
        if (constantTimeEquals(token, this.secrets.uiToken)) {
          return { mode: 'bearer', tokenId: null, isLegacyMaster: true, role: 'operator' };
        }
        if (constantTimeEquals(token, this.secrets.superagentToken)) {
          return { mode: 'bearer', tokenId: null, isLegacyMaster: false, role: 'superagent' };
        }
        const row = this.lookupActiveClientToken(token);
        if (row) {
          return { mode: 'bearer', tokenId: row.id, isLegacyMaster: false, role: 'operator' };
        }
      }
    }
    if (req.cookieHeader) {
      const cookies = parseCookies(req.cookieHeader);
      const session = cookies.muho_session;
      if (session) {
        if (constantTimeEquals(session, this.secrets.uiToken)) {
          return { mode: 'cookie', tokenId: null, isLegacyMaster: true, role: 'operator' };
        }
        const row = this.lookupActiveClientToken(session);
        if (row) {
          return { mode: 'cookie', tokenId: row.id, isLegacyMaster: false, role: 'operator' };
        }
      }
    }
    return null;
  }

  /** Verifies Operator/Web UI credentials and reports which mechanism matched. */
  verifyOperatorOrUiAuth(req: {
    cookieHeader?: string | null;
    authHeader?: string | null;
  }): 'bearer' | 'cookie' | null {
    return this.verifyOperatorOrUiAuthDetail(req)?.mode ?? null;
  }

  verifyOperatorOrUiRequest(req: {
    cookieHeader?: string | null;
    authHeader?: string | null;
  }): boolean {
    return this.verifyOperatorOrUiAuthDetail(req) !== null;
  }

  /**
   * Validates the `Origin` header to prevent CSWSH and cross-origin CSRF.
   * Non-browser CLI / LoopbackProxy clients strip/omit `Origin` (allowed when valid Bearer token is present);
   * browser requests always send `Origin`, which MUST be in `allowedOrigins`.
   */
  isOriginAllowed(origin: string | null | undefined, requireOrigin = false): boolean {
    if (!origin) return !requireOrigin;
    return this.allowedOrigins.has(origin);
  }

  buildSessionCookieHeader(options?: { secure?: boolean; token?: string }): string {
    const val = options?.token ?? this.secrets.uiToken;
    const secureAttr = options?.secure ? '; Secure' : '';
    return `muho_session=${val}; HttpOnly; SameSite=Strict; Path=/${secureAttr}`;
  }
}

export function parseCookies(cookieHeader: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}
