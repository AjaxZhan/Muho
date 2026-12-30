import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { HcClient } from '@muho/hc-client';
import { sha256Hex } from '../storage/mission-store.ts';
import { windowsHookCommand } from '../system/windows.ts';
import { posixSessionStartCommand } from './session-start-command.ts';
import { runPythonDiscovery, type SessionDiscoveryOptions } from './harness-assets.ts';

export interface PreToolUseDecision {
  allowed: boolean;
  reason?: string;
  suggestion?: string;
}

const MUTATING_HC_SUBCOMMANDS = new Set(['send', 'run', 'keys', 'interrupt', 'kill']);
const READONLY_HC_SUBCOMMANDS = new Set(['exec', 'ls', 'get', 'read', 'machine', 'file', 'status']);
const WRAPPER_BINS = new Set(['env', 'command', 'exec', 'nohup', 'time']);
const HC_FLAGS_WITH_VALUE = new Set(['--session', '--on', '-m']);

const SENSITIVE_MUHO_CRED_FILE_RE =
  /(?:\.muho|\$MUHO_HOME|\$\{MUHO_HOME\}|MUHO_HOME)[\s"'`+(),/\\-]{0,32}(?:(?:daemon|auth|feishu|openviking|server-credentials)\.json|servers\.yaml|muho\.db(?:-wal|-shm)?)\b/i;

const PROTECTED_MUHO_FILES = new Set([
  'daemon.json',
  'auth.json',
  'feishu.json',
  'openviking.json',
  'servers.yaml',
  'server-credentials.json',
  'muho.db',
  'muho.db-wal',
  'muho.db-shm',
]);

const SEARCH_TOOLS = new Set(['grep', 'glob', 'find', 'ls', 'list_dir', 'search']);

function normalizeProtectedDir(dirPath: string): string {
  return dirPath.replace(/[\\/]+$/, '').toLowerCase();
}

function collectProtectedHomeDirs(extraHomes: readonly string[]): string[] {
  const dirs: string[] = [];
  for (const raw of [join(homedir(), '.muho'), ...extraHomes]) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    const abs = resolve(trimmed);
    dirs.push(abs);
    try {
      if (existsSync(abs)) dirs.push(realpathSync(abs));
    } catch {
      // ignore
    }
  }
  return Array.from(new Set(dirs.map(normalizeProtectedDir)));
}

function resolveCandidateFilePaths(rawPath: string, cwd: string): string[] {
  let cleaned = rawPath.trim();
  if (!cleaned) return [];
  if (cleaned.startsWith('@')) cleaned = cleaned.slice(1);
  cleaned = cleaned.replace(/#.*$/, '');
  const winDrive = /^[a-zA-Z]:[\\/]/.test(cleaned);
  const colonIdx = cleaned.indexOf(':', winDrive ? 2 : 0);
  if (colonIdx !== -1) cleaned = cleaned.slice(0, colonIdx);
  if (cleaned.startsWith('~/') || cleaned.startsWith('~\\')) {
    cleaned = join(homedir(), cleaned.slice(2));
  }
  cleaned = cleaned.trim();
  if (!cleaned) return [];

  const abs = resolve(cwd, cleaned);
  const candidates = [abs];
  try {
    if (existsSync(abs)) {
      candidates.push(realpathSync(abs));
    } else {
      const parent = dirname(abs);
      if (existsSync(parent)) {
        candidates.push(join(realpathSync(parent), basename(abs)));
      }
    }
  } catch {
    // ignore realpath failures
  }
  return candidates;
}

function extractToolInputPaths(input: Record<string, unknown> | undefined): string[] {
  if (!input) return [];
  const out: string[] = [];
  const keys = [
    'path',
    'file_path',
    'filePath',
    'target',
    'target_file',
    'targetPath',
    'source',
    'destination',
    'dest',
    'directory',
    'dir',
    'cwd',
  ];
  for (const key of keys) {
    const val = input[key];
    if (typeof val === 'string' && val.trim()) {
      out.push(val);
    }
  }
  for (const arrKey of ['paths', 'files', 'targets']) {
    const val = input[arrKey];
    if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === 'string' && item.trim()) {
          out.push(item);
        } else if (item && typeof item === 'object' && !Array.isArray(item)) {
          const rec = item as Record<string, unknown>;
          for (const subKey of ['path', 'file_path', 'filePath', 'target']) {
            if (typeof rec[subKey] === 'string' && (rec[subKey] as string).trim()) {
              out.push(rec[subKey] as string);
            }
          }
        }
      }
    }
  }
  return out;
}

