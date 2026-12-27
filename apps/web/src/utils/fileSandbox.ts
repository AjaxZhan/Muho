import { MissionFileScope, MuhoNode } from '../types/muho';

export type ParsedTerminalPathMatch =
  | {
      kind: 'sandbox';
      scope: MissionFileScope;
      relPath: string;
      line?: number;
    }
  | {
      kind: 'external';
      scope: MissionFileScope;
      externalPath: string;
      line?: number;
    };

/**
 * Strips `:line`, `:line:col`, `:line-endLine`, `#Lline`, `#LlineCcol`, or `#Lline-LendLine`
 * suffixes from a terminal file path token.
 */
export function splitPathAndLine(raw: string): { path: string; line?: number } {
  const trimmed = raw.trim().replace(/^['"`(]+|['"`),.;]+$/g, '');
  const hashMatch = /^(.*?)#L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?$/i.exec(trimmed);
  if (hashMatch && hashMatch[1] && hashMatch[2]) {
    const lineNum = Number.parseInt(hashMatch[2], 10);
    if (Number.isFinite(lineNum) && lineNum > 0) {
      return { path: hashMatch[1], line: lineNum };
    }
  }
  const match = /^(.*?):(\d+)(?::(\d+)|-\d+)?$/.exec(trimmed);
  if (match && match[1] && match[2]) {
    const lineNum = Number.parseInt(match[2], 10);
    if (Number.isFinite(lineNum) && lineNum > 0) {
      return { path: match[1], line: lineNum };
    }
  }
  return { path: trimmed };
}

export function extractHrefAnchor(href: string): string | undefined {
  const hashIdx = href.indexOf('#');
  if (hashIdx === -1) return undefined;
  const rawFrag = href.slice(hashIdx + 1).trim();
  if (!rawFrag) return undefined;
  try {
    return decodeURIComponent(rawFrag);
  } catch {
    return rawFrag;
  }
}

/**
 * Normalizes a POSIX relative path within a sandbox root; returns null if it escapes root.
 */
export function resolveRelativeSandboxPath(baseFileRelPath: string, href: string): string | null {
  const cleanHref = href.split('#')[0]?.split('?')[0]?.trim() ?? '';
  if (!cleanHref) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(cleanHref) || cleanHref.startsWith('//')) {
    return null;
  }

  let decoded = cleanHref;
  try {
    decoded = decodeURIComponent(cleanHref);
  } catch {
    decoded = cleanHref;
  }

  if (decoded.includes('\0') || decoded.startsWith('/')) {
    return null;
  }

  const baseSegments = baseFileRelPath
    .split('/')
    .filter((s) => s.length > 0 && s !== '.');
  // Pop filename to get current file's directory
  if (baseSegments.length > 0) {
    baseSegments.pop();
  }

  const relSegments = decoded.replace(/\\/g, '/').split('/');
  const stack = [...baseSegments];
  for (const seg of relSegments) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (stack.length === 0) return null;
      stack.pop();
    } else {
      stack.push(seg);
    }
  }
  return stack.join('/');
}

/**
 * Returns true if a URL uses an allowed external scheme (blocks javascript:, data:, vbscript:).
 */
export function isSafeExternalHref(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed) return false;
  return /^https?:\/\//i.test(trimmed) || /^mailto:/i.test(trimmed);
}

/**
 * Normalizes a POSIX-like absolute path (collapses `.`, `..`, duplicate `/`).
 */
const drivePath = /^[a-z]:[\\/]/i;

function normalizeAbsolute(abs: string): string {
  const drive = drivePath.test(abs) ? abs.slice(0, 2).toUpperCase() : '';
  const parts = abs.slice(drive.length).replace(/\\/g, '/').split('/');
  const stack: string[] = [];
  for (const p of parts) {
    if (!p || p === '.') continue;
    if (p === '..') {
      stack.pop();
    } else {
      stack.push(p);
    }
  }
  return `${drive}/${stack.join('/')}`;
}

/**
 * Resolves a relative link/image href against an external absolute file path
 * (e.g. `/tmp/report.md` + `./chart.png` -> `/tmp/chart.png`).
 */
