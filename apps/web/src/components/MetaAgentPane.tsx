import React, { useMemo, useState } from 'react';
import {
  Sparkles,
  Columns2,
  Send,
  FileCode2,
  Terminal as TerminalIcon,
  Copy,
  Check,
  RefreshCw,
  GitBranch,
  UploadCloud,
} from 'lucide-react';
import { Mission, MuhoNode, TerminalLine, ThemeId } from '../types/muho';
import { XtermCanvas } from './XtermCanvas';

interface MetaAgentPaneProps {
  mission: Mission;
  theme: ThemeId;
  liveMode?: boolean;
  splitTopology: boolean;
  onToggleSplitTopology: () => void;
  onRunMetaPrompt: (prompt: string) => void;
  onOpenMissionTree: () => void;
  onOpenSpawnModal?: () => void;
}

export function buildDefaultMetaLines(mission: Mission): TerminalLine[] {
  const workingCount = mission.nodes.filter((n) => n.status === 'working').length;
  const doneCount = mission.nodes.filter((n) => n.status === 'done').length;
  const blockedCount = mission.nodes.filter(
    (n) => n.status === 'blocked' || n.status === 'need_human'
  ).length;

  return [
    {
      id: `meta-init-1-${mission.id}`,
      time: '14:15:00',
      kind: 'muho',
      text: `[meta-codex] 已绑定控制面上下文：.muho/missions/${mission.id}/mission.yaml`,
    },
    {
      id: `meta-init-2-${mission.id}`,
      time: '14:15:02',
      kind: 'tool',
      text: `▸ muho status ${mission.id} --json  →  ${mission.nodes.length} nodes (${workingCount} working · ${doneCount} done · ${blockedCount} attention)`,
    },
    {
      id: `meta-init-3-${mission.id}`,
      time: '14:15:03',
      kind: 'agent',
      text: `我是当前 Mission (${mission.id}) 的 Meta-Agent (Codex)。你可以直接用自然语言让我调整拓扑、新增/重启节点、执行 muho reconcile 或同步 AGENTS.md。`,
    },
  ];
}

