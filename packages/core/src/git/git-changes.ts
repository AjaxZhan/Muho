import { closeSync, lstatSync, openSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { type HcClient, HcRpcError } from '@muho/hc-client';
import { looksLikeBinaryBytes, normalizeRelativeSubpath } from '../files/mission-files.ts';
import { machineShell } from '../system/windows.ts';

export const MAX_GIT_DIFF_BYTES = 512 * 1024;
const MAX_EXEC_OUTPUT_BYTES = 2 * 1024 * 1024;
const DEFAULT_GIT_TIMEOUT_MS = 12_000;

export type GitChangeStatus =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'untracked'
  | 'conflicted';

export interface GitChangedFileItem {
  path: string;
  origPath?: string;
  status: GitChangeStatus;
  staged?: boolean;
  unstaged?: boolean;
  additions: number;
  deletions: number;
  binary?: boolean;
}

export interface GitCommitSummary {
  sha: string;
  shortSha: string;
  subject: string;
  author: string;
  timestampMs: number;
  filesChanged: number;
  additions: number;
  deletions: number;
}

export interface GitBranchComparison {
  baseBranch: string;
  commitCount: number;
  files: GitChangedFileItem[];
}

export interface GitWorkspaceOverview {
  isGit: boolean;
  machine: string;
  workspacePath: string;
  repoRoot: string | null;
  branch: string | null;
  headSha: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  workingFiles: GitChangedFileItem[];
  commits: GitCommitSummary[];
  branchComparison: GitBranchComparison | null;
  fetchedAt: number;
}

export interface GitCommitDetail {
  sha: string;
  shortSha: string;
  subject: string;
  body: string;
  author: string;
  timestampMs: number;
  files: GitChangedFileItem[];
}

export interface GitFileDiffResponse {
  mode: 'working' | 'commit' | 'branch';
  path: string;
  sha?: string;
  baseBranch?: string;
  status: GitChangeStatus;
  binary: boolean;
  truncated: boolean;
  diff: string;
  additions: number;
  deletions: number;
}

export class GitChangesError extends Error {
  readonly kind: 'invalid_argument' | 'not_git' | 'not_found' | 'machine_offline' | 'timeout' | 'io';
  readonly httpStatus: number;

  constructor(
    kind: 'invalid_argument' | 'not_git' | 'not_found' | 'machine_offline' | 'timeout' | 'io',
    message: string,
  ) {
    super(message);
    this.name = 'GitChangesError';
    this.kind = kind;
    this.httpStatus =
      kind === 'invalid_argument'
        ? 400
        : kind === 'not_found' || kind === 'not_git'
          ? 404
          : kind === 'machine_offline'
            ? 503
            : kind === 'timeout'
              ? 504
              : 500;
  }
}

function expandLocalHome(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === '~') return homedir();
  if (trimmed.startsWith('~/')) return join(homedir(), trimmed.slice(2));
  return isAbsolute(trimmed) ? trimmed : resolve(trimmed);
}

export function validateCommitSha(raw: string): string {
  const trimmed = raw.trim();
  if (!/^[0-9a-fA-F]{4,40}$/.test(trimmed)) {
    throw new GitChangesError('invalid_argument', `Invalid commit SHA: "${raw}"`);
  }
  return trimmed;
}

export function validateGitRef(raw: string): string {
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.startsWith('-') ||
    trimmed.includes('..') ||
    trimmed.includes('\0') ||
    !/^[A-Za-z0-9._/@^~-]+$/.test(trimmed)
  ) {
    throw new GitChangesError('invalid_argument', `Invalid git ref: "${raw}"`);
  }
  return trimmed;
}

function normalizeGitFilePath(raw: string): string {
  try {
    const rel = normalizeRelativeSubpath(raw);
    if (!rel) {
      throw new GitChangesError('invalid_argument', 'File path is required');
    }
    return rel;
  } catch (err) {
    if (err instanceof GitChangesError) throw err;
    throw new GitChangesError(
      'invalid_argument',
      err instanceof Error ? err.message : 'Invalid file path',
    );
  }
}

