import React, { useEffect, useRef, useState } from 'react';
import {
  GitFork,
  Kanban,
  FileDiff,
  ScrollText,
  ChevronDown,
  PowerOff,
  Tag,
  WifiOff,
  AlertTriangle,
  Inbox,
  FileCode2,
  SlidersHorizontal,
  Archive,
  Sparkles,
  Pause,
  Play,
  BookMarked,
} from 'lucide-react';
import { ConsoleTab, Mission } from '../types/muho';
import { computeMissionReconcileIssues } from '../utils/missionYaml';

export type DriftScenario = 'stopped' | 'drifted' | 'machine_offline';

interface ConsoleHeaderProps {
  mission: Mission;
  activeTab: ConsoleTab;
  liveMode?: boolean;
  onOpenInbox?: () => void;
  onEditMission?: () => void;
  onOpenArchives?: () => void;
  onOpenMissionTree: () => void;
  operatorDrawerOpen?: boolean;
  onToggleOperatorDrawer?: () => void;
  glossaryDrawerOpen?: boolean;
  glossaryBasketCount?: number;
  glossaryExplaining?: boolean;
  onToggleGlossaryDrawer?: () => void;
  onToggleScheduler?: () => void;
  togglingScheduler?: boolean;
  onChangeTab: (tab: ConsoleTab) => void;
  onSimulateDrift: (scenario: DriftScenario) => void;
  onOpenReconcileModal: () => void;
}

