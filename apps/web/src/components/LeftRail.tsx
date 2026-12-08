import React from 'react';
import {
  LayoutGrid,
  Plus,
  Layers,
  PanelLeftClose,
  PanelLeftOpen,
  Command,
  Terminal,
  Sparkles,
  BookOpen,
} from 'lucide-react';
import { Mission, MuhoNode, ThemeId } from '../types/muho';
import { shortHost, StatusDot } from './StatusBadge';
import { ThemePicker } from './ThemePicker';

interface LeftRailProps {
  missions: Mission[];
  activeView: 'overview' | 'console';
  activeMissionId: string;
  activePane: 'topology' | 'meta' | string;
  theme: ThemeId;
  liveMode?: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onSelectOverview: () => void;
  onSelectMission: (missionId: string) => void;
  onSelectMeta: () => void;
  onSelectNode: (nodeId: string) => void;
  onOpenWizard: () => void;
  onOpenAgentGuide: () => void;
  onOpenCommandPalette: () => void;
  onChangeTheme: (theme: ThemeId) => void;
}

function flattenTreeWithDepth(nodes: MuhoNode[]): { node: MuhoNode; depth: number }[] {
  const byParent = new Map<string | null, MuhoNode[]>();
  const idSet = new Set(nodes.map((n) => n.id));
  for (const n of nodes) {
    const p = n.parent && idSet.has(n.parent) ? n.parent : null;
    const arr = byParent.get(p) ?? [];
    arr.push(n);
    byParent.set(p, arr);
  }
  const result: { node: MuhoNode; depth: number }[] = [];
  const walk = (parentId: string | null, depth: number) => {
    for (const child of byParent.get(parentId) ?? []) {
      result.push({ node: child, depth });
      walk(child.id, depth + 1);
    }
  };
  walk(null, 0);
  return result;
}

