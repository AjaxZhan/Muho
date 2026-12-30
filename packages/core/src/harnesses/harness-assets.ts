import { join } from 'node:path';
import type { HcClient } from '@muho/hc-client';
import { windowsHookCommand } from '../system/windows.ts';
import { posixSessionStartCommand } from './session-start-command.ts';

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
        command: windows
          ? windowsHookCommand('session-start', false, 'claude')
          : posixSessionStartCommand('claude', MUHO_HOOK_MARKER, RESOLVE_BIN_SNIPPET),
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
        command: windows ? windowsHookCommand('session-start', true, 'agy') : `${MUHO_HOOK_MARKER}
if [ -n "\${MUHO_NODE_TOKEN-}" ]; then
  ${RESOLVE_BIN_SNIPPET}
  if [ -x "$MUHO_BIN" ]; then
    MUHO_HOOK_CLIENT=agy "$MUHO_BIN" _hook session-start || printf '{}'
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

  const sessionStartCmd = windows
    ? windowsHookCommand('session-start', false, 'kimi')
    : `sh -c '${posixSessionStartCommand('kimi', MUHO_HOOK_MARKER, RESOLVE_BIN_SNIPPET)}'`;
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

export interface McodeHookHandler {
  type: 'command';
  name?: string;
  command: string;
  commandWindows?: string;
  timeout?: number;
  enabled?: boolean;
  [k: string]: unknown;
}

export interface McodeHookGroup {
  matcher?: string;
  hooks: McodeHookHandler[];
  [k: string]: unknown;
}

export interface McodeHooksDocument {
  enabled?: boolean;
  hooks: Record<string, McodeHookGroup[]>;
  [k: string]: unknown;
}

const MCODE_MANAGED_HOOK_NAMES = new Set([
  'muho-session-start',
  'muho-pre-tool-use',
  'muho-permission-request',
]);

/**
 * Resolves the active MiniMax Code data directory following MiniMax Code's own precedence:
 * `MINIMAX_DATA_DIR` > `MAVIS_DATA_DIR` > `MINIMAX_PROFILE` (`~/.minimax-<profile>`,
 * or `~/.minimax` when `"default"`) > `~/.minimax`.
 */
export function resolveMcodeDataDir(
  homeDir: string,
  env: Record<string, string | undefined> = process.env,
  ignoreEnv = false,
): string {
  if (!ignoreEnv) {
    const direct = env.MINIMAX_DATA_DIR?.trim() || env.MAVIS_DATA_DIR?.trim();
    if (direct) return direct;
    const profile = env.MINIMAX_PROFILE?.trim();
    if (profile && profile.toLowerCase() !== 'default') {
      return join(homeDir, `.minimax-${profile}`);
    }
  }
  return join(homeDir, '.minimax');
}

function shSingleQuote(val: string): string {
  return `'${val.replaceAll("'", "'\"'\"'")}'`;
}

function buildMcodeWindowsHookDispatch(
  kind: 'session-start' | 'pre-tool-use' | 'permission-request',
): string {
  const script = [
    "$hook = Get-Command 'muho-mcode-hook.cmd' -ErrorAction SilentlyContinue",
    'if (-not $hook) { exit 0 }',
    '$OutputEncoding = [Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    `[Console]::In.ReadToEnd() | & $hook.Source ${kind}`,
    'exit $LASTEXITCODE',
  ].join('\n');
  return (
    'powershell.exe -NoProfile -NonInteractive -EncodedCommand ' +
    Buffer.from(script, 'utf16le').toString('base64')
  );
}

/**
 * Generates the per-node executable POSIX `muho-mcode-hook` shim placed in a private `0700`
 * directory prepended to that node's `PATH`.
 *
 * MiniMax Code's `safeHookEnvironment()` strips all `MUHO_*` environment variables when spawning
 * hook subprocesses, while preserving `PATH`. Binding each managed node's identity into its own
 * `PATH`-resolved `muho-mcode-hook` shim gives deterministic per-node isolation (even for
 * concurrent nodes in the same workspace), keeps shared `~/.minimax/hooks.json` secret-free,
 * leaves standalone `mcode` completely unaffected, and enforces fail-closed blocking on
 * `pre-tool-use` (any non-0 exit or missing CLI maps to exit 2).
 */
export function renderMcodeHookShim(
  options:
    | {
        mode: 'node';
        nodeToken: string;
        launchId?: string;
        missionId: string;
        nodeId: string;
        hubUrl?: string;
        hubSock?: string;
        muhoBinDir?: string;
        autoApprove: boolean;
      }
    | {
        mode: 'deny-all';
        reason?: string;
      },
): string {
  if (options.mode === 'deny-all') {
    const reason =
      options.reason ?? 'Glossary explain is strictly read-only; all tool execution is disabled.';
    return [
      '#!/bin/sh',
      '# muho-mcode-hook (read-only deny-all shim)',
      'set -u',
      'kind="${1-}"',
      'if [ "$kind" = "pre-tool-use" ]; then',
      `  printf '%s\\n' ${shSingleQuote(reason)} >&2`,
      '  exit 2',
      'fi',
      'exit 0',
      '',
    ].join('\n');
  }

  return [
    '#!/bin/sh',
    '# muho-mcode-hook (per-node managed shim)',
    'set -u',
    'kind="${1-}"',
    `export MUHO_NODE_TOKEN=${shSingleQuote(options.nodeToken)}`,
    'export MUHO_HOOK_CLIENT=mcode',
    ...(options.launchId ? [`export MUHO_LAUNCH_ID=${shSingleQuote(options.launchId)}`] : []),
    `export MUHO_MISSION=${shSingleQuote(options.missionId)}`,
    `export MUHO_NODE=${shSingleQuote(options.nodeId)}`,
    ...(options.hubUrl
      ? [`export MUHO_HUB_URL=${shSingleQuote(options.hubUrl)}`]
      : ['unset MUHO_HUB_URL']),
    ...(options.hubSock
      ? [`export MUHO_HUB_SOCK=${shSingleQuote(options.hubSock)}`]
      : ['unset MUHO_HUB_SOCK']),
    ...(options.muhoBinDir ? [`export MUHO_BIN_DIR=${shSingleQuote(options.muhoBinDir)}`] : []),
    `auto_approve=${options.autoApprove ? '1' : '0'}`,
    '',
    'if [ "$kind" = "permission-request" ]; then',
    '  if [ "$auto_approve" = "1" ]; then',
    '    printf \'{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}\\n\'',
    '  fi',
    '  exit 0',
    'fi',
    '',
    'MUHO_BIN=""',
    'if [ -n "${MUHO_BIN_DIR-}" ] && [ -x "$MUHO_BIN_DIR/muho" ]; then',
    '  MUHO_BIN="$MUHO_BIN_DIR/muho"',
    'elif command -v muho >/dev/null 2>&1; then',
    '  MUHO_BIN="$(command -v muho)"',
    'elif [ -x "$HOME/.muho/bin/muho" ]; then',
    '  MUHO_BIN="$HOME/.muho/bin/muho"',
    'fi',
    '',
    'if [ "$kind" = "pre-tool-use" ]; then',
    '  if [ -z "$MUHO_BIN" ] || [ ! -x "$MUHO_BIN" ]; then',
    '    printf \'Blocked by Muho PreToolUse guard: muho CLI binary not found.\\n\' >&2',
    '    exit 2',
    '  fi',
    '  err_file="$(mktemp "${TMPDIR:-/tmp}/muho-mcode-err.XXXXXX" 2>/dev/null || true)"',
    '  if [ -n "$err_file" ]; then',
    '    "$MUHO_BIN" _hook pre-tool-use >/dev/null 2>"$err_file"',
    '    rc=$?',
    '    if [ "$rc" -eq 0 ]; then',
    '      rm -f "$err_file"',
    '      printf \'{}\\n\'',
    '      exit 0',
    '    fi',
    '    if [ -s "$err_file" ]; then',
    '      cat "$err_file" >&2',
    '    else',
    '      printf \'Blocked by Muho PreToolUse guard (guard unreachable or rejected, exit %s).\\n\' "$rc" >&2',
    '    fi',
    '    rm -f "$err_file"',
    '    exit 2',
    '  else',
    '    "$MUHO_BIN" _hook pre-tool-use >/dev/null',
    '    rc=$?',
    '    if [ "$rc" -eq 0 ]; then',
    '      printf \'{}\\n\'',
    '      exit 0',
    '    fi',
    '    printf \'Blocked by Muho PreToolUse guard (exit %s).\\n\' "$rc" >&2',
    '    exit 2',
    '  fi',
    'fi',
    '',
    'if [ "$kind" = "session-start" ]; then',
    '  if [ -n "$MUHO_BIN" ] && [ -x "$MUHO_BIN" ]; then',
    '    "$MUHO_BIN" _hook session-start >/dev/null 2>&1 || true',
    '  fi',
    '  printf \'{}\\n\'',
    '  exit 0',
    'fi',
    '',
    'exit 0',
    '',
  ].join('\n');
}

