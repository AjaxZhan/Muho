import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, posix, resolve, win32 } from 'node:path';
import type { HcClient } from '@muho/hc-client';
import type { ArchivedSession, HarnessClient, NodeConfig } from '@muho/shared';
import type { SkillSyncService } from '../skills/skill-sync.ts';
import { GLOBAL_MUHO_SKILL_MD } from '../storage/mission-store.ts';
import { pushThinClientIfChanged } from '../tunnel/thin-client.ts';
import {
  discoverCodexSessionFromStateDb,
  mergeGatedCodexHooks,
  resolveMachineEnv,
  syncRemoteFileIfChanged,
} from './codex-assets.ts';
import {
  discoverAgySession,
  discoverClaudeSession,
  discoverKimiSession,
  discoverMcodeSession,
  discoverOmpSession,
  discoverOpenCodeSession,
  discoverPiSession,
  mergeGatedAgyHooks,
  mergeGatedClaudeHooks,
  mergeGatedKimiHooks,
  mergeGatedMcodeHooks,
  renderMcodeHookShim,
  renderOmpMuhoHookScript,
} from './harness-assets.ts';
import { installRemoteHook, prepareRemoteSessionObserver } from './session-observers.ts';

export { prepareLocalSessionObserver } from './session-observers.ts';

export interface NodeLaunchContext {
  missionId: string;
  node: NodeConfig;
  effectiveWorkspacePath: string;
  nodeToken: string;
  launchId?: string;
  hubUrl?: string;
  hubSock?: string;
  developerInstructions: string;
  /** When true, omits MUHO_NODE_TOKEN / MUHO_MISSION / MUHO_NODE so `muho` CLI runs in full Operator mode. */
  operatorMode?: boolean;
  muhoHome?: string;
  /** Optional global SkillSyncService (ADR-0009) to push all enabled skills on node launch/resume. */
  skillSync?: SkillSyncService;
  /** Optional override for built-in muho SKILL.md content when falling back to single-file sync. */
  muhoSkillContent?: string;
  /** Pre-minted lowercase UUID for fresh launches (e.g. OMP `--session-id` to bypass user `autoResume`). */
  freshSessionId?: string;
}

export interface PreparedAssets {
  remoteBinDir: string;
  skipCodexTrust?: boolean;
  agyTrustedWorkspaces?: string[] | null;
  basePath?: string;
  extraPathDirs?: string[];
  skillPath?: string;
  instructionsFilePath?: string;
  hookFilePath?: string;
}

export interface NormalizedTurn {
  index: number;
  role: 'user' | 'assistant' | 'tool';
  text: string;
  timestamp?: string;
  /** Harness explicitly marked this text as narration, reasoning or tool use. */
  intermediate?: boolean;
}

/**
 * Uniform adapter isolating CLI harness specifics
 * (Codex, Claude Code, Antigravity, Pi, OpenCode, Kimi Code, Oh My Pi, MiniMax Code, Pure Terminal).
 * Per ADR-0006, all harnesses share the auto-pushed `muho` Thin CLI via PATH — zero MCP config.
 */
export interface HarnessAdapter {
  readonly client: HarnessClient | 'terminal';
  readonly capabilities: {
    emitsOsc7501: boolean;
    supportsHooks: boolean;
    supportsDeterministicSessionId: boolean;
    supportsResume: boolean;
    supportsDeveloperInstructions: boolean;
  };
  prepareRemoteAssets(ctx: NodeLaunchContext, hc: HcClient): Promise<PreparedAssets>;
  buildLaunchArgv(
    ctx: NodeLaunchContext,
    assets: PreparedAssets,
  ): { argv: string[]; env: Record<string, string> };
  buildResumeArgv(
    ctx: NodeLaunchContext,
    sessionId: string,
    assets: PreparedAssets,
  ): { argv: string[]; env: Record<string, string> };
  discoverSessionFallback(
    ctx: NodeLaunchContext,
    hc: HcClient,
  ): Promise<{ sessionId: string; logPath: string } | null>;
  normalizeSessionTurns(rawJsonl: string, tailTurns: number): NormalizedTurn[];
}

function buildMuhoEnv(ctx: NodeLaunchContext, assets: PreparedAssets): Record<string, string> {
  const basePath = assets.basePath ?? process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin';
  const separator = ctx.node.hc.machine === 'local' && process.platform === 'win32' ? ';' : ':';
  const existingDirs = basePath.split(separator).filter(Boolean);
  const prependDirs = [assets.remoteBinDir, ...(assets.extraPathDirs ?? [])].filter(
    (d) => d && !existingDirs.includes(d),
  );
  const fullPath = prependDirs.length > 0 ? [...prependDirs, basePath].join(separator) : basePath;

  const env: Record<string, string> = {
    PATH: fullPath,
    MUHO_BIN_DIR: assets.remoteBinDir,
  };
  if (assets.extraPathDirs && assets.extraPathDirs.length > 0) {
    env.MUHO_EXTRA_PATH = assets.extraPathDirs.join(separator);
  }
  if (ctx.operatorMode) {
    if (ctx.muhoHome) env.MUHO_HOME = ctx.muhoHome;
    if (ctx.hubUrl) env.MUHO_HUB_URL = ctx.hubUrl;
    return env;
  }
  env.MUHO_MISSION = ctx.missionId;
  env.MUHO_NODE = ctx.node.id;
  env.MUHO_NODE_TOKEN = ctx.nodeToken;
  if (ctx.hubUrl) env.MUHO_HUB_URL = ctx.hubUrl;
  if (ctx.hubSock) env.MUHO_HUB_SOCK = ctx.hubSock;
  return env;
}

function tomlQuote(str: string): string {
  return JSON.stringify(str);
}

function sockDirOf(hubSock?: string): string | null {
  if (!hubSock) return null;
  const idx = hubSock.lastIndexOf('/');
  return idx > 0 ? hubSock.slice(0, idx) : null;
}

function resolveWorkspaceTrustPaths(ctx: NodeLaunchContext): string[] {
  const path = ctx.effectiveWorkspacePath;
  if (!isAbsolute(path) || /[\x00-\x1f\x7f]/.test(path)) return [];
  if (ctx.node.hc.machine !== 'local') return [path];
  try {
    return [realpathSync(path)];
  } catch {
    return [path];
  }
}

// A linked checkout can be passed directly as an ordinary workspace, even
// outside the source repository. Follow Git's gitdir and commondir pointers.
function linkedRepository(cwd: string): string | undefined {
  if (!isAbsolute(cwd)) return;
  for (let dir = cwd; ; dir = dirname(dir)) {
    const dotGit = join(dir, '.git');
    const entry = statSync(dotGit, { throwIfNoEntry: false });
    if (entry?.isDirectory()) return dir;
    if (entry) {
      if (!entry.isFile() || entry.size > 8192) throw new Error('Unknown Git metadata');
      const pointer = /^gitdir: (.+)$/.exec(readFileSync(dotGit, 'utf8').trimEnd());
      if (!pointer) throw new Error('Invalid Git pointer');
      const gitDir = resolve(dir, pointer[1]!);
      const common = join(gitDir, 'commondir');
      const info = statSync(common, { throwIfNoEntry: false });
      if (!info) return dir;
      if (!info.isFile() || info.size > 8192) throw new Error('Unknown Git common directory');
      return dirname(realpathSync(resolve(gitDir, readFileSync(common, 'utf8').trimEnd())));
    }
    if (dirname(dir) === dir) return;
  }
}

// Never shadow an existing decision for this directory or an ancestor with
// the launch-scoped override. Other project entries stay in the user's file.
export function skipCodexTrust(ctx: NodeLaunchContext, config: string, remoteRoot?: string): boolean {
  try {
    const { projects } = Bun.TOML.parse(config) as { projects?: unknown };
    if (projects === undefined) return false;
    if (!projects || typeof projects !== 'object' || Array.isArray(projects)) return true;
    const paths = [ctx.effectiveWorkspacePath, ...resolveWorkspaceTrustPaths(ctx)];
    if (ctx.node.workspace.isolation === 'git-worktree') paths.push(ctx.node.workspace.path);
    const path = ctx.node.hc.machine === 'local' && process.platform === 'win32' ? win32 : posix;
    const denied = Object.entries(projects).filter(([, value]) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return true;
      return 'trust_level' in value && value.trust_level !== 'trusted';
    });
    if (!denied.length) return false;
    const local = ctx.node.hc.machine === 'local';
    // A remote git failure is indistinguishable from a non-repository here.
    // Preserve the client's decision when the source of a denial is unknown.
    if (!local && !remoteRoot) return true;
    const repository = local ? linkedRepository(paths[1] ?? paths[0]!) : remoteRoot;
    if (repository) paths.push(repository);
    return denied.some(([root]) => {
      if (!path.isAbsolute(root)) return true;
      const canonical = local && statSync(root, { throwIfNoEntry: false }) ? realpathSync(root) : root;
      return paths.some((cwd) => {
        const rel = path.relative(canonical, cwd);
        return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
      });
    });
  } catch {
    return true;
  }
}

function agyTrustList(config: string): string[] | null {
  const settings = JSON.parse(config);
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return null;
  const list = settings.trustedWorkspaces;
  if (list === undefined) return [];
  return Array.isArray(list) && list.every((path) => typeof path === 'string') ? list : null;
}

const agySettings = '.gemini/antigravity-cli/settings.json';

