import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface AuthSecrets {
  uiToken: string;
  cookieSecret: string;
  createdAt: number;
}

export interface DaemonRuntimeInfo {
  pid: number;
  host: string;
  port: number;
  url: string;
  token: string;
  bootstrapCode: string;
  startedAt: number;
}

export interface NodeTokenIdentity {
  missionId: string;
  nodeId: string;
  token: string;
  issuedAt: number;
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.byteLength !== bufB.byteLength) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Manages Muho Central Daemon authentication & CSWSH Origin protection
 * (docs/architecture/06-web-api-and-security.md §1):
 * - High-entropy `uiToken` persisted in `$MUHO_HOME/auth.json` (mode `0600`)
 * - One-time `?bootstrap=<code>` exchange -> `HttpOnly; SameSite=Strict` session cookie
 * - Per-node `MUHO_NODE_TOKEN` strictly scoped to `(missionId, nodeId)`
 * - Strict `Origin` allowlist for all `/api/ui/*` mutations & `/ws/*` upgrades
 */
export class DaemonAuthManager {
  readonly muhoHome: string;
  readonly secrets: AuthSecrets;
  readonly allowedOrigins: Set<string>;
  private bootstrapCodes = new Set<string>();
  private readonly nodeTokens = new Map<string, NodeTokenIdentity>();
  private readonly tokenByNodeKey = new Map<string, string>();

  constructor(options: { muhoHome: string; port: number; host?: string; publicHubUrl?: string }) {
    this.muhoHome = options.muhoHome;
    this.secrets = this.loadOrCreateSecrets();

    this.allowedOrigins = new Set<string>([
      `http://127.0.0.1:${options.port}`,
      `http://localhost:${options.port}`,
      // Vite dev server & Tauri v2 desktop webview origins
      'http://127.0.0.1:5173',
      'http://localhost:5173',
      'http://127.0.0.1:4173',
      'http://localhost:4173',
      'tauri://localhost',
      'http://tauri.localhost',
      'https://tauri.localhost',
    ]);
    if (options.host && options.host !== '127.0.0.1' && options.host !== 'localhost') {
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

  private loadOrCreateSecrets(): AuthSecrets {
    const authPath = join(this.muhoHome, 'auth.json');
    if (existsSync(authPath)) {
      try {
        const parsed = JSON.parse(readFileSync(authPath, 'utf8')) as Partial<AuthSecrets>;
        if (parsed.uiToken && parsed.cookieSecret) {
          return {
            uiToken: parsed.uiToken,
            cookieSecret: parsed.cookieSecret,
            createdAt: parsed.createdAt ?? Date.now(),
          };
        }
      } catch {
        // Re-generate corrupted auth.json
      }
    }
    const fresh: AuthSecrets = {
      uiToken: randomBytes(32).toString('hex'),
      cookieSecret: randomBytes(32).toString('hex'),
      createdAt: Date.now(),
    };
    mkdirSync(dirname(authPath), { recursive: true });
    writeFileSync(authPath, `${JSON.stringify(fresh, null, 2)}\n`, { mode: 0o600 });
    chmodSync(authPath, 0o600);
    return fresh;
  }

  /** Issues a one-time bootstrap code for Web UI login (exchanged for HttpOnly cookie). */
  createBootstrapCode(): string {
    const code = randomBytes(24).toString('hex');
    this.bootstrapCodes.add(code);
    return code;
  }

  consumeBootstrapCode(code: string): boolean {
    for (const candidate of this.bootstrapCodes) {
      if (constantTimeEquals(candidate, code)) {
        this.bootstrapCodes.delete(candidate);
        return true;
      }
    }
    return false;
  }

  writeDaemonJson(info: DaemonRuntimeInfo): string {
    const daemonPath = join(this.muhoHome, 'daemon.json');
    mkdirSync(dirname(daemonPath), { recursive: true });
    writeFileSync(daemonPath, `${JSON.stringify(info, null, 2)}\n`, { mode: 0o600 });
    chmodSync(daemonPath, 0o600);
    return daemonPath;
  }

  /**
   * Issues a deterministic HMAC-signed per-node bearer token bound to `(missionId, nodeId)`.
   * Surviving daemon restarts without invalidating active remote nodes' `MUHO_NODE_TOKEN`s!
   */
  issueNodeToken(missionId: string, nodeId: string): string {
    const key = `${missionId}:${nodeId}`;
    const existing = this.tokenByNodeKey.get(key);
    if (existing) return existing;
    const payload = Buffer.from(`${missionId}:${nodeId}`).toString('base64url');
    const sig = createHmac('sha256', this.secrets.cookieSecret)
      .update(`${missionId}:${nodeId}`)
      .digest('base64url');
    const token = `mn1.${payload}.${sig}`;
    this.tokenByNodeKey.set(key, token);
    this.nodeTokens.set(token, { missionId, nodeId, token, issuedAt: Date.now() });
    return token;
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
    if (parts.length === 3 && parts[0] === 'mn1') {
      try {
        const decoded = Buffer.from(parts[1], 'base64url').toString('utf8');
        const colon = decoded.indexOf(':');
        if (colon > 0 && colon < decoded.length - 1) {
          const missionId = decoded.slice(0, colon);
          const nodeId = decoded.slice(colon + 1);
          const expectedSig = createHmac('sha256', this.secrets.cookieSecret)
            .update(`${missionId}:${nodeId}`)
            .digest('base64url');
          if (constantTimeEquals(parts[2], expectedSig)) {
            const identity: NodeTokenIdentity = {
              missionId,
              nodeId,
              token: provided,
              issuedAt: Date.now(),
            };
            this.nodeTokens.set(provided, identity);
            this.tokenByNodeKey.set(`${missionId}:${nodeId}`, provided);
            return identity;
          }
        }
      } catch {
        return null;
      }
    }
    return null;
  }

  /** Verifies Operator/Web UI credentials and reports which mechanism matched. */
  verifyOperatorOrUiAuth(req: {
    cookieHeader?: string | null;
    authHeader?: string | null;
  }): 'bearer' | 'cookie' | null {
    if (req.authHeader) {
      const m = /^Bearer\s+(\S+)$/i.exec(req.authHeader.trim());
      if (m && constantTimeEquals(m[1], this.secrets.uiToken)) {
        return 'bearer';
      }
    }
    if (req.cookieHeader) {
      const cookies = parseCookies(req.cookieHeader);
      const session = cookies.muho_session;
      if (session && constantTimeEquals(session, this.secrets.uiToken)) {
        return 'cookie';
      }
    }
    return null;
  }

  verifyOperatorOrUiRequest(req: {
    cookieHeader?: string | null;
    authHeader?: string | null;
  }): boolean {
    return this.verifyOperatorOrUiAuth(req) !== null;
  }

  /**
   * Validates the `Origin` header to prevent CSWSH and cross-origin CSRF.
   * Non-browser CLI clients omit `Origin` (allowed when valid Bearer token is present);
   * browser requests always send `Origin`, which MUST be in `allowedOrigins`.
   */
  isOriginAllowed(origin: string | null | undefined, requireOrigin = false): boolean {
    if (!origin) return !requireOrigin;
    return this.allowedOrigins.has(origin);
  }

  buildSessionCookieHeader(): string {
    return `muho_session=${this.secrets.uiToken}; HttpOnly; SameSite=Strict; Path=/`;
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