/**
 * Evaluates a full PreToolUse hook payload across shell commands and file/search tools
 * (blocking reads/writes/edits/searches targeting protected `$MUHO_HOME` control-plane files,
 * including symlinks and relative paths).
 */
export function evaluatePreToolUsePayload(
  body: Record<string, unknown>,
  options?: { protectedHomes?: readonly string[]; fallbackCwd?: string },
): PreToolUseDecision {
  const toolCall = body.toolCall as { args?: Record<string, unknown>; name?: unknown } | undefined;
  const toolInput =
    body.tool_input && typeof body.tool_input === 'object' && !Array.isArray(body.tool_input)
      ? (body.tool_input as Record<string, unknown>)
      : toolCall?.args && typeof toolCall.args === 'object' && !Array.isArray(toolCall.args)
        ? toolCall.args
        : undefined;
  const rawToolName =
    typeof body.tool_name === 'string'
      ? body.tool_name
      : typeof toolCall?.name === 'string'
        ? toolCall.name
        : '';
  const toolName = rawToolName.trim().toLowerCase();

  const command =
    typeof body.command === 'string'
      ? body.command
      : typeof toolInput?.CommandLine === 'string'
        ? toolInput.CommandLine
        : typeof toolInput?.command === 'string'
          ? toolInput.command
          : typeof toolInput?.cmd === 'string'
            ? toolInput.cmd
            : '';

  if (command) {
    const cmdDecision = evaluatePreToolUseCommand(command);
    if (!cmdDecision.allowed) return cmdDecision;
  }

  const candidatePaths = extractToolInputPaths(toolInput);
  if (candidatePaths.length > 0) {
    const cwd =
      typeof body.cwd === 'string' && body.cwd.trim()
        ? body.cwd.trim()
        : options?.fallbackCwd?.trim() || process.cwd();
    const protectedDirs = collectProtectedHomeDirs(options?.protectedHomes ?? []);
    for (const rawPath of candidatePaths) {
      for (const cand of resolveCandidateFilePaths(rawPath, cwd)) {
        const normCand = normalizeProtectedDir(cand);
        const file = basename(cand).toLowerCase();
        const parent = normalizeProtectedDir(dirname(cand));
        const inProtectedDir =
          protectedDirs.includes(parent) || basename(parent).toLowerCase() === '.muho';
        if (PROTECTED_MUHO_FILES.has(file) && inProtectedDir) {
          return {
            allowed: false,
            reason: `Accessing protected Muho control-plane file (${file}) is forbidden from a managed node.`,
            suggestion:
              'Use the `muho` CLI commands available to your node (`muho context`, `muho --help`) instead.',
          };
        }
        if (
          SEARCH_TOOLS.has(toolName) &&
          (protectedDirs.includes(normCand) || basename(normCand).toLowerCase() === '.muho')
        ) {
          return {
            allowed: false,
            reason:
              'Searching directly inside $MUHO_HOME is forbidden from a managed node.',
            suggestion:
              'Restrict search paths to your workspace or use `muho shared` / `muho context`.',
          };
        }
      }
    }
  }

  return { allowed: true };
}

/**
 * Command-aware PreToolUse guard (docs/architecture/04-harness-and-muho-skill.md §3):
 * - Blocks reading Muho control-plane credential files (`$MUHO_HOME/daemon.json`, `auth.json`, `feishu.json`).
 * - Blocks raw mutating `hc (send|run|keys|interrupt|kill)` and `herdr-app do` so agents
 *   cannot bypass Muho's audit ledger and delivery queue, even behind pipes (`|`), wrappers
 *   (`env`, `command`, `exec`), or global flags (`hc --json send ...`).
 * - Explicitly allows read-only inspection (`hc exec`, `hc file read`, `hc ls`, `hc get`,
 *   `hc read`, `hc machine ls`).
 */