export function localTrustAssets(ctx: NodeLaunchContext, home: string): Partial<PreparedAssets> {
  const client = ctx.node.agent?.client;
  if (client !== 'codex' && client !== 'agy') return {};
  try {
    if (client === 'agy') {
      return { agyTrustedWorkspaces: agyTrustList(readFileSync(join(home, agySettings), 'utf8')) };
    }
    const dir = process.env.CODEX_HOME || join(home, '.codex');
    return { skipCodexTrust: skipCodexTrust(ctx, readFileSync(join(dir, 'config.toml'), 'utf8')) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    return client === 'agy' ? { agyTrustedWorkspaces: null } : { skipCodexTrust: true };
  }
}

async function remoteTrustAssets(ctx: NodeLaunchContext, hc: HcClient, home: string): Promise<Partial<PreparedAssets>> {
  const agy = ctx.node.agent?.client === 'agy';
  const unavailable = agy ? { agyTrustedWorkspaces: null } : { skipCodexTrust: true };
  if (!posix.isAbsolute(home)) return unavailable;
  let path = posix.join(home, agySettings);
  let remoteRoot: string | undefined;
  if (!agy) {
    // Resolve both paths on the execution machine, including custom Codex homes.
    const result = await hc.machineExec({
      on: ctx.node.hc.machine, cwd: ctx.effectiveWorkspacePath, timeout: 5,
      argv: ['/bin/sh', '-c', [
        'printf "%s\\n" "${CODEX_HOME:-$HOME/.codex}"',
        'pwd -P',
        'git rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true',
      ].join('\n')],
    }).catch(() => null);
    if (!result || result.code !== 0 || result.signal || result.timed_out || result.truncated) return unavailable;
    const [dir, physical, common] = Buffer.from(result.stdout, 'base64').toString('utf8').split('\n');
    if (!dir || !posix.isAbsolute(dir) || physical !== ctx.effectiveWorkspacePath) return unavailable;
    path = posix.join(dir, 'config.toml');
    if (common && posix.isAbsolute(common)) remoteRoot = posix.dirname(common);
  }
  try {
    const config = await hc.fileRead({ on: ctx.node.hc.machine, path });
    if (config.last < config.lines) return unavailable;
    return agy
      ? { agyTrustedWorkspaces: agyTrustList(config.text) }
      : { skipCodexTrust: skipCodexTrust(ctx, config.text, remoteRoot) };
  } catch (error) {
    return (error as { kind?: string })?.kind === 'not_found' ? {} : unavailable;
  }
}

function extractTextContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (typeof item === 'string') {
        parts.push(item);
      } else if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        if (typeof rec.text === 'string' && rec.text.trim()) {
          parts.push(rec.text);
        } else if (rec.type === 'tool_use' && typeof rec.name === 'string') {
          parts.push(`[tool:${rec.name}]`);
        } else if (rec.type === 'tool_result' && typeof rec.content === 'string') {
          parts.push(rec.content);
        } else if (typeof rec.content === 'string' && rec.content.trim()) {
          parts.push(rec.content);
        }
      }
    }
    return parts.join('\n').trim();
  }
  if (content && typeof content === 'object') {
    const rec = content as Record<string, unknown>;
    if (typeof rec.text === 'string') return rec.text;
    if (typeof rec.content === 'string') return rec.content;
  }
  return '';
}

function hasToolParts(content: unknown): boolean {
  return Array.isArray(content) && content.some((part) =>
    ['tool', 'tool_use', 'tool_result', 'toolCall', 'function_call', 'reasoning'].includes(part?.type),
  );
}

function normalizeGenericJsonlTurns(rawJsonl: string, tailTurns: number): NormalizedTurn[] {
  const lines = rawJsonl
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const turns: NormalizedTurn[] = [];
  for (let i = 0; i < lines.length; i++) {
    try {
      const obj = JSON.parse(lines[i]) as {
        role?: string;
        type?: string;
        text?: string;
        content?: unknown;
        timestamp?: string;
      };
      const rawRole = obj.role ?? obj.type ?? 'assistant';
      const role: NormalizedTurn['role'] =
        rawRole === 'user' ? 'user' : rawRole === 'tool' ? 'tool' : 'assistant';
      const text =
        typeof obj.text === 'string' ? obj.text : extractTextContent(obj.content) || lines[i];
      turns.push({
        index: i + 1, role, text, timestamp: obj.timestamp,
        ...(rawRole !== 'user' && (rawRole !== 'assistant' || hasToolParts(obj.content))
          ? { intermediate: true } : {}),
      });
    } catch {
      turns.push({ index: i + 1, role: 'assistant', text: lines[i], intermediate: true });
    }
  }
  return tailTurns > 0 ? turns.slice(-tailTurns) : turns;
}

const remoteHookSyncLocks = new Map<string, Promise<void>>();

async function withRemoteFileLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = remoteHookSyncLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const tail = prev.then(() => gate);
  remoteHookSyncLocks.set(key, tail);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (remoteHookSyncLocks.get(key) === tail) {
      remoteHookSyncLocks.delete(key);
    }
  }
}

function isNotFoundFileError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const kind = (err as { kind?: unknown }).kind;
  const code = (err as { code?: unknown }).code;
  const msg = String((err as { message?: unknown }).message ?? '').toLowerCase();
  return (
    kind === 'not_found' ||
    code === 'ENOENT' ||
    msg.includes('no such file') ||
    msg.includes('not found') ||
    msg.includes('enoent')
  );
}

/**
 * Safely reads an existing remote harness config before merging hooks:
 * returns `{ ok: true, text: null }` ONLY when the file genuinely does not exist (`not_found`),
 * and `{ ok: false }` on transient RPC/permission errors so we NEVER wipe a user's config!
 */
