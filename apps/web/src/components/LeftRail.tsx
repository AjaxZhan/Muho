import React from 'react';
import {
  Layers,
  Bell,
  Kanban,
  FileDiff,
  ScrollText,
  FileCode2,
  BookOpen,
  Search,
  Plus,
  PanelLeftClose,
  PanelLeftOpen,
  Sparkles,
} from 'lucide-react';
import { ConsoleTab, Mission, MuhoNode, ThemeId } from '../types/muho';
import { shortHost, StatusDot } from './StatusBadge';
import { ThemePicker } from './ThemePicker';

interface LeftRailProps {
  missions: Mission[];
  activeView: 'overview' | 'console';
  activeTab: ConsoleTab;
  activeMissionId: string;
  activePane: 'topology' | 'meta' | string;
  theme: ThemeId;
  collapsed: boolean;
  openInboxCount: number;
  onToggleCollapse: () => void;
  onSelectOverview: () => void;
  onSelectMission: (missionId: string) => void;
  onSelectTab: (tab: ConsoleTab) => void;
  onSelectMeta: () => void;
  onSelectNode: (nodeId: string) => void;
  onOpenInbox: () => void;
  onOpenMissionTree: () => void;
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

function missionInitials(id: string): string {
  const clean = id.replace(/[^a-zA-Z0-9]/g, '');
  return (clean.slice(0, 2) || 'MU').toUpperCase();
}

export const LeftRail: React.FC<LeftRailProps> = ({
  missions,
  activeView,
  activeTab,
  activeMissionId,
  activePane,
  theme,
  collapsed,
  openInboxCount,
  onToggleCollapse,
  onSelectOverview,
  onSelectMission,
  onSelectTab,
  onSelectMeta,
  onSelectNode,
  onOpenInbox,
  onOpenMissionTree,
  onOpenWizard,
  onOpenAgentGuide,
  onOpenCommandPalette,
  onChangeTheme,
}) => {
  const hasMission = missions.length > 0 && Boolean(activeMissionId);

  return (
    <div className="flex h-full shrink-0 select-none">
      {/* Far-left 44px Orca-style Activity Icon Bar */}
      <nav className="flex w-[44px] shrink-0 flex-col items-center justify-between border-r border-hairline bg-activity py-2.5">
        <div className="flex flex-col items-center gap-1.5">
          {/* App / Workspace */}
          <button
            type="button"
            onClick={onSelectOverview}
            title="全部 Missions"
            className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors cursor-pointer ${
              activeView === 'overview'
                ? 'bg-elevated text-primary'
                : 'text-secondary hover:bg-elevated/70 hover:text-primary'
            }`}
          >
            <Layers className="h-[17px] w-[17px]" />
          </button>

          {/* Priority Inbox */}
          <button
            type="button"
            disabled={!hasMission}
            onClick={onOpenInbox}
            title="Priority Inbox (I)"
            className="relative flex h-8 w-8 items-center justify-center rounded-lg text-secondary hover:bg-elevated/70 hover:text-primary disabled:opacity-35 transition-colors cursor-pointer"
          >
            <Bell className="h-[17px] w-[17px]" />
            {openInboxCount > 0 && (
              <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-[var(--bg-activity)]" />
            )}
          </button>

          <div className="my-1 h-px w-5 bg-[var(--border-hairline)]" />

          {/* Mission Views */}
          <button
            type="button"
            disabled={!hasMission}
            onClick={() => onSelectTab('kanban')}
            title="看板 (2)"
            className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors cursor-pointer disabled:opacity-35 ${
              activeView === 'console' && activeTab === 'kanban'
                ? 'bg-elevated text-primary'
                : 'text-secondary hover:bg-elevated/70 hover:text-primary'
            }`}
          >
            <Kanban className="h-[17px] w-[17px]" />
          </button>

          <button
            type="button"
            disabled={!hasMission}
            onClick={() => onSelectTab('diff')}
            title="代码改动 (3)"
            className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors cursor-pointer disabled:opacity-35 ${
              activeView === 'console' && activeTab === 'diff'
                ? 'bg-elevated text-primary'
                : 'text-secondary hover:bg-elevated/70 hover:text-primary'
            }`}
          >
            <FileDiff className="h-[17px] w-[17px]" />
          </button>

          <button
            type="button"
            disabled={!hasMission}
            onClick={() => onSelectTab('audit')}
            title="通信审计 (4)"
            className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors cursor-pointer disabled:opacity-35 ${
              activeView === 'console' && activeTab === 'audit'
                ? 'bg-elevated text-primary'
                : 'text-secondary hover:bg-elevated/70 hover:text-primary'
            }`}
          >
            <ScrollText className="h-[17px] w-[17px]" />
          </button>

          <button
            type="button"
            disabled={!hasMission}
            onClick={onOpenMissionTree}
            title=".muho 控制树 (M)"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-secondary hover:bg-elevated/70 hover:text-primary disabled:opacity-35 transition-colors cursor-pointer"
          >
            <FileCode2 className="h-[17px] w-[17px]" />
          </button>
        </div>

        {/* Bottom utility icons */}
        <div className="flex flex-col items-center gap-1.5">
          {collapsed && (
            <button
              type="button"
              onClick={onToggleCollapse}
              title="展开侧边栏"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
            >
              <PanelLeftOpen className="h-[16px] w-[16px]" />
            </button>
          )}
          <button
            type="button"
            onClick={onOpenAgentGuide}
            title="在 Agent 客户端中使用 Muho"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
          >
            <BookOpen className="h-[16px] w-[16px]" />
          </button>
          <ThemePicker
            theme={theme}
            onChange={onChangeTheme}
            align="left"
            direction="up"
            compact
          />
        </div>
      </nav>