export const ConsoleHeader: React.FC<ConsoleHeaderProps> = ({
  mission,
  activeTab,
  liveMode = false,
  onOpenInbox,
  onEditMission,
  onOpenArchives,
  onOpenMissionTree,
  operatorDrawerOpen = false,
  onToggleOperatorDrawer,
  glossaryDrawerOpen = false,
  glossaryBasketCount = 0,
  glossaryExplaining = false,
  onToggleGlossaryDrawer,
  onToggleScheduler,
  togglingScheduler = false,
  onChangeTab,
  onSimulateDrift,
  onOpenReconcileModal,
}) => {
  const [simMenuOpen, setSimMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!simMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setSimMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [simMenuOpen]);

  const totalDiffFiles = mission.nodes.reduce(
    (sum, n) => sum + (n.diffs?.lastTurn.length ?? 0),
    0
  );
  const reconcileIssues = computeMissionReconcileIssues(mission.nodes);
  const hasOffline = reconcileIssues.some((i) => i.state === 'machine_offline');
  const openInboxCount = mission.inboxItems.filter((i) => !i.resolved).length;

  const tabs: {
    id: ConsoleTab;
    label: string;
    shortcut: string;
    icon: React.ReactNode;
    count: number;
  }[] = [
    {
      id: 'topology',
      label: '工作台',
      shortcut: '1',
      icon: <GitFork className="h-4 w-4" />,
      count: mission.nodes.length,
    },
    {
      id: 'kanban',
      label: '看板',
      shortcut: '2',
      icon: <Kanban className="h-4 w-4" />,
      count: mission.kanbanCards.length,
    },
    {
      id: 'diff',
      label: '改动',
      shortcut: '3',
      icon: <FileDiff className="h-4 w-4" />,
      count: totalDiffFiles,
    },
    {
      id: 'audit',
      label: '通信',
      shortcut: '4',
      icon: <ScrollText className="h-4 w-4" />,
      count: mission.auditEvents.length,
    },
  ];

  return (
    <header
      data-tauri-drag-region
      className="@container/header relative z-20 flex h-12 shrink-0 items-center justify-between gap-2 @[820px]/header:gap-4 border-b border-hairline bg-surface px-3 @[820px]/header:px-5 select-none"
    >
      {/* Left: Mission ID + generous 14px navigation tabs */}
      <div className="flex flex-1 items-center gap-2 @[820px]/header:gap-3.5 min-w-0 h-full overflow-hidden">
        <div className="flex items-center gap-1 @[820px]/header:gap-1.5 min-w-0 shrink-0">
          <span
            title={mission.name}
            className="hidden @[520px]/header:inline truncate text-[15px] font-semibold text-primary max-w-[96px] @[780px]/header:max-w-[150px] @[1040px]/header:max-w-[220px]"
          >
            {mission.id}
          </span>
          {onEditMission && (
            <button
              type="button"
              onClick={onEditMission}
              title="编辑 Mission / 配置自动调度与恢复"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <span className="h-4 w-px bg-[var(--border-hairline)] shrink-0" />

        <nav className="flex items-center h-full gap-0.5 @[860px]/header:gap-1 min-w-0 overflow-x-auto no-scrollbar">
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => onChangeTab(tab.id)}
                title={`${tab.label} (${tab.shortcut})`}
                className={`relative inline-flex h-full shrink-0 items-center gap-1.5 whitespace-nowrap px-2 @[860px]/header:px-3 text-[13.5px] font-medium transition-colors cursor-pointer ${
                  active ? 'text-primary' : 'text-secondary hover:text-primary'
                }`}
              >
                <span
                  className={`hidden @[680px]/header:inline-flex shrink-0 ${
                    active ? 'text-primary' : 'text-muted'
                  }`}
                >
                  {tab.icon}
                </span>
                <span>{tab.label}</span>
                {tab.count > 0 && (
                  <span className="text-[12px] text-muted">{tab.count}</span>
                )}
                {active && (
                  <span
                    style={{ backgroundColor: 'var(--accent)' }}
                    className="absolute inset-x-1.5 @[860px]/header:inset-x-2.5 bottom-0 h-[2px] rounded-full"
                  />
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Right: clean spacious actions */}
      <div className="flex items-center gap-1 @[880px]/header:gap-1.5 shrink-0">
        {onToggleScheduler &&
          (mission.scheduler?.enabled || mission.schedulerStatus?.dispatcherExists) && (
            <button
              type="button"
              disabled={togglingScheduler}
              onClick={onToggleScheduler}
              title={
                mission.scheduler?.enabled
                  ? '自动调度运行中 — 点击立即暂停并取消待投递的调度唤醒消息'
                  : '自动调度已暂停 — 点击恢复看板自动调度'
              }
              className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 @[880px]/header:px-2.5 text-[12.5px] font-medium transition-colors disabled:opacity-50 cursor-pointer ${
                mission.scheduler?.enabled
                  ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20'
                  : 'border border-hairline bg-surface text-muted hover:bg-elevated hover:text-primary'
              }`}
            >
              {mission.scheduler?.enabled ? (
                <>
                  <Pause className="h-3.5 w-3.5 shrink-0" />
                  <span className="hidden @[860px]/header:inline">调度中</span>
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5 shrink-0" />
                  <span className="hidden @[860px]/header:inline">调度已暂停</span>
                </>
              )}
            </button>
          )}

        {reconcileIssues.length > 0 && (() => {
          const onlyStopped = reconcileIssues.every((i) => i.state === 'stopped');
          return (
            <button
              type="button"
              onClick={onOpenReconcileModal}
              title={
                onlyStopped
                  ? '存在已退出节点（点击查看：可按需单独重启或移除）'
                  : '存在拓扑漂移/缺失项（点击查看并执行 Reconcile 对齐）'
              }
              className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 @[880px]/header:px-2.5 text-[13px] font-medium transition-colors cursor-pointer ${
                hasOffline
                  ? 'bg-rose-500/10 text-rose-700 dark:text-rose-300 hover:bg-rose-500/15'
                  : onlyStopped
                    ? 'bg-elevated text-secondary hover:text-primary'
                    : 'bg-amber-500/12 text-amber-800 dark:text-amber-300 hover:bg-amber-500/20'
              }`}
            >
              {onlyStopped ? (
                <PowerOff className="h-3.5 w-3.5 shrink-0 text-muted" />
              ) : (
                <AlertTriangle className="h-4 w-4 shrink-0" />
              )}
              <span className="hidden @[820px]/header:inline">
                {onlyStopped
                  ? `${reconcileIssues.length} 个已退出`
                  : `${reconcileIssues.length} 项待对齐`}
              </span>
              <span className="inline @[820px]/header:hidden font-mono-code text-[11.5px]">
                {reconcileIssues.length}
              </span>
            </button>
          );
        })()}

        {!liveMode && (
          <div ref={menuRef} className="relative">
            <button
              type="button"
              onClick={() => setSimMenuOpen((v) => !v)}
              title="模拟异常"
              className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 @[880px]/header:px-2.5 text-[13px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
            >
              <span className="hidden @[880px]/header:inline">模拟异常</span>
              <span className="inline @[880px]/header:hidden">模拟</span>
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted" />
            </button>

            {simMenuOpen && (
              <div className="absolute right-0 top-full mt-1.5 z-40 w-56 rounded-xl border border-strong bg-surface p-1.5 shadow-xl text-[13px]">
                <button
                  onClick={() => {
                    setSimMenuOpen(false);
                    onSimulateDrift('stopped');
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-primary hover:bg-elevated cursor-pointer"
                >
                  <PowerOff className="h-4 w-4 text-rose-500 shrink-0" />
                  <span>Pane 意外退出</span>
                </button>
                <button
                  onClick={() => {
                    setSimMenuOpen(false);
                    onSimulateDrift('drifted');
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-primary hover:bg-elevated cursor-pointer"
                >
                  <Tag className="h-4 w-4 text-amber-500 shrink-0" />
                  <span>标签热漂移</span>
                </button>
                <button
                  onClick={() => {
                    setSimMenuOpen(false);
                    onSimulateDrift('machine_offline');
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-primary hover:bg-elevated cursor-pointer"
                >
                  <WifiOff className="h-4 w-4 text-rose-500 shrink-0" />
                  <span>远端机器离线</span>
                </button>
              </div>
            )}
          </div>
        )}

        {onOpenInbox && (
          <button
            type="button"
            onClick={onOpenInbox}
            title="Priority Inbox (I)"
            className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 @[880px]/header:px-2.5 text-[13px] font-medium transition-colors cursor-pointer ${
              openInboxCount > 0
                ? 'bg-amber-500/14 text-amber-800 dark:text-amber-300 hover:bg-amber-500/20'
                : 'text-secondary hover:bg-elevated hover:text-primary'
            }`}
          >
            <Inbox className="h-4 w-4 shrink-0" />
            <span className="hidden @[740px]/header:inline">Inbox</span>
            {openInboxCount > 0 && (
              <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-amber-500 px-1 text-[11.5px] font-semibold text-zinc-950">
                {openInboxCount}
              </span>
            )}
          </button>
        )}

        {onOpenArchives && (
          <button
            type="button"
            onClick={onOpenArchives}
            title="会话归档"
            className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 @[960px]/header:px-2.5 text-[13px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
          >
            <Archive className="h-4 w-4 shrink-0" />
            <span className="hidden @[960px]/header:inline">归档</span>
          </button>
        )}

        <button
          type="button"
          onClick={onOpenMissionTree}
          title=".muho 控制树与 AGENTS.md (M)"
          className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 @[960px]/header:px-2.5 font-mono-code text-[12.5px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
        >
          <FileCode2 className="h-4 w-4 shrink-0" />
          <span className="hidden @[960px]/header:inline">.muho</span>
        </button>

        {onToggleOperatorDrawer && (
          <button
            type="button"
            onClick={onToggleOperatorDrawer}
            title="打开/收起右侧全局总控台分屏抽屉 (⌘J)"
            className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 @[880px]/header:px-2.5 text-[13px] font-medium transition-colors cursor-pointer ${
              operatorDrawerOpen
                ? 'bg-accent-soft border border-accent text-primary'
                : 'border border-hairline bg-surface text-secondary hover:bg-elevated hover:text-primary'
            }`}
          >
            <Sparkles
              className={`h-3.5 w-3.5 shrink-0 ${operatorDrawerOpen ? 'text-accent' : 'text-accent/80'}`}
            />
            <span className="hidden @[600px]/header:inline">总控台</span>
          </button>
        )}

        {onToggleGlossaryDrawer && (
          <button
            type="button"
            onClick={onToggleGlossaryDrawer}
            title="打开/收起术语清单与词库抽屉 (⌘⇧L)"
            className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 @[880px]/header:px-2.5 text-[13px] font-medium transition-colors cursor-pointer ${
              glossaryDrawerOpen
                ? 'bg-amber-500/15 border border-amber-500/50 text-amber-800 dark:text-amber-200'
                : glossaryBasketCount > 0
                  ? 'border border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300 hover:bg-amber-500/15'
                  : 'border border-hairline bg-surface text-secondary hover:bg-elevated hover:text-primary'
            }`}
          >
            <BookMarked
              className={`h-3.5 w-3.5 shrink-0 ${glossaryExplaining ? 'animate-pulse text-amber-500' : 'text-amber-500'}`}
            />
            <span className="hidden @[740px]/header:inline">术语</span>
            {glossaryBasketCount > 0 && (
              <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-amber-500 px-1 text-[11px] font-semibold text-zinc-950">
                {glossaryBasketCount}
              </span>
            )}
          </button>
        )}
      </div>
    </header>
  );
};
