import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface OpenTargetRequest {
  target: string;
  fallbackTarget?: string;
  cwd?: string;
  machine?: string;
}

export type ResolvedOpenTarget =
  | {
      kind: 'url';
      url: string;
      display: string;
    }
  | {
      kind: 'path';
      path: string;
      display: string;
      line?: number;
      column?: number;
    };

export type OpenTargetErrorKind = 'invalid_argument' | 'not_found' | 'remote_path' | 'io';

export class OpenTargetError extends Error {
  readonly status: 400 | 404 | 422 | 500;
  readonly kind: OpenTargetErrorKind;

  constructor(status: 400 | 404 | 422 | 500, kind: OpenTargetErrorKind, message: string) {
    super(message);
    this.name = 'OpenTargetError';
    this.status = status;
    this.kind = kind;
  }
}

export type ExternalTargetOpener = (resolved: ResolvedOpenTarget) => Promise<void>;

const ALLOWED_EXTERNAL_URL_PROTOCOLS = new Set([
  'http:',
  'https:',
  'mailto:',
  'vscode:',
  'cursor:',
]);

const EXPLICIT_SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]+):/;

function stripWrappingDelimiters(raw: string): string {
  let value = raw.trim();
  const pairs: Array<[string, string]> = [
    ['"', '"'],
    ["'", "'"],
    ['`', '`'],
    ['<', '>'],
  ];
  for (const [openChar, closeChar] of pairs) {
    if (value.length >= 2 && value.startsWith(openChar) && value.endsWith(closeChar)) {
      value = value.slice(1, -1).trim();
    }
  }
  return value;
}

function expandPathAgainstBase(rawPath: string, baseDir: string, homeDir: string): string {
  if (rawPath === '~') return homeDir;
  if (rawPath.startsWith('~/')) return join(homeDir, rawPath.slice(2));
  if (isAbsolute(rawPath)) return rawPath;
  return resolve(baseDir, rawPath);
}

