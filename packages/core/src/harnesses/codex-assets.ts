import { windowsHookCommand } from '../system/windows.ts';
import { homedir } from 'node:os';
import type { HcClient } from '@muho/hc-client';
import { sha256Hex } from '../storage/mission-store.ts';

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
  /(?:\.muho|\$MUHO_HOME|\$\{MUHO_HOME\}|MUHO_HOME)[\s"'`+(),/\\-]{0,32}(?:daemon|auth|feishu)\.json\b/i;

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
        command: windows ? windowsHookCommand('session-start') : `${MUHO_HOOK_MARKER}
if [ -n "\${MUHO_NODE_TOKEN-}" ]; then
  ${resolveBinSnippet}
  [ -x "$MUHO_BIN" ] && "$MUHO_BIN" _hook session-start || true
fi`,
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
      argv: ['chmod', '+x', written.path],
      timeout: 10,
    });
  }

  return { updated: true, sha256: expectedHash, path: written.path };
}

/**
 * Fallback deterministic Codex session discovery via `~/.codex/state_5.sqlite` `threads` table
 * matching `cwd` (NEVER uses `session_index.jsonl`, which lacks `cwd` per 04-harness-and-muho-skill.md §2).
 */
export async function discoverCodexSessionFromStateDb(options: {
  hc: HcClient;
  machine: string;
  effectiveWorkspacePath: string;
}): Promise<{ sessionId: string; logPath: string } | null> {
  const on = options.machine !== 'local' ? options.machine : undefined;
  const pyScript = [
    'import json, os, sqlite3, sys',
    'db = os.path.expanduser("~/.codex/state_5.sqlite")',
    'if not os.path.exists(db): sys.exit(0)',
    'cwd = os.path.realpath(os.path.expanduser(sys.argv[1]))',
    'con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)',
    'cur = con.cursor()',
    'rows = cur.execute("SELECT id, rollout_path, cwd FROM threads ORDER BY updated_at DESC LIMIT 25").fetchall()',
    'for tid, rpath, tcwd in rows:',
    '  if tcwd and os.path.realpath(os.path.expanduser(tcwd)) == cwd:',
    '    print(json.dumps({"sessionId": tid, "logPath": rpath or ""}))',
    '    break',
  ].join('\n');

  const res = await options.hc.machineExec({
    on,
    argv: ['python3', '-c', pyScript, options.effectiveWorkspacePath],
    timeout: 10,
  });
  if (res.code !== 0) return null;
  const stdout = Buffer.from(res.stdout, 'base64').toString('utf8').trim();
  if (!stdout) return null;
  try {
    const parsed = JSON.parse(stdout) as { sessionId?: string; logPath?: string };
    if (parsed.sessionId && parsed.logPath) {
      return { sessionId: parsed.sessionId, logPath: parsed.logPath };
    }
  } catch {
    return null;
  }
  return null;
}

export * from './harness-assets.ts';