async function drainBoundedStream(
  stream: ReadableStream<Uint8Array> | null | undefined,
  maxBytes: number,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  if (!stream) return { bytes: new Uint8Array(0), truncated: false };
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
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
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const ch of chunks) {
    out.set(ch, offset);
    offset += ch.byteLength;
  }
  return { bytes: out, truncated };
}

interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

async function runLocalProcess(
  argv: string[],
  options?: { cwd?: string; timeoutMs?: number; maxBytes?: number },
): Promise<ExecResult> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
  const maxBytes = options?.maxBytes ?? MAX_EXEC_OUTPUT_BYTES;
  const proc = Bun.spawn(argv, {
    cwd: options?.cwd,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      ...process.env,
      GIT_OPTIONAL_LOCKS: '0',
      GIT_TERMINAL_PROMPT: '0',
      LC_ALL: 'C',
    },
  });

  let timedOut = false;
  let killTimer: ReturnType<typeof setTimeout> | null = null;
  const timeoutTimer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill('SIGTERM');
    } catch {
      // ignore
    }
    killTimer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
    }, 1500);
  }, timeoutMs);

  try {
    const [outRes, errRes, exitCode] = await Promise.all([
      drainBoundedStream(proc.stdout, maxBytes),
      drainBoundedStream(proc.stderr, 64 * 1024),
      proc.exited,
    ]);
    if (timedOut) {
      throw new GitChangesError('timeout', `Git command timed out after ${timeoutMs}ms`);
    }
    return {
      code: exitCode,
      stdout: new TextDecoder('utf-8', { fatal: false }).decode(outRes.bytes),
      stderr: new TextDecoder('utf-8', { fatal: false }).decode(errRes.bytes),
      truncated: outRes.truncated,
    };
  } finally {
    clearTimeout(timeoutTimer);
    if (killTimer) clearTimeout(killTimer);
  }
}

export function parseNumstatOutput(
  raw: string,
): Map<string, { additions: number; deletions: number; binary: boolean }> {
  const map = new Map<string, { additions: number; deletions: number; binary: boolean }>();
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const addRaw = parts[0] ?? '';
    const delRaw = parts[1] ?? '';
    const path = parts.slice(2).join('\t').trim();
    if (!path) continue;
    const binary = addRaw === '-' || delRaw === '-';
    const additions = binary ? 0 : Number.parseInt(addRaw, 10) || 0;
    const deletions = binary ? 0 : Number.parseInt(delRaw, 10) || 0;
    const prev = map.get(path);
    if (prev) {
      map.set(path, {
        additions: prev.additions + additions,
        deletions: prev.deletions + deletions,
        binary: prev.binary || binary,
      });
    } else {
      map.set(path, { additions, deletions, binary });
    }
  }
  return map;
}

export function parsePorcelainStatusZ(
  raw: string,
  statsMap: Map<string, { additions: number; deletions: number; binary: boolean }>,
): GitChangedFileItem[] {
  const items: GitChangedFileItem[] = [];
  if (!raw) return items;
  const tokens = raw.split('\0');
  let i = 0;
  while (i < tokens.length) {
    const entry = tokens[i];
    i += 1;
    if (!entry || entry.length < 4) continue;
    const x = entry[0] ?? ' ';
    const y = entry[1] ?? ' ';
    const path = entry.slice(3);
    if (!path) continue;

    let origPath: string | undefined;
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      origPath = tokens[i] || undefined;
      i += 1;
    }

    let status: GitChangeStatus = 'modified';
    let staged = false;
    let unstaged = false;

    if (x === '?' && y === '?') {
      status = 'untracked';
      unstaged = true;
    } else if (x === '!' && y === '!') {
      continue;
    } else if (
      x === 'U' ||
      y === 'U' ||
      (x === 'A' && y === 'A') ||
      (x === 'D' && y === 'D')
    ) {
      status = 'conflicted';
      staged = true;
      unstaged = true;
    } else {
      staged = x !== ' ' && x !== '?';
      unstaged = y !== ' ' && y !== '?';
      if (x === 'R' || y === 'R') status = 'renamed';
      else if (x === 'A' || y === 'A') status = 'added';
      else if (x === 'D' || y === 'D') status = 'deleted';
      else status = 'modified';
    }

    const st = statsMap.get(path);
    items.push({
      path,
      ...(origPath ? { origPath } : {}),
      status,
      staged,
      unstaged,
      additions: st?.additions ?? 0,
      deletions: st?.deletions ?? 0,
      ...(st?.binary ? { binary: true } : {}),
    });
  }

  return items.sort((a, b) => a.path.localeCompare(b.path));
}