function extractLineAndColumn(rawPath: string): {
  basePath: string;
  line?: number;
  column?: number;
} {
  const colonMatch = rawPath.match(/^(.+?):(\d+)(?::(\d+))?$/);
  if (colonMatch) {
    const [, base, lineStr, colStr] = colonMatch;
    if (base) {
      return {
        basePath: base,
        line: Number.parseInt(lineStr, 10),
        column: colStr ? Number.parseInt(colStr, 10) : undefined,
      };
    }
  }
  const hashMatch = rawPath.match(/^(.+?)#L(\d+)(?:C(\d+))?(?:-L?\d+(?:C\d+)?)?$/i);
  if (hashMatch) {
    const [, base, lineStr, colStr] = hashMatch;
    if (base) {
      return {
        basePath: base,
        line: Number.parseInt(lineStr, 10),
        column: colStr ? Number.parseInt(colStr, 10) : undefined,
      };
    }
  }
  return { basePath: rawPath };
}

function parseFileUrlCandidate(raw: string): {
  filePath: string;
  line?: number;
  column?: number;
} {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new OpenTargetError(400, 'invalid_argument', `无效的 file:// 链接: ${raw}`);
  }
  let line: number | undefined;
  let column: number | undefined;
  if (parsed.hash) {
    const hashMatch = parsed.hash.match(/^#L(\d+)(?:C(\d+))?(?:-L?\d+(?:C\d+)?)?$/i);
    if (hashMatch) {
      line = Number.parseInt(hashMatch[1], 10);
      column = hashMatch[2] ? Number.parseInt(hashMatch[2], 10) : undefined;
    }
    parsed.hash = '';
  }
  parsed.search = '';
  let decodedPath: string;
  try {
    decodedPath = fileURLToPath(parsed);
  } catch {
    throw new OpenTargetError(400, 'invalid_argument', `无法解析 file:// 路径: ${raw}`);
  }
  if (line === undefined) {
    const extracted = extractLineAndColumn(decodedPath);
    if (!existsSync(decodedPath) && extracted.line !== undefined) {
      return {
        filePath: extracted.basePath,
        line: extracted.line,
        column: extracted.column,
      };
    }
  }
  return { filePath: decodedPath, line, column };
}

function resolveLocalPathCandidate(
  rawCandidate: string,
  baseDir: string,
  homeDir: string,
): { resolved: ResolvedOpenTarget | null; attemptedPath: string } {
  const cleaned = stripWrappingDelimiters(rawCandidate);
  if (!cleaned) {
    return { resolved: null, attemptedPath: '' };
  }

  let candidatePath = cleaned;
  let presetLine: number | undefined;
  let presetColumn: number | undefined;
  if (/^file:/i.test(cleaned)) {
    const parsedFile = parseFileUrlCandidate(cleaned);
    candidatePath = parsedFile.filePath;
    presetLine = parsedFile.line;
    presetColumn = parsedFile.column;
  }

  const exactPath = expandPathAgainstBase(candidatePath, baseDir, homeDir);
  if (existsSync(exactPath)) {
    return {
      resolved: {
        kind: 'path',
        path: exactPath,
        display: exactPath,
        line: presetLine,
        column: presetColumn,
      },
      attemptedPath: exactPath,
    };
  }

  if (presetLine === undefined) {
    const stripped = extractLineAndColumn(candidatePath);
    if (stripped.line !== undefined) {
      const strippedExpanded = expandPathAgainstBase(stripped.basePath, baseDir, homeDir);
      if (existsSync(strippedExpanded)) {
        return {
          resolved: {
            kind: 'path',
            path: strippedExpanded,
            display: strippedExpanded,
            line: stripped.line,
            column: stripped.column,
          },
          attemptedPath: strippedExpanded,
        };
      }
      return { resolved: null, attemptedPath: strippedExpanded };
    }
  }

  return { resolved: null, attemptedPath: exactPath };
}

export function resolveOpenTarget(
  request: OpenTargetRequest,
  options?: { homeDir?: string; defaultBaseDir?: string },
): ResolvedOpenTarget {
  const target = stripWrappingDelimiters(request.target ?? '');
  if (!target) {
    throw new OpenTargetError(400, 'invalid_argument', 'Missing required `target`');
  }
  if (target.length > 4096) {
    throw new OpenTargetError(400, 'invalid_argument', 'Target exceeds maximum length');
  }

  const schemeMatch = target.match(EXPLICIT_SCHEME_RE);
  if (schemeMatch) {
    const protocol = `${schemeMatch[1].toLowerCase()}:`;
    if (protocol !== 'file:') {
      if (!ALLOWED_EXTERNAL_URL_PROTOCOLS.has(protocol)) {
        throw new OpenTargetError(400, 'invalid_argument', `不支持打开该协议链接: ${protocol}`);
      }
      let parsed: URL;
      try {
        parsed = new URL(target);
      } catch {
        throw new OpenTargetError(400, 'invalid_argument', `无效的 URL: ${target}`);
      }
      return {
        kind: 'url',
        url: parsed.toString(),
        display: parsed.toString(),
      };
    }
  }

  const machine = (request.machine ?? 'local').trim() || 'local';
  if (machine !== 'local') {
    throw new OpenTargetError(422, 'remote_path', `远端设备 (${machine}) 路径无法直接在本地打开`);
  }

  const homeDir = options?.homeDir ?? homedir();
  const fallbackBaseDir = options?.defaultBaseDir ?? homeDir;
  const rawCwd = request.cwd?.trim();
  const baseDir = rawCwd
    ? expandPathAgainstBase(rawCwd, fallbackBaseDir, homeDir)
    : fallbackBaseDir;

  const primary = resolveLocalPathCandidate(target, baseDir, homeDir);
  if (primary.resolved) {
    return primary.resolved;
  }

  const fallbackRaw = request.fallbackTarget ? stripWrappingDelimiters(request.fallbackTarget) : '';
  if (fallbackRaw && fallbackRaw !== target) {
    const fallback = resolveLocalPathCandidate(fallbackRaw, baseDir, homeDir);
    if (fallback.resolved) {
      return fallback.resolved;
    }
  }

  throw new OpenTargetError(404, 'not_found', `路径不存在: ${primary.attemptedPath || target}`);
}

export async function openExternalTarget(
  resolved: ResolvedOpenTarget,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  const arg = resolved.kind === 'url' ? resolved.url : resolved.path;
  const command: string[] =
    platform === 'darwin'
      ? ['/usr/bin/open', arg]
      : platform === 'win32'
        ? ['rundll32.exe', 'url.dll,FileProtocolHandler', arg]
        : ['xdg-open', arg];

  try {
    const proc = Bun.spawn(command, {
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'pipe',
    });

    if (platform === 'linux') {
      const timeoutMs = 1500;
      const race = await Promise.race([
        proc.exited.then((code) => ({ done: true as const, code })),
        new Promise<{ done: false }>((resolveTimer) =>
          setTimeout(() => resolveTimer({ done: false }), timeoutMs),
        ),
      ]);
      if (race.done && race.code !== 0) {
        const stderrText = await new Response(proc.stderr).text();
        throw new OpenTargetError(
          500,
          'io',
          stderrText.trim() || `${command[0]} exited with code ${race.code}`,
        );
      }
      return;
    }

    const [exitCode, stderrText] = await Promise.all([
      proc.exited,
      new Response(proc.stderr).text(),
    ]);
    if (exitCode !== 0) {
      throw new OpenTargetError(
        500,
        'io',
        stderrText.trim() || `${command[0]} exited with code ${exitCode}`,
      );
    }
  } catch (err) {
    if (err instanceof OpenTargetError) throw err;
    throw new OpenTargetError(500, 'io', err instanceof Error ? err.message : String(err));
  }
}