export function evaluatePreToolUseCommand(command: string): PreToolUseDecision {
  if (SENSITIVE_MUHO_CRED_FILE_RE.test(command)) {
    return {
      allowed: false,
      reason:
        'Reading Muho control-plane credentials ($MUHO_HOME/daemon.json, auth.json or feishu.json) is forbidden from a managed node.',
      suggestion:
        'Use the `muho` CLI commands available to your node (`muho context`, `muho --help`) instead.',
    };
  }

  const segments = command
    .split(/(?:&&|\|\||\||;|\n)/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const seg of segments) {
    const rawTokens = (seg.replace(/^[({&\s]+/, '').match(/"[^"]*"|'[^']*'|\S+/g) ?? [])
      .map((token) => token.replace(/^["']|["']$/g, ''));

    let idx = 0;
    // Strip leading env assignments (`FOO=bar`), wrappers (`env`, `command`, `exec`), and wrapper flags
    while (idx < rawTokens.length) {
      const tok = rawTokens[idx];
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
        idx += 1;
        continue;
      }
      const base = tok.includes('/') ? tok.slice(tok.lastIndexOf('/') + 1) : tok;
      if (WRAPPER_BINS.has(base)) {
        idx += 1;
        while (idx < rawTokens.length && rawTokens[idx].startsWith('-')) {
          idx += 1;
        }
        continue;
      }
      break;
    }

    const bin = rawTokens[idx];
    if (!bin) continue;
    const baseBin = bin.split(/[\\/]/).pop()?.replace(/\.exe$/i, '').toLowerCase();

    const findNextPositional = (startIdx: number): { value?: string; index: number } => {
      let i = startIdx;
      while (i < rawTokens.length) {
        const t = rawTokens[i];
        if (t === '--') {
          return { value: rawTokens[i + 1], index: i + 1 };
        }
        if (t.startsWith('-')) {
          if (HC_FLAGS_WITH_VALUE.has(t) && !t.includes('=')) {
            i += 2;
          } else {
            i += 1;
          }
          continue;
        }
        return { value: t, index: i };
      }
      return { value: undefined, index: i };
    };

    const subPos = findNextPositional(idx + 1);
    const sub = subPos.value;

    if (baseBin === 'herdr-app' && sub === 'do') {
      return {
        allowed: false,
        reason: 'Direct `herdr-app do` bypasses Muho audit & delivery.',
        suggestion: 'Use `muho send`, `muho delegate`, or `muho kanban` instead.',
      };
    }

    if ((baseBin === 'hc' || baseBin === 'herdr-core') && sub) {
      if (MUTATING_HC_SUBCOMMANDS.has(sub)) {
        const suggestion =
          sub === 'send' || sub === 'keys' || sub === 'interrupt'
            ? 'Use `muho send <node> "<message>"` (or `--urgent` for steer) instead.'
            : sub === 'run'
              ? 'Use `muho delegate` or `muho spawn-terminal` instead.'
              : 'Escalating/stopping nodes must go through Muho (`muho ask-human` or Operator).';
        return {
          allowed: false,
          reason: `Direct \`hc ${sub}\` bypasses Muho coordination & audit ledger.`,
          suggestion,
        };
      }
      if (sub === 'file') {
        const sub2Pos = findNextPositional(subPos.index + 1);
        if (sub2Pos.value && sub2Pos.value !== 'read') {
          return {
            allowed: false,
            reason: `Direct \`hc file ${sub2Pos.value}\` bypasses Muho shared space auditing.`,
            suggestion: 'Use `muho shared write` for shared files.',
          };
        }
      }
      if (READONLY_HC_SUBCOMMANDS.has(sub)) {
      }
    }
  }

  return { allowed: true };
}

export interface CodexHookEntry {
  matcher?: string;
  hooks: Array<{
    type: 'command';
    command: string;
    _muho_managed?: boolean;
  }>;
}

export interface CodexHooksFile {
  hooks?: Record<string, CodexHookEntry[]>;
  [key: string]: unknown;
}

const MUHO_HOOK_MARKER = '# muho-managed-hook';

/**
 * Non-destructively merges Muho's token-gated hooks (`SessionStart`, `PreToolUse`)
 * into an existing `~/.codex/hooks.json`, preserving all user-defined third-party hooks
 * and cleaning up any obsolete Muho `Stop` hook entries (ADR-0011 D4).
 * Every Muho hook is gated by `[ -n "${MUHO_NODE_TOKEN-}" ]` so standalone Codex runs are untouched.
 */
export function mergeGatedCodexHooks(existingRaw?: string | null, windows = false): CodexHooksFile {
  let doc: CodexHooksFile = {};
  if (existingRaw?.trim()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(existingRaw);
    } catch (err) {
      throw new Error(
        `Refusing to overwrite non-JSON ~/.codex/hooks.json: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Refusing to overwrite ~/.codex/hooks.json: root must be a JSON object');
    }
    doc = { ...(parsed as CodexHooksFile) };
  }

  const existingHooks = doc.hooks && typeof doc.hooks === 'object' ? { ...doc.hooks } : {};

  const stripOldMuhoEntries = (entries: CodexHookEntry[] | undefined): CodexHookEntry[] =>
    (entries ?? []).filter(
      (entry) =>
        !entry.hooks?.some(
          (h) => h._muho_managed === true || h.command?.includes(MUHO_HOOK_MARKER),
        ),
    );

  const resolveBinSnippet =
    'MUHO_BIN="$(command -v muho 2>/dev/null || printf "%s" "$HOME/.muho/bin/muho")"';

  const sessionStartHook: CodexHookEntry = {
    hooks: [
      {
        type: 'command',
        _muho_managed: true,
        command: windows
          ? windowsHookCommand('session-start', false, 'codex')
          : posixSessionStartCommand('codex', MUHO_HOOK_MARKER, resolveBinSnippet),
      },
    ],
  };

  const preToolUseHook: CodexHookEntry = {
    matcher: 'Bash|shell|exec_command',
    hooks: [
      {
        type: 'command',
        _muho_managed: true,
        command: windows ? windowsHookCommand('pre-tool-use') : `${MUHO_HOOK_MARKER}
if [ -n "\${MUHO_NODE_TOKEN-}" ]; then
  ${resolveBinSnippet}
  if [ -x "$MUHO_BIN" ]; then
    "$MUHO_BIN" _hook pre-tool-use
    rc=$?
    [ "$rc" -eq 4 ] && exit 2
    exit "$rc"
  fi
fi`,
      },
    ],
  };

  const preservedStop = stripOldMuhoEntries(existingHooks.Stop);
  const nextHooks: NonNullable<CodexHooksFile['hooks']> = {
    ...existingHooks,
    SessionStart: [...stripOldMuhoEntries(existingHooks.SessionStart), sessionStartHook],
    PreToolUse: [...stripOldMuhoEntries(existingHooks.PreToolUse), preToolUseHook],
  };
  if (preservedStop.length > 0) {
    nextHooks.Stop = preservedStop;
  } else {
    delete nextHooks.Stop;
  }

  return {
    ...doc,
    hooks: nextHooks,
  };
}

/** Resolves `$HOME` and base `PATH` on a local or remote machine safely via `hc machine.exec`. */
export async function resolveMachineEnv(
  hc: HcClient,
  machine: string,
): Promise<{ homeDir: string; basePath: string }> {
  if (machine === 'local') {
    return {
      homeDir: homedir(),
      basePath: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    };
  }
  try {
    const res = await hc.machineExec({
      on: machine,
      argv: ['/bin/sh', '-c', 'printf "%s\\n%s" "$HOME" "$PATH"'],
      timeout: 10,
    });
    if (res.code === 0) {
      const [h, p] = Buffer.from(res.stdout, 'base64').toString('utf8').split('\n');
      if (h?.trim()) {
        return {
          homeDir: h.trim(),
          basePath: p?.trim() || '/usr/local/bin:/usr/bin:/bin',
        };
      }
    }
  } catch {
    // Fallback below
  }
  return { homeDir: '', basePath: '/usr/local/bin:/usr/bin:/bin' };
}

/**
 * SHA-256 delta file sync onto a local or remote machine via `hc machine.exec` + `hc file.write`,
 * passing paths strictly as positional argv arguments to prevent shell injection.
 */
export async function syncRemoteFileIfChanged(options: {
  hc: HcClient;
  machine: string;
  remotePath: string;
  content: string;
  executable?: boolean;
}): Promise<{ updated: boolean; sha256: string; path: string }> {
  const expectedHash = sha256Hex(options.content);
  const on = options.machine !== 'local' ? options.machine : undefined;

  try {
    const check = await options.hc.machineExec({
      on,
      argv: [
        '/bin/sh',
        '-c',
        'if [ -f "$1" ]; then (sha256sum "$1" 2>/dev/null || shasum -a 256 "$1" 2>/dev/null) | awk \'{print $1}\'; fi',
        '--',
        options.remotePath,
      ],
      timeout: 10,
    });
    const currentHash = Buffer.from(check.stdout, 'base64').toString('utf8').trim();
    if (check.code === 0 && currentHash === expectedHash) {
      return { updated: false, sha256: expectedHash, path: options.remotePath };
    }
  } catch {
    // Fall through to unconditional write
  }

  const written = await options.hc.fileWrite({
    on,
    path: options.remotePath,
    data: options.content,
  });

  if (options.executable) {
    await options.hc.machineExec({
      on,
      argv: ['chmod', '+x', '--', written.path],
      timeout: 10,
    });
  }

  return { updated: true, sha256: expectedHash, path: written.path };
}

/**
 * Fallback deterministic Codex session discovery via `~/.codex/state_5.sqlite` `threads` table
 * matching `cwd` (NEVER uses `session_index.jsonl`, which lacks `cwd` per 04-harness-and-muho-skill.md §2).
 */
export async function discoverCodexSessionFromStateDb(options: SessionDiscoveryOptions) {
  const result = await runPythonDiscovery(options, codexSessionQuery);
  return result?.logPath ? result : null;
}

export const codexSessionQuery = String.raw`
db = Path.home() / ".codex" / "state_5.sqlite"

def source_kind(value):
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            pass
    if isinstance(value, dict) and "subagent" in value:
        return "child"
    if isinstance(value, str) and (value == "subagent" or value.startswith("subagent_")):
        return "child"
    if value in (None, "", "cli", "vscode"):
        return "root"
    return "internal"

def rollout_source(path, sid):
    # Older databases lack source. Check only the matching session metadata.
    try:
        with open(path, encoding="utf-8") as log:
            first = json.loads(log.readline(262144))
        if isinstance(first, dict) and first.get("type") == "session_meta":
            first = first.get("payload")
        if isinstance(first, dict) and first.get("id") == sid:
            return first.get("source")
    except (OSError, ValueError):
        pass

if probe and hint and hint.endswith(".jsonl") and os.path.isfile(hint):
    if source_kind(rollout_source(hint, expected_id)) == "child":
        child(expected_id)
if not db.is_file():
    sys.exit(0)

fields = ("cwd", "rollout_path", "source", "archived", "archived_at", "parent_thread_id")
for row in rows(open_db(db), "threads", "id", ("updated_at",), fields):
    sid = row["id"]
    path = row.get("rollout_path") or ""
    source = row.get("source")
    if not source and path and os.path.isfile(path):
        source = rollout_source(path, sid)
    kind = source_kind(source)
    if kind == "child" or row.get("parent_thread_id"):
        child(sid)
        continue
    if kind != "root" or archived(row) or "archived_sessions" in Path(path).parts:
        continue
    if path and in_workspace(row.get("cwd")):
        found(sid, path)
`;

export * from './harness-assets.ts';