/** Generates the Windows `.cmd` companion for `muho-mcode-hook`. */
export function renderMcodeHookWindowsShim(
  options:
    | {
        mode: 'node';
        nodeToken: string;
        launchId?: string;
        missionId: string;
        nodeId: string;
        hubUrl?: string;
        hubSock?: string;
        muhoBinDir?: string;
        autoApprove: boolean;
      }
    | {
        mode: 'deny-all';
        reason?: string;
      },
): string {
  const psScript =
    options.mode === 'deny-all'
      ? [
          'param([string]$kind)',
          'if ($kind -eq "pre-tool-use") {',
          `  [Console]::Error.WriteLine(${JSON.stringify(options.reason ?? 'Glossary explain is strictly read-only; all tool execution is disabled.')})`,
          '  exit 2',
          '}',
          'exit 0',
        ].join('\n')
      : [
          'param([string]$kind)',
          `$env:MUHO_NODE_TOKEN = ${JSON.stringify(options.nodeToken)}`,
          '$env:MUHO_HOOK_CLIENT = "mcode"',
          ...(options.launchId ? [`$env:MUHO_LAUNCH_ID = ${JSON.stringify(options.launchId)}`] : []),
          `$env:MUHO_MISSION = ${JSON.stringify(options.missionId)}`,
          `$env:MUHO_NODE = ${JSON.stringify(options.nodeId)}`,
          ...(options.hubUrl ? [`$env:MUHO_HUB_URL = ${JSON.stringify(options.hubUrl)}`] : []),
          ...(options.hubSock ? [`$env:MUHO_HUB_SOCK = ${JSON.stringify(options.hubSock)}`] : []),
          ...(options.muhoBinDir
            ? [`$env:MUHO_BIN_DIR = ${JSON.stringify(options.muhoBinDir)}`]
            : []),
          `$autoApprove = ${options.autoApprove ? '$true' : '$false'}`,
          '$OutputEncoding = [Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
          'if ($kind -eq "permission-request") {',
          '  if ($autoApprove) { Write-Output \'{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}\' }',
          '  exit 0',
          '}',
          '$cli = $null',
          'if ($env:MUHO_BIN_DIR) { $c = Join-Path $env:MUHO_BIN_DIR "muho.cmd"; if (Test-Path $c) { $cli = $c } }',
          'if (-not $cli) { $cmd = Get-Command "muho.cmd" -ErrorAction SilentlyContinue; if ($cmd) { $cli = $cmd.Source } }',
          'if ($kind -eq "pre-tool-use") {',
          '  if (-not $cli) { [Console]::Error.WriteLine("Blocked by Muho PreToolUse guard: muho CLI binary not found."); exit 2 }',
          '  $stdin = [Console]::In.ReadToEnd()',
          '  $null = $stdin | & $cli _hook pre-tool-use',
          '  if ($LASTEXITCODE -eq 0) { Write-Output "{}"; exit 0 }',
          '  exit 2',
          '}',
          'if ($kind -eq "session-start") {',
          '  if ($cli) { $null = [Console]::In.ReadToEnd() | & $cli _hook session-start 2>$null }',
          '  Write-Output "{}"',
          '  exit 0',
          '}',
          'exit 0',
        ].join('\n');

  const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
  return `@echo off\r\npowershell.exe -NoProfile -NonInteractive -EncodedCommand ${encoded} %*\r\n`;
}

/**
 * Non-destructively merges Muho's shim-dispatched hooks (`SessionStart`, `PreToolUse`,
 * `PermissionRequest`) into `<mcodeDataDir>/hooks.json` (MiniMax Code `mcode` 0.9.3+ user hook config).
 *
 * - Strictly validates the existing JSON document before mutating (never wipes malformed files).
 * - When an existing file had `enabled !== true`, explicitly marks every pre-existing user handler
 *   with `enabled: false` (unless it already specified `enabled`) before setting top-level
 *   `enabled: true`, so previously disabled personal hooks are never accidentally activated.
 * - Identifies Muho-managed handlers strictly by `MUHO_HOOK_MARKER` (never broad `muho-` prefix),
 *   so user hooks like `name: "muho-personal"` are preserved untouched.
 * - Delegates execution to per-node `PATH`-resolved `muho-mcode-hook` shim (bypassing MiniMax Code's
 *   `safeHookEnvironment()` filtering of `MUHO_*` env vars while leaving standalone `mcode` 100%
 *   unaffected and keeping secrets out of shared `hooks.json`).
 */