export function parseGitLogShortstat(raw: string): GitCommitSummary[] {
  const commits: GitCommitSummary[] = [];
  const blocks = raw.split('__MUHO_COMMIT__\x1f').slice(1);
  for (const block of blocks) {
    const lines = block.split('\n');
    const header = lines[0] ?? '';
    const [sha = '', shortSha = '', subject = '', author = '', tsRaw = '0'] = header.split('\x1f');
    if (!sha) continue;
    const timestampMs = (Number.parseInt(tsRaw, 10) || 0) * 1000;
    const statLine = lines.slice(1).find((l) => /files?\s+changed/i.test(l)) ?? '';
    const filesMatch = /(\d+)\s+files?\s+changed/i.exec(statLine);
    const insMatch = /(\d+)\s+insertions?\(\+\)/i.exec(statLine);
    const delMatch = /(\d+)\s+deletions?\(-\)/i.exec(statLine);
    commits.push({
      sha,
      shortSha: shortSha || sha.slice(0, 7),
      subject,
      author,
      timestampMs,
      filesChanged: filesMatch?.[1] ? Number.parseInt(filesMatch[1], 10) || 0 : 0,
      additions: insMatch?.[1] ? Number.parseInt(insMatch[1], 10) || 0 : 0,
      deletions: delMatch?.[1] ? Number.parseInt(delMatch[1], 10) || 0 : 0,
    });
  }
  return commits;
}

export function parseNameStatusWithNumstat(
  nameStatusRaw: string,
  numstatRaw: string,
): GitChangedFileItem[] {
  const numMap = parseNumstatOutput(numstatRaw);
  const items: GitChangedFileItem[] = [];
  for (const line of nameStatusRaw.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    const code = (parts[0] ?? '').trim();
    if (!code) continue;
    let status: GitChangeStatus = 'modified';
    let path = (parts[1] ?? '').trim();
    let origPath: string | undefined;
    if (code.startsWith('R') || code.startsWith('C')) {
      status = 'renamed';
      origPath = parts[1]?.trim();
      path = (parts[2] ?? '').trim();
    } else if (code.startsWith('A')) {
      status = 'added';
    } else if (code.startsWith('D')) {
      status = 'deleted';
    } else if (code.startsWith('U')) {
      status = 'conflicted';
    }
    if (!path) continue;
    const st = numMap.get(path);
    items.push({
      path,
      ...(origPath ? { origPath } : {}),
      status,
      additions: st?.additions ?? 0,
      deletions: st?.deletions ?? 0,
      ...(st?.binary ? { binary: true } : {}),
    });
  }
  return items;
}

export function synthesizeUntrackedUnifiedDiff(
  relPath: string,
  text: string,
): { diff: string; additions: number } {
  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.length === 0 ? [] : normalized.split('\n');
  // Avoid spurious trailing empty line when file ends with \n
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  const lineCount = lines.length;
  const header = [
    `diff --git a/${relPath} b/${relPath}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${relPath}`,
    `@@ -0,0 +1,${lineCount} @@`,
  ];
  const body = lines.map((l) => `+${l}`);
  return {
    diff: [...header, ...body].join('\n'),
    additions: lineCount,
  };
}

function countPatchAddDel(patch: string): { additions: number; deletions: number; binary: boolean } {
  let additions = 0;
  let deletions = 0;
  let binary = false;
  for (const line of patch.split('\n')) {
    if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
      binary = true;
    } else if (line.startsWith('+') && !line.startsWith('+++ ')) {
      additions += 1;
    } else if (line.startsWith('-') && !line.startsWith('--- ')) {
      deletions += 1;
    }
  }
  return { additions, deletions, binary };
}