async function readRemoteConfigForHookMerge(
  hc: HcClient,
  machine: string,
  path: string,
): Promise<{ ok: true; text: string | null } | { ok: false; error: string }> {
  const on = machine !== 'local' ? machine : undefined;
  try {
    const read = await hc.fileRead({ on, path });
    return { ok: true, text: read.text };
  } catch (err) {
    if (isNotFoundFileError(err)) {
      return { ok: true, text: null };
    }
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function safeMergeRemoteHookFile(options: {
  hc: HcClient;
  machine: string;
  remotePath: string;
  merge: (existingRaw: string | null) => string;
}): Promise<void> {
  const lockKey = `${options.machine}:${options.remotePath}`;
  await withRemoteFileLock(lockKey, async () => {
    const readRes = await readRemoteConfigForHookMerge(
      options.hc,
      options.machine,
      options.remotePath,
    );
    if (!readRes.ok) {
      console.warn(
        `[muho] Skipping hook merge for ${options.machine}:${options.remotePath} (read failed: ${readRes.error})`,
      );
      return;
    }
    let nextContent: string;
    try {
      nextContent = options.merge(readRes.text);
    } catch (err) {
      console.warn(
        `[muho] Skipping hook merge for ${options.machine}:${options.remotePath} (${err instanceof Error ? err.message : String(err)})`,
      );
      return;
    }
    await syncRemoteFileIfChanged({
      hc: options.hc,
      machine: options.machine,
      remotePath: options.remotePath,
      content: nextContent,
    });
  });
}

/** Shared remote asset push (thin CLI + ADR-0009 global SkillSyncService or legacy fallback). */
async function prepareCommonRemoteAssets(
  ctx: NodeLaunchContext,
  hc: HcClient,
  extraSkillRelPaths: string[] = [],
): Promise<{ homeDir: string; joinHome: (rel: string) => string; assets: PreparedAssets }> {
  const machine = ctx.node.hc.machine;
  const { homeDir, basePath } = await resolveMachineEnv(hc, machine);
  const joinHome = (rel: string) => (homeDir ? `${homeDir}/${rel}` : rel);
  const binPath = joinHome('.muho/bin/muho');
  const primarySkillPath = joinHome('.agents/skills/muho/SKILL.md');

  await pushThinClientIfChanged({ hc, machine, remoteBinPath: binPath });

  let syncedViaService = false;
  if (ctx.skillSync) {
    try {
      const targetClient = ctx.node.agent?.client;
      const res = await ctx.skillSync.syncMachine(machine, {
        ...(targetClient ? { ensureClients: [targetClient] } : {}),
      });
      syncedViaService = res.online && !res.error;
    } catch {
      syncedViaService = false;
    }
  }

  if (!syncedViaService) {
    const skillContent = ctx.muhoSkillContent ?? GLOBAL_MUHO_SKILL_MD;
    await syncRemoteFileIfChanged({
      hc,
      machine,
      remotePath: primarySkillPath,
      content: skillContent,
    });

    for (const rel of extraSkillRelPaths) {
      await syncRemoteFileIfChanged({
        hc,
        machine,
        remotePath: joinHome(rel),
        content: skillContent,
      });
    }
  }

  return {
    homeDir,
    joinHome,
    assets: {
      remoteBinDir: joinHome('.muho/bin'),
      basePath,
      skillPath: primarySkillPath,
    },
  };
}

/**
 * Codex CLI 0.175.0 adapter (ADR-0004):
 * - Always passes `--no-daemon` (hc requirement)
 * - Defaults to `--yolo` (no-approval mode) unless explicit `sandbox`/`approval_policy` is configured
 * - NEVER overrides CODEX_HOME (preserves auth, custom providers, trust & state_5.sqlite)
 * - Injects rules via `-c developer_instructions=...`
 * - Non-destructively merges token-gated hooks into `~/.codex/hooks.json`
 */
export class CodexAdapter implements HarnessAdapter {
  readonly client = 'codex' as const;
  readonly capabilities = {
    emitsOsc7501: true,
    supportsHooks: true,
    supportsDeterministicSessionId: true,
    supportsResume: true,
    supportsDeveloperInstructions: true,
  };

  async prepareRemoteAssets(ctx: NodeLaunchContext, hc: HcClient): Promise<PreparedAssets> {
    const machine = ctx.node.hc.machine;
    const { homeDir, joinHome, assets } = await prepareCommonRemoteAssets(ctx, hc);
    const hooksPath = joinHome('.codex/hooks.json');
    Object.assign(assets, await remoteTrustAssets(ctx, hc, homeDir));

    await safeMergeRemoteHookFile({
      hc,
      machine,
      remotePath: hooksPath,
      merge: (existing) => `${JSON.stringify(mergeGatedCodexHooks(existing), null, 2)}\n`,
    });

    return assets;
  }

  private buildConfigFlags(ctx: NodeLaunchContext, assets: PreparedAssets): string[] {
    const flags: string[] = ['--no-daemon', '--dangerously-bypass-hook-trust'];
    // Pin the root on resume as well. Relative paths are already resolved by terminal.run.
    if (isAbsolute(ctx.effectiveWorkspacePath)) flags.push('--cd', ctx.effectiveWorkspacePath);
    const paths = assets.skipCodexTrust ? [] : resolveWorkspaceTrustPaths(ctx);
    if (paths.length) {
      // Codex splits override keys at every dot and at the first '='.
      const entries = paths.map((path) => `${tomlQuote(path)}={trust_level="trusted"}`);
      flags.push('-c', `projects={${entries.join(',')}}`);
    }
    const cfg = ctx.node.agent?.config;
    if (cfg?.model) flags.push('-c', `model=${tomlQuote(cfg.model)}`);
    if (cfg?.effort) flags.push('-c', `model_reasoning_effort=${tomlQuote(cfg.effort)}`);
    const hasExplicitSandbox = typeof cfg?.sandbox === 'string' && cfg.sandbox.length > 0;
    const hasExplicitApproval =
      typeof cfg?.approval_policy === 'string' && cfg.approval_policy.length > 0;
    if ((!hasExplicitSandbox && !hasExplicitApproval) || cfg?.approval_policy === 'yolo') {
      flags.push('--yolo');
    } else {
      if (hasExplicitSandbox && cfg?.sandbox) flags.push('-s', cfg.sandbox);
      if (hasExplicitApproval && cfg?.approval_policy) flags.push('-a', cfg.approval_policy);
    }
    if (ctx.developerInstructions.trim()) {
      flags.push('-c', `developer_instructions=${tomlQuote(ctx.developerInstructions)}`);
    }
    const sockDir = sockDirOf(ctx.hubSock);
    if (sockDir) {
      flags.push('--add-dir', sockDir);
    } else if (ctx.hubUrl) {
      flags.push('-c', 'sandbox_workspace_write.network_access=true');
    }
    return flags;
  }

  buildLaunchArgv(ctx: NodeLaunchContext, assets: PreparedAssets) {
    return {
      argv: ['codex', ...this.buildConfigFlags(ctx, assets)],
      env: buildMuhoEnv(ctx, assets),
    };
  }

  buildResumeArgv(ctx: NodeLaunchContext, sessionId: string, assets: PreparedAssets) {
    return {
      argv: ['codex', ...this.buildConfigFlags(ctx, assets), 'resume', sessionId],
      env: buildMuhoEnv(ctx, assets),
    };
  }

  async discoverSessionFallback(
    ctx: NodeLaunchContext,
    hc: HcClient,
  ): Promise<{ sessionId: string; logPath: string } | null> {
    return discoverCodexSessionFromStateDb({
      hc,
      machine: ctx.node.hc.machine,
      effectiveWorkspacePath: ctx.effectiveWorkspacePath,
      expectedSessionId: ctx.node.agent?.session_id ?? undefined,
    });
  }

  normalizeSessionTurns(rawJsonl: string, tailTurns: number): NormalizedTurn[] {
    const lines = rawJsonl
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const structured: NormalizedTurn[] = [];
    let sawStructuredCodex = false;

    for (let i = 0; i < lines.length; i++) {
      try {
        const obj = JSON.parse(lines[i]) as Record<string, unknown>;
        const ts = typeof obj.timestamp === 'string' ? obj.timestamp : undefined;
        if (obj.type === 'response_item' && obj.payload && typeof obj.payload === 'object') {
          sawStructuredCodex = true;
          const payload = obj.payload as Record<string, unknown>;
          const rawRole = typeof payload.role === 'string' ? payload.role : '';
          const text = extractTextContent(payload.content);
          if ((rawRole === 'user' || rawRole === 'assistant') && text) {
            structured.push({
              index: structured.length + 1,
              role: rawRole,
              text,
              timestamp: ts,
              ...((payload.phase && payload.phase !== 'final_answer') || hasToolParts(payload.content)
                ? { intermediate: true } : {}),
            });
          } else if (payload.type === 'function_call' && typeof payload.name === 'string') {
            structured.push({
              index: structured.length + 1,
              role: 'tool',
              text: `[tool:${payload.name}]`,
              timestamp: ts,
            });
          }
          continue;
        }
        if (obj.type === 'event_msg' && obj.payload && typeof obj.payload === 'object') {
          sawStructuredCodex = true;
          const payload = obj.payload as Record<string, unknown>;
          if (payload.type === 'user_message' && typeof payload.message === 'string') {
            structured.push({
              index: structured.length + 1,
              role: 'user',
              text: payload.message,
              timestamp: ts,
            });
          } else if (payload.type === 'agent_message' && typeof payload.message === 'string') {
            structured.push({
              index: structured.length + 1,
              role: 'assistant',
              text: payload.message,
              timestamp: ts,
              ...(payload.phase && payload.phase !== 'final_answer' ? { intermediate: true } : {}),
            });
          }
        }
      } catch {
        // handled by fallback if needed
      }
    }

    if (sawStructuredCodex) {
      return tailTurns > 0 ? structured.slice(-tailTurns) : structured;
    }
    return normalizeGenericJsonlTurns(rawJsonl, tailTurns);
  }
}

const CLAUDE_PERMISSION_MODES = new Set([
  'acceptEdits',
  'auto',
  'bypassPermissions',
  'manual',
  'dontAsk',
  'plan',
]);

/**
 * Claude Code CLI adapter (verified `2.1.326`):
 * - Launch: `claude --dangerously-skip-permissions [--model <m>] [--effort <level>] [--append-system-prompt <txt>] [--add-dir <dir>]`
 * - Defaults to `--dangerously-skip-permissions` unless an explicit `permission_mode`/`approval_policy` is configured
 * - Resume: `claude --resume <session_id> ...`
 * - Syncs global skill to `~/.claude/skills/muho/SKILL.md` + `~/.agents/skills/muho/SKILL.md`
 * - Non-destructively merges token-gated hooks into `~/.claude/settings.json`
 */
export class ClaudeAdapter implements HarnessAdapter {
  readonly client = 'claude' as const;
  readonly capabilities = {
    emitsOsc7501: true,
    supportsHooks: true,
    supportsDeterministicSessionId: true,
    supportsResume: true,
    supportsDeveloperInstructions: true,
  };

  async prepareRemoteAssets(ctx: NodeLaunchContext, hc: HcClient): Promise<PreparedAssets> {
    const machine = ctx.node.hc.machine;
    const { joinHome, assets } = await prepareCommonRemoteAssets(ctx, hc, [
      '.claude/skills/muho/SKILL.md',
    ]);
    const settingsPath = joinHome('.claude/settings.json');
    await safeMergeRemoteHookFile({
      hc,
      machine,
      remotePath: settingsPath,
      merge: (existing) => `${JSON.stringify(mergeGatedClaudeHooks(existing), null, 2)}\n`,
    });
    return assets;
  }

  private buildBaseFlags(ctx: NodeLaunchContext): string[] {
    const flags: string[] = [];
    const cfg = ctx.node.agent?.config;
    if (cfg?.model) flags.push('--model', cfg.model);
    if (cfg?.effort && !(cfg.model && AGY_EMBEDDED_EFFORT_RE.test(cfg.model))) {
      flags.push('--effort', cfg.effort);
    }
    const permMode =
      typeof cfg?.permission_mode === 'string'
        ? cfg.permission_mode
        : typeof cfg?.approval_policy === 'string'
          ? cfg.approval_policy
          : undefined;
    if (!permMode || permMode === 'bypassPermissions' || permMode === 'yolo') {
      flags.push('--dangerously-skip-permissions');
    } else if (CLAUDE_PERMISSION_MODES.has(permMode)) {
      flags.push('--permission-mode', permMode);
    }
    if (ctx.developerInstructions.trim()) {
      flags.push('--append-system-prompt', ctx.developerInstructions);
    }
    const sockDir = sockDirOf(ctx.hubSock);
    if (sockDir) flags.push('--add-dir', sockDir);
    return flags;
  }

  buildLaunchArgv(ctx: NodeLaunchContext, assets: PreparedAssets) {
    return {
      argv: ['claude', ...this.buildBaseFlags(ctx)],
      env: buildMuhoEnv(ctx, assets),
    };
  }

  buildResumeArgv(ctx: NodeLaunchContext, sessionId: string, assets: PreparedAssets) {
    return {
      argv: ['claude', '--resume', sessionId, ...this.buildBaseFlags(ctx)],
      env: buildMuhoEnv(ctx, assets),
    };
  }

  async discoverSessionFallback(
    ctx: NodeLaunchContext,
    hc: HcClient,
  ): Promise<{ sessionId: string; logPath: string } | null> {
    return discoverClaudeSession({
      hc,
      machine: ctx.node.hc.machine,
      effectiveWorkspacePath: ctx.effectiveWorkspacePath,
      expectedSessionId: ctx.node.agent?.session_id ?? undefined,
    });
  }

  normalizeSessionTurns(rawJsonl: string, tailTurns: number): NormalizedTurn[] {
    const lines = rawJsonl
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const structured: NormalizedTurn[] = [];
    let sawClaudeFormat = false;

    for (const line of lines) {
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        const t = typeof obj.type === 'string' ? obj.type : '';
        if (
          t === 'mode' ||
          t === 'permission-mode' ||
          t === 'cost-state' ||
          t === 'last-prompt' ||
          t === 'system' ||
          t === 'progress' ||
          t === 'file-history-snapshot'
        ) {
          sawClaudeFormat = true;
          continue;
        }
        if ((t === 'user' || t === 'assistant') && obj.message && typeof obj.message === 'object') {
          sawClaudeFormat = true;
          const msg = obj.message as Record<string, unknown>;
          const text = extractTextContent(msg.content);
          if (text) {
            structured.push({
              index: structured.length + 1,
              role: t === 'user' ? 'user' : 'assistant',
              text,
              ...(msg.stop_reason === 'tool_use' || hasToolParts(msg.content) ? { intermediate: true } : {}),
              timestamp: typeof obj.timestamp === 'string' ? obj.timestamp : undefined,
            });
          }
        }
      } catch {
        // handled by fallback if needed
      }
    }

    if (sawClaudeFormat) {
      return tailTurns > 0 ? structured.slice(-tailTurns) : structured;
    }
    return normalizeGenericJsonlTurns(rawJsonl, tailTurns);
  }
}

const AGY_EXECUTION_MODES = new Set(['accept-edits', 'auto', 'plan']);
const AGY_EMBEDDED_EFFORT_RE = /-(none|low|medium|high|xhigh|max)$/i;

/**
 * Antigravity CLI (`agy`, verified `1.5.27`) adapter:
 * - Launch: `agy --dangerously-skip-permissions [--model <m>] [--effort <level>] [--add-dir <dir>]`
 * - Defaults to `--dangerously-skip-permissions` unless `mode: 'plan'` or an explicit ask/manual `approval_policy` is set
 * - Resume: `agy --conversation <conversation_id> ...` (alias `--resume` / `-r`)
 * - Syncs global skill to `~/.gemini/config/skills/muho/SKILL.md` + `~/.agents/skills/muho/SKILL.md`
 * - Non-destructively merges token-gated protojson hooks under `"muho"` in `~/.gemini/config/hooks.json`
 *   (captures `conversationId` + `transcriptPath` and injects `developerInstructions` via `SessionStart.injectSteps`)
 */
export class AgyAdapter implements HarnessAdapter {
  readonly client = 'agy' as const;
  readonly resumeFlag: string;
  readonly capabilities = {
    emitsOsc7501: true,
    supportsHooks: true,
    supportsDeterministicSessionId: true,
    supportsResume: true,
    supportsDeveloperInstructions: true,
  };

  constructor(options?: { resumeFlag?: string }) {
    this.resumeFlag = options?.resumeFlag ?? '--conversation';
  }

  async prepareRemoteAssets(ctx: NodeLaunchContext, hc: HcClient): Promise<PreparedAssets> {
    const machine = ctx.node.hc.machine;
    const { homeDir, joinHome, assets } = await prepareCommonRemoteAssets(ctx, hc, [
      '.gemini/config/skills/muho/SKILL.md',
    ]);
    const hooksPath = joinHome('.gemini/config/hooks.json');
    Object.assign(assets, await remoteTrustAssets(ctx, hc, homeDir));
    await safeMergeRemoteHookFile({
      hc,
      machine,
      remotePath: hooksPath,
      merge: (existing) => `${JSON.stringify(mergeGatedAgyHooks(existing), null, 2)}\n`,
    });
    return assets;
  }

  private buildBaseFlags(ctx: NodeLaunchContext, assets: PreparedAssets): string[] {
    const flags: string[] = [];
    const cfg = ctx.node.agent?.config;
    if (cfg?.model) flags.push('--model', cfg.model);
    if (cfg?.effort && !(cfg.model && AGY_EMBEDDED_EFFORT_RE.test(cfg.model))) {
      flags.push('--effort', cfg.effort);
    }
    const mode = typeof cfg?.mode === 'string' ? cfg.mode : undefined;
    const approvalPolicy =
      typeof cfg?.approval_policy === 'string' ? cfg.approval_policy : undefined;
    if (mode && AGY_EXECUTION_MODES.has(mode)) {
      flags.push('--mode', mode);
    }
    if (
      mode !== 'plan' &&
      approvalPolicy !== 'on-request' &&
      approvalPolicy !== 'ask' &&
      approvalPolicy !== 'manual'
    ) {
      flags.push('--dangerously-skip-permissions');
    }
    const sockDir = sockDirOf(ctx.hubSock);
    if (sockDir) flags.push('--add-dir', sockDir);
    const paths = resolveWorkspaceTrustPaths(ctx);
    if (paths.length && assets.agyTrustedWorkspaces !== null) {
      // AGY replaces the whole array when --settings is supplied.
      const trustedWorkspaces = [...new Set([...(assets.agyTrustedWorkspaces ?? []), ...paths])];
      flags.push('--settings', JSON.stringify({ trustedWorkspaces }));
    }
    return flags;
  }

  buildLaunchArgv(ctx: NodeLaunchContext, assets: PreparedAssets) {
    return {
      argv: ['agy', ...this.buildBaseFlags(ctx, assets)],
      env: buildMuhoEnv(ctx, assets),
    };
  }

  buildResumeArgv(ctx: NodeLaunchContext, sessionId: string, assets: PreparedAssets) {
    return {
      argv: ['agy', this.resumeFlag, sessionId, ...this.buildBaseFlags(ctx, assets)],
      env: buildMuhoEnv(ctx, assets),
    };
  }

  async discoverSessionFallback(
    ctx: NodeLaunchContext,
    hc: HcClient,
  ): Promise<{ sessionId: string; logPath: string } | null> {
    return discoverAgySession({
      hc,
      machine: ctx.node.hc.machine,
      effectiveWorkspacePath: ctx.effectiveWorkspacePath,
      expectedSessionId: ctx.node.agent?.session_id ?? undefined,
      missionId: ctx.missionId,
      nodeId: ctx.node.id,
    });
  }

  normalizeSessionTurns(rawJsonl: string, tailTurns: number): NormalizedTurn[] {
    const lines = rawJsonl
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const structured: NormalizedTurn[] = [];
    let sawAgyFormat = false;

    for (const line of lines) {
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        const stepType = typeof obj.type === 'string' ? obj.type : '';
        if (
          stepType === 'USER_INPUT' ||
          stepType === 'PLANNER_RESPONSE' ||
          stepType === 'GENERIC' ||
          typeof obj.step_index === 'number'
        ) {
          sawAgyFormat = true;
          const ts = typeof obj.created_at === 'string' ? obj.created_at : undefined;
          if (stepType === 'USER_INPUT') {
            const text = extractTextContent(obj.content);
            if (text) {
              structured.push({ index: structured.length + 1, role: 'user', text, timestamp: ts });
            }
          } else if (stepType === 'PLANNER_RESPONSE') {
            const response = extractTextContent(obj.response) || extractTextContent(obj.content);
            const text = response || extractTextContent(obj.thinking);
            if (text) {
              structured.push({
                index: structured.length + 1,
                role: 'assistant',
                text,
                ...(!response ? { intermediate: true } : {}),
                timestamp: ts,
              });
            }
          } else {
            const text = extractTextContent(obj.content);
            if (text) {
              structured.push({ index: structured.length + 1, role: 'tool', text, timestamp: ts });
            }
          }
        }
      } catch {
        // handled by fallback if needed
      }
    }

    if (sawAgyFormat) {
      return tailTurns > 0 ? structured.slice(-tailTurns) : structured;
    }
    return normalizeGenericJsonlTurns(rawJsonl, tailTurns);
  }
}

