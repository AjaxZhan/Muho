import { windowsHookCommand } from '../system/windows.ts';
import type { HcClient } from '@muho/hc-client';

const MUHO_HOOK_MARKER = '# muho-managed-hook';
const MUHO_TOML_HOOK_BEGIN = '# BEGIN MUHO MANAGED HOOKS';
const MUHO_TOML_HOOK_END = '# END MUHO MANAGED HOOKS';

const RESOLVE_BIN_SNIPPET =
  'MUHO_BIN="$(command -v muho 2>/dev/null || printf "%s" "$HOME/.muho/bin/muho")"';

export interface ClaudeHookEntry {
  matcher?: string;
  hooks: Array<{
    type: 'command';
    command: string;
    _muho_managed?: boolean;
  }>;
}

export interface ClaudeSettingsFile {
  hooks?: Record<string, ClaudeHookEntry[]>;
  [key: string]: unknown;
}

export interface AgyHookHandler {
  type?: 'command';
  command: string;
  timeout?: number;
}

export interface AgyGroupedHook {
  matcher: string;
  hooks: AgyHookHandler[];
}

export interface AgyHookSpec {
  enabled?: boolean;
  SessionStart?: AgyHookHandler[];
  PreToolUse?: AgyGroupedHook[];
  PostToolUse?: AgyGroupedHook[];
  PreInvocation?: AgyHookHandler[];
  PostInvocation?: AgyHookHandler[];
  Stop?: AgyHookHandler[];
}

export type AgyHooksFile = Record<string, AgyHookSpec>;

/**
 * Non-destructively merges Muho's token-gated hooks (`SessionStart`, `PreToolUse`)
 * into an existing `~/.claude/settings.json`, preserving all user settings and third-party hooks
 * while stripping obsolete Muho `Stop` entries (ADR-0011 D4).
 * Maps CLI forbidden exit code 4 -> exit code 2 so Claude Code deterministically blocks the tool call.
 */