export function resolveRelativeExternalPath(baseAbsFilePath: string, href: string): string | null {
  let cleanHref = href.split('#')[0]?.split('?')[0]?.trim() ?? '';
  if (!cleanHref) return null;
  if (/^file:\/\//i.test(cleanHref)) {
    cleanHref = cleanHref.replace(/^file:\/\//i, '').replace(/^\/(?=[a-z]:\/)/i, '');
  } else if ((!drivePath.test(cleanHref) && /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(cleanHref)) || cleanHref.startsWith('//')) {
    return null;
  }
  let decoded = cleanHref;
  try {
    decoded = decodeURIComponent(cleanHref);
  } catch {
    decoded = cleanHref;
  }
  if (decoded.includes('\0')) return null;
  if (decoded.startsWith('/') || drivePath.test(decoded)) {
    return normalizeAbsolute(decoded);
  }
  if (decoded.startsWith('~/')) {
    return decoded;
  }
  const baseNorm = baseAbsFilePath.replace(/\\/g, '/');
  if (baseNorm.startsWith('~/')) {
    const rest = baseNorm.slice(2);
    const lastSlash = rest.lastIndexOf('/');
    const parentRel = lastSlash > 0 ? rest.slice(0, lastSlash) : '';
    const joined = normalizeAbsolute(`/${parentRel}/${decoded.replace(/\\/g, '/')}`);
    return joined === '/' ? '~' : `~${joined}`;
  }
  if (!baseNorm.startsWith('/') && !drivePath.test(baseNorm)) return null;
  const lastSlash = baseNorm.lastIndexOf('/');
  const parentDir = lastSlash > 0 ? baseNorm.slice(0, lastSlash) : '/';
  return normalizeAbsolute(`${parentDir}/${decoded.replace(/\\/g, '/')}`);
}

/**
 * Matches a clicked terminal path token against a Node's workspace root or the Mission's `shared/` root.
 * If it lies outside both sandboxes yet is an explicit absolute (`/...`, `file://...`) or `~/...` path
 * referenced by an Agent (e.g. `/tmp/plan.md`), returns `kind: 'external'` for single-file read-only preview.
 */
export function resolveTerminalPathToMissionFile(options: {
  rawTarget: string;
  missionId: string;
  node: Pick<MuhoNode, 'id' | 'workspace'>;
}): ParsedTerminalPathMatch | null {
  const { rawTarget, missionId, node } = options;
  let cleaned = rawTarget.trim();
  if (!cleaned) return null;
  if (/^https?:\/\//i.test(cleaned)) return null;
  if (/^file:\/\//i.test(cleaned)) {
    try {
      const uri = new URL(cleaned);
      const path = decodeURIComponent(uri.pathname).replace(/^\/(?=[a-z]:\/)/i, '');
      cleaned = uri.hash && splitPathAndLine(path + uri.hash).line ? path + uri.hash : path;
    } catch {
      return null;
    }
  }

  const { path: rawPath, line } = splitPathAndLine(cleaned);
  if (!rawPath || rawPath.includes('\0')) return null;

  const nodeRootRaw = (node.workspace.effectivePath ?? node.workspace.path ?? '').trim();
  const nodeRootNorm = nodeRootRaw.replace(/\\/g, '/');

  // 1) Absolute path check
  if (rawPath.startsWith('/') || drivePath.test(rawPath)) {
    const absNorm = normalizeAbsolute(rawPath);
    if (absNorm === '/') return null;

    // Check Mission shared/ directory pattern (`.../missions/<missionId>/shared` or `.../shared/...`)
    const sharedExactSuffix = `/missions/${missionId}/shared`;
    if (absNorm.endsWith(sharedExactSuffix)) {
      return { kind: 'sandbox', scope: 'shared', relPath: '', line };
    }
    const sharedMarker = `${sharedExactSuffix}/`;
    const sharedIdx = absNorm.indexOf(sharedMarker);
    if (sharedIdx !== -1) {
      const rel = absNorm.slice(sharedIdx + sharedMarker.length).replace(/^\/+/, '');
      return { kind: 'sandbox', scope: 'shared', relPath: rel, line };
    }

    // Check Node workspace prefix (including exact root directory)
    if (nodeRootNorm.startsWith('/') || drivePath.test(nodeRootNorm)) {
      const rootAbs = normalizeAbsolute(nodeRootNorm).replace(/\/$/, '');
      if (absNorm === rootAbs) {
        return { kind: 'sandbox', scope: `node:${node.id}`, relPath: '', line };
      }
      if (absNorm.startsWith(`${rootAbs}/`)) {
        const rel = absNorm.slice(rootAbs.length + 1);
        if (rel) {
          return { kind: 'sandbox', scope: `node:${node.id}`, relPath: rel, line };
        }
      }
    }

    // Outside workspace & shared/: open as single-file read-only external preview
    return {
      kind: 'external',
      scope: `node:${node.id}`,
      externalPath: absNorm,
      line,
    };
  }

  // 2) Home-relative `~/...` matches `~/.muho/missions/<id>/shared/...`, a `~/...` node workspace, or external single-file preview
  if (rawPath.startsWith('~/')) {
    const sharedHomeMarker = `/missions/${missionId}/shared/`;
    const homeRest = rawPath.slice(1); // keeps leading `/` for uniform marker match
    if (homeRest.endsWith(sharedHomeMarker.slice(0, -1)) || homeRest.endsWith(sharedHomeMarker)) {
      return { kind: 'sandbox', scope: 'shared', relPath: '', line };
    }
    const sharedIdx = homeRest.indexOf(sharedHomeMarker);
    if (sharedIdx !== -1) {
      const rel = homeRest.slice(sharedIdx + sharedHomeMarker.length).replace(/^\/+/, '');
      const safe = resolveRelativeSandboxPath('', rel);
      if (safe) return { kind: 'sandbox', scope: 'shared', relPath: safe, line };
    }
    if (nodeRootNorm.startsWith('~/')) {
      const targetRest = rawPath.slice(2).replace(/^\/+/, '');
      const rootRest = nodeRootNorm.slice(2).replace(/^\/+/, '').replace(/\/+$/, '');
      if (rootRest && targetRest.startsWith(`${rootRest}/`)) {
        const rel = targetRest.slice(rootRest.length + 1);
        const safe = resolveRelativeSandboxPath('', rel);
        if (safe) return { kind: 'sandbox', scope: `node:${node.id}`, relPath: safe, line };
      }
    }
    const homeSub = rawPath.slice(2).replace(/^\/+/, '');
    if (homeSub) {
      return {
        kind: 'external',
        scope: `node:${node.id}`,
        externalPath: `~/${homeSub}`,
        line,
      };
    }
    return null;
  }

  // 3) Relative path inside node workspace (must not escape via `..`)
  const safeRel = resolveRelativeSandboxPath('', rawPath);
  if (!safeRel) return null;
  return { kind: 'sandbox', scope: `node:${node.id}`, relPath: safeRel, line };
}

/**
 * Returns ancestor directory paths to expand in the file tree for a given relative file path.
 * Example: "docs/adr/0012.md" -> ["", "docs", "docs/adr"].
 */
export function getAncestorDirPaths(relFilePath: string): string[] {
  const parts = relFilePath.split('/').filter(Boolean);
  const dirs: string[] = [''];
  let cursor = '';
  for (let i = 0; i < parts.length - 1; i += 1) {
    const seg = parts[i];
    if (!seg) continue;
    cursor = cursor ? `${cursor}/${seg}` : seg;
    dirs.push(cursor);
  }
  return dirs;
}

const SENSITIVE_NAME_PATTERNS: RegExp[] = [
  /^\.env(\..+)?$/i,
  /^auth\.json$/i,
  /^server-credentials\.json$/i,
  /^credentials(\..+)?$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)$/i,
  /\.(pem|key|p12|pfx|jks|keystore)$/i,
  /^\.npmrc$/i,
  /^\.netrc$/i,
];

/**
 * Identifies files likely to hold secrets/credentials so the viewer can show a
 * gentle one-click reveal shield during screen sharing or casual browsing.
 */
export function isSensitiveFilename(name: string): boolean {
  const base = name.split('/').pop() ?? name;
  if (/^\.env\.(example|sample|template)$/i.test(base)) return false;
  return SENSITIVE_NAME_PATTERNS.some((re) => re.test(base));
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb >= 100 ? kb.toFixed(0) : kb.toFixed(1)} KiB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb >= 100 ? mb.toFixed(0) : mb.toFixed(1)} MiB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GiB`;
}

export function formatMtimeShort(mtimeMs: number): string {
  if (!Number.isFinite(mtimeMs) || mtimeMs <= 0) return '—';
  try {
    const d = new Date(mtimeMs);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
  } catch {
    return '—';
  }
}

function shellSingleQuote(text: string): string {
  return `'${text.replace(/'/g, `'"'"'`)}'`;
}

