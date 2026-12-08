import React, { useMemo, useState } from 'react';
import {
  Sparkles,
  Columns2,
  Send,
  FileCode2,
  Terminal as TerminalIcon,
} from 'lucide-react';
import { Mission, MuhoNode, TerminalLine, ThemeId } from '../types/muho';
import { XtermCanvas } from './XtermCanvas';

interface MetaAgentPaneProps {
  mission: Mission;
  theme: ThemeId;
  splitTopology: boolean;
  onToggleSplitTopology: () => void;
  onRunMetaPrompt: (prompt: string) => void;
  onOpenMissionTree: () => void;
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
  splitTopology,
  onToggleSplitTopology,
  onRunMetaPrompt,
  onOpenMissionTree,
}) => {
  const [input, setInput] = useState('');

  const metaSessionId = mission.metaAgent?.sessionId ?? `cdx_meta_${mission.id.slice(0, 6)}`;
  const metaModel = mission.metaAgent?.model ?? 'gpt-5-codex';
  const metaEffort = mission.metaAgent?.effort ?? 'high';
  const lines = useMemo(
    () => mission.metaAgent?.terminalLines ?? buildDefaultMetaLines(mission),
    [mission]
  );

  // Synthetic MuhoNode descriptor for XtermCanvas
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
        {/* Crisp Herdr Meta Session Sub-header */}
        <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-hairline px-3 bg-surface">
          <div className="flex items-center gap-2 min-w-0">
            <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-accent shrink-0">
              <Sparkles className="h-3.5 w-3.5" />
              <span>Meta · Codex</span>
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
              title={splitTopology ? '退出分屏，全幅显示 Meta Codex' : '左右分屏预览实时拓扑'}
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

        {/* Real xterm.js Codex Meta-Agent Canvas */}
        <div className="relative flex-1 min-h-0 flex flex-col bg-herdr-pane">
          <XtermCanvas
            node={syntheticNode}
            theme={theme}
            bannerSubtitle={`Mission Meta-Agent · 经 muho CLI 管理 ${mission.id} 拓扑`}
            onSubmitInput={(text) => onRunMetaPrompt(text)}
          />
        </div>

        {/* Clean Bottom Prompt Bar + 3 Whisper-Quiet Quick Prompts */}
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
      </div>
    </div>
  );
};