function parseAheadBehind(raw: string): { ahead: number; behind: number } {
  const trimmed = raw.trim();
  if (!trimmed) return { ahead: 0, behind: 0 };
  const [behindRaw, aheadRaw] = trimmed.split(/\s+/);
  return {
    behind: Number.parseInt(behindRaw ?? '0', 10) || 0,
    ahead: Number.parseInt(aheadRaw ?? '0', 10) || 0,
  };
}

const OVERVIEW_SCRIPT = [
  'WS="$1"',
  'LIMIT="$2"',
  'case "$WS" in',
  '  "~") WS="$HOME" ;;',
  '  "~/"*) WS="$HOME/${WS#~/}" ;;',
  'esac',
  'if [ ! -d "$WS" ]; then printf "__MUHO_NOT_GIT__\\n"; exit 0; fi',
  'cd "$WS" 2>/dev/null || { printf "__MUHO_NOT_GIT__\\n"; exit 0; }',
  'export GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0 LC_ALL=C',
  'ROOT=$(git rev-parse --show-toplevel 2>/dev/null) || { printf "__MUHO_NOT_GIT__\\n"; exit 0; }',
  'cd "$ROOT" 2>/dev/null || true',
  'BRANCH=$(git symbolic-ref --short HEAD 2>/dev/null || true)',
  'HEAD_SHA=$(git rev-parse --short HEAD 2>/dev/null || true)',
  'UPSTREAM=$(git rev-parse --abbrev-ref --symbolic-full-name @{u} 2>/dev/null || true)',
  'AB=""',
  'if [ -n "$UPSTREAM" ]; then AB=$(git rev-list --left-right --count "$UPSTREAM...HEAD" 2>/dev/null || true); fi',
  'BASE_REF=""',
  'ORIGIN_HEAD=$(git symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null || true)',
  'if [ -n "$ORIGIN_HEAD" ] && git rev-parse --verify "$ORIGIN_HEAD" >/dev/null 2>&1; then',
  '  BASE_REF="$ORIGIN_HEAD"',
  'elif git rev-parse --verify refs/heads/main >/dev/null 2>&1; then',
  '  BASE_REF="main"',
  'elif git rev-parse --verify refs/heads/master >/dev/null 2>&1; then',
  '  BASE_REF="master"',
  'elif [ -n "$UPSTREAM" ]; then',
  '  BASE_REF="$UPSTREAM"',
  'fi',
  'SHOW_BRANCH_DIFF=0',
  'BRANCH_COUNT=0',
  'if [ -n "$BASE_REF" ] && [ -n "$HEAD_SHA" ]; then',
  '  BASE_SHORT="${BASE_REF#origin/}"',
  '  if [ -z "$BRANCH" ] || { [ "$BRANCH" != "$BASE_REF" ] && [ "$BRANCH" != "$BASE_SHORT" ]; }; then',
  '    if git merge-base "$BASE_REF" HEAD >/dev/null 2>&1; then',
  '      BRANCH_COUNT=$(git rev-list --count "$BASE_REF..HEAD" 2>/dev/null || echo 0)',
  '      if [ "${BRANCH_COUNT:-0}" -gt 0 ] 2>/dev/null; then SHOW_BRANCH_DIFF=1; fi',
  '    fi',
  '  fi',
  'fi',
  'printf "__MUHO_META__\\n%s\\n%s\\n%s\\n%s\\n%s\\n%s\\n%s\\n" "$ROOT" "$BRANCH" "$HEAD_SHA" "$UPSTREAM" "$AB" "$BASE_REF" "$BRANCH_COUNT"',
  'printf "__MUHO_STATUS_Z__\\n"',
  'git status --porcelain=v1 -uall -z 2>/dev/null || true',
  'printf "\\n__MUHO_NUMSTAT_WT__\\n"',
  'git diff --numstat --no-renames 2>/dev/null || true',
  'printf "\\n__MUHO_NUMSTAT_STAGED__\\n"',
  'git diff --cached --numstat --no-renames 2>/dev/null || true',
  'printf "\\n__MUHO_LOG__\\n"',
  'git log -n "$LIMIT" --date=unix --format="__MUHO_COMMIT__%x1f%H%x1f%h%x1f%s%x1f%an%x1f%at" --shortstat 2>/dev/null || true',
  'printf "\\n__MUHO_BRANCH_NS__\\n"',
  'if [ "$SHOW_BRANCH_DIFF" = "1" ]; then git diff --name-status --no-renames "$BASE_REF...HEAD" 2>/dev/null || true; fi',
  'printf "\\n__MUHO_BRANCH_NUM__\\n"',
  'if [ "$SHOW_BRANCH_DIFF" = "1" ]; then git diff --numstat --no-renames "$BASE_REF...HEAD" 2>/dev/null || true; fi',
].join('\n');

