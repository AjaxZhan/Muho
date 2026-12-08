import type { HcClient } from '@muho/hc-client';
import { sha256Hex } from '../storage/mission-store.ts';

export interface PreToolUseDecision {
  allowed: boolean;
  reason?: string;
  suggestion?: string;
}

const MUTATING_HC_SUBCOMMANDS = new Set(['send', 'run', 'keys', 'interrupt', 'kill']);
const READONLY_HC_SUBCOMMANDS = new Set(['exec', 'ls', 'get', 'read', 'machine', 'file', 'status']);

/**
 * Command-aware PreToolUse guard (docs/architecture/04-harness-and-muho-skill.md §3):
 * - Blocks raw mutating `hc (send|run|keys|interrupt|kill)` and `herdr-app do` so agents
 *   cannot bypass Muho's audit ledger and delivery queue.
 * - Explicitly allows read-only inspection (`hc exec`, `hc file read`, `hc ls`, `hc get`,
 *   `hc read`, `hc machine ls`).
 */
export function evaluatePreToolUseCommand(command: string): PreToolUseDecision {
  const segments = command
    .split(/(?:&&|\|\||;|\n)/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const seg of segments) {
    // Strip leading env assignments like `FOO=bar hc send ...`
    const tokens = seg.split(/\s+/).filter(Boolean);
    let idx = 0;
    while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) {
      idx += 1;
    }
    const bin = tokens[idx];
    const sub = tokens[idx + 1];
    const sub2 = tokens[idx + 2];

    if (!bin) continue;
    const baseBin = bin.includes('/') ? bin.slice(bin.lastIndexOf('/') + 1) : bin;

    if (baseBin === 'herdr-app' && sub === 'do') {
      return {
        allowed: false,
        reason: 'Direct `herdr-app do` bypasses Muho audit & delivery.',
        suggestion: 'Use `muho send`, `muho delegate`, or `muho kanban` instead.',
      };
    }

    if (baseBin === 'hc' && sub) {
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
      if (sub === 'file' && sub2 && sub2 !== 'read') {
        return {
          allowed: false,
          reason: `Direct \`hc file ${sub2}\` bypasses Muho shared space auditing.`,
          suggestion: 'Use `muho shared write` for shared files.',
        };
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
 * Non-destructively merges Muho's token-gated hooks (`SessionStart`, `PreToolUse`, `Stop`)
 * into an existing `~/.codex/hooks.json`, preserving all user-defined third-party hooks.
 * Every Muho hook is gated by `[ -n "${MUHO_NODE_TOKEN-}" ]` so standalone Codex runs are untouched.
 */
export function mergeGatedCodexHooks(existingRaw?: string | null): CodexHooksFile {
  let doc: CodexHooksFile = {};
  if (existingRaw?.trim()) {
    try {
      const parsed = JSON.parse(existingRaw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        doc = { ...(parsed as CodexHooksFile) };
      }
    } catch {
      doc = {};
    }
  }

  const existingHooks = doc.hooks && typeof doc.hooks === 'object' ? { ...doc.hooks } : {};

  const stripOldMuhoEntries = (entries: CodexHookEntry[] | undefined): CodexHookEntry[] =>
    (entries ?? []).filter(
      (entry) =>
        !entry.hooks?.some(
          (h) => h._muho_managed === true || h.command?.includes(MUHO_HOOK_MARKER),
        ),
    );

  const sessionStartHook: CodexHookEntry = {
    hooks: [
      {
        type: 'command',
        _muho_managed: true,
        command: `${MUHO_HOOK_MARKER}
if [ -n "\${MUHO_NODE_TOKEN-}" ] && command -v muho >/dev/null 2>&1; then
  muho _hook session-start || true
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
        command: `${MUHO_HOOK_MARKER}
if [ -n "\${MUHO_NODE_TOKEN-}" ] && command -v muho >/dev/null 2>&1; then
  muho _hook pre-tool-use
fi`,
      },
    ],
  };

  const stopHook: CodexHookEntry = {
    hooks: [
      {
        type: 'command',
        _muho_managed: true,
        command: `${MUHO_HOOK_MARKER}
if [ -n "\${MUHO_NODE_TOKEN-}" ] && command -v muho >/dev/null 2>&1; then
  muho _hook stop || true
fi`,
      },
    ],
  };

  return {
    ...doc,
    hooks: {
      ...existingHooks,
      SessionStart: [...stripOldMuhoEntries(existingHooks.SessionStart), sessionStartHook],
      PreToolUse: [...stripOldMuhoEntries(existingHooks.PreToolUse), preToolUseHook],
      Stop: [...stripOldMuhoEntries(existingHooks.Stop), stopHook],
    },
  };
}

/**
 * SHA-256 delta file sync onto a local or remote machine via `hc machine.exec` + `hc file.write`.
 * Skips rewriting when the target file already matches the expected content hash.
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

  const checkCmd = `if [ -f "${options.remotePath}" ]; then (sha256sum "${options.remotePath}" 2>/dev/null || shasum -a 256 "${options.remotePath}" 2>/dev/null) | awk '{print $1}'; fi`;
  try {
    const check = await options.hc.machineExec({ on, line: checkCmd, timeout: 10 });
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
      line: `chmod +x "${written.path}"`,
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