export function mergeGatedClaudeHooks(existingRaw?: string | null, windows = false): ClaudeSettingsFile {
  let doc: ClaudeSettingsFile = {};
  if (existingRaw?.trim()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(existingRaw);
    } catch (err) {
      throw new Error(
        `Refusing to overwrite non-JSON ~/.claude/settings.json: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Refusing to overwrite ~/.claude/settings.json: root must be a JSON object');
    }
    doc = { ...(parsed as ClaudeSettingsFile) };
  }

  const existingHooks = doc.hooks && typeof doc.hooks === 'object' ? { ...doc.hooks } : {};

  const stripOldMuhoEntries = (entries: ClaudeHookEntry[] | undefined): ClaudeHookEntry[] =>
    (entries ?? []).filter(
      (entry) =>
        !entry.hooks?.some(
          (h) => h._muho_managed === true || h.command?.includes(MUHO_HOOK_MARKER),
        ),
    );

  const sessionStartHook: ClaudeHookEntry = {
    hooks: [
      {
        type: 'command',
        _muho_managed: true,
        command: windows ? windowsHookCommand('session-start') : `${MUHO_HOOK_MARKER}
if [ -n "\${MUHO_NODE_TOKEN-}" ]; then
  ${RESOLVE_BIN_SNIPPET}
  [ -x "$MUHO_BIN" ] && "$MUHO_BIN" _hook session-start || true
fi`,
      },
    ],
  };

  const preToolUseHook: ClaudeHookEntry = {
    matcher: 'Bash',
    hooks: [
      {
        type: 'command',
        _muho_managed: true,
        command: windows ? windowsHookCommand('pre-tool-use') : `${MUHO_HOOK_MARKER}
if [ -n "\${MUHO_NODE_TOKEN-}" ]; then
  ${RESOLVE_BIN_SNIPPET}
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
  const nextHooks: NonNullable<ClaudeSettingsFile['hooks']> = {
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

/**
 * Non-destructively merges Muho's token-gated hooks under the `"muho"` key of
 * `~/.gemini/config/hooks.json` (Antigravity CLI protojson hook contract):
 * - `SessionStart` & `Stop`: flat handler arrays; emit `{}` when not inside a Muho managed node.
 * - `PreToolUse`: grouped matcher `"run_command"`; emits strict protojson `{"decision":"allow"}`
 *   when not managed or delegates to `muho _hook pre-tool-use` (which returns strict protojson).
 */
export function mergeGatedAgyHooks(existingRaw?: string | null, windows = false): AgyHooksFile {
  let doc: AgyHooksFile = {};
  if (existingRaw?.trim()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(existingRaw);
    } catch (err) {
      throw new Error(
        `Refusing to overwrite non-JSON ~/.gemini/config/hooks.json: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(
        'Refusing to overwrite ~/.gemini/config/hooks.json: root must be a JSON object',
      );
    }
    doc = { ...(parsed as AgyHooksFile) };
  }

  doc.muho = {
    enabled: true,
    SessionStart: [
      {
        type: 'command',
        timeout: 10,
        command: windows ? windowsHookCommand('session-start', true) : `${MUHO_HOOK_MARKER}
if [ -n "\${MUHO_NODE_TOKEN-}" ]; then
  ${RESOLVE_BIN_SNIPPET}
  if [ -x "$MUHO_BIN" ]; then
    "$MUHO_BIN" _hook session-start || printf '{}'
  else
    printf '{}'
  fi
else
  printf '{}'
fi`,
      },
    ],
    PreToolUse: [
      {
        matcher: 'run_command',
        hooks: [
          {
            type: 'command',
            timeout: 10,
            command: windows ? windowsHookCommand('pre-tool-use', true) : `${MUHO_HOOK_MARKER}
if [ -n "\${MUHO_NODE_TOKEN-}" ]; then
  ${RESOLVE_BIN_SNIPPET}
  if [ -x "$MUHO_BIN" ]; then
    "$MUHO_BIN" _hook pre-tool-use || printf '{"decision":"allow"}'
  else
    printf '{"decision":"allow"}'
  fi
else
  printf '{"decision":"allow"}'
fi`,
          },
        ],
      },
    ],
  };

  return doc;
}

/**
 * Non-destructively merges Muho's token-gated `[[hooks]]` entries into `~/.kimi-code/config.toml`
 * (verified against `kimi doctor` 2.9.0). Appends a delimited block at the end of the file so
 * top-level TOML keys, `[providers.*]`, `[models.*]`, and user comments remain untouched.
 */
export function mergeGatedKimiHooks(existingRaw?: string | null, windows = false): string {
  const base = existingRaw ?? '';
  const beginEsc = MUHO_TOML_HOOK_BEGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const endEsc = MUHO_TOML_HOOK_END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const stripped = base
    .replace(new RegExp(`\\n*${beginEsc}[\\s\\S]*?${endEsc}\\n*`, 'g'), '\n')
    .trimEnd();

  const sessionStartCmd = windows ? windowsHookCommand('session-start') : `sh -c 'if [ -n "\${MUHO_NODE_TOKEN-}" ]; then MUHO_BIN="$(command -v muho 2>/dev/null || printf "%s" "$HOME/.muho/bin/muho")"; [ -x "$MUHO_BIN" ] && "$MUHO_BIN" _hook session-start || true; fi'`;
  const preToolUseCmd = windows ? windowsHookCommand('pre-tool-use') : `sh -c 'if [ -n "\${MUHO_NODE_TOKEN-}" ]; then MUHO_BIN="$(command -v muho 2>/dev/null || printf "%s" "$HOME/.muho/bin/muho")"; if [ -x "$MUHO_BIN" ]; then "$MUHO_BIN" _hook pre-tool-use; rc=$?; [ "$rc" -eq 4 ] && exit 2; exit "$rc"; fi; fi'`;

  const managedBlock = [
    MUHO_TOML_HOOK_BEGIN,
    '[[hooks]]',
    'event = "SessionStart"',
    `command = ${JSON.stringify(sessionStartCmd)}`,
    'timeout = 10',
    '',
    '[[hooks]]',
    'event = "PreToolUse"',
    'matcher = "Shell|Bash|shell|bash"',
    `command = ${JSON.stringify(preToolUseCmd)}`,
    'timeout = 10',
    MUHO_TOML_HOOK_END,
  ].join('\n');

  return stripped ? `${stripped}\n\n${managedBlock}\n` : `${managedBlock}\n`;
}

async function runPythonDiscovery(
  hc: HcClient,
  machine: string,
  pyScript: string,
  args: string[],
): Promise<{ sessionId: string; logPath: string } | null> {
  const on = machine !== 'local' ? machine : undefined;
  const res = await hc.machineExec({
    on,
    argv: ['python3', '-c', pyScript, ...args],
    timeout: 10,
  });
  if (res.code !== 0) return null;
  const stdout = Buffer.from(res.stdout, 'base64').toString('utf8').trim();
  if (!stdout) return null;
  try {
    const parsed = JSON.parse(stdout) as { sessionId?: string; logPath?: string };
    if (parsed.sessionId) {
      return { sessionId: parsed.sessionId, logPath: parsed.logPath ?? '' };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Fallback Claude Code session discovery via `~/.claude/projects/<encoded-cwd>/*.jsonl`.
 */
export async function discoverClaudeSession(options: {
  hc: HcClient;
  machine: string;
  effectiveWorkspacePath: string;
}): Promise<{ sessionId: string; logPath: string } | null> {
  const pyScript = [
    'import glob, json, os, re, sys',
    'cwd = os.path.realpath(os.path.expanduser(sys.argv[1]))',
    'enc = re.sub(r"[^A-Za-z0-9_-]", "-", cwd)',
    'proj = os.path.expanduser(f"~/.claude/projects/{enc}")',
    'if not os.path.isdir(proj): sys.exit(0)',
    'files = glob.glob(os.path.join(proj, "*.jsonl"))',
    'if not files: sys.exit(0)',
    'files.sort(key=lambda p: os.path.getmtime(p), reverse=True)',
    'best = files[0]',
    'sid = os.path.splitext(os.path.basename(best))[0]',
    'print(json.dumps({"sessionId": sid, "logPath": best}))',
  ].join('\n');

  return runPythonDiscovery(options.hc, options.machine, pyScript, [
    options.effectiveWorkspacePath,
  ]);
}

/**
 * Fallback Antigravity CLI (`agy`) session discovery:
 * 1. Exact `Node Identity: mission=<m> node=<n>` match in recent `brain/<sid>/.system_generated/logs/transcript*.jsonl`,
 * 2. Authoritative `workspace_uris` exact-path match via `~/.gemini/antigravity-cli/conversation_summaries.db`
 *    (skipping transcripts whose `Node Identity` belongs to a different Muho node),
 * 3. Legacy transcript `cwd` scan ONLY when `conversation_summaries.db` is absent.
 *
 * NEVER falls back unconditionally to the globally newest conversation (`cands[0]`).
 */
export async function discoverAgySession(options: {
  hc: HcClient;
  machine: string;
  effectiveWorkspacePath: string;
  missionId?: string;
  nodeId?: string;
}): Promise<{ sessionId: string; logPath: string } | null> {
  const pyScript = [
    'import glob, json, os, re, sqlite3, sys',
    'from urllib.parse import unquote, urlparse',
    'cwd = os.path.realpath(os.path.expanduser(sys.argv[1]))',
    'mission_id = sys.argv[2] if len(sys.argv) > 2 else ""',
    'node_id = sys.argv[3] if len(sys.argv) > 3 else ""',
    'agy_dir = os.path.expanduser("~/.gemini/antigravity-cli")',
    'brain = os.path.join(agy_dir, "brain")',
    'ident_re = re.compile(r"Node Identity:\\s*mission=(\\S+)\\s+node=(\\S+)")',
    'def find_log(sid):',
    '  for name in ("transcript_full.jsonl", "transcript.jsonl"):',
    '    p = os.path.join(brain, sid, ".system_generated", "logs", name)',
    '    if os.path.isfile(p):',
    '      return p',
    '  return ""',
    'def read_identity(log_path):',
    '  if not log_path or not os.path.isfile(log_path):',
    '    return None',
    '  try:',
    '    with open(log_path, "r", encoding="utf-8", errors="ignore") as f:',
    '      head = f.read(32768)',
    '    m = ident_re.search(head)',
    '    if m:',
    '      return (m.group(1), m.group(2))',
    '  except Exception:',
    '    pass',
    '  return None',
    'def identity_conflicts(log_path):',
    '  if not mission_id or not node_id:',
    '    return False',
    '  ident = read_identity(log_path)',
    '  return ident is not None and ident != (mission_id, node_id)',
    'cands = []',
    'if os.path.isdir(brain):',
    '  seen = set()',
    '  for name in ("transcript_full.jsonl", "transcript.jsonl"):',
    '    for p in glob.glob(os.path.join(brain, "*", ".system_generated", "logs", name)):',
    '      sid = os.path.basename(os.path.dirname(os.path.dirname(os.path.dirname(p))))',
    '      if sid not in seen:',
    '        seen.add(sid)',
    '        try:',
    '          cands.append((os.path.getmtime(p), sid, p))',
    '        except OSError:',
    '          pass',
    '  cands.sort(key=lambda item: item[0], reverse=True)',
    '  if mission_id and node_id:',
    '    for _, sid, p in cands[:30]:',
    '      if read_identity(p) == (mission_id, node_id):',
    '        print(json.dumps({"sessionId": sid, "logPath": p}))',
    '        sys.exit(0)',
    'db = os.path.join(agy_dir, "conversation_summaries.db")',
    'if os.path.isfile(db):',
    '  try:',
    '    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)',
    '    cur = con.cursor()',
    '    rows = cur.execute("SELECT conversation_id, workspace_uris FROM conversation_summaries ORDER BY last_modified_time DESC LIMIT 40").fetchall()',
    '    con.close()',
    '    for sid, uris_raw in rows:',
    '      if not sid or not uris_raw:',
    '        continue',
    '      try:',
    '        uris = json.loads(uris_raw)',
    '      except Exception:',
    '        continue',
    '      if not isinstance(uris, list):',
    '        continue',
    '      matched = False',
    '      for uri in uris:',
    '        if not isinstance(uri, str):',
    '          continue',
    '        path = unquote(urlparse(uri).path) if uri.startswith("file://") else uri',
    '        if path and os.path.realpath(os.path.expanduser(path)) == cwd:',
    '          matched = True',
    '          break',
    '      if not matched:',
    '        continue',
    '      log_path = find_log(str(sid))',
    '      if identity_conflicts(log_path):',
    '        continue',
    '      print(json.dumps({"sessionId": str(sid), "logPath": log_path}))',
    '      sys.exit(0)',
    '    sys.exit(0)',
    '  except Exception:',
    '    pass',
    'for _, sid, p in cands[:20]:',
    '  try:',
    '    if identity_conflicts(p):',
    '      continue',
    '    with open(p, "r", encoding="utf-8", errors="ignore") as f:',
    '      head = f.read(8192)',
    '    if cwd in head:',
    '      print(json.dumps({"sessionId": sid, "logPath": p}))',
    '      sys.exit(0)',
    '  except Exception:',
    '    pass',
  ].join('\n');

  return runPythonDiscovery(options.hc, options.machine, pyScript, [
    options.effectiveWorkspacePath,
    options.missionId ?? '',
    options.nodeId ?? '',
  ]);
}

/**
 * Fallback Pi (`pi-coding-agent`) session discovery via
 * `~/.pi/agent/sessions/--<encoded-cwd>--/*.jsonl`.
 */
export async function discoverPiSession(options: {
  hc: HcClient;
  machine: string;
  effectiveWorkspacePath: string;
}): Promise<{ sessionId: string; logPath: string } | null> {
  const pyScript = [
    'import glob, json, os, sys',
    'cwd = os.path.realpath(os.path.expanduser(sys.argv[1]))',
    'enc = cwd.lstrip("/").replace("/", "-")',
    'sdir = os.path.expanduser(f"~/.pi/agent/sessions/--{enc}--")',
    'if not os.path.isdir(sdir): sys.exit(0)',
    'files = glob.glob(os.path.join(sdir, "*.jsonl"))',
    'if not files: sys.exit(0)',
    'files.sort(key=lambda p: os.path.getmtime(p), reverse=True)',
    'best = files[0]',
    'sid = os.path.splitext(os.path.basename(best))[0]',
    'try:',
    '  with open(best, "r", encoding="utf-8") as f:',
    '    first = json.loads(f.readline())',
    '    if isinstance(first, dict) and first.get("id"):',
    '      sid = str(first["id"])',
    'except Exception:',
    '  pass',
    'print(json.dumps({"sessionId": sid, "logPath": best}))',
  ].join('\n');

  return runPythonDiscovery(options.hc, options.machine, pyScript, [
    options.effectiveWorkspacePath,
  ]);
}

/**
 * Fallback OpenCode session discovery via `~/.local/share/opencode/opencode.db` SQLite
 * (or `opencode session list --format json` when DB is in a custom XDG path).
 */
export async function discoverOpenCodeSession(options: {
  hc: HcClient;
  machine: string;
  effectiveWorkspacePath: string;
}): Promise<{ sessionId: string; logPath: string } | null> {
  const pyScript = [
    'import json, os, sqlite3, subprocess, sys',
    'cwd = os.path.realpath(os.path.expanduser(sys.argv[1]))',
    'xdg = os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share")',
    'db_candidates = [os.path.join(xdg, "opencode", "opencode.db"), os.path.expanduser("~/.opencode/opencode.db")]',
    'for db in db_candidates:',
    '  if not os.path.exists(db): continue',
    '  try:',
    '    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)',
    '    cur = con.cursor()',
    '    tables = {r[0] for r in cur.execute("SELECT name FROM sqlite_master WHERE type=\'table\'").fetchall()}',
    '    for tbl in ("session", "session_v2"):',
    '      if tbl not in tables: continue',
    '      cols = {r[1] for r in cur.execute(f"PRAGMA table_info({tbl})").fetchall()}',
    '      if "id" not in cols: continue',
    '      dir_col = "directory" if "directory" in cols else ("cwd" if "cwd" in cols else None)',
    '      order_col = "time_updated" if "time_updated" in cols else ("updated_at" if "updated_at" in cols else "rowid")',
    '      if dir_col:',
    '        rows = cur.execute(f"SELECT id, {dir_col} FROM {tbl} ORDER BY {order_col} DESC LIMIT 30").fetchall()',
    '        for sid, sdir in rows:',
    '          if sdir and os.path.realpath(os.path.expanduser(sdir)) == cwd:',
    '            print(json.dumps({"sessionId": str(sid), "logPath": ""}))',
    '            sys.exit(0)',
    '  except Exception:',
    '    pass',
    'try:',
    '  out = subprocess.check_output(["opencode", "session", "list", "--format", "json"], text=True, timeout=6)',
    '  items = json.loads(out)',
    '  if isinstance(items, list):',
    '    for it in items:',
    '      d = it.get("directory") or it.get("cwd") or ""',
    '      if d and os.path.realpath(os.path.expanduser(d)) == cwd and it.get("id"):',
    '        print(json.dumps({"sessionId": str(it["id"]), "logPath": ""}))',
    '        sys.exit(0)',
    'except Exception:',
    '  pass',
  ].join('\n');

  return runPythonDiscovery(options.hc, options.machine, pyScript, [
    options.effectiveWorkspacePath,
  ]);
}

/**
 * Fallback Kimi Code CLI (`kimi` 2.9+) session discovery via:
 * 1. `kimi session list --cwd <workspace> --json --limit 1` (checking `~/.kimi-code/bin/kimi` too),
 * 2. Fallback scan of `~/.kimi-code/projects.json` + `~/.kimi-code/sessions/<projectId>/<session>/agents/main/wire.jsonl`.
 */
export async function discoverKimiSession(options: {
  hc: HcClient;
  machine: string;
  effectiveWorkspacePath: string;
}): Promise<{ sessionId: string; logPath: string } | null> {
  const pyScript = [
    'import glob, json, os, shutil, subprocess, sys',
    'cwd = os.path.realpath(os.path.expanduser(sys.argv[1]))',
    'kimi_home = os.environ.get("KIMI_CODE_HOME") or os.path.expanduser("~/.kimi-code")',
    'kimi_bin = shutil.which("kimi") or os.path.join(kimi_home, "bin", "kimi")',
    'if os.path.isfile(kimi_bin) and os.access(kimi_bin, os.X_OK):',
    '  try:',
    '    out = subprocess.check_output([kimi_bin, "session", "list", "--cwd", cwd, "--json", "--limit", "1"], text=True, timeout=6)',
    '    items = json.loads(out)',
    '    if isinstance(items, list) and items:',
    '      it = items[0]',
    '      sid = it.get("id")',
    '      sdir = it.get("sessionDir") or ""',
    '      wire = os.path.join(sdir, "agents", "main", "wire.jsonl") if sdir else ""',
    '      if sid:',
    '        print(json.dumps({"sessionId": str(sid), "logPath": wire}))',
    '        sys.exit(0)',
    '  except Exception:',
    '    pass',
    'proj_file = os.path.join(kimi_home, "projects.json")',
    'if not os.path.exists(proj_file): sys.exit(0)',
    'try:',
    '  data = json.load(open(proj_file, "r", encoding="utf-8"))',
    '  projects = data.get("projects") or {}',
    '  for pid, info in projects.items():',
    '    root = info.get("root") or ""',
    '    if root and os.path.realpath(os.path.expanduser(root)) == cwd:',
    '      sdirs = glob.glob(os.path.join(kimi_home, "sessions", pid, "session_*"))',
    '      if not sdirs: continue',
    '      sdirs.sort(key=lambda p: os.path.getmtime(p), reverse=True)',
    '      best = sdirs[0]',
    '      sid = os.path.basename(best)',
    '      wire = os.path.join(best, "agents", "main", "wire.jsonl")',
    '      print(json.dumps({"sessionId": sid, "logPath": wire if os.path.exists(wire) else ""}))',
    '      sys.exit(0)',
    'except Exception:',
    '  pass',
  ].join('\n');

  return runPythonDiscovery(options.hc, options.machine, pyScript, [
    options.effectiveWorkspacePath,
  ]);
}

/**
 * Generates a self-contained, zero-dependency ES module hook for Oh My Pi (`omp --hook <path>`).
 * - Does NOT mutate `~/.omp/agent/config.yml` or any user dotfiles.
 * - Double-gated on `process.env.MUHO_NODE_TOKEN` so manual/Operator runs are completely unaffected.
 * - `session_start` & `session_switch`: deterministically reports `session_id` + `transcript_path`
 *   to `muho _hook session-start`.
 * - `tool_call`: guards `bash`/`shell` commands via `muho _hook pre-tool-use` (blocks on exit 4/2)
 *   and prevents direct `read` tool access to Muho control-plane credential files.
 */
export function renderOmpMuhoHookScript(): string {
  return `// ${MUHO_HOOK_MARKER} (auto-generated by Muho for Oh My Pi \`--hook\`)
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const CRED_FILE_RE = /(?:^|[\\\\/])\\.muho[\\\\/](?:daemon|auth|feishu)\\.json$/i;

function resolveMuhoBin() {
  const isWin = process.platform === 'win32';
  const binName = isWin ? 'muho.cmd' : 'muho';
  const fromEnv = process.env.MUHO_BIN_DIR ? join(process.env.MUHO_BIN_DIR, binName) : '';
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const fallback = join(homedir(), '.muho', 'bin', binName);
  if (existsSync(fallback)) return fallback;
  return isWin ? 'muho.cmd' : 'muho';
}

function invokeMuhoHook(kind, payload) {
  const bin = resolveMuhoBin();
  return spawnSync(bin, ['_hook', kind], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    timeout: 8000,
    windowsHide: true,
    shell: process.platform === 'win32' && bin.toLowerCase().endsWith('.cmd'),
  });
}

function parseDenyReason(res) {
  const raw = (res.stderr || res.stdout || '').trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.reason === 'string' && parsed.reason.trim()) {
        return parsed.reason.trim();
      }
      if (parsed?.error && typeof parsed.error.message === 'string' && parsed.error.message.trim()) {
        return parsed.error.message.trim();
      }
    } catch {
      // plain text fallback
    }
    return raw;
  }
  return 'Blocked by Muho PreToolUse guard. Use the \`muho\` CLI instead.';
}

export default function muhoOmpHook(pi) {
  const reportSession = (_event, ctx) => {
    if (!process.env.MUHO_NODE_TOKEN) return;
    try {
      const sm = ctx?.sessionManager;
      const sessionId = typeof sm?.getSessionId === 'function' ? sm.getSessionId() : undefined;
      const transcriptPath = typeof sm?.getSessionFile === 'function' ? sm.getSessionFile() : undefined;
      if (!sessionId) return;
      invokeMuhoHook('session-start', {
        session_id: String(sessionId),
        ...(transcriptPath ? { transcript_path: String(transcriptPath) } : {}),
      });
    } catch {
      // Best-effort session binding
    }
  };

  pi.on('session_start', reportSession);
  pi.on('session_switch', reportSession);

  pi.on('tool_call', (event) => {
    if (!process.env.MUHO_NODE_TOKEN) return;
    const toolName = String(event?.toolName ?? '').toLowerCase();
    const input = event?.input && typeof event.input === 'object' ? event.input : {};

    if (toolName === 'read' || toolName === 'read_file' || toolName === 'view_file') {
      const targetPath = String(input.path ?? input.file_path ?? input.filePath ?? '');
      if (targetPath && CRED_FILE_RE.test(targetPath)) {
        return {
          block: true,
          reason:
            'Reading Muho control-plane credentials ($MUHO_HOME/daemon.json, auth.json or feishu.json) is forbidden from a managed node. Use the \`muho\` CLI instead.',
        };
      }
      return;
    }

    if (toolName === 'bash' || toolName === 'shell' || toolName === 'run_command') {
      const command =
        typeof input.command === 'string'
          ? input.command
          : typeof input.cmd === 'string'
            ? input.cmd
            : '';
      if (!command.trim()) return;
      try {
        const res = invokeMuhoHook('pre-tool-use', { tool_input: { command } });
        if (res.status === 4 || res.status === 2) {
          return { block: true, reason: parseDenyReason(res) };
        }
      } catch {
        // Fail open on transient hook transport issues
      }
    }
  });
}
`;
}

/**
 * Fallback Oh My Pi (`omp`) session discovery:
 * Respects `PI_CODING_AGENT_SESSION_DIR`, `PI_CODING_AGENT_DIR`, `XDG_DATA_HOME`, and `~/.omp/agent/sessions`.
 * Checks all 3 OMP `session-paths.ts` cwd encodings (`-tmp-...`, `-<home-rel>`, legacy `--<abs>--`)
 * and scans the first 10 lines for `{ "type": "session", "id": ... }` (handling OMP's line-1 `title` slot).
 */
export async function discoverOmpSession(options: {
  hc: HcClient;
  machine: string;
  effectiveWorkspacePath: string;
}): Promise<{ sessionId: string; logPath: string } | null> {
  const pyScript = [
    'import glob, json, os, sys, tempfile',
    'cwd = os.path.realpath(os.path.expanduser(sys.argv[1]))',
    'home = os.path.realpath(os.path.expanduser("~"))',
    'tmp = os.path.realpath(tempfile.gettempdir())',
    'def enc_rel(prefix, rel):',
    '  e = rel.replace("/", "-").replace("\\\\", "-").replace(":", "-")',
    '  if not e or e == ".": return prefix',
    '  return (prefix + e) if prefix.endswith("-") else (prefix + "-" + e)',
    'def is_within(base, target):',
    '  try:',
    '    rel = os.path.relpath(target, base)',
    '    return rel == "." or (not rel.startswith("..") and not os.path.isabs(rel))',
    '  except Exception:',
    '    return False',
    'dir_names = []',
    'if is_within(tmp, cwd):',
    '  rel = os.path.relpath(cwd, tmp)',
    '  dir_names.append(enc_rel("-tmp", "" if rel == "." else rel))',
    'if is_within(home, cwd):',
    '  rel = os.path.relpath(cwd, home)',
    '  dir_names.append(enc_rel("-", "" if rel == "." else rel))',
    'legacy = "--" + cwd.lstrip("/\\\\").replace("/", "-").replace("\\\\", "-").replace(":", "-") + "--"',
    'dir_names.append(legacy)',
    'roots = []',
    'env_sdir = os.environ.get("PI_CODING_AGENT_SESSION_DIR")',
    'if env_sdir: roots.append(os.path.expanduser(env_sdir))',
    'env_adir = os.environ.get("PI_CODING_AGENT_DIR")',
    'if env_adir: roots.append(os.path.join(os.path.expanduser(env_adir), "sessions"))',
    'xdg_data = os.environ.get("XDG_DATA_HOME")',
    'if xdg_data: roots.append(os.path.join(os.path.expanduser(xdg_data), "omp", "sessions"))',
    'roots.append(os.path.join(home, ".omp", "agent", "sessions"))',
    'candidates = []',
    'seen_dirs = set()',
    'for r in roots:',
    '  if not os.path.isdir(r): continue',
    '  search_dirs = [os.path.join(r, name) for name in dir_names]',
    '  if env_sdir and os.path.realpath(r) == os.path.realpath(os.path.expanduser(env_sdir)):',
    '    search_dirs.append(r)',
    '  for sd in search_dirs:',
    '    if sd in seen_dirs or not os.path.isdir(sd): continue',
    '    seen_dirs.add(sd)',
    '    for p in glob.glob(os.path.join(sd, "*.jsonl")):',
    '      try:',
    '        candidates.append((os.path.getmtime(p), p))',
    '      except OSError:',
    '        pass',
    'if not candidates: sys.exit(0)',
    'candidates.sort(key=lambda item: item[0], reverse=True)',
    'best = candidates[0][1]',
    'sid = os.path.splitext(os.path.basename(best))[0]',
    'try:',
    '  with open(best, "r", encoding="utf-8", errors="ignore") as f:',
    '    for _ in range(10):',
    '      line = f.readline()',
    '      if not line: break',
    '      obj = json.loads(line)',
    '      if isinstance(obj, dict) and obj.get("type") == "session" and obj.get("id"):',
    '        sid = str(obj["id"])',
    '        break',
    'except Exception:',
    '  pass',
    'print(json.dumps({"sessionId": sid, "logPath": best}))',
  ].join('\n');

  return runPythonDiscovery(options.hc, options.machine, pyScript, [
    options.effectiveWorkspacePath,
  ]);
}