const COMMIT_DETAIL_SCRIPT = [
  'WS="$1"',
  'SHA="$2"',
  'case "$WS" in',
  '  "~") WS="$HOME" ;;',
  '  "~/"*) WS="$HOME/${WS#~/}" ;;',
  'esac',
  'cd "$WS" 2>/dev/null || exit 2',
  'export GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0 LC_ALL=C',
  'ROOT=$(git rev-parse --show-toplevel 2>/dev/null) || exit 2',
  'cd "$ROOT" 2>/dev/null || true',
  'git show -s --format="%H%x1f%h%x1f%s%x1f%an%x1f%at%x1f%b" "$SHA" 2>/dev/null || exit 3',
  'printf "\\n__MUHO_COMMIT_NS__\\n"',
  'git show --format="" --name-status --no-renames -m --first-parent "$SHA" 2>/dev/null || true',
  'printf "\\n__MUHO_COMMIT_NUM__\\n"',
  'git show --format="" --numstat --no-renames -m --first-parent "$SHA" 2>/dev/null || true',
].join('\n');

const FILE_DIFF_SCRIPT = [
  'WS="$1"',
  'MODE="$2"',
  'REL="$3"',
  'SHA="$4"',
  'BASE="$5"',
  'MAX_BYTES="$6"',
  'case "$WS" in',
  '  "~") WS="$HOME" ;;',
  '  "~/"*) WS="$HOME/${WS#~/}" ;;',
  'esac',
  'cd "$WS" 2>/dev/null || exit 2',
  'export GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0 LC_ALL=C',
  'ROOT=$(git rev-parse --show-toplevel 2>/dev/null) || exit 2',
  'cd "$ROOT" 2>/dev/null || true',
  'if [ "$MODE" = "commit" ]; then',
  '  git show --format="" --patch --no-color -m --first-parent "$SHA" -- "$REL" 2>/dev/null | head -c "$MAX_BYTES"',
  '  exit 0',
  'fi',
  'if [ "$MODE" = "branch" ]; then',
  '  git diff --no-color "$BASE...HEAD" -- "$REL" 2>/dev/null | head -c "$MAX_BYTES"',
  '  exit 0',
  'fi',
  'IS_UNTRACKED=$(git ls-files --others --exclude-standard -- "$REL" 2>/dev/null || true)',
  'if [ -n "$IS_UNTRACKED" ] && [ -f "$REL" ]; then',
  '  printf "__MUHO_UNTRACKED_B64__\\n"',
  '  head -c "$MAX_BYTES" -- "$REL" | base64',
  '  exit 0',
  'fi',
  'if git rev-parse --verify HEAD >/dev/null 2>&1; then',
  '  git diff --no-color HEAD -- "$REL" 2>/dev/null | head -c "$MAX_BYTES"',
  'else',
  '  git diff --no-color --cached -- "$REL" 2>/dev/null | head -c "$MAX_BYTES"',
  'fi',
].join('\n');

export class GitChangesService {
  private readonly hc: HcClient;

  constructor(hc: HcClient) {
    this.hc = hc;
  }