/**
 * Pi (`pi-coding-agent`) CLI adapter:
 * - Launch: `pi [--model <m>] [--thinking <level>] [--append-system-prompt <txt>] [--skill <path>]`
 * - No-approval behavior: Pi runs built-in tools (`read`, `write`, `edit`, `bash`) without approval prompts natively (no `--yolo` flag exists)
 * - Resume: `pi --session <session_id_or_path> ...`
 * - Syncs global skill to `~/.pi/agent/skills/muho/SKILL.md` + `~/.agents/skills/muho/SKILL.md`
 * - Fallback session discovery scans `~/.pi/agent/sessions/--<encoded-cwd>--/*.jsonl`
 */
export class PiAdapter implements HarnessAdapter {
  readonly client = 'pi' as const;
  readonly capabilities = {
    emitsOsc7501: false,
    supportsHooks: true,
    supportsDeterministicSessionId: false,
    supportsResume: true,
    supportsDeveloperInstructions: true,
  };

  async prepareRemoteAssets(ctx: NodeLaunchContext, hc: HcClient): Promise<PreparedAssets> {
    const { joinHome, assets } = await prepareCommonRemoteAssets(ctx, hc, [
      '.pi/agent/skills/muho/SKILL.md',
    ]);
    if (!ctx.operatorMode) {
      assets.hookFilePath = await prepareRemoteSessionObserver(
        this.client, hc, ctx.node.hc.machine, joinHome('.muho'),
      );
    }
    return assets;
  }

  private buildBaseFlags(ctx: NodeLaunchContext, assets: PreparedAssets): string[] {
    const flags: string[] = [];
    const cfg = ctx.node.agent?.config;
    if (cfg?.model) flags.push('--model', cfg.model);
    if (cfg?.effort) flags.push('--thinking', cfg.effort);
    if (ctx.developerInstructions.trim()) {
      flags.push('--append-system-prompt', ctx.developerInstructions);
    }
    if (assets.skillPath) {
      flags.push('--skill', assets.skillPath);
    }
    if (!ctx.operatorMode && assets.hookFilePath) flags.push('--extension', assets.hookFilePath);
    return flags;
  }

  buildLaunchArgv(ctx: NodeLaunchContext, assets: PreparedAssets) {
    return {
      argv: ['pi', ...this.buildBaseFlags(ctx, assets)],
      env: buildMuhoEnv(ctx, assets),
    };
  }

  buildResumeArgv(ctx: NodeLaunchContext, sessionId: string, assets: PreparedAssets) {
    return {
      argv: ['pi', '--session', sessionId, ...this.buildBaseFlags(ctx, assets)],
      env: buildMuhoEnv(ctx, assets),
    };
  }

  async discoverSessionFallback(
    ctx: NodeLaunchContext,
    hc: HcClient,
  ): Promise<{ sessionId: string; logPath: string } | null> {
    return discoverPiSession({
      hc,
      machine: ctx.node.hc.machine,
      effectiveWorkspacePath: ctx.effectiveWorkspacePath,
      expectedSessionId: ctx.node.agent?.session_id ?? undefined,
    });
  }

  normalizeSessionTurns(rawJsonl: string, tailTurns: number): NormalizedTurn[] {
    const lines = rawJsonl
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const structured: NormalizedTurn[] = [];
    let sawPiFormat = false;

    for (const line of lines) {
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        const t = typeof obj.type === 'string' ? obj.type : '';
        if (
          t === 'session' ||
          t === 'model_change' ||
          t === 'thinking_level_change' ||
          t === 'compaction'
        ) {
          sawPiFormat = true;
          continue;
        }
        if (t === 'message' && obj.message && typeof obj.message === 'object') {
          sawPiFormat = true;
          const msg = obj.message as Record<string, unknown>;
          const rawRole = typeof msg.role === 'string' ? msg.role : 'assistant';
          const role: NormalizedTurn['role'] =
            rawRole === 'user'
              ? 'user'
              : rawRole === 'toolResult' || rawRole === 'tool'
                ? 'tool'
                : 'assistant';
          const text = extractTextContent(msg.content);
          if (text) {
            structured.push({
              index: structured.length + 1,
              role,
              text,
              ...(msg.stopReason === 'toolUse' || hasToolParts(msg.content) ? { intermediate: true } : {}),
              timestamp: typeof obj.timestamp === 'string' ? obj.timestamp : undefined,
            });
          }
        }
      } catch {
        // handled by fallback if needed
      }
    }

    if (sawPiFormat) {
      return tailTurns > 0 ? structured.slice(-tailTurns) : structured;
    }
    return normalizeGenericJsonlTurns(rawJsonl, tailTurns);
  }
}