export function mergeGatedMcodeHooks(existingRaw?: string | null): McodeHooksDocument {
  let doc: McodeHooksDocument = { enabled: true, hooks: {} };
  let wasPreviouslyDisabled = false;
  if (existingRaw?.trim()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(existingRaw);
    } catch (err) {
      throw new Error(
        `Refusing to overwrite non-JSON ~/.minimax/hooks.json: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Refusing to overwrite ~/.minimax/hooks.json: root must be a JSON object');
    }
    const obj = parsed as Record<string, unknown>;
    if (obj.enabled !== undefined && typeof obj.enabled !== 'boolean') {
      throw new Error('Refusing to overwrite ~/.minimax/hooks.json: "enabled" must be a boolean');
    }
    if (
      obj.hooks !== undefined &&
      (typeof obj.hooks !== 'object' || obj.hooks === null || Array.isArray(obj.hooks))
    ) {
      throw new Error('Refusing to overwrite ~/.minimax/hooks.json: "hooks" must be a JSON object');
    }
    const rawHooks = (obj.hooks ?? {}) as Record<string, unknown>;
    for (const [eventName, groups] of Object.entries(rawHooks)) {
      if (!Array.isArray(groups)) {
        throw new Error(
          `Refusing to overwrite ~/.minimax/hooks.json: hooks["${eventName}"] must be an array`,
        );
      }
      for (const group of groups) {
        if (
          !group ||
          typeof group !== 'object' ||
          Array.isArray(group) ||
          !Array.isArray((group as Record<string, unknown>).hooks)
        ) {
          throw new Error(
            `Refusing to overwrite ~/.minimax/hooks.json: each entry in hooks["${eventName}"] must have a "hooks" array`,
          );
        }
      }
    }
    wasPreviouslyDisabled = obj.enabled !== true;
    doc = {
      ...obj,
      hooks: { ...(rawHooks as Record<string, McodeHookGroup[]>) },
    };
  }

  const isMuhoManagedHandler = (h: unknown): boolean => {
    if (!h || typeof h !== 'object') return false;
    const rec = h as Record<string, unknown>;
    const name = typeof rec.name === 'string' ? rec.name : '';
    const cmd = typeof rec.command === 'string' ? rec.command : '';
    const cmdWin = typeof rec.commandWindows === 'string' ? rec.commandWindows : '';
    if (cmd.includes(MUHO_HOOK_MARKER) || cmdWin.includes(MUHO_HOOK_MARKER)) {
      return true;
    }
    if (
      MCODE_MANAGED_HOOK_NAMES.has(name) &&
      (cmd.includes('muho-mcode-hook') || cmd.includes('_hook '))
    ) {
      return true;
    }
    return false;
  };

  const preserveUserHandlers = (groups: McodeHookGroup[] | undefined): McodeHookGroup[] => {
    if (!Array.isArray(groups)) return [];
    const kept: McodeHookGroup[] = [];
    for (const group of groups) {
      const remainingHandlers = group.hooks
        .filter((h) => !isMuhoManagedHandler(h))
        .map((h) =>
          wasPreviouslyDisabled && h && typeof h === 'object' && h.enabled === undefined
            ? { ...h, enabled: false }
            : h,
        );
      if (remainingHandlers.length > 0) {
        kept.push({ ...group, hooks: remainingHandlers });
      }
    }
    return kept;
  };

  const makeDispatchCommand = (
    kind: 'session-start' | 'pre-tool-use' | 'permission-request',
  ): string =>
    `${MUHO_HOOK_MARKER}\nif command -v muho-mcode-hook >/dev/null 2>&1; then\n  exec muho-mcode-hook ${kind}\nfi`;

  const sessionStartGroup: McodeHookGroup = {
    hooks: [
      {
        type: 'command',
        name: 'muho-session-start',
        timeout: 10,
        command: makeDispatchCommand('session-start'),
        commandWindows: buildMcodeWindowsHookDispatch('session-start'),
      },
    ],
  };

  const preToolUseGroup: McodeHookGroup = {
    matcher: '*',
    hooks: [
      {
        type: 'command',
        name: 'muho-pre-tool-use',
        timeout: 10,
        command: makeDispatchCommand('pre-tool-use'),
        commandWindows: buildMcodeWindowsHookDispatch('pre-tool-use'),
      },
    ],
  };

  const permissionRequestGroup: McodeHookGroup = {
    matcher: '*',
    hooks: [
      {
        type: 'command',
        name: 'muho-permission-request',
        timeout: 10,
        command: makeDispatchCommand('permission-request'),
        commandWindows: buildMcodeWindowsHookDispatch('permission-request'),
      },
    ],
  };

  const preservedHooks: Record<string, McodeHookGroup[]> = {};
  for (const [eventName, groups] of Object.entries(doc.hooks ?? {})) {
    const cleaned = preserveUserHandlers(groups);
    if (cleaned.length > 0) {
      preservedHooks[eventName] = cleaned;
    }
  }

  return {
    ...doc,
    enabled: true,
    hooks: {
      ...preservedHooks,
      SessionStart: [...(preservedHooks.SessionStart ?? []), sessionStartGroup],
      PreToolUse: [...(preservedHooks.PreToolUse ?? []), preToolUseGroup],
      PermissionRequest: [...(preservedHooks.PermissionRequest ?? []), permissionRequestGroup],
    },
  };
}

export interface SessionDiscoveryOptions {
  hc: HcClient;
  machine: string;
  effectiveWorkspacePath: string;
  expectedSessionId?: string;
  missionId?: string;
  nodeId?: string;
}

// Use the same native evidence for fallback and for checking an existing pin.
// A failed lookup, archive flag or workspace mismatch alone never proves lineage.
const sessionQueryPrelude = String.raw`
import json, os, sqlite3, sys
from pathlib import Path
cwd = os.path.realpath(os.path.expanduser(sys.argv[1]))
expected_id, mission_id, node_id, mode, hint = sys.argv[2:]
probe = mode == "child"

def matches(sid):
    return isinstance(sid, str) and sid.strip() and (not expected_id or sid == expected_id)

def in_workspace(path):
    return isinstance(path, str) and path and os.path.realpath(os.path.expanduser(path)) == cwd

def archived(row):
    return row.get("status") == "archived" or any(row.get(k) not in (None, "", False, "0") for k in
               ("archived", "is_archived", "isArchived", "time_archived", "archived_at", "archived_at_ms", "archivedAt"))

def child(sid):
    if probe and sid == expected_id:
        print(json.dumps({"childSessionId": sid}))
    if expected_id:
        sys.exit(0)

def found(sid, path=""):
    if not probe and matches(sid):
        print(json.dumps({"sessionId": sid, "logPath": path}))
    sys.exit(0)

def open_db(path):
    con = sqlite3.connect(Path(path).absolute().as_uri() + "?mode=ro", uri=True, timeout=3)
    con.row_factory = sqlite3.Row
    return con

def rows(con, table, key, order, fields):
    # Identifiers come exclusively from fixed field lists in the adapters.
    cols = {r[1] for r in con.execute(f"PRAGMA table_info({table})")}
    if key not in cols:
        return
    selected = ", ".join(col for col in fields if col in cols)
    query = f"SELECT {key}, {selected} FROM {table}" if selected else f"SELECT {key} FROM {table}"
    if expected_id:
        result = con.execute(query + f" WHERE {key} = ?", (expected_id,))
    else:
        sort = next((col for col in order if col in cols), key)
        result = con.execute(query + f" ORDER BY {sort} DESC")
    for row in result:
        if matches(row[key]):
            yield dict(row)
`;

export function sessionQueryArgv(
  options: Omit<SessionDiscoveryOptions, 'hc' | 'machine'>,
  script: string,
  mode: 'discover' | 'child',
  transcriptPath = '',
): string[] {
  return [
    'python3', '-c', sessionQueryPrelude + '\n' + script, options.effectiveWorkspacePath,
    options.expectedSessionId ?? '', options.missionId ?? '', options.nodeId ?? '', mode, transcriptPath,
  ];
}

export async function runPythonDiscovery(
  options: SessionDiscoveryOptions,
  script: string,
): Promise<{ sessionId: string; logPath: string } | null> {
  const res = await options.hc.machineExec({
    on: options.machine !== 'local' ? options.machine : undefined,
    argv: sessionQueryArgv(options, script, 'discover'),
    timeout: 10,
  });
  if (res.code !== 0 || res.truncated || res.timed_out) return null;
  try {
    const result = JSON.parse(Buffer.from(res.stdout, 'base64').toString('utf8'));
    if (typeof result?.sessionId !== 'string' || !result.sessionId.trim()) return null;
    if (options.expectedSessionId && options.expectedSessionId !== result.sessionId) return null;
    if (typeof result.logPath !== 'string' && result.logPath != null) return null;
    return { sessionId: result.sessionId, logPath: result.logPath ?? '' };
  } catch {
    return null;
  }
}

/** Claude stores root transcripts at the project level and sidechains under subagents/. */
export async function discoverClaudeSession(options: SessionDiscoveryOptions) {
  return runPythonDiscovery(options, String.raw`
import re
enc = re.sub(r"[^A-Za-z0-9_-]", "-", cwd)
project = Path.home() / ".claude" / "projects" / enc
if not project.is_dir():
    sys.exit(0)
files = [p for p in project.glob("*.jsonl") if matches(p.stem) and not p.is_symlink()]
for path in sorted(files, key=lambda p: p.stat().st_mtime, reverse=True):
    if path.stem.startswith("agent-") or not path.is_file():
        continue
    try:
        with path.open(encoding="utf-8") as f:
            for _ in range(32):
                line = f.readline(262144)
                if not line:
                    break
                obj = json.loads(line)
                if not isinstance(obj, dict):
                    break
                if obj.get("isSidechain") or obj.get("agentId") or obj.get("isSubagent") or archived(obj):
                    break
                if obj.get("cwd") and not in_workspace(obj["cwd"]):
                    break
                # Claude forks may contain copied messages with their original sessionId.
                if obj.get("type") in ("queue-operation", "file-history-snapshot"):
                    continue
                if obj.get("sessionId") == path.stem or obj.get("isSidechain") is False:
                    found(path.stem, str(path))
    except (OSError, ValueError):
        continue
`);
}

/** Prefer the matching identity within the workspace. AGY children inherit Node Identity. */
export async function discoverAgySession(options: SessionDiscoveryOptions) {
  return runPythonDiscovery(options, agySessionQuery);
}

export const agySessionQuery = String.raw`
import re
from urllib.parse import unquote, urlparse
agy = Path.home() / ".gemini" / "antigravity-cli"
brain = agy / "brain"
db = agy / "conversation_summaries.db"
identity = re.compile(r"Node Identity:\s*mission=(\S+)\s+node=(\S+)")
sender_tag = re.compile(
    r"""^\s*(?:<[\w-]+\s+[^>]*?\bsender(?:_id)?\s*=\s*|<sender>|\[?sender\s*[:=]\s*)["']?"""
    r"([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\b", re.I)

def initial_sender(step, content):
    sender = (step.get("sender") or step.get("sender_id") or step.get("senderConversationId")
              or step.get("sender_conversation_id"))
    if isinstance(sender, dict):
        sender = sender.get("conversationId") or sender.get("conversation_id")
    if not sender:
        match = sender_tag.match(content)
        if not match and "<SYSTEM_MESSAGE>" in content:
            match = re.search(r"\[Message\]\s+timestamp=\S+\s+sender=([0-9a-f-]{36})\s", content, re.I)
        sender = match.group(1) if match else None
    return sender.strip() if isinstance(sender, str) else ""

def inspect_log(sid, path):
    ident = None
    workspace = False
    confirmed_root = False
    with path.open(encoding="utf-8") as log:
        for _ in range(12):
            line = log.readline(262144)
            if not line:
                break
            step = json.loads(line)
            if not isinstance(step, dict):
                raise ValueError()
            content = step.get("content", "")
            if not isinstance(content, str):
                content = ""
            if step.get("cwd"):
                workspace = in_workspace(step["cwd"])
                if not workspace and not probe:
                    return None
            sender = initial_sender(step, content)
            root = step.get("rootConversationId") or step.get("root_conversation_id")
            if (isinstance(root, str) and root and root != sid) or step.get("parentConversationId") or step.get("parent_conversation_id"):
                child(sid)
                return None
            if sender and sender != sid and sender.lower() not in ("user", "human", "system", "assistant", "model"):
                child(sid)
                return None
            if archived(step):
                return None
            if root == sid:
                confirmed_root = True
            if step.get("type") == "PLANNER_RESPONSE" or step.get("role") == "assistant":
                break
            match = identity.search(content)
            if step.get("type") == "USER_INPUT" or step.get("role") == "user":
                # SessionStart can inject identity before the first real user or delegated turn.
                if match or content.lstrip().startswith("<SYSTEM_MESSAGE>"):
                    continue
                if (sender.lower() in ("", "user", "human") and content.strip()
                        and step.get("source") in (None, "", "USER", "USER_EXPLICIT")):
                    confirmed_root = True
                break
            if match:
                ident = match.groups()
    return ident, workspace, confirmed_root

def log_path(sid):
    if Path(sid).name != sid or sid in (".", ".."):
        return None
    for name in ("transcript_full.jsonl", "transcript.jsonl"):
        path = brain / sid / ".system_generated" / "logs" / name
        if path.is_file():
            return path

def matches_uri(uri):
    if not isinstance(uri, str):
        return False
    return in_workspace(unquote(urlparse(uri).path) if uri.startswith("file://") else uri)

def summaries():
    fields = ("workspace_uris", "parent_conversation_id", "root_conversation_id", "parent_id",
              "archived", "is_archived", "archived_at", "status")
    for row in rows(open_db(db), "conversation_summaries", "conversation_id", ("last_modified_time",), fields):
        sid = row["conversation_id"]
        root = row.get("root_conversation_id")
        if row.get("parent_conversation_id") or row.get("parent_id") or (root and root != sid):
            child(sid)
            continue
        yield row

def candidates():
    if db.is_file():
        for row in summaries():
            sid = row["conversation_id"]
            if archived(row) or str(row.get("status")).lower() == "archived":
                continue
            try:
                uris = json.loads(row.get("workspace_uris") or "[]")
                if isinstance(uris, list) and any(matches_uri(uri) for uri in uris):
                    yield sid, log_path(sid)
            except (ValueError, TypeError):
                continue
    elif expected_id:
        yield expected_id, log_path(expected_id)
    elif brain.is_dir():
        paths = [log_path(p.name) for p in brain.iterdir() if p.is_dir()]
        for path in sorted(filter(None, paths), key=lambda p: p.stat().st_mtime, reverse=True)[:30]:
            yield path.parents[2].name, path

if probe:
    confirmed_root = False
    path = log_path(expected_id)
    if not path and hint and Path(hint).name in ("transcript_full.jsonl", "transcript.jsonl"):
        candidate = Path(hint)
        if candidate.parent.parts[-3:] == (expected_id, ".system_generated", "logs") and candidate.is_file():
            path = candidate
    if path:
        try:
            info = inspect_log(expected_id, path)
            if info is not None:
                confirmed_root = info[2]
        except (OSError, ValueError):
            pass
    # Check both sources before confirming a root. Either may prove a child.
    if db.is_file():
        for row in summaries():
            if archived(row) or str(row.get("status")).lower() == "archived":
                sys.exit(0)
            if row.get("root_conversation_id") == expected_id or any(
                field in row and row[field] is None for field in ("parent_conversation_id", "parent_id")
            ):
                confirmed_root = True
    if confirmed_root:
        print(json.dumps({"rootSessionId": expected_id}))
    sys.exit(0)

fallback = None
for index, (sid, path) in enumerate(candidates()):
    if not expected_id and index >= 40:
        break
    try:
        info = inspect_log(sid, path) if path else (None, False, False)
    except (OSError, ValueError):
        continue
    if info is None:
        continue
    ident, workspace, _ = info
    if not db.is_file() and (not path or not (expected_id or workspace)):
        continue
    if ident and mission_id and node_id and ident != (mission_id, node_id):
        continue
    if expected_id or not mission_id or not node_id or ident == (mission_id, node_id):
        found(sid, str(path) if path else "")
    if fallback is None:
        fallback = (sid, str(path) if path else "")
if fallback:
    found(*fallback)
`;

/** Pi and OMP both store root forks with parentSession in a top-level file. */
export async function discoverPiSession(options: SessionDiscoveryOptions) {
  return runPythonDiscovery(options, String.raw`
enc = cwd.lstrip("/").replace("/", "-")
directory = Path.home() / ".pi" / "agent" / "sessions" / f"--{enc}--"
if not directory.is_dir():
    sys.exit(0)
for path in sorted(directory.glob("*.jsonl"), key=lambda p: p.stat().st_mtime, reverse=True):
    if not path.is_file() or path.is_symlink():
        continue
    try:
        with path.open(encoding="utf-8") as log:
            header = json.loads(log.readline(262144))
        if not isinstance(header, dict) or header.get("type", "session") != "session":
            continue
        if archived(header) or header.get("isSubagent") or header.get("subagentId"):
            continue
        if header.get("cwd") and not in_workspace(header["cwd"]):
            continue
        if matches(header.get("id")):
            found(header["id"], str(path))
    except (OSError, ValueError):
        continue
`);
}

/** The CLI can omit parent and archive fields. Never override a native DB rejection with its list. */
export async function discoverOpenCodeSession(options: SessionDiscoveryOptions) {
  return runPythonDiscovery(options, openCodeSessionQuery);
}

export const openCodeSessionQuery = String.raw`
import subprocess
xdg = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")
databases = [xdg / "opencode" / "opencode.db", Path.home() / ".opencode" / "opencode.db"]

def check(row):
    sid = row.get("id")
    if not matches(sid):
        return
    if row.get("parent_id") or row.get("parentID") or row.get("parentId"):
        child(sid)
        return
    time = row.get("time")
    if archived(row) or (isinstance(time, dict) and archived(time)):
        return
    if in_workspace(row.get("directory") or row.get("cwd")):
        found(sid)

for db in databases:
    if not db.is_file():
        continue
    con = open_db(db)
    for table in ("session", "session_v2"):
        fields = ("directory", "cwd", "parent_id", "parentID", "time_archived", "archived", "archived_at")
        for row in rows(con, table, "id", ("time_updated", "updated_at"), fields):
            check(row)
    con.close()
if probe or any(db.is_file() for db in databases):
    sys.exit(0)
try:
    out = subprocess.check_output(["opencode", "session", "list", "--format", "json"], text=True, timeout=6)
    items = json.loads(out)
    if isinstance(items, list):
        for item in items:
            if isinstance(item, dict):
                check(item)
except (OSError, ValueError, subprocess.SubprocessError):
    pass
`;

/** Kimi subagents share a session ID. Always resolve the main agent wire. */
export async function discoverKimiSession(options: SessionDiscoveryOptions) {
  return runPythonDiscovery(options, String.raw`
import shutil, subprocess
home = Path(os.environ.get("KIMI_CODE_HOME") or Path.home() / ".kimi-code")
binary = shutil.which("kimi") or home / "bin" / "kimi"
excluded = set()
if os.path.isfile(binary) and os.access(binary, os.X_OK):
    try:
        out = subprocess.check_output([binary, "session", "list", "--cwd", cwd, "--json"], text=True, timeout=6)
        items = json.loads(out)
        if isinstance(items, list):
            for item in items:
                if not isinstance(item, dict) or not matches(item.get("id")):
                    continue
                if archived(item) or item.get("parentSessionId") or item.get("agentId") not in (None, "", "main"):
                    excluded.add(item["id"])
                    continue
                directory = item.get("sessionDir")
                if directory:
                    found(item["id"], str(Path(directory) / "agents" / "main" / "wire.jsonl"))
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
projects = home / "projects.json"
if not projects.is_file():
    sys.exit(0)
with projects.open(encoding="utf-8") as file:
    data = json.load(file)
for pid, info in data["projects"].items():
    if not in_workspace(info.get("root")):
        continue
    sessions = home / "sessions" / pid
    dirs = [d for d in sessions.glob("session_*") if matches(d.name) and d.name not in excluded and d.is_dir()]
    for directory in sorted(dirs, key=lambda p: p.stat().st_mtime, reverse=True):
        wire = directory / "agents" / "main" / "wire.jsonl"
        if wire.is_file():
            found(directory.name, str(wire))
`);
}

/**
 * Generates a self-contained, zero-dependency ES module hook for Oh My Pi (`omp --hook <path>`).
 * - Does NOT mutate `~/.omp/agent/config.yml` or any user dotfiles.
 * - Double-gated on `process.env.MUHO_NODE_TOKEN` so manual/Operator runs are completely unaffected.
 * - `session_start` & `session_switch`: deterministically reports `session_id` + `transcript_path`
 *   to `muho _hook session-start`.
 * - `tool_call`: guards `bash`/`shell` commands via `muho _hook pre-tool-use` (with local fail-closed
 *   fallback on transport/exec failure) and prevents `read`/`edit`/`write` access to Muho control-plane
 *   credential/config files (supporting custom `$MUHO_HOME`, symlinks, path selectors & multi-path inputs).
 */
export function renderOmpMuhoHookScript(): string {
  return `// ${MUHO_HOOK_MARKER} (auto-generated by Muho for Oh My Pi \`--hook\`)
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';

const PROTECTED_FILES = new Set([
  'daemon.json',
  'auth.json',
  'feishu.json',
  'servers.yaml',
  'server-credentials.json',
]);
const FILE_GUARD_TOOLS = new Set(['read', 'read_file', 'view_file', 'edit', 'write', 'write_file']);
const SHELL_GUARD_TOOLS = new Set(['bash', 'shell', 'run_command']);
const LOCAL_SENSITIVE_CMD_RE =
  /(?:\\b(?:hc|herdr-core)\\b[^\\n;|&]*(?:\\b(?:send|run|keys|interrupt|kill)\\b|\\bfile\\s+(?:write|edit)\\b)|\\bherdr-app\\s+do\\b|(?:\\.muho|\\$MUHO_HOME|\\$\\{MUHO_HOME\\}|MUHO_HOME)[^\\n]{0,48}(?:daemon|auth|feishu|server-credentials)\\.json|(?:\\.muho|\\$MUHO_HOME|\\$\\{MUHO_HOME\\}|MUHO_HOME)[^\\n]{0,48}servers\\.yaml)/i;

function resolveMuhoBin() {
  const isWin = process.platform === 'win32';
  const binName = isWin ? 'muho.cmd' : 'muho';
  const fromEnv = process.env.MUHO_BIN_DIR ? join(process.env.MUHO_BIN_DIR, binName) : '';
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const fallback = join(homedir(), '.muho', 'bin', binName);
  if (existsSync(fallback)) return fallback;
  return isWin ? 'muho.cmd' : 'muho';
}

function getProtectedDirs() {
  const dirs = [];
  const rawDirs = [
    join(homedir(), '.muho'),
    process.env.MUHO_HOME || '',
    process.env.MUHO_PROTECTED_HOME || '',
  ];
  for (const d of rawDirs) {
    if (!d) continue;
    const abs = resolve(d);
    dirs.push(abs);
    try {
      if (existsSync(abs)) dirs.push(realpathSync(abs));
    } catch {
      // ignore
    }
  }
  return Array.from(new Set(dirs.map((d) => d.replace(/[\\\\/]+$/, '').toLowerCase())));
}

function stripPathSelector(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('@')) s = s.slice(1);
  // OMP read tool supports selectors like \`path/file.json:1-20\` or \`path/file.json#L1\`
  s = s.replace(/#.*$/, '');
  const winDrive = /^[a-zA-Z]:[\\\\/]/.test(s);
  const colonIdx = s.indexOf(':', winDrive ? 2 : 0);
  if (colonIdx !== -1) s = s.slice(0, colonIdx);
  if (s.startsWith('~/') || s.startsWith('~\\\\')) {
    s = join(homedir(), s.slice(2));
  }
  return s.trim();
}

function isProtectedMuhoFile(rawPath, cwd) {
  const cleaned = stripPathSelector(rawPath);
  if (!cleaned) return false;
  const abs = resolve(cwd || process.cwd(), cleaned);
  const candidates = [abs];
  try {
    if (existsSync(abs)) candidates.push(realpathSync(abs));
  } catch {
    // ignore
  }
  const protectedDirs = getProtectedDirs();
  for (const cand of candidates) {
    const file = basename(cand).toLowerCase();
    if (!PROTECTED_FILES.has(file)) continue;
    const parent = dirname(cand).replace(/[\\\\/]+$/, '').toLowerCase();
    if (protectedDirs.includes(parent) || basename(parent) === '.muho') {
      return true;
    }
  }
  return false;
}

function collectInputPaths(input) {
  const out = [];
  for (const key of ['path', 'file_path', 'filePath', 'target', 'file']) {
    if (typeof input[key] === 'string') out.push(input[key]);
  }
  for (const key of ['paths', 'files', 'targets']) {
    if (Array.isArray(input[key])) {
      for (const item of input[key]) {
        if (typeof item === 'string') out.push(item);
        else if (item && typeof item === 'object' && typeof item.path === 'string') out.push(item.path);
      }
    }
  }
  return out;
}

function hookCommand(kind) {
  const bin = resolveMuhoBin();
  if (process.platform === 'win32' && bin.toLowerCase().endsWith('.cmd')) {
    const ps = [
      '$OutputEncoding = [Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
      '$cli = $env:MUHO_HOOK_BIN',
      '[Console]::In.ReadToEnd() | & $cli _hook ' + kind,
      'exit $LASTEXITCODE',
    ].join('\\n');
    return {
      command: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')],
      env: { ...process.env, MUHO_HOOK_BIN: bin },
    };
  }
  return { command: bin, args: ['_hook', kind], env: process.env };
}

function invokeMuhoHook(kind, payload) {
  const { command, args, env } = hookCommand(kind);
  return spawnSync(command, args, {
    env,
    input: JSON.stringify(payload),
    encoding: 'utf8',
    timeout: 8000,
    windowsHide: true,
  });
}

// OMP reloads extensions in-process. Share ordering and retry ownership across
// registrations, including the separate hook instances created for scouts.
const stateKey = Symbol.for('muho.ompSession');
const retryDelays = [250, 1000, 3000];

function retrySession(state, payload, attempt = 0) {
  const current = () => globalThis[stateKey] === state &&
    state.sequence === payload.muho_sequence && state.launchId === process.env.MUHO_LAUNCH_ID &&
    !!process.env.MUHO_NODE_TOKEN;
  if (!current() || attempt >= retryDelays.length) return;
  state.timer = setTimeout(() => {
    state.timer = undefined;
    if (!current()) return;
    try {
      const { command, args, env } = hookCommand('session-start');
      const child = spawn(command, args, { env, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
      state.child = child;
      const stop = () => child.kill('SIGKILL');
      const timeout = setTimeout(stop, 8000);
      timeout.unref();
      process.once('exit', stop);
      const finish = (code) => {
        process.off('exit', stop);
        clearTimeout(timeout);
        if (state.child !== child) return;
        state.child = undefined;
        if (code !== 0) retrySession(state, payload, attempt + 1);
      };
      child.once('error', () => finish(null));
      child.once('close', finish);
      child.unref();
      child.stdin?.on('error', () => {});
      child.stdin?.end(JSON.stringify(payload));
      child.stdin?.unref?.();
    } catch {
      retrySession(state, payload, attempt + 1);
    }
  }, retryDelays[attempt]);
  state.timer.unref();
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

// OMP also sets parentSession on user forks. Task transcripts live under
// the parent's artifact directory, e.g. /sessions/A.jsonl -> /sessions/A/scout.jsonl.
function isNestedSession(parent, file, sessionDir) {
  if (!parent || (!file && !sessionDir)) return false;
  const dir = file ? dirname(resolve(file)) : resolve(sessionDir);
  const stem = parent.replace(/\\.jsonl$/i, '');
  if (!isAbsolute(parent)) return basename(dir) === basename(stem);
  const root = resolve(stem);
  return dir === root || dir.startsWith(root + sep);
}

export default function muhoOmpHook(pi) {
  const launchId = process.env.MUHO_LAUNCH_ID;
  if (!globalThis[stateKey] || globalThis[stateKey].launchId !== launchId) {
    globalThis[stateKey] = { launchId, sequence: 0 };
  }
  const state = globalThis[stateKey];
  const reportSession = (source, event, ctx) => {
    if (!process.env.MUHO_NODE_TOKEN || state !== globalThis[stateKey] ||
        state.launchId !== process.env.MUHO_LAUNCH_ID) return;
    try {
      const { currentId, currentFile } = state;
      const sm = ctx?.sessionManager;
      const sessionId = sm?.getSessionId?.()?.trim();
      if (!sessionId) return;
      // Only successful switches and forks can replace this instance's main session.
      if (source === 'startup' && currentId && (currentId !== sessionId || state.timer || state.child)) return;
      const transcriptPath = sm.getSessionFile?.() || undefined;
      const sessionDir = transcriptPath ? undefined : sm.getSessionDir?.();
      const header = sm.getHeader?.();
      if (header?.isSubagent || header?.subagentId) return;
      if (isNestedSession(header?.parentSession, transcriptPath, sessionDir) ||
          isNestedSession(currentFile, transcriptPath, sessionDir)) return;

      const switching = source !== 'startup';
      const previousFile = switching ? event?.previousSessionFile || currentFile : undefined;
      const previousId = switching && (!currentFile || currentFile === previousFile) ? currentId : undefined;
      state.currentId = sessionId;
      state.currentFile = transcriptPath;
      const payload = {
        session_id: sessionId,
        transcript_path: transcriptPath,
        source,
        previous_session_id: previousId,
        previous_session_file: previousFile,
        muho_client: 'omp',
        muho_foreground: true,
        muho_sequence: ++state.sequence,
      };
      clearTimeout(state.timer);
      state.timer = undefined;
      state.child?.kill();
      state.child = undefined;
      try {
        const result = invokeMuhoHook('session-start', payload);
        if (result.error || result.status !== 0) retrySession(state, payload);
      } catch {
        retrySession(state, payload);
      }
    } catch {
      // Best-effort session binding
    }
  };

  pi.on('session_start', (event, ctx) => reportSession('startup', event, ctx));
  pi.on('session_switch', (event, ctx) => {
    const reason = event?.reason;
    const source = ['new', 'resume', 'fork'].includes(reason) ? reason : 'switch';
    reportSession(source, event, ctx);
  });
  pi.on('session_branch', (event, ctx) => {
    if (event?.reason === 'fork') reportSession('fork', event, ctx);
  });

  pi.on('tool_call', (event, ctx) => {
    if (!process.env.MUHO_NODE_TOKEN) return;
    const toolName = String(event?.toolName ?? '').toLowerCase();
    const input = event?.input && typeof event.input === 'object' ? event.input : {};

    if (FILE_GUARD_TOOLS.has(toolName)) {
      const cwd = typeof ctx?.cwd === 'string' ? ctx.cwd : process.cwd();
      for (const candidate of collectInputPaths(input)) {
        if (isProtectedMuhoFile(candidate, cwd)) {
          return {
            block: true,
            reason:
              'Accessing Muho control-plane credentials/config ($MUHO_HOME/daemon.json, auth.json, feishu.json, servers.yaml, server-credentials.json) is forbidden from a managed node. Use the \`muho\` CLI instead.',
          };
        }
      }
      return;
    }

    if (SHELL_GUARD_TOOLS.has(toolName)) {
      const command =
        typeof input.command === 'string'
          ? input.command
          : typeof input.cmd === 'string'
            ? input.cmd
            : '';
      if (!command.trim()) return;
      let res;
      try {
        res = invokeMuhoHook('pre-tool-use', { tool_input: { command } });
      } catch {
        res = { error: new Error('hook_spawn_failed'), status: null, stdout: '', stderr: '' };
      }
      if (res.status === 4 || res.status === 2) {
        return { block: true, reason: parseDenyReason(res) };
      }
      // Fail-closed local fallback if the muho CLI hook failed/timed out on a sensitive command
      if ((res.error || res.status !== 0) && LOCAL_SENSITIVE_CMD_RE.test(command)) {
        return {
          block: true,
          reason:
            'Blocked by Muho PreToolUse local fallback guard (Muho hook check unavailable for restricted hc/credential command). Use the \`muho\` CLI instead.',
        };
      }
    }
  });
}
`;
}

/**
 * Fallback Oh My Pi (`omp`) session discovery:
 * Respects strict OMP root precedence (`PI_CODING_AGENT_SESSION_DIR` > `PI_CODING_AGENT_DIR/sessions`
 * > `XDG_DATA_HOME/omp/sessions` > `~/.omp/agent/sessions`), checks all 3 OMP `session-paths.ts` cwd
 * encodings (`-tmp-...`, `-<home-rel>`, legacy `--<abs>--`), uses `os.scandir` (glob-metacharacter safe),
 * requires a valid `{"type":"session","id":...}` header within the first 10 lines (skipping line-1 `title`
 * slots and corrupt lines), verifies header `cwd` matches `effectiveWorkspacePath`, and matches
 * `expectedSessionId` when supplied. Never fabricates a session ID from a filename.
 */
export async function discoverOmpSession(options: SessionDiscoveryOptions) {
  return runPythonDiscovery(options, ompSessionQuery);
}

export const ompSessionQuery = String.raw`
import tempfile
home = os.path.realpath(os.path.expanduser("~"))
tmp = os.path.realpath(tempfile.gettempdir())
def enc_rel(prefix, rel):
  e = rel.replace("/", "-").replace("\\", "-").replace(":", "-")
  if not e or e == ".": return prefix
  return (prefix + e) if prefix.endswith("-") else (prefix + "-" + e)
def is_within(base, target):
  try:
    rel = os.path.relpath(target, base)
    return rel == "." or (not rel.startswith("..") and not os.path.isabs(rel))
  except Exception:
    return False
dir_names = []
if is_within(tmp, cwd):
  rel = os.path.relpath(cwd, tmp)
  dir_names.append(enc_rel("-tmp", "" if rel == "." else rel))
if is_within(home, cwd):
  rel = os.path.relpath(cwd, home)
  dir_names.append(enc_rel("-", "" if rel == "." else rel))
legacy = "--" + cwd.lstrip("/\\").replace("/", "-").replace("\\", "-").replace(":", "-") + "--"
dir_names.append(legacy)
env_sdir = os.environ.get("PI_CODING_AGENT_SESSION_DIR")
env_adir = os.environ.get("PI_CODING_AGENT_DIR")
xdg_data = os.environ.get("XDG_DATA_HOME")
active_root = None
is_flat_sdir = False
if env_sdir:
  p = os.path.expanduser(env_sdir)
  if os.path.isdir(p):
    active_root = p
    is_flat_sdir = True
elif env_adir:
  p = os.path.join(os.path.expanduser(env_adir), "sessions")
  if os.path.isdir(p): active_root = p
elif xdg_data:
  p = os.path.join(os.path.expanduser(xdg_data), "omp", "sessions")
  if os.path.isdir(p): active_root = p
if not active_root:
  p = os.path.join(home, ".omp", "agent", "sessions")
  if os.path.isdir(p): active_root = p

def read_header(path):
    try:
        with path.open(encoding="utf-8") as f:
            for _ in range(10):
                line = f.readline(262144)
                if not line:
                    break
                try:
                    header = json.loads(line)
                except ValueError:
                    continue
                if isinstance(header, dict) and header.get("type") == "session":
                    return header
    except (OSError, ValueError):
        pass
    return {}

def check(path, nested=False):
    if not path.is_file() or path.is_symlink():
        return
    header = read_header(path)
    sid = header.get("id")
    if not matches(sid):
        return
    parent = header.get("parentSession")
    if isinstance(parent, str) and parent:
        parent_file = Path(parent).expanduser()
        if parent_file.is_absolute():
            nested = parent_file.with_suffix("").resolve() in path.resolve().parents
        elif path.parent.name == parent_file.stem:
            nested = True
    if nested or header.get("isSubagent") or header.get("subagentId"):
        child(sid)
        return
    if archived(header) or (header.get("cwd") and not in_workspace(header["cwd"])):
        return
    found(sid, str(path))

if probe and hint and hint.endswith(".jsonl"):
    check(Path(hint))
if not active_root:
    sys.exit(0)
search_dirs = [Path(active_root) / name for name in dir_names]
if is_flat_sdir:
    search_dirs.append(Path(active_root))
candidates = []
for directory in set(search_dirs):
    try:
        with os.scandir(directory) as entries:
            for entry in entries:
                if entry.name.endswith(".jsonl") and entry.is_file(follow_symlinks=False):
                    candidates.append((entry.stat().st_mtime, Path(entry.path)))
    except OSError:
        continue
candidates.sort(reverse=True)
for _, path in (candidates if expected_id else candidates[:60]):
    check(path)
if probe:
    # A task transcript can be nested several levels below its parent file.
    for _, parent in candidates:
        folder = parent.with_suffix("")
        if folder.is_dir() and not folder.is_symlink():
            for path in folder.rglob("*.jsonl"):
                check(path, nested=True)
`;

/** Resolve only permanent MiniMax transcripts. A DB rejection must survive the file fallback. */
export async function discoverMcodeSession(options: SessionDiscoveryOptions) {
  return runPythonDiscovery(options, mcodeSessionQuery);
}

export const mcodeSessionQuery = String.raw`
import base64, datetime, glob
home = os.path.expanduser("~")
profile = (os.environ.get("MINIMAX_PROFILE") or "").strip()
env_dir = (os.environ.get("MINIMAX_DATA_DIR") or "").strip() or (os.environ.get("MAVIS_DATA_DIR") or "").strip()
raw_dirs = []
if env_dir:
  raw_dirs.append(env_dir)
elif profile and profile.lower() != "default":
  raw_dirs.append(os.path.join(home, f".minimax-{profile}"))
else:
  raw_dirs.extend([os.path.join(home, ".minimax"), os.path.join(home, ".mavis")])
data_dirs = []
seen_dirs = set()
for d in raw_dirs:
  if not d or not d.strip(): continue
  p = os.path.realpath(os.path.expanduser(d.strip()))
  if p not in seen_dirs and os.path.isdir(p):
    seen_dirs.add(p)
    data_dirs.append(p)
def resolve_messages_path(data_dir, sid, rel_dir, created_ms):
  sessions_root = os.path.join(data_dir, "v2", "sessions")
  if isinstance(rel_dir, str) and rel_dir.strip():
    cand = os.path.join(sessions_root, rel_dir.strip(), "messages.jsonl")
    if os.path.isfile(cand) and Path(sessions_root).resolve() in Path(cand).resolve().parents:
      return cand
  if isinstance(created_ms, (int, float)) and created_ms > 0:
    try:
      dt = datetime.datetime.fromtimestamp(created_ms / 1000.0, tz=datetime.timezone.utc)
      b64 = base64.urlsafe_b64encode(sid.encode("utf-8")).decode("ascii").rstrip("=")
      ms = int(created_ms) % 1000
      rel = f"{dt.year:04d}/{dt.month:02d}/{dt.day:02d}/{dt.hour:02d}-{dt.minute:02d}-{dt.second:02d}-{ms:03d}-session_{b64}"
      cand = os.path.join(sessions_root, rel, "messages.jsonl")
      if os.path.isfile(cand): return cand
    except Exception:
      pass
  if os.path.isdir(sessions_root):
    try:
      b64 = base64.urlsafe_b64encode(sid.encode("utf-8")).decode("ascii").rstrip("=")
      hits = glob.glob(os.path.join(glob.escape(sessions_root), "*", "*", "*", f"*session_{b64}", "messages.jsonl"))
      if hits:
        hits.sort(key=lambda p: os.path.getmtime(p), reverse=True)
        return hits[0]
    except Exception:
      pass
  return ""
has_database = False
for data_dir in data_dirs:
    db = os.path.join(data_dir, "v2", "sqlite", "runtime-state.sqlite")
    if not os.path.isfile(db):
        continue
    has_database = True
    fields = ("workspace_dir", "project_workspace_dir", "history_relative_dir", "created_at_ms",
              "parent_session_id", "archived", "archived_at_ms", "is_archived")
    for row in rows(open_db(db), "local_runtime_sessions", "session_id", ("updated_at_ms",), fields):
        sid = row["session_id"]
        if row.get("parent_session_id"):
            child(sid)
            continue
        if archived(row):
            continue
        dirs = (row.get("workspace_dir"), row.get("project_workspace_dir"))
        if any(in_workspace(d) for d in dirs) or (expected_id and not any(dirs)):
            found(sid, resolve_messages_path(data_dir, sid, row.get("history_relative_dir"), row.get("created_at_ms")))
if expected_id and not probe and not has_database:
    for data_dir in data_dirs:
        path = resolve_messages_path(data_dir, expected_id, None, None)
        if path:
            found(expected_id, path)
`;