  private async runShellScript(
    machine: string,
    script: string,
    args: string[],
    timeoutSec = 15,
  ): Promise<ExecResult> {
    if (machine === 'local') {
      const normalizedArgs = args.map((arg, idx) => (idx === 0 ? expandLocalHome(arg) : arg));
      return runLocalProcess([machineShell(machine), '-c', script, '--', ...normalizedArgs], {
        timeoutMs: timeoutSec * 1000,
      });
    }
    try {
      const res = await this.hc.machineExec({
        on: machine,
        argv: ['/bin/sh', '-c', script, '--', ...args],
        timeout: timeoutSec,
      });
      return {
        code: res.code ?? -1,
        stdout: Buffer.from(res.stdout, 'base64').toString('utf8'),
        stderr: Buffer.from(res.stderr, 'base64').toString('utf8'),
        truncated: false,
      };
    } catch (err) {
      if (
        err instanceof HcRpcError &&
        (err.kind === 'unavailable' || err.kind === 'machine_unknown')
      ) {
        throw new GitChangesError('machine_offline', `Remote machine "${machine}" is offline`);
      }
      throw new GitChangesError('io', err instanceof Error ? err.message : String(err));
    }
  }

  async inspectWorkspace(options: {
    machine: string;
    workspacePath: string;
    commitLimit?: number;
  }): Promise<GitWorkspaceOverview> {
    const limit = Math.max(1, Math.min(50, Math.floor(options.commitLimit ?? 20)));
    const execRes = await this.runShellScript(options.machine, OVERVIEW_SCRIPT, [
      options.workspacePath,
      String(limit),
    ]);

    const fetchedAt = Date.now();
    if (!execRes.stdout || execRes.stdout.startsWith('__MUHO_NOT_GIT__')) {
      return {
        isGit: false,
        machine: options.machine,
        workspacePath: options.workspacePath,
        repoRoot: null,
        branch: null,
        headSha: null,
        upstream: null,
        ahead: 0,
        behind: 0,
        workingFiles: [],
        commits: [],
        branchComparison: null,
        fetchedAt,
      };
    }

    const extractSection = (text: string, startMarker: string, endMarker?: string): string => {
      const startIdx = text.indexOf(startMarker);
      if (startIdx === -1) return '';
      const from = startIdx + startMarker.length;
      if (!endMarker) return text.slice(from);
      const endIdx = text.indexOf(endMarker, from);
      return endIdx === -1 ? text.slice(from) : text.slice(from, endIdx);
    };

    const metaLines = extractSection(execRes.stdout, '__MUHO_META__\n', '__MUHO_STATUS_Z__\n').split(
      '\n',
    );
    const repoRoot = metaLines[0]?.trim() || null;
    const branch = metaLines[1]?.trim() || null;
    const headSha = metaLines[2]?.trim() || null;
    const upstream = metaLines[3]?.trim() || null;
    const { ahead, behind } = parseAheadBehind(metaLines[4] ?? '');
    const baseBranch = metaLines[5]?.trim() || '';
    const branchCommitCount = Number.parseInt(metaLines[6]?.trim() ?? '0', 10) || 0;

    const statusZRaw = extractSection(
      execRes.stdout,
      '__MUHO_STATUS_Z__\n',
      '\n__MUHO_NUMSTAT_WT__\n',
    );
    const wtNumstatRaw = extractSection(
      execRes.stdout,
      '\n__MUHO_NUMSTAT_WT__\n',
      '\n__MUHO_NUMSTAT_STAGED__\n',
    );
    const stagedNumstatRaw = extractSection(
      execRes.stdout,
      '\n__MUHO_NUMSTAT_STAGED__\n',
      '\n__MUHO_LOG__\n',
    );
    const logRaw = extractSection(execRes.stdout, '\n__MUHO_LOG__\n', '\n__MUHO_BRANCH_NS__\n');
    const branchNsRaw = extractSection(
      execRes.stdout,
      '\n__MUHO_BRANCH_NS__\n',
      '\n__MUHO_BRANCH_NUM__\n',
    );
    const branchNumRaw = extractSection(execRes.stdout, '\n__MUHO_BRANCH_NUM__\n');

    const combinedNumstat = parseNumstatOutput(`${wtNumstatRaw}\n${stagedNumstatRaw}`);
    const workingFiles = parsePorcelainStatusZ(statusZRaw, combinedNumstat);
    const commits = parseGitLogShortstat(logRaw);
    const branchFiles =
      baseBranch && branchCommitCount > 0
        ? parseNameStatusWithNumstat(branchNsRaw, branchNumRaw)
        : [];
    const branchComparison: GitBranchComparison | null =
      baseBranch && branchCommitCount > 0
        ? {
            baseBranch,
            commitCount: branchCommitCount,
            files: branchFiles,
          }
        : null;

    return {
      isGit: Boolean(repoRoot),
      machine: options.machine,
      workspacePath: options.workspacePath,
      repoRoot,
      branch,
      headSha,
      upstream,
      ahead,
      behind,
      workingFiles,
      commits,
      branchComparison,
      fetchedAt,
    };
  }