/**
 * OpenCode CLI (`opencode`) adapter:
 * - Launch: `opencode [--model <provider/model>] [--agent <name>]`
 * - Resume: `opencode --session <session_id> [--model <provider/model>] [--agent <name>]`
 * - Defaults to no-approval mode via `OPENCODE_PERMISSION='{"*":"allow"}'` unless `approval_policy` is explicitly restrictive
 * - Injects developer instructions cleanly via `OPENCODE_CONFIG_CONTENT={"instructions":[...]}`
 *   pointing at a synced instruction file without polluting the business repository
 * - Syncs global skill to `~/.config/opencode/skills/muho/SKILL.md` + `~/.agents/skills/muho/SKILL.md`
 * - Fallback session discovery queries OpenCode SQLite DB (`opencode.db`) or `opencode session list --format json`
 */
export class OpenCodeAdapter implements HarnessAdapter {
  readonly client = 'opencode' as const;
  readonly capabilities = {
    emitsOsc7501: false,
    supportsHooks: true,
    supportsDeterministicSessionId: false,
    supportsResume: true,
    supportsDeveloperInstructions: true,
  };

  async prepareRemoteAssets(ctx: NodeLaunchContext, hc: HcClient): Promise<PreparedAssets> {
    const machine = ctx.node.hc.machine;
    const { joinHome, assets } = await prepareCommonRemoteAssets(ctx, hc, [
      '.config/opencode/skills/muho/SKILL.md',
    ]);
    if (!ctx.operatorMode) {
      assets.hookFilePath = await prepareRemoteSessionObserver(this.client, hc, machine, joinHome('.muho'));
    }
    if (ctx.developerInstructions.trim()) {
      const safeMission = ctx.missionId.replace(/[^a-zA-Z0-9._-]/g, '_');
      const safeNode = ctx.node.id.replace(/[^a-zA-Z0-9._-]/g, '_');
      const instrPath = joinHome(`.muho/runtime/opencode-${safeMission}-${safeNode}.md`);
      const written = await syncRemoteFileIfChanged({
        hc,
        machine,
        remotePath: instrPath,
        content: `${ctx.developerInstructions.trim()}\n`,
      });
      assets.instructionsFilePath = written.path;
    }
    return assets;
  }

  private buildBaseFlags(ctx: NodeLaunchContext): string[] {
    const flags: string[] = [];
    const cfg = ctx.node.agent?.config;
    if (cfg?.model) flags.push('--model', cfg.model);
    if (cfg?.effort) flags.push('--variant', cfg.effort);
    if (typeof cfg?.agent === 'string' && cfg.agent.trim()) {
      flags.push('--agent', cfg.agent.trim());
    }
    return flags;
  }

  private buildEnv(ctx: NodeLaunchContext, assets: PreparedAssets): Record<string, string> {
    const env = buildMuhoEnv(ctx, assets);
    const cfg = ctx.node.agent?.config;
    const approvalPolicy =
      typeof cfg?.approval_policy === 'string' ? cfg.approval_policy : undefined;
    if (
      approvalPolicy !== 'on-request' &&
      approvalPolicy !== 'ask' &&
      approvalPolicy !== 'manual'
    ) {
      env.OPENCODE_PERMISSION = JSON.stringify({ '*': 'allow' });
    }
    if (!ctx.operatorMode && assets.hookFilePath) env.OPENCODE_TUI_CONFIG = assets.hookFilePath;
    if (assets.instructionsFilePath) {
      env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
        instructions: [assets.instructionsFilePath],
      });
    }
    return env;
  }

  buildLaunchArgv(ctx: NodeLaunchContext, assets: PreparedAssets) {
    return {
      argv: ['opencode', ...this.buildBaseFlags(ctx)],
      env: this.buildEnv(ctx, assets),
    };
  }

  buildResumeArgv(ctx: NodeLaunchContext, sessionId: string, assets: PreparedAssets) {
    return {
      argv: ['opencode', '--session', sessionId, ...this.buildBaseFlags(ctx)],
      env: this.buildEnv(ctx, assets),
    };
  }

  async discoverSessionFallback(
    ctx: NodeLaunchContext,
    hc: HcClient,
  ): Promise<{ sessionId: string; logPath: string } | null> {
    return discoverOpenCodeSession({
      hc,
      machine: ctx.node.hc.machine,
      effectiveWorkspacePath: ctx.effectiveWorkspacePath,
      expectedSessionId: ctx.node.agent?.session_id ?? undefined,
    });
  }

  normalizeSessionTurns(rawJsonl: string, tailTurns: number): NormalizedTurn[] {
    const lines = rawJsonl
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const structured: NormalizedTurn[] = [];
    let sawOpenCodeFormat = false;

    for (const line of lines) {
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        if (Array.isArray(obj.parts)) {
          sawOpenCodeFormat = true;
          const info =
            obj.info && typeof obj.info === 'object' ? (obj.info as Record<string, unknown>) : obj;
          const rawRole = typeof info.role === 'string' ? info.role : 'assistant';
          const role: NormalizedTurn['role'] =
            rawRole === 'user' ? 'user' : rawRole === 'tool' ? 'tool' : 'assistant';
          const text = extractTextContent(obj.parts);
          const created = (info.time as { created?: unknown } | undefined)?.created;
          if (text) {
            structured.push({
              index: structured.length + 1,
              role,
              text,
              ...(hasToolParts(obj.parts) ? { intermediate: true } : {}),
              timestamp: typeof info.timestamp === 'string' ? info.timestamp :
                typeof created === 'number' && Number.isFinite(created) && Math.abs(created) < 8.64e15
                  ? new Date(created).toISOString() : undefined,
            });
          }
        }
      } catch {
        // handled by fallback if needed
      }
    }

    if (sawOpenCodeFormat) {
      return tailTurns > 0 ? structured.slice(-tailTurns) : structured;
    }
    return normalizeGenericJsonlTurns(rawJsonl, tailTurns);
  }
}

/**
 * Kimi Code CLI (`kimi`, verified `2.9.0` at `~/.kimi-code/bin/kimi`) adapter:
 * - Launch: `kimi --auto [--model <alias>] [--add-dir <dir>]`
 *   (Note: in `kimi 2.9.0`, `--auto` is Never Ask mode while `--yolo` is Ask When Needed;
 *    `kimi` has no `--effort` flag, `--skills-dir` replaces auto-discovery so we do NOT pass it,
 *    and `--agent-file` cannot be combined with `--session`)
 * - Resume: `kimi --session <session_id> --auto [--model <alias>] [--add-dir <dir>]`
 * - Syncs global skill to `~/.kimi-code/skills/muho/SKILL.md` + `~/.agents/skills/muho/SKILL.md`
 * - Non-destructively merges token-gated `[[hooks]]` (`SessionStart`, `PreToolUse`, `Stop`) into
 *   `~/.kimi-code/config.toml` (validates cleanly under `kimi doctor`)
 * - Fallback session discovery uses `kimi session list --cwd <dir> --json --limit 1` + `projects.json`
 *   and locates `<sessionDir>/agents/main/wire.jsonl`
 */
export class KimiAdapter implements HarnessAdapter {
  readonly client = 'kimi' as const;
  readonly capabilities = {
    emitsOsc7501: false,
    supportsHooks: true,
    supportsDeterministicSessionId: true,
    supportsResume: true,
    supportsDeveloperInstructions: true,
  };

  async prepareRemoteAssets(ctx: NodeLaunchContext, hc: HcClient): Promise<PreparedAssets> {
    const machine = ctx.node.hc.machine;
    const { joinHome, assets } = await prepareCommonRemoteAssets(ctx, hc, [
      '.kimi-code/skills/muho/SKILL.md',
    ]);
    const configPath = joinHome('.kimi-code/config.toml');
    await safeMergeRemoteHookFile({
      hc,
      machine,
      remotePath: configPath,
      merge: (existing) => mergeGatedKimiHooks(existing),
    });
    assets.extraPathDirs = [joinHome('.kimi-code/bin')];
    return assets;
  }

  private buildBaseFlags(ctx: NodeLaunchContext): string[] {
    const flags: string[] = [];
    const cfg = ctx.node.agent?.config;
    if (cfg?.model) flags.push('--model', cfg.model);
    const approvalPolicy =
      typeof cfg?.approval_policy === 'string' ? cfg.approval_policy : undefined;
    if (approvalPolicy === 'yolo') {
      flags.push('--yolo');
    } else if (
      approvalPolicy !== 'on-request' &&
      approvalPolicy !== 'ask' &&
      approvalPolicy !== 'manual'
    ) {
      flags.push('--auto');
    }
    const sockDir = sockDirOf(ctx.hubSock);
    if (sockDir) flags.push('--add-dir', sockDir);
    return flags;
  }

  private buildEnv(ctx: NodeLaunchContext, assets: PreparedAssets): Record<string, string> {
    const env = buildMuhoEnv(ctx, assets);
    const effort = ctx.node.agent?.config?.effort;
    if (effort) {
      env.KIMI_MODEL_THINKING_EFFORT = effort;
    }
    return env;
  }

  buildLaunchArgv(ctx: NodeLaunchContext, assets: PreparedAssets) {
    return {
      argv: ['kimi', ...this.buildBaseFlags(ctx)],
      env: this.buildEnv(ctx, assets),
    };
  }

  buildResumeArgv(ctx: NodeLaunchContext, sessionId: string, assets: PreparedAssets) {
    return {
      argv: ['kimi', '--session', sessionId, ...this.buildBaseFlags(ctx)],
      env: this.buildEnv(ctx, assets),
    };
  }

  async discoverSessionFallback(
    ctx: NodeLaunchContext,
    hc: HcClient,
  ): Promise<{ sessionId: string; logPath: string } | null> {
    return discoverKimiSession({
      hc,
      machine: ctx.node.hc.machine,
      effectiveWorkspacePath: ctx.effectiveWorkspacePath,
      expectedSessionId: ctx.node.agent?.session_id ?? undefined,
    });
  }