export const MetaAgentPane: React.FC<MetaAgentPaneProps> = ({
  mission,
  theme,
  liveMode = false,
  splitTopology,
  onToggleSplitTopology,
  onRunMetaPrompt,
  onOpenMissionTree,
  onOpenSpawnModal,
}) => {
  const [input, setInput] = useState('');
  const [copiedCmd, setCopiedCmd] = useState(false);

  const metaSessionId = mission.metaAgent?.sessionId ?? `cdx_meta_${mission.id.slice(0, 6)}`;
  const metaModel = mission.metaAgent?.model ?? 'gpt-5-codex';
  const metaEffort = mission.metaAgent?.effort ?? 'high';
  const lines = useMemo(
    () => mission.metaAgent?.terminalLines ?? buildDefaultMetaLines(mission),
    [mission]
  );

  // Synthetic MuhoNode descriptor for Demo XtermCanvas
  const syntheticNode = useMemo<MuhoNode>(
    () => ({
      id: `meta:${mission.id}`,
      description: `Mission ${mission.id} 拓扑与控制面管理`,
      parent: null,
      hc: {
        machine: 'local',
        space: mission.id,
        tag: 'meta',
        paneId: 't0',
      },
      workspace: {
        path: `~/.muho/missions/${mission.id}`,
        effectivePath: `~/.muho/missions/${mission.id}`,
        isolation: 'none',
        description: 'Mission 控制目录（mission.yaml / AGENTS.md / shared/）',
      },
      agent: {
        client: 'codex',
        sessionId: metaSessionId,
        role: 'Mission Meta-Agent · 经 muho CLI 管理节点拓扑、worktree、Reconcile 与规则同步',
        config: {
          model: metaModel,
          effort: metaEffort,
        },
      },
      status: mission.metaAgent?.status ?? 'idle',
      reconcileState: 'synced',
      queuedMessages: [],
      terminalLines: lines,
      sessionMirror: [],
    }),
    [mission.id, mission.metaAgent?.status, metaSessionId, metaModel, metaEffort, lines]
  );

  const launchCmd = `cd ~/.muho/missions/${mission.id} && codex`;
  const copyLaunchCmd = () => {
    navigator.clipboard?.writeText(launchCmd);
    setCopiedCmd(true);
    window.setTimeout(() => setCopiedCmd(false), 1500);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed) return;
    onRunMetaPrompt(trimmed);
    setInput('');
  };

  return (
    <div className="flex h-full flex-col min-h-0 bg-canvas p-2">
      <div className="flex flex-1 min-h-0 flex-col rounded-xl border border-hairline bg-herdr-pane shadow-2xs overflow-hidden">
        {/* Meta Session Sub-header */}
        <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-hairline px-3 bg-surface">
          <div className="flex items-center gap-2 min-w-0">
            <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-accent shrink-0">
              <Sparkles className="h-3.5 w-3.5" />
              <span>{liveMode ? 'External Operator' : 'Meta · Codex'}</span>
            </span>
            <span className="truncate font-mono-code text-[11.5px] text-secondary">
              ~/.muho/missions/{mission.id}
            </span>
            <span className="hidden md:inline-flex items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 font-mono-code text-[10px] font-medium text-accent shrink-0">
              {mission.nodes.length} 节点
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={onToggleSplitTopology}
              title={splitTopology ? '退出分屏' : '左右分屏预览实时拓扑'}
              className={`inline-flex h-6 items-center gap-1.5 rounded-md border px-2 text-[11px] font-medium transition-colors cursor-pointer ${
                splitTopology
                  ? 'border-accent bg-accent-soft text-accent'
                  : 'border-hairline bg-surface text-secondary hover:bg-elevated hover:text-primary'
              }`}
            >
              <Columns2 className="h-3 w-3" />
              <span>分屏拓扑</span>
            </button>

            <button
              type="button"
              onClick={onOpenMissionTree}
              title="查看 mission.yaml 与 AGENTS.md"
              className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
            >
              <FileCode2 className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">mission.yaml</span>
            </button>
          </div>
        </div>

        {liveMode ? (
          /* Honest Live External Operator Panel — zero fake client state, wired to real Daemon operations */
          <div className="flex-1 min-h-0 overflow-y-auto p-5 bg-canvas space-y-4">
            <div className="rounded-xl border border-hairline bg-surface p-4 space-y-3">
              <div>
                <h3 className="text-[13.5px] font-semibold text-primary">
                  外部操控端（External Operator / Meta-Agent）
                </h3>
                <p className="mt-1 text-[12px] text-secondary leading-relaxed">
                  按 Muho v1.0 架构，在本机任意终端进入 Mission 目录启动你常用的 Agent（如 Codex / Claude Code），它将自动通过{' '}
                  <code className="font-mono-code text-primary">cwd</code> 识别当前 Mission，并用{' '}
                  <code className="font-mono-code text-primary">muho</code> Group A 命令管理拓扑、看板与跨机节点。
                </p>
              </div>

              <div className="flex items-center justify-between gap-2 rounded-lg border border-hairline bg-elevated/55 px-3 py-2 font-mono-code text-[12px]">
                <span className="truncate text-primary">$ {launchCmd}</span>
                <button
                  type="button"
                  onClick={copyLaunchCmd}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-hairline bg-surface px-2 py-1 text-[11px] text-secondary hover:text-primary cursor-pointer"
                >
                  {copiedCmd ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-500" />
                      已复制
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      复制启动命令
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Direct real Daemon control actions */}
            <div className="rounded-xl border border-hairline bg-surface p-4 space-y-3">
              <div className="text-[12px] font-semibold text-primary">
                直接执行真实控制面动作
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <button
                  type="button"
                  onClick={() => onOpenSpawnModal?.()}
                  className="flex items-center gap-2 rounded-lg border border-hairline bg-canvas px-3 py-2.5 text-left hover:border-accent hover:bg-elevated/50 transition-colors cursor-pointer"
                >
                  <GitBranch className="h-4 w-4 text-accent shrink-0" />
                  <div>
                    <div className="text-[12px] font-medium text-primary">派生新节点</div>
                    <div className="text-[10.5px] text-muted">写入 mission.yaml 并启动</div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => onRunMetaPrompt('reconcile')}
                  className="flex items-center gap-2 rounded-lg border border-hairline bg-canvas px-3 py-2.5 text-left hover:border-accent hover:bg-elevated/50 transition-colors cursor-pointer"
                >
                  <RefreshCw className="h-4 w-4 text-amber-500 shrink-0" />
                  <div>
                    <div className="text-[12px] font-medium text-primary">执行 Reconcile</div>
                    <div className="text-[10.5px] text-muted">对齐 mission.yaml 与 hc</div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => onRunMetaPrompt('sync')}
                  className="flex items-center gap-2 rounded-lg border border-hairline bg-canvas px-3 py-2.5 text-left hover:border-accent hover:bg-elevated/50 transition-colors cursor-pointer"
                >
                  <UploadCloud className="h-4 w-4 text-emerald-500 shrink-0" />
                  <div>
                    <div className="text-[12px] font-medium text-primary">同步 AGENTS.md</div>
                    <div className="text-[10.5px] text-muted">推送规则与 Skill 至远端</div>
                  </div>
                </button>
              </div>
            </div>

            {/* Live Node Summary */}
            <div className="rounded-xl border border-hairline bg-surface p-4 space-y-2">
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-semibold text-primary">当前受管拓扑快照</span>
                <span className="font-mono-code text-[11px] text-muted">
                  muho status {mission.id}
                </span>
              </div>
              <div className="space-y-1 font-mono-code text-[11.5px]">
                {mission.nodes.map((n) => (
                  <div
                    key={n.id}
                    className="flex items-center justify-between rounded-lg border border-hairline bg-canvas px-3 py-1.5"
                  >
                    <span className="text-primary font-medium">{n.id}</span>
                    <span className="text-secondary">
                      {n.hc.machine} · {n.hc.tag}/{n.hc.paneId ?? '—'} ·{' '}
                      <span className="text-primary">{n.status}</span> ({n.reconcileState})
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <>
            {/* Demo xterm.js Codex Meta-Agent Canvas */}
            <div className="relative flex-1 min-h-0 flex flex-col bg-herdr-pane">
              <XtermCanvas
                node={syntheticNode}
                theme={theme}
                bannerSubtitle={`Mission Meta-Agent (Demo) · 经 muho CLI 管理 ${mission.id} 拓扑`}
                onSubmitInput={(text) => onRunMetaPrompt(text)}
              />
            </div>

            {/* Clean Bottom Prompt Bar + Quick Prompts (Demo mode) */}
            <form
              onSubmit={handleSubmit}
              className="shrink-0 border-t border-hairline bg-surface px-3 py-2 space-y-1.5"
            >
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                <span className="inline-flex items-center gap-1 text-[10.5px] text-muted shrink-0">
                  <TerminalIcon className="h-3 w-3" />
                  快捷指令
                </span>
                {[
                  { label: '检查拓扑状态', prompt: '检查当前拓扑状态 (muho status)' },
                  { label: '新增实验节点', prompt: '在 exp_manager 下新增一个 gpu2 节点跑 R4 敏感性实验' },
                  { label: '对齐漂移节点', prompt: '执行 muho reconcile 对齐拓扑' },
                  { label: '同步 AGENTS.md', prompt: '同步最新 AGENTS.md 到所有活跃节点' },
                ].map((chip) => (
                  <button
                    key={chip.label}
                    type="button"
                    onClick={() => onRunMetaPrompt(chip.prompt)}
                    className="shrink-0 rounded-full border border-hairline bg-canvas px-2.5 py-0.5 text-[10.5px] text-secondary hover:border-accent hover:text-primary transition-colors cursor-pointer"
                  >
                    {chip.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <input
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder={`让 Meta Codex 管理 ${mission.id} 的拓扑、增删节点或同步规则…`}
                  className="flex-1 min-w-0 rounded-lg border border-hairline bg-canvas px-3 py-1.5 text-[12px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={!input.trim()}
                  title="发送给 Meta Codex"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent hover:opacity-90 disabled:opacity-35 cursor-pointer"
                >
                  <Send className="h-3.5 w-3.5" />
                </button>
              </div>
            </form>
          </>
        )}
      </div>
    </div>
  );
};