  async getCommitDetail(options: {
    machine: string;
    workspacePath: string;
    sha: string;
  }): Promise<GitCommitDetail> {
    const safeSha = validateCommitSha(options.sha);
    const execRes = await this.runShellScript(options.machine, COMMIT_DETAIL_SCRIPT, [
      options.workspacePath,
      safeSha,
    ]);
    if (execRes.code === 2) {
      throw new GitChangesError('not_git', 'Target workspace is not a Git repository');
    }
    if (execRes.code !== 0) {
      throw new GitChangesError('not_found', `Commit "${safeSha}" not found`);
    }

    const nsMarker = '\n__MUHO_COMMIT_NS__\n';
    const numMarker = '\n__MUHO_COMMIT_NUM__\n';
    const nsIdx = execRes.stdout.indexOf(nsMarker);
    const numIdx = execRes.stdout.indexOf(numMarker);

    const headerPart = nsIdx === -1 ? execRes.stdout : execRes.stdout.slice(0, nsIdx);
    const nsPart =
      nsIdx === -1
        ? ''
        : numIdx === -1
          ? execRes.stdout.slice(nsIdx + nsMarker.length)
          : execRes.stdout.slice(nsIdx + nsMarker.length, numIdx);
    const numPart = numIdx === -1 ? '' : execRes.stdout.slice(numIdx + numMarker.length);

    const [
      sha = safeSha,
      shortSha = safeSha.slice(0, 7),
      subject = '',
      author = '',
      tsRaw = '0',
      ...bodyParts
    ] = headerPart.split('\x1f');
    const body = bodyParts.join('\x1f').trim();
    const timestampMs = (Number.parseInt(tsRaw, 10) || 0) * 1000;
    const files = parseNameStatusWithNumstat(nsPart, numPart);

    return {
      sha: sha.trim(),
      shortSha: shortSha.trim() || safeSha.slice(0, 7),
      subject: subject.trim(),
      body,
      author: author.trim(),
      timestampMs,
      files,
    };
  }