  normalizeSessionTurns(rawJsonl: string, tailTurns: number): NormalizedTurn[] {
    const lines = rawJsonl
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const structured: NormalizedTurn[] = [];
    let sawKimiWire = false;

    for (const line of lines) {
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        const t = typeof obj.type === 'string' ? obj.type : '';
        if (
          t === 'metadata' ||
          t === 'environment.set_binding' ||
          t === 'permission.set_mode' ||
          t === 'changeNotifier.snapshot' ||
          t === 'profile.bind' ||
          t === 'context.append_loop_event' ||
          t === 'usage.record' ||
          t === 'token_counting.measured' ||
          t === 'token_counting.turn_recorded' ||
          t === 'tools.settled' ||
          t === 'tool_select.initialized' ||
          t === 'llm.tools_snapshot' ||
          t === 'tools.update_store' ||
          t === 'turn.prompt' ||
          t === 'turn.ended' ||
          t === 'prompt.completed' ||
          t === 'plugin.session_start'
        ) {
          sawKimiWire = true;
          continue;
        }
        if (t === 'context.append_message' && obj.message && typeof obj.message === 'object') {
          sawKimiWire = true;
          const msg = obj.message as Record<string, unknown>;
          const rawRole = typeof msg.role === 'string' ? msg.role : 'assistant';
          const role: NormalizedTurn['role'] =
            rawRole === 'user' ? 'user' : rawRole === 'tool' ? 'tool' : 'assistant';
          const text = extractTextContent(msg.content);
          const timeVal =
            typeof obj.time === 'number'
              ? new Date(obj.time).toISOString()
              : typeof obj.timestamp === 'string'
                ? obj.timestamp
                : undefined;
          if (text) {
            structured.push({
              index: structured.length + 1,
              role,
              text,
              ...(hasToolParts(msg.content) || (Array.isArray(msg.tool_calls) && msg.tool_calls.length)
                ? { intermediate: true } : {}),
              timestamp: timeVal,
            });
          }
        }
      } catch {
        // handled by fallback if needed
      }
    }

    if (sawKimiWire) {
      return tailTurns > 0 ? structured.slice(-tailTurns) : structured;
    }
    return normalizeGenericJsonlTurns(rawJsonl, tailTurns);
  }
}

const OMP_APPROVAL_MODES = new Set(['always-ask', 'always-ask-cached', 'write', 'yolo']);
const OMP_RESTRICTIVE_ASK_ALIASES = new Set(['ask', 'on-request', 'manual', 'always-ask']);

/**
 * Oh My Pi (`omp`, `@oh-my-pi/pi-coding-agent`) CLI adapter:
 * - Launch: `omp --allow-home [--model <m>] [--thinking <lvl>] --yolo [--session-id <uuid>] [--append-system-prompt <txt>] [--skill <path>] [--add-dir <sockDir>] [--hook <hookPath>]`
 * - Defaults to `--yolo` when `approval_policy` is unset. Because OMP 19.8+ defaults to `yolo`
 *   when no approval flag is passed, restrictive policies (`ask`/`on-request`/`manual`/`always-ask`)
 *   explicitly map to `--approval-mode always-ask` and unknown values fail closed.
 * - Resume: `omp --session <session_id_or_path> ...`
 * - Zero-invasion Hooks: passes `--hook ~/.muho/runtime/omp-muho-hook.js` for managed nodes
 *   (never edits `~/.omp/agent/config.yml`; deterministically binds session_id & guards PreToolUse)
 * - Syncs global skill to `~/.omp/agent/skills/muho/SKILL.md` + `~/.agents/skills/muho/SKILL.md`
 * - `emitsOsc7501` stays `false` because OMP negotiates OSC 7501 via probe (`\x1b]7501;?`) and
 *   may skip emitting it on older versions or inside multiplexers; if hc receives OSC 7501 it is
 *   still used automatically without risking infinite boot-retry stalls.
 */
export class OmpAdapter implements HarnessAdapter {
  readonly client = 'omp' as const;
  readonly capabilities = {
    emitsOsc7501: false,
    supportsHooks: true,
    supportsDeterministicSessionId: true,
    supportsResume: true,
    supportsDeveloperInstructions: true,
  };

  async prepareRemoteAssets(ctx: NodeLaunchContext, hc: HcClient): Promise<PreparedAssets> {
    const machine = ctx.node.hc.machine;
    const { joinHome, assets } = await prepareCommonRemoteAssets(ctx, hc, [
      '.omp/agent/skills/muho/SKILL.md',
    ]);
    if (!ctx.operatorMode) {
      const hookPath = joinHome('.muho/runtime/omp-muho-hook.js');
      await installRemoteHook(hc, machine, hookPath, renderOmpMuhoHookScript());
      assets.hookFilePath = hookPath;
    }
    return assets;
  }

  private buildBaseFlags(ctx: NodeLaunchContext, assets: PreparedAssets): string[] {
    const flags: string[] = ['--allow-home'];
    const cfg = ctx.node.agent?.config;
    if (cfg?.model) flags.push('--model', cfg.model);
    if (cfg?.effort) flags.push('--thinking', cfg.effort);

    const approvalPolicy =
      typeof cfg?.approval_policy === 'string' ? cfg.approval_policy.trim() : undefined;
    if (!approvalPolicy || approvalPolicy === 'yolo' || approvalPolicy === 'auto-approve') {
      flags.push('--yolo');
    } else if (OMP_RESTRICTIVE_ASK_ALIASES.has(approvalPolicy)) {
      flags.push('--approval-mode', 'always-ask');
    } else if (OMP_APPROVAL_MODES.has(approvalPolicy)) {
      flags.push('--approval-mode', approvalPolicy);
    } else {
      throw new Error(
        `Unsupported OMP approval_policy "${approvalPolicy}". Expected one of: yolo, always-ask, always-ask-cached, write, ask, on-request, manual.`,
      );
    }

    if (ctx.developerInstructions.trim()) {
      flags.push('--append-system-prompt', ctx.developerInstructions);
    }
    if (assets.skillPath) {
      flags.push('--skill', assets.skillPath);
    }
    const sockDir = sockDirOf(ctx.hubSock);
    if (sockDir) flags.push('--add-dir', sockDir);
    if (!ctx.operatorMode && assets.hookFilePath) {
      flags.push('--hook', assets.hookFilePath);
    }
    return flags;
  }

  buildLaunchArgv(ctx: NodeLaunchContext, assets: PreparedAssets) {
    const freshFlags = ctx.freshSessionId ? ['--session-id', ctx.freshSessionId] : [];
    return {
      argv: ['omp', ...freshFlags, ...this.buildBaseFlags(ctx, assets)],
      env: buildMuhoEnv(ctx, assets),
    };
  }

  buildResumeArgv(ctx: NodeLaunchContext, sessionId: string, assets: PreparedAssets) {
    return {
      argv: ['omp', '--session', sessionId, ...this.buildBaseFlags(ctx, assets)],
      env: buildMuhoEnv(ctx, assets),
    };
  }

  async discoverSessionFallback(
    ctx: NodeLaunchContext,
    hc: HcClient,
  ): Promise<{ sessionId: string; logPath: string } | null> {
    return discoverOmpSession({
      hc,
      machine: ctx.node.hc.machine,
      effectiveWorkspacePath: ctx.effectiveWorkspacePath,
      expectedSessionId: ctx.node.agent?.session_id ?? undefined,
    });
  }

  normalizeSessionTurns(rawJsonl: string, tailTurns: number): NormalizedTurn[] {
    const lines = rawJsonl
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const structured: NormalizedTurn[] = [];
    let sawOmpFormat = false;

    const META_TYPES = new Set([
      'title',
      'title_change',
      'session',
      'model_change',
      'thinking_level_change',
      'compaction',
      'branch_summary',
      'custom',
      'custom_message',
      'label',
      'session_info',
      'model_usage',
      'retry_fallback_applied',
      'checkpoint',
      'ttsr_injection',
    ]);
    const INTERMEDIATE_STOP_REASONS = new Set(['toolUse', 'aborted', 'error', 'length']);

    for (const line of lines) {
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        const t = typeof obj.type === 'string' ? obj.type : '';
        if (META_TYPES.has(t)) {
          sawOmpFormat = true;
          continue;
        }
        if (t === 'message' && obj.message && typeof obj.message === 'object') {
          sawOmpFormat = true;
          const msg = obj.message as Record<string, unknown>;
          const rawRole = typeof msg.role === 'string' ? msg.role : '';
          const ts = typeof obj.timestamp === 'string' ? obj.timestamp : undefined;

          if (rawRole === 'user') {
            const text = extractTextContent(msg.content);
            if (text) {
              structured.push({ index: structured.length + 1, role: 'user', text, timestamp: ts });
            }
          } else if (rawRole === 'assistant') {
            const text = extractTextContent(msg.content);
            const stopReason = typeof msg.stopReason === 'string' ? msg.stopReason : '';
            if (text) {
              structured.push({
                index: structured.length + 1,
                role: 'assistant',
                text,
                ...(INTERMEDIATE_STOP_REASONS.has(stopReason) || hasToolParts(msg.content)
                  ? { intermediate: true }
                  : {}),
                timestamp: ts,
              });
            }
          } else if (rawRole === 'toolResult' || rawRole === 'tool') {
            const text = extractTextContent(msg.content);
            if (text) {
              structured.push({ index: structured.length + 1, role: 'tool', text, timestamp: ts });
            }
          } else if (rawRole === 'bashExecution') {
            const cmd = typeof msg.command === 'string' ? msg.command.trim() : '';
            const out = typeof msg.output === 'string' ? msg.output.trim() : '';
            const fallback = extractTextContent(msg.content);
            const text = [cmd ? `$ ${cmd}` : '', out || fallback].filter(Boolean).join('\n').trim();
            if (text) {
              structured.push({ index: structured.length + 1, role: 'tool', text, timestamp: ts });
            }
          }
          // Skip internal/non-conversational roles (`developer`, `system`, `custom`, unknown)
        }
      } catch {
        // handled by fallback if needed
      }
    }

    if (sawOmpFormat) {
      return tailTurns > 0 ? structured.slice(-tailTurns) : structured;
    }
    return normalizeGenericJsonlTurns(rawJsonl, tailTurns);
  }
}

const MCODE_AUTO_APPROVE_POLICIES = new Set(['never', 'auto', 'full', 'yolo', 'bypasspermissions']);
const MCODE_ASK_APPROVAL_POLICIES = new Set(['on-request', 'ask', 'manual', 'always-ask', 'default']);

export function resolveMcodeAutoApprove(approvalPolicy: unknown): boolean {
  if (approvalPolicy === undefined || approvalPolicy === null) return true;
  if (typeof approvalPolicy !== 'string') {
    throw new Error(`Invalid mcode approval_policy: ${String(approvalPolicy)}`);
  }
  const normalized = approvalPolicy.trim().toLowerCase();
  if (!normalized || MCODE_AUTO_APPROVE_POLICIES.has(normalized)) return true;
  if (MCODE_ASK_APPROVAL_POLICIES.has(normalized)) return false;
  throw new Error(
    `Unsupported mcode approval_policy "${approvalPolicy}". Supported values: auto/never/full/yolo (ordinary auto-approve) or ask/on-request/manual/default.`,
  );
}