      {/* Collapsible 238px Orca-style Project & Node Sidebar */}
      {!collapsed && (
        <aside className="flex h-full w-[238px] shrink-0 flex-col border-r border-hairline bg-rail">
          {/* Top Brand Header (40px) */}
          <div className="flex h-10 shrink-0 items-center justify-between px-3">
            <button
              type="button"
              onClick={onSelectOverview}
              className="flex items-center gap-2 text-left cursor-pointer"
            >
              <span className="text-[13.5px] font-semibold tracking-tight text-primary">
                Muho
              </span>
            </button>
            <button
              type="button"
              onClick={onToggleCollapse}
              title="收起侧边栏"
              className="flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
            >
              <PanelLeftClose className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Orca-style Rounded Search Pill */}
          <div className="px-2.5 pb-2.5">
            <button
              type="button"
              onClick={onOpenCommandPalette}
              className="flex h-8 w-full items-center justify-between rounded-lg bg-elevated/85 px-2.5 text-[12.5px] text-muted hover:bg-elevated hover:text-secondary transition-colors cursor-pointer"
            >
              <span className="inline-flex items-center gap-2">
                <Search className="h-3.5 w-3.5" />
                <span>搜索</span>
              </span>
              <span className="font-mono-code text-[10.5px] text-muted">⌘K</span>
            </button>
          </div>

          {/* Missions & Node Tree */}
          <div className="flex-1 overflow-y-auto px-2 pb-3">
            <div className="flex items-center justify-between px-2 py-1.5">
              <span className="text-[12px] font-medium text-secondary">Missions</span>
              <button
                type="button"
                onClick={onOpenWizard}
                title="新建 Mission (⌘N)"
                className="flex h-5 w-5 items-center justify-center rounded-md text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>

            {missions.length === 0 ? (
              <div className="px-2 py-4 text-[12px] text-muted">
                暂无 Mission，点击右上角 + 创建
              </div>
            ) : (
              <div className="space-y-1">
                {missions.map((mission) => {
                  const isSelected = activeView === 'console' && activeMissionId === mission.id;
                  const treeItems = isSelected ? flattenTreeWithDepth(mission.nodes) : [];
                  const pendingCount = mission.inboxItems.filter((i) => !i.resolved).length;

                  return (
                    <div key={mission.id} className="space-y-0.5">
                      <button
                        type="button"
                        onClick={() => onSelectMission(mission.id)}
                        className={`group flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-elevated text-primary font-medium'
                            : 'text-secondary hover:bg-elevated/60 hover:text-primary'
                        }`}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] bg-subtle text-[10px] font-semibold text-primary">
                            {missionInitials(mission.id)}
                          </span>
                          <span className="truncate text-[13px]">{mission.id}</span>
                        </span>

                        {pendingCount > 0 ? (
                          <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500/20 px-1 text-[10.5px] font-semibold text-amber-700 dark:text-amber-300">
                            {pendingCount}
                          </span>
                        ) : (
                          <span className="text-[11.5px] text-muted">{mission.nodes.length}</span>
                        )}
                      </button>

                      {/* Clean Orca-style workspace/node tree under active Mission */}
                      {isSelected && (
                        <div className="pl-2 pt-0.5 pb-1.5 space-y-0.5">
                          {treeItems.map(({ node, depth }) => {
                            const activeNode =
                              activeTab === 'topology' && activePane === node.id;
                            return (
                              <button
                                key={node.id}
                                type="button"
                                onClick={() => onSelectNode(node.id)}
                                style={{ paddingLeft: `${10 + depth * 12}px` }}
                                title={`${node.id} · ${node.hc.machine} (${node.status})`}
                                className={`group flex w-full items-center justify-between gap-2 rounded-lg pr-2 py-1.5 text-left transition-colors cursor-pointer ${
                                  activeNode
                                    ? 'bg-surface text-primary font-medium shadow-[0_1px_2px_rgba(0,0,0,0.04)]'
                                    : 'text-secondary hover:bg-elevated/60 hover:text-primary'
                                }`}
                              >
                                <span className="flex items-center gap-2 min-w-0">
                                  <StatusDot status={node.status} size="sm" />
                                  <span className="truncate text-[12.5px]">{node.id}</span>
                                </span>
                                <span className="text-[11px] text-muted shrink-0">
                                  {shortHost(node.hc.machine)}
                                </span>
                              </button>
                            );
                          })}

                          <button
                            type="button"
                            onClick={onSelectMeta}
                            className={`flex w-full items-center justify-between gap-2 rounded-lg pl-2.5 pr-2 py-1.5 text-left transition-colors cursor-pointer ${
                              activeTab === 'topology' && activePane === 'meta'
                                ? 'bg-surface text-primary font-medium shadow-[0_1px_2px_rgba(0,0,0,0.04)]'
                                : 'text-muted hover:bg-elevated/60 hover:text-primary'
                            }`}
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              <Sparkles className="h-3 w-3 shrink-0" />
                              <span className="truncate text-[12px]">外部操控端</span>
                            </span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </aside>
      )}
    </div>
  );
};