  async getFileDiff(options: {
    machine: string;
    workspacePath: string;
    mode: 'working' | 'commit' | 'branch';
    path: string;
    sha?: string;
    baseBranch?: string;
  }): Promise<GitFileDiffResponse> {
    const relPath = normalizeGitFilePath(options.path);
    const safeSha = options.mode === 'commit' ? validateCommitSha(options.sha ?? '') : '';
    const safeBase = options.mode === 'branch' ? validateGitRef(options.baseBranch ?? '') : '';

    // Local fast path for untracked files avoids base64 overhead
    if (options.machine === 'local' && options.mode === 'working') {
      const wsAbs = expandLocalHome(options.workspacePath);
      const topRes = await runLocalProcess(['git', 'rev-parse', '--show-toplevel'], { cwd: wsAbs });
      if (topRes.code !== 0) {
        throw new GitChangesError('not_git', 'Target workspace is not a Git repository');
      }
      const repoRoot = topRes.stdout.trim();
      const untrackedRes = await runLocalProcess(
        ['git', 'ls-files', '--others', '--exclude-standard', '--', relPath],
        { cwd: repoRoot },
      );
      if (untrackedRes.stdout.trim()) {
        const absFile = resolve(repoRoot, relPath);
        const relCheck = relative(repoRoot, absFile);
        if (relCheck.startsWith('..') || relCheck.startsWith(`..${sep}`) || isAbsolute(relCheck)) {
          throw new GitChangesError('invalid_argument', 'Path escapes repository root');
        }
        let st;
        try {
          st = lstatSync(absFile);
        } catch {
          throw new GitChangesError('not_found', `File not found: ${relPath}`);
        }
        if (st.isSymbolicLink()) {
          // Ensure symlink target stays within repo root or show link target safely
          try {
            st = statSync(absFile);
          } catch {
            return {
              mode: 'working',
              path: relPath,
              status: 'untracked',
              binary: false,
              truncated: false,
              diff: '',
              additions: 0,
              deletions: 0,
            };
          }
        }
        if (!st.isFile()) {
          return {
            mode: 'working',
            path: relPath,
            status: 'untracked',
            binary: false,
            truncated: false,
            diff: '',
            additions: 0,
            deletions: 0,
          };
        }
        const truncated = st.size > MAX_GIT_DIFF_BYTES;
        const readCap = Math.min(st.size, MAX_GIT_DIFF_BYTES);
        const buf = Buffer.allocUnsafe(readCap);
        const fd = openSync(absFile, 'r');
        let readLen = 0;
        try {
          while (readLen < readCap) {
            const n = readSync(fd, buf, readLen, readCap - readLen, readLen);
            if (n <= 0) break;
            readLen += n;
          }
        } finally {
          closeSync(fd);
        }
        const slice = buf.subarray(0, readLen);
        if (looksLikeBinaryBytes(slice)) {
          return {
            mode: 'working',
            path: relPath,
            status: 'untracked',
            binary: true,
            truncated: false,
            diff: '',
            additions: 0,
            deletions: 0,
          };
        }
        const text = new TextDecoder('utf-8', { fatal: false }).decode(slice);
        const synth = synthesizeUntrackedUnifiedDiff(relPath, text);
        return {
          mode: 'working',
          path: relPath,
          status: 'untracked',
          binary: false,
          truncated,
          diff: synth.diff,
          additions: synth.additions,
          deletions: 0,
        };
      }
    }

    const execRes = await this.runShellScript(options.machine, FILE_DIFF_SCRIPT, [
      options.workspacePath,
      options.mode,
      relPath,
      safeSha,
      safeBase,
      String(MAX_GIT_DIFF_BYTES + 1),
    ]);
    if (execRes.code === 2) {
      throw new GitChangesError('not_git', 'Target workspace is not a Git repository');
    }

    if (execRes.stdout.startsWith('__MUHO_UNTRACKED_B64__\n')) {
      const b64 = execRes.stdout.slice('__MUHO_UNTRACKED_B64__\n'.length).replace(/\s+/g, '');
      const bytes = Buffer.from(b64, 'base64');
      const truncated = bytes.length > MAX_GIT_DIFF_BYTES;
      const slice = truncated ? bytes.subarray(0, MAX_GIT_DIFF_BYTES) : bytes;
      if (looksLikeBinaryBytes(slice)) {
        return {
          mode: 'working',
          path: relPath,
          status: 'untracked',
          binary: true,
          truncated: false,
          diff: '',
          additions: 0,
          deletions: 0,
        };
      }
      const text = new TextDecoder('utf-8', { fatal: false }).decode(slice);
      const synth = synthesizeUntrackedUnifiedDiff(relPath, text);
      return {
        mode: 'working',
        path: relPath,
        status: 'untracked',
        binary: false,
        truncated,
        diff: synth.diff,
        additions: synth.additions,
        deletions: 0,
      };
    }

    const rawBytesLen = Buffer.byteLength(execRes.stdout, 'utf8');
    const truncated = execRes.truncated || rawBytesLen > MAX_GIT_DIFF_BYTES;
    const diffText = truncated
      ? Buffer.from(execRes.stdout, 'utf8').subarray(0, MAX_GIT_DIFF_BYTES).toString('utf8')
      : execRes.stdout;
    const counts = countPatchAddDel(diffText);
    const status: GitChangeStatus = diffText.includes('\nnew file mode ')
      ? 'added'
      : diffText.includes('\ndeleted file mode ')
        ? 'deleted'
        : diffText.includes('\nrename from ')
          ? 'renamed'
          : 'modified';

    return {
      mode: options.mode,
      path: relPath,
      ...(safeSha ? { sha: safeSha } : {}),
      ...(safeBase ? { baseBranch: safeBase } : {}),
      status,
      binary: counts.binary,
      truncated,
      diff: diffText,
      additions: counts.additions,
      deletions: counts.deletions,
    };
  }
}
