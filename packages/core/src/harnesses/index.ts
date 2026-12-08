import type { HcClient } from '@muho/hc-client';
import type { NodeConfig } from '@muho/shared';
import { GLOBAL_MUHO_SKILL_MD } from '../storage/mission-store.ts';
import { pushThinClientIfChanged } from '../tunnel/thin-client.ts';
import {
  discoverCodexSessionFromStateDb,
  mergeGatedCodexHooks,
  resolveMachineEnv,
  syncRemoteFileIfChanged,
} from './codex-assets.ts';

export interface NodeLaunchContext {
  missionId: string;
  node: NodeConfig;
  effectiveWorkspacePath: string;
  nodeToken: string;
  hubUrl?: string;
  hubSock?: string;
  developerInstructions: string;
}

export interface PreparedAssets {
  remoteBinDir: string;
  basePath?: string;
}

export interface NormalizedTurn {
  index: number;
  role: 'user' | 'assistant' | 'tool';
  text: string;
  timestamp?: string;
}

/**
 * Uniform adapter isolating CLI harness specifics (Codex, Terminal, Pi, Claude, AGY).
 * Per ADR-0006, all harnesses share the auto-pushed `muho` Thin CLI via PATH — zero MCP config.
 */
export interface HarnessAdapter {
  readonly client: 'codex' | 'claude' | 'agy' | 'pi' | 'terminal';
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
  const env: Record<string, string> = {
    PATH: basePath.split(':').includes(assets.remoteBinDir)
      ? basePath
      : `${assets.remoteBinDir}:${basePath}`,
    MUHO_MISSION: ctx.missionId,
    MUHO_NODE: ctx.node.id,
    MUHO_NODE_TOKEN: ctx.nodeToken,
    MUHO_BIN_DIR: assets.remoteBinDir,
  };
  if (ctx.hubUrl) env.MUHO_HUB_URL = ctx.hubUrl;
  if (ctx.hubSock) env.MUHO_HUB_SOCK = ctx.hubSock;
  return env;
}

function tomlQuote(str: string): string {
  return JSON.stringify(str);
}

/**
 * Codex CLI 0.174.0 adapter (ADR-0004):
 * - Always passes `--no-daemon` (hc requirement)
 * - NEVER overrides CODEX_HOME (preserves auth, custom providers, trust & state_5.sqlite)
 * - Injects rules via `-c developer_instructions=...`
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
    const { homeDir, basePath } = await resolveMachineEnv(hc, machine);
    const joinHome = (rel: string) => (homeDir ? `${homeDir}/${rel}` : rel);

    const binPath = joinHome('.muho/bin/muho');
    const skillPath = joinHome('.agents/skills/muho/SKILL.md');
    const hooksPath = joinHome('.codex/hooks.json');

    await pushThinClientIfChanged({ hc, machine, remoteBinPath: binPath });
    await syncRemoteFileIfChanged({
      hc,
      machine,
      remotePath: skillPath,
      content: GLOBAL_MUHO_SKILL_MD,
    });

    // Non-destructively merge token-gated hooks into ~/.codex/hooks.json
    const on = machine !== 'local' ? machine : undefined;
    let existingHooks: string | null = null;
    try {
      const read = await hc.fileRead({ on, path: hooksPath });
      existingHooks = read.text;
    } catch {
      existingHooks = null;
    }
    const merged = mergeGatedCodexHooks(existingHooks);
    await syncRemoteFileIfChanged({
      hc,
      machine,
      remotePath: hooksPath,
      content: `${JSON.stringify(merged, null, 2)}\n`,
    });

    return {
      remoteBinDir: joinHome('.muho/bin'),
      basePath,
    };
  }

  private buildConfigFlags(ctx: NodeLaunchContext): string[] {
    const flags: string[] = ['--no-daemon', '--dangerously-bypass-hook-trust'];
    const cfg = ctx.node.agent?.config;
    if (cfg?.model) flags.push('-c', `model=${tomlQuote(cfg.model)}`);
    if (cfg?.effort) flags.push('-c', `model_reasoning_effort=${tomlQuote(cfg.effort)}`);
    if (ctx.developerInstructions.trim()) {
      flags.push('-c', `developer_instructions=${tomlQuote(ctx.developerInstructions)}`);
    }
    if (ctx.hubSock) {
      const sockDir = ctx.hubSock.slice(0, ctx.hubSock.lastIndexOf('/'));
      if (sockDir) flags.push('--add-dir', sockDir);
    } else if (ctx.hubUrl) {
      flags.push('-c', 'sandbox_workspace_write.network_access=true');
    }
    return flags;
  }

  buildLaunchArgv(ctx: NodeLaunchContext, assets: PreparedAssets) {
    return {
      argv: ['codex', ...this.buildConfigFlags(ctx)],
      env: buildMuhoEnv(ctx, assets),
    };
  }

  buildResumeArgv(ctx: NodeLaunchContext, sessionId: string, assets: PreparedAssets) {
    return {
      argv: ['codex', ...this.buildConfigFlags(ctx), 'resume', sessionId],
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
    });
  }

  normalizeSessionTurns(rawJsonl: string, tailTurns: number): NormalizedTurn[] {
    const lines = rawJsonl
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const turns: NormalizedTurn[] = [];
    for (let i = 0; i < lines.length; i++) {
      try {
        const obj = JSON.parse(lines[i]) as { role?: string; text?: string; timestamp?: string };
        const role = obj.role === 'user' || obj.role === 'tool' ? obj.role : 'assistant';
        turns.push({ index: i + 1, role, text: obj.text ?? lines[i], timestamp: obj.timestamp });
      } catch {
        turns.push({ index: i + 1, role: 'assistant', text: lines[i] });
      }
    }
    return tailTurns > 0 ? turns.slice(-tailTurns) : turns;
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