export const MAX_LOCAL_SERVER_DOWNLOAD_BYTES = 100 * 1024 * 1024;
export const MAX_REMOTE_NODE_DOWNLOAD_BYTES = 16 * 1024 * 1024;

export function maxDownloadBytesForMachine(machine: string | undefined | null): number {
  const normalized = (machine ?? 'local').trim();
  return !normalized || normalized === 'local'
    ? MAX_LOCAL_SERVER_DOWNLOAD_BYTES
    : MAX_REMOTE_NODE_DOWNLOAD_BYTES;
}

/**
 * Returns true when a file resides on a remote host relative to the user's local device:
 * either the client is connected to a remote Muho Server (SSH tunnel, Direct, or remote Web host),
 * or the file belongs to a downstream remote execution machine (`machine !== 'local'`).
 */
export function isRemoteFileContext(
  fileMachine: string | undefined | null,
  remoteServer: boolean,
): boolean {
  if (remoteServer) return true;
  const normalized = (fileMachine ?? 'local').trim();
  return Boolean(normalized && normalized !== 'local');
}

export function buildRemoteInspectCommand(machine: string, absPath: string): string {
  const remoteLess = `less -- ${shellSingleQuote(absPath)}`;
  if (!machine || machine === 'local') {
    return remoteLess;
  }
  const safeHost = machine.replace(/[^A-Za-z0-9._:@-]/g, '');
  return `ssh ${safeHost || machine} ${shellSingleQuote(remoteLess)}`;
}