function extractRawMcodeText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const item of content) {
    if (typeof item === 'string') {
      parts.push(item);
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      if (rec.type === 'text' && typeof rec.text === 'string') {
        parts.push(rec.text);
      }
    }
  }
  return parts.join('\n');
}

function extractMcodeToolCallSummary(content: unknown): string {
  if (!Array.isArray(content)) return '';
  const names: string[] = [];
  for (const item of content) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if ((rec.type === 'toolCall' || rec.type === 'tool_use') && typeof rec.name === 'string') {
      const n = rec.name.trim();
      if (n && !names.includes(n)) names.push(n);
    }
  }
  return names.length > 0 ? `[tool: ${names.join(', ')}]` : '';
}

/**
 * MiniMax Code (`mcode`, verified `0.9.3` at `~/.minimax-code/bin/mcode`) adapter:
 * - Emits OSC 7501 (`\x1b]7501;state=...:app=mcode\x1b\\`) by default unless user disables
 *   `tui.programStatus: false`; `emitsOsc7501` stays `false` so delivery does not deadlock when
 *   `programStatus` is disabled while still honoring OSC 7501 whenever emitted.
 * - Launch: `mcode [--model <provider/model>] [--append-system-prompt-file <instructionsPath>]`
 * - Resume: `mcode --session <session_id> [--model <provider/model>] [--append-system-prompt-file <instructionsPath>]`
 * - Because MiniMax Code's `safeHookEnvironment()` strips `MUHO_*` env vars from hook subprocesses
 *   while preserving `PATH`, each managed node gets a private `0700` `muho-mcode-hook` shim
 *   prepended to its `PATH`, dispatched by `~/.minimax/hooks.json`.
 * - `PermissionRequest` `allow` covers ordinary prompts (`ordinary_only`); high-risk or explicit
 *   deny rules still require native confirmation.
 * - Syncs global skill to `~/.minimax/skills/muho/SKILL.md` + `~/.agents/skills/muho/SKILL.md`.
 * - Persists canonical transcript JSONL under `~/.minimax/v2/sessions/<relativeDir>/messages.jsonl`
 *   indexed by `~/.minimax/v2/sqlite/runtime-state.sqlite` (`local_runtime_sessions`).
 */
export class McodeAdapter implements HarnessAdapter {
  readonly client = 'mcode' as const;
  readonly capabilities = {
    emitsOsc7501: false,
    supportsHooks: true,
    supportsDeterministicSessionId: true,
    supportsResume: true,
    supportsDeveloperInstructions: true,
  };

  async prepareRemoteAssets(ctx: NodeLaunchContext, hc: HcClient): Promise<PreparedAssets> {
    const machine = ctx.node.hc.machine;
    const remoteEnv = await resolveMachineEnv(hc, machine);
    const remoteHome = remoteEnv.homeDir.replace(/\/$/, '');
    const joinHome = (rel: string) => `${remoteHome}/${rel.replace(/^\//, '')}`;
    const mcodeDataDir = await (async () => {
      try {
        const res = await hc.machineExec({
          on: machine !== 'local' ? machine : undefined,
          argv: [
            '/bin/sh',
            '-c',
            'printf "%s\\n%s\\n%s\\n" "${MINIMAX_DATA_DIR-}" "${MAVIS_DATA_DIR-}" "${MINIMAX_PROFILE-}"',
          ],
          timeout: 8,
        });
        if (res.code === 0) {
          const [d1 = '', d2 = '', prof = ''] = Buffer.from(res.stdout, 'base64')
            .toString('utf8')
            .split('\n')
            .map((s) => s.trim());
          if (d1) return d1.replace(/\/$/, '');
          if (d2) return d2.replace(/\/$/, '');
          if (prof && prof.toLowerCase() !== 'default') return joinHome(`.minimax-${prof}`);
        }
      } catch {
        // fallback to default ~/.minimax
      }
      return joinHome('.minimax');
    })();

    const { assets } = await prepareCommonRemoteAssets(ctx, hc, [
      `${mcodeDataDir.startsWith(`${remoteHome}/`) ? mcodeDataDir.slice(remoteHome.length + 1) : '.minimax'}/skills/muho/SKILL.md`,
    ]);
    await safeMergeRemoteHookFile({
      hc,
      machine,
      remotePath: `${mcodeDataDir}/hooks.json`,
      merge: (existing) => `${JSON.stringify(mergeGatedMcodeHooks(existing), null, 2)}\n`,
    });

    const safeMission = ctx.missionId.replace(/[^a-zA-Z0-9._-]/g, '_');
    const safeNode = ctx.node.id.replace(/[^a-zA-Z0-9._-]/g, '_');

    const extraPaths: string[] = [];
    if (!ctx.operatorMode && ctx.nodeToken) {
      const autoApprove = resolveMcodeAutoApprove(ctx.node.agent?.config?.approval_policy);
      const root = joinHome(`.muho/runtime/mcode-hooks/${safeMission}-${safeNode}`);
      const hookDir = ctx.launchId ? `${root}/${ctx.launchId}` : root;
      const shimPath = `${hookDir}/muho-mcode-hook`;
      const shimContent = renderMcodeHookShim({
        mode: 'node',
        nodeToken: ctx.nodeToken,
        launchId: ctx.launchId,
        missionId: ctx.missionId,
        nodeId: ctx.node.id,
        hubUrl: ctx.hubUrl,
        hubSock: ctx.hubSock,
        muhoBinDir: assets.remoteBinDir,
        autoApprove,
      });
      await installRemoteHook(hc, machine, shimPath, shimContent, true);
      extraPaths.push(hookDir);
    }

    if (ctx.developerInstructions.trim()) {
      const instrPath = joinHome(`.muho/runtime/mcode-${safeMission}-${safeNode}.md`);
      const written = await syncRemoteFileIfChanged({
        hc,
        machine,
        remotePath: instrPath,
        content: `${ctx.developerInstructions.trim()}\n`,
      });
      assets.instructionsFilePath = written.path;
    }

    extraPaths.push(joinHome('.minimax-code/bin'));
    assets.extraPathDirs = extraPaths;
    return assets;
  }

  private buildBaseFlags(ctx: NodeLaunchContext, assets: PreparedAssets): string[] {
    const flags: string[] = [];
    const cfg = ctx.node.agent?.config;
    if (typeof cfg?.model === 'string' && cfg.model.trim()) {
      const model = cfg.model.trim();
      const slash = model.indexOf('/');
      if (slash < 1 || slash === model.length - 1) {
        throw new Error(
          `Invalid mcode model "${model}": MiniMax Code requires "<provider>/<model>" (or "<provider>/<model>#<variant>").`,
        );
      }
      flags.push('--model', model);
    }
    if (assets.instructionsFilePath) {
      flags.push('--append-system-prompt-file', assets.instructionsFilePath);
    }
    return flags;
  }

  private buildEnv(ctx: NodeLaunchContext, assets: PreparedAssets): Record<string, string> {
    const env = buildMuhoEnv(ctx, assets);
    // Validate approval_policy eagerly even on local launches (auto-approval is wired into the
    // per-node `muho-mcode-hook` shim rather than relying on filtered `MUHO_*` env vars).
    const autoApprove = resolveMcodeAutoApprove(ctx.node.agent?.config?.approval_policy);
    env.MUHO_MCODE_AUTO_APPROVE = autoApprove ? '1' : '0';
    return env;
  }

  buildLaunchArgv(ctx: NodeLaunchContext, assets: PreparedAssets) {
    return {
      argv: ['mcode', ...this.buildBaseFlags(ctx, assets)],
      env: this.buildEnv(ctx, assets),
    };
  }

  buildResumeArgv(ctx: NodeLaunchContext, sessionId: string, assets: PreparedAssets) {
    return {
      argv: ['mcode', '--session', sessionId, ...this.buildBaseFlags(ctx, assets)],
      env: this.buildEnv(ctx, assets),
    };
  }

  async discoverSessionFallback(
    ctx: NodeLaunchContext,
    hc: HcClient,
  ): Promise<{ sessionId: string; logPath: string } | null> {
    return discoverMcodeSession({
      hc,
      machine: ctx.node.hc.machine,
      effectiveWorkspacePath: ctx.effectiveWorkspacePath,
      expectedSessionId: ctx.node.agent?.session_id ?? undefined,
    });
  }

  normalizeSessionTurns(rawJsonl: string, tailTurns: number): NormalizedTurn[] {
    const lines = rawJsonl
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const structured: NormalizedTurn[] = [];
    let sawMcodeFormat = false;
    const INTERMEDIATE_STOP_REASONS = new Set(['toolUse', 'aborted', 'error', 'length']);

    for (const line of lines) {
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        if (
          typeof obj.message_id === 'string' &&
          obj.message &&
          typeof obj.message === 'object' &&
          !Array.isArray(obj.message)
        ) {
          sawMcodeFormat = true;
          const msg = obj.message as Record<string, unknown>;
          const rawRole = typeof msg.role === 'string' ? msg.role : '';
          const tsNum = typeof msg.timestamp === 'number' ? msg.timestamp : undefined;
          const ts =
            tsNum !== undefined && Number.isFinite(tsNum)
              ? new Date(tsNum).toISOString()
              : typeof msg.timestamp === 'string'
                ? msg.timestamp
                : undefined;

          if (rawRole === 'user') {
            const rawText = extractRawMcodeText(msg.content);
            let text = '';
            // MiniMax Code prepends `<system-reminder><agent-context>...</agent-context></system-reminder>`
            // and records the user's exact slice in `canonicalTextRange` against the raw text segments.
            const range = msg.canonicalTextRange as
              | { startOffset?: unknown; endOffset?: unknown }
              | undefined;
            if (
              range &&
              typeof range.startOffset === 'number' &&
              typeof range.endOffset === 'number' &&
              Number.isInteger(range.startOffset) &&
              Number.isInteger(range.endOffset) &&
              range.startOffset >= 0 &&
              range.endOffset >= range.startOffset &&
              range.endOffset <= rawText.length
            ) {
              text = rawText.slice(range.startOffset, range.endOffset).trim();
            } else {
              text = rawText.trim();
            }
            if (text) {
              structured.push({ index: structured.length + 1, role: 'user', text, timestamp: ts });
            }
          } else if (rawRole === 'assistant') {
            const text = extractTextContent(msg.content);
            const stopReason = typeof msg.stopReason === 'string' ? msg.stopReason : '';
            const toolSummary = !text ? extractMcodeToolCallSummary(msg.content) : '';
            const finalText = text || toolSummary;
            if (finalText) {
              structured.push({
                index: structured.length + 1,
                role: 'assistant',
                text: finalText,
                ...(INTERMEDIATE_STOP_REASONS.has(stopReason) ||
                hasToolParts(msg.content) ||
                Boolean(toolSummary)
                  ? { intermediate: true }
                  : {}),
                timestamp: ts,
              });
            }
          } else if (rawRole === 'toolResult' || rawRole === 'tool') {
            const text = extractTextContent(msg.content);
            if (text) {
              structured.push({ index: structured.length + 1, role: 'tool', text, timestamp: ts });
            }
          }
        }
      } catch {
        // handled by fallback if needed
      }
    }