export const LeftRail: React.FC<LeftRailProps> = ({
  missions,
  activeView,
  activeMissionId,
  activePane,
  theme,
  liveMode = false,
  collapsed,
  onToggleCollapse,
  onSelectOverview,
  onSelectMission,
  onSelectMeta,
  onSelectNode,
  onOpenWizard,
  onOpenAgentGuide,
  onOpenCommandPalette,
  onChangeTheme,
}) => {
  return (
    <aside
      className={`flex h-full shrink-0 flex-col border-r border-hairline bg-rail select-none transition-[width] duration-200 ${
        collapsed ? 'w-[56px]' : 'w-[212px]'
      }`}
    >
      {/* Top bar (48px aligned with ConsoleHeader) */}
      <div
        className={`flex h-12 items-center border-b border-hairline ${
          collapsed ? 'justify-center px-1.5' : 'justify-between px-3'
        }`}
      >
        <button
          onClick={onSelectOverview}
          title="Muho 总览"
          className="flex items-center gap-2 text-left cursor-pointer"
        >
          <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-accent shadow-2xs">
            <Layers className="h-3.5 w-3.5 stroke-[2.2]" />
          </div>
          {!collapsed && (
            <span className="text-[13.5px] font-semibold tracking-tight text-primary">
              Muho
            </span>
          )}
        </button>

        {!collapsed && (
          <div className="flex items-center gap-0.5">
            <button
              onClick={onOpenCommandPalette}
              title="快速跳转 (⌘K)"
              className="flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
            >
              <Command className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={onToggleCollapse}
              title="折叠侧栏"
              className="flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
            >
              <PanelLeftClose className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Overview link */}
      <div className={`px-2 pt-2 ${collapsed ? 'flex flex-col items-center gap-1' : 'space-y-0.5'}`}>
        {collapsed && (
          <button
            onClick={onToggleCollapse}
            title="展开侧栏"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-primary cursor-pointer"
          >
            <PanelLeftOpen className="h-3.5 w-3.5" />
          </button>
        )}

        <button
          onClick={onSelectOverview}
          title="总览"
          className={`flex items-center rounded-lg text-[12px] font-medium transition-colors cursor-pointer ${
            collapsed ? 'h-8 w-8 justify-center' : 'w-full gap-2 px-2 py-1.5'
          } ${
            activeView === 'overview'
              ? 'bg-surface text-primary border border-hairline'
              : 'text-secondary hover:bg-elevated hover:text-primary border border-transparent'
          }`}
        >
          <LayoutGrid className="h-3.5 w-3.5 shrink-0" />
          {!collapsed && <span>总览</span>}
        </button>
      </div>

      {/* Missions + Herdr/Orca live Node List under active Mission */}
      <div className="flex-1 overflow-y-auto px-2 py-2.5 space-y-1">
        {!collapsed && (
          <div className="flex items-center justify-between px-2 pb-1">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted">
              Missions
            </span>
            <button
              onClick={onOpenWizard}
              title="新建 Mission"
              className="flex h-5 w-5 items-center justify-center rounded text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <div className={`space-y-0.5 ${collapsed ? 'flex flex-col items-center' : ''}`}>
          {missions.map((mission) => {
            const isSelected = activeView === 'console' && activeMissionId === mission.id;
            const hasWorking = mission.nodes.some((n) => n.status === 'working');
            const hasAttention = mission.nodes.some(
              (n) => n.status === 'blocked' || n.status === 'disconnected'
            );
            const dotClass = hasAttention
              ? 'bg-amber-500'
              : hasWorking
              ? 'bg-sky-500'
              : 'bg-emerald-500';

            if (collapsed) {
              return (
                <button
                  key={mission.id}
                  onClick={() => onSelectMission(mission.id)}
                  title={mission.id}
                  className={`relative flex h-8 w-8 items-center justify-center rounded-lg border font-mono-code text-[10.5px] font-semibold transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-surface border-accent text-primary'
                      : 'border-transparent text-secondary hover:bg-elevated hover:text-primary'
                  }`}
                >
                  {mission.id.slice(0, 2).toUpperCase()}
                  <span className={`absolute top-1 right-1 h-1.5 w-1.5 rounded-full ${dotClass}`} />
                </button>
              );
            }

            const treeItems = isSelected ? flattenTreeWithDepth(mission.nodes) : [];

            return (
              <div key={mission.id} className="space-y-0.5">
                <button
                  onClick={() => onSelectMission(mission.id)}
                  className={`group flex w-full items-center justify-between gap-1.5 rounded-lg px-2 py-1.5 text-left transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-surface text-primary border border-hairline'
                      : 'border border-transparent text-secondary hover:bg-elevated/70 hover:text-primary'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`} />
                    <span className="truncate font-mono-code text-[12px] font-medium">
                      {mission.id}
                    </span>
                  </span>
                </button>

                {/* Herdr Agent-Aware Live Node List under Active Mission */}
                {isSelected && (
                  <div className="pl-2 pt-0.5 pb-1.5 space-y-0.5">
                    {/* Pinned Meta-Agent (Codex) entry */}
                    <button
                      onClick={onSelectMeta}
                      title="Mission Meta-Agent (Codex) — 管理拓扑与节点"
                      className={`group flex w-full items-center justify-between gap-1.5 rounded-md px-2 py-1 text-left transition-colors cursor-pointer ${
                        activePane === 'meta'
                          ? 'bg-surface border border-accent text-primary shadow-2xs font-medium'
                          : 'border border-transparent text-secondary hover:bg-elevated/70 hover:text-primary'
                      }`}
                    >
                      <span className="flex items-center gap-1.5 min-w-0">
                        <Sparkles className="h-3 w-3 shrink-0 text-accent" />
                        <span className="truncate font-mono-code text-[11px]">
                          meta · codex
                        </span>
                      </span>
                      <span className="font-mono-code text-[9.5px] text-muted shrink-0">
                        ctrl
                      </span>
                    </button>

                    <div className="my-1 mx-2 h-px bg-[var(--border-hairline)]" />

                    {treeItems.map(({ node, depth }) => {
                      const activeNode = activePane === node.id;
                      return (
                        <button
                          key={node.id}
                          onClick={() => onSelectNode(node.id)}
                          style={{ paddingLeft: `${8 + depth * 10}px` }}
                          title={`${node.id} · ${node.hc.machine} (${node.status}) — 点击打开受管终端`}
                          className={`group flex w-full items-center justify-between gap-1.5 rounded-md pr-2 py-1 text-left transition-colors cursor-pointer ${
                            activeNode
                              ? 'bg-surface border border-hairline text-primary shadow-2xs font-medium'
                              : 'border border-transparent text-secondary hover:bg-elevated/70 hover:text-primary'
                          }`}
                        >
                          <span className="flex items-center gap-1.5 min-w-0">
                            <StatusDot status={node.status} size="sm" />
                            <span className="truncate font-mono-code text-[11px]">
                              {node.id}
                            </span>
                            {node.agent === null && (
                              <Terminal className="h-2.5 w-2.5 shrink-0 text-violet-500" />
                            )}
                          </span>
                          <span className="font-mono-code text-[9.5px] text-muted shrink-0">
                            {shortHost(node.hc.machine)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Ultra-quiet 1-line footer */}
      <div
        className={`flex items-center border-t border-hairline px-2.5 py-2 ${
          collapsed ? 'flex-col gap-1.5' : 'justify-between'
        }`}
      >
        {!collapsed ? (
          <>
            <span className="inline-flex items-center gap-1.5 font-mono-code text-[10.5px] text-muted">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  liveMode ? 'bg-emerald-500' : 'bg-zinc-400'
                }`}
              />
              {liveMode ? 'hc · live' : 'demo · offline'}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={onOpenAgentGuide}
                title="在 Agent 客户端中使用 Muho"
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-hairline bg-surface text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
              >
                <BookOpen className="h-3.5 w-3.5" />
              </button>
              <ThemePicker
                theme={theme}
                onChange={onChangeTheme}
                align="left"
                direction="up"
                compact
              />
              <button
                onClick={onOpenWizard}
                title="新建 Mission"
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-hairline bg-surface text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={onOpenAgentGuide}
              title="在 Agent 客户端中使用 Muho"
              className="flex h-7 w-7 items-center justify-center rounded-lg border border-hairline bg-surface text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
            >
              <BookOpen className="h-3.5 w-3.5" />
            </button>
            <ThemePicker
              theme={theme}
              onChange={onChangeTheme}
              align="left"
              direction="up"
              compact
            />
            <button
              onClick={onOpenWizard}
              title="新建 Mission"
              className="flex h-7 w-7 items-center justify-center rounded-lg border border-hairline bg-surface text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </>
        )}
      </div>
    </aside>
  );
};