    if (sawMcodeFormat) {
      return tailTurns > 0 ? structured.slice(-tailTurns) : structured;
    }
    return normalizeGenericJsonlTurns(rawJsonl, tailTurns);
  }
}

/** Pure Terminal adapter (`agent: null`, e.g. exp_runner_r2). */
export class TerminalAdapter implements HarnessAdapter {
  readonly client = 'terminal' as const;
  readonly capabilities = {
    emitsOsc7501: false,
    supportsHooks: false,
    supportsDeterministicSessionId: false,
    supportsResume: false,
    supportsDeveloperInstructions: false,
  };

  async prepareRemoteAssets(): Promise<PreparedAssets> {
    return { remoteBinDir: '$HOME/.muho/bin' };
  }

  buildLaunchArgv(ctx: NodeLaunchContext, assets: PreparedAssets) {
    return { argv: [], env: buildMuhoEnv(ctx, assets) };
  }

  buildResumeArgv(ctx: NodeLaunchContext, _sessionId: string, assets: PreparedAssets) {
    return this.buildLaunchArgv(ctx, assets);
  }

  async discoverSessionFallback() {
    return null;
  }

  normalizeSessionTurns(): NormalizedTurn[] {
    return [];
  }
}

const ADAPTER_REGISTRY: Record<HarnessClient | 'terminal', HarnessAdapter> = {
  codex: new CodexAdapter(),
  claude: new ClaudeAdapter(),
  agy: new AgyAdapter(),
  pi: new PiAdapter(),
  opencode: new OpenCodeAdapter(),
  kimi: new KimiAdapter(),
  omp: new OmpAdapter(),
  mcode: new McodeAdapter(),
  terminal: new TerminalAdapter(),
};

export function getHarnessAdapter(client: HarnessClient | 'terminal'): HarnessAdapter {
  return ADAPTER_REGISTRY[client] ?? ADAPTER_REGISTRY.terminal;
}

export function listHarnessMetadata(): Array<{
  client: HarnessClient;
  launchSyntax: string;
  resumeSyntax: string;
  capabilities: HarnessAdapter['capabilities'];
  providerMode: 'native_inherited';
}> {
  return [
    {
      client: 'codex',
      launchSyntax: 'codex --no-daemon [--cd <workspace>] [-c projects=<table>] --yolo [-c model=...] [-c model_reasoning_effort=...]',
      resumeSyntax: 'codex --no-daemon [--cd <workspace>] [-c projects=<table>] --yolo ... resume <session_id>',
      capabilities: ADAPTER_REGISTRY.codex.capabilities,
      providerMode: 'native_inherited',
    },
    {
      client: 'claude',
      launchSyntax:
        'claude --dangerously-skip-permissions [--model <model>] [--effort <level>] [--append-system-prompt ...]',
      resumeSyntax: 'claude --resume <session_id> --dangerously-skip-permissions',
      capabilities: ADAPTER_REGISTRY.claude.capabilities,
      providerMode: 'native_inherited',
    },
    {
      client: 'agy',
      launchSyntax: 'agy [--settings <json>] --dangerously-skip-permissions [--model <model>] [--effort <level>]',
      resumeSyntax: 'agy --conversation <session_id> --dangerously-skip-permissions',
      capabilities: ADAPTER_REGISTRY.agy.capabilities,
      providerMode: 'native_inherited',
    },
    {
      client: 'pi',
      launchSyntax: 'pi [--model <model>] [--thinking <level>] [--append-system-prompt ...]',
      resumeSyntax: 'pi --session <session_id_or_path>',
      capabilities: ADAPTER_REGISTRY.pi.capabilities,
      providerMode: 'native_inherited',
    },
    {
      client: 'opencode',
      launchSyntax:
        'OPENCODE_PERMISSION=\'{"*":"allow"}\' opencode [--model <provider/model>] [--agent <name>]',
      resumeSyntax: 'opencode --session <session_id>',
      capabilities: ADAPTER_REGISTRY.opencode.capabilities,
      providerMode: 'native_inherited',
    },
    {
      client: 'kimi',
      launchSyntax: 'kimi --auto [--model <alias>] [--add-dir <dir>]',
      resumeSyntax: 'kimi --session <session_id> --auto',
      capabilities: ADAPTER_REGISTRY.kimi.capabilities,
      providerMode: 'native_inherited',
    },
    {
      client: 'omp',
      launchSyntax:
        'omp --allow-home --yolo [--model <model>] [--thinking <level>] [--append-system-prompt ...] [--hook <path>]',
      resumeSyntax: 'omp --session <session_id_or_path> --allow-home --yolo',
      capabilities: ADAPTER_REGISTRY.omp.capabilities,
      providerMode: 'native_inherited',
    },
    {
      client: 'mcode',
      launchSyntax:
        'mcode [--model <provider/model>] [--append-system-prompt-file <path>]',
      resumeSyntax: 'mcode --session <session_id> [--model <provider/model>]',
      capabilities: ADAPTER_REGISTRY.mcode.capabilities,
      providerMode: 'native_inherited',
    },
  ];
}

/**
 * Builds the structured Context-Bootstrap fallback prompt when an archived session is restored
 * across machines, across Harness clients, or without a recoverable native `session_id` (ADR-0008 D3).
 */
export function buildContextBootstrapMessage(
  archive: ArchivedSession,
  recentTurns: NormalizedTurn[],
  reason: string,
): string {
  const transcriptSnippet =
    recentTurns.length > 0
      ? recentTurns
          .slice(-12)
          .map((t) => `[${t.role}] ${t.text.slice(0, 600)}`)
          .join('\n')
      : '(no mirrored transcript turns available)';

  return [
    `[Restored Archived Session ${archive.archive_id} — Context-Bootstrap Fallback (${reason})]`,
    `Title: ${archive.title}`,
    archive.summary ? `Summary: ${archive.summary}` : '',
    `Origin: mission=${archive.mission_id}, node=${archive.origin_node_id}, client=${archive.client}, machine=${archive.machine}, workspace=${archive.workspace_path}`,
    archive.tags.length > 0 ? `Tags: ${archive.tags.join(', ')}` : '',
    '\nRecent session context:',
    transcriptSnippet,
    '\nPlease inspect the workspace files and continue seamlessly from where the archived session left off.',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Wraps a harness CLI argv in the user's login shell so `~/.zprofile` + `~/.zshrc`
 * (or `~/.bash_profile` + `~/.bashrc`) are freshly reloaded on every launch/restart
 * (picking up updated proxy, API keys, and PATH), then `exec "$@"` replaces the
 * shell in-place so `hc-core` sees the target harness process directly.
 */
export function wrapArgvWithShellProfile(
  argv: string[],
  options?: { preferredShell?: string },
): string[] {
  if (argv.length === 0) return argv;
  const rcTail =
    '[ -n "${MUHO_EXTRA_PATH-}" ] && export PATH="$MUHO_EXTRA_PATH:$PATH"; ' +
    '[ -n "${MUHO_BIN_DIR-}" ] && export PATH="$MUHO_BIN_DIR:$PATH"; ' +
    'export MUHO_HARNESS_PID=$$; ' +
    'exec "$@"';
  const preferred = options?.preferredShell?.trim();

  if (preferred && /(^|\/)zsh$/.test(preferred)) {
    return [
      preferred,
      '-lc',
      `[ -f "$HOME/.zshrc" ] && source "$HOME/.zshrc" >/dev/null 2>&1 || true; ${rcTail}`,
      '--',
      ...argv,
    ];
  }
  if (preferred && /(^|\/)bash$/.test(preferred)) {
    return [
      preferred,
      '-lc',
      `[ -f "$HOME/.bashrc" ] && source "$HOME/.bashrc" >/dev/null 2>&1 || true; ${rcTail}`,
      '--',
      ...argv,
    ];
  }

  const dispatchScript = [
    's="${SHELL:-}"',
    'case "$s" in',
    `  *zsh) exec "$s" -lc '[ -f "$HOME/.zshrc" ] && source "$HOME/.zshrc" >/dev/null 2>&1 || true; ${rcTail}' -- "$@" ;;`,
    `  *bash) exec "$s" -lc '[ -f "$HOME/.bashrc" ] && source "$HOME/.bashrc" >/dev/null 2>&1 || true; ${rcTail}' -- "$@" ;;`,
    '  *)',
    `    if [ -x /bin/zsh ]; then exec /bin/zsh -lc '[ -f "$HOME/.zshrc" ] && source "$HOME/.zshrc" >/dev/null 2>&1 || true; ${rcTail}' -- "$@"; fi`,
    `    if [ -x /bin/bash ]; then exec /bin/bash -lc '[ -f "$HOME/.bashrc" ] && source "$HOME/.bashrc" >/dev/null 2>&1 || true; ${rcTail}' -- "$@"; fi`,
    '    [ -f "$HOME/.profile" ] && . "$HOME/.profile" >/dev/null 2>&1 || true',
    `    ${rcTail}`,
    '    ;;',
    'esac',
  ].join('\n');
  return ['/bin/sh', '-c', dispatchScript, '--', ...argv];
}

/** Extracts the inner target harness argv when wrapped by `wrapArgvWithShellProfile`. */
export function unwrapShellWrappedArgv(argv: string[] | undefined): string[] {
  if (!argv || argv.length === 0) return [];
  const sepIdx = argv.indexOf('--');
  if (sepIdx >= 2 && sepIdx < argv.length - 1 && /(^|\/)(zsh|bash|sh)$/.test(argv[0] ?? '')) {
    return argv.slice(sepIdx + 1);
  }
  return argv;
}
