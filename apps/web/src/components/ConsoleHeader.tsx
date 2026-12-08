import React, { useEffect, useRef, useState } from 'react';
import {
  GitFork,
  Kanban,
  FileDiff,
  ScrollText,
  FileCode2,
  ChevronDown,
  PowerOff,
  Tag,
  WifiOff,
  AlertTriangle,
  Inbox,
  Radio,
  RefreshCw,
  Copy,
  Check,
  KeyRound,
  Server,
} from 'lucide-react';
import { ConsoleTab, Mission, ThemeId } from '../types/muho';
import { computeMissionReconcileIssues } from '../utils/missionYaml';
import { DaemonHealthResult } from '../api/daemonClient';
import { ThemePicker } from './ThemePicker';

export type DriftScenario = 'stopped' | 'drifted' | 'machine_offline';

interface ConsoleHeaderProps {
  mission: Mission;
  activeTab: ConsoleTab;
  theme: ThemeId;
  liveMode?: boolean;
  daemonHealth?: DaemonHealthResult | null;
  onReconnectDaemon?: (bootstrapCode?: string) => void;
  onOpenInbox?: () => void;
  onChangeTab: (tab: ConsoleTab) => void;
  onChangeTheme: (theme: ThemeId) => void;
  onOpenMissionTree: () => void;
  onSimulateDrift: (scenario: DriftScenario) => void;
  onOpenReconcileModal: () => void;
}

export const ConsoleHeader: React.FC<ConsoleHeaderProps> = ({
  mission,
  activeTab,
  theme,
  liveMode = false,
  daemonHealth = null,
  onReconnectDaemon,
  onOpenInbox,
  onChangeTab,
  onChangeTheme,
  onOpenMissionTree,
  onSimulateDrift,
  onOpenReconcileModal,
}) => {
  const [simMenuOpen, setSimMenuOpen] = useState(false);
  const [connMenuOpen, setConnMenuOpen] = useState(false);
  const [bootstrapDraft, setBootstrapDraft] = useState('');
  const [copiedMachine, setCopiedMachine] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const connRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!simMenuOpen && !connMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setSimMenuOpen(false);
      }
      if (connRef.current && !connRef.current.contains(e.target as Node)) {
        setConnMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [simMenuOpen, connMenuOpen]);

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
      icon: <GitFork className="h-3.5 w-3.5" />,
      count: mission.nodes.length,
    },
    {
      id: 'kanban',
      label: '看板',
      shortcut: '2',
      icon: <Kanban className="h-3.5 w-3.5" />,
      count: mission.kanbanCards.length,
    },
    {
      id: 'diff',
      label: '改动',
      shortcut: '3',
      icon: <FileDiff className="h-3.5 w-3.5" />,
      count: totalDiffFiles,
    },
    {
      id: 'audit',
      label: '通信',
      shortcut: '4',
      icon: <ScrollText className="h-3.5 w-3.5" />,
      count: mission.auditEvents.length,
    },
  ];

  const copyLoginCmd = (machine: string) => {
    navigator.clipboard?.writeText(`hc machine login ${machine}`);
    setCopiedMachine(machine);
    window.setTimeout(() => setCopiedMachine((curr) => (curr === machine ? null : curr)), 1400);
  };

  return (
    <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-hairline bg-surface px-4 select-none">
      {/* Left: Mission ID + hairline divider + 4 crisp 2-char tabs */}
      <div className="flex items-center gap-3 min-w-0 h-full">
        <span
          title={mission.name}
          className="truncate font-mono-code text-[13px] font-semibold text-primary max-w-[170px]"
        >
          {mission.id}
        </span>

        <span className="h-4 w-px bg-[var(--border-hairline)] shrink-0" />

        <nav className="flex items-center h-full gap-0.5">
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => onChangeTab(tab.id)}
                title={`${tab.label} (${tab.shortcut})`}
                className={`relative inline-flex h-full items-center gap-1.5 px-2.5 text-[12.5px] font-medium transition-colors cursor-pointer ${
                  active ? 'text-primary' : 'text-secondary hover:text-primary'
                }`}
              >
                <span className={active ? 'text-accent' : 'text-muted'}>{tab.icon}</span>
                <span>{tab.label}</span>
                <span className="font-mono-code text-[10.5px] text-muted">{tab.count}</span>
                {active && (
                  <span
                    style={{ backgroundColor: 'var(--accent)' }}
                    className="absolute inset-x-2 bottom-0 h-[2px] rounded-t-full"
                  />
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Right: compact quiet controls */}
      <div className="flex items-center gap-1.5 shrink-0">
        {/* Live Daemon vs Demo Mode indicator + Machine Health / Bootstrap Popover */}
        <div ref={connRef} className="relative">
          <button
            type="button"
            onClick={() => setConnMenuOpen((v) => !v)}
            title={
              liveMode
                ? '查看 Muho Central Daemon 与跨机 hc-core 状态'
                : '当前为离线 Demo 模式；点击接入本地 Muho Daemon'
            }
            className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-2 text-[11px] font-medium transition-colors cursor-pointer ${
              liveMode
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/15'
                : 'border-hairline bg-surface text-muted hover:text-primary hover:bg-elevated'
            }`}
          >
            <Radio className={`h-3 w-3 ${liveMode ? 'text-emerald-500' : 'text-muted'}`} />
            <span className="hidden lg:inline">{liveMode ? 'Live' : 'Demo'}</span>
          </button>

          {connMenuOpen && (
            <div className="absolute right-0 top-full mt-1.5 z-40 w-80 rounded-xl border border-strong bg-surface p-3 shadow-xl text-[12px] space-y-3 select-text">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 font-semibold text-primary">
                  <Server className="h-3.5 w-3.5 text-accent" />
                  <span>{liveMode ? 'Muho Central Daemon (Live)' : '离线 Demo 模式'}</span>
                </div>
                {onReconnectDaemon && (
                  <button
                    type="button"
                    onClick={() => {
                      setConnMenuOpen(false);
                      onReconnectDaemon();
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-hairline bg-elevated px-2 py-0.5 text-[11px] text-secondary hover:text-primary cursor-pointer"
                  >
                    <RefreshCw className="h-3 w-3" />
                    刷新
                  </button>
                )}
              </div>

              {liveMode ? (
                <div className="space-y-2">
                  <div className="rounded-lg border border-hairline bg-elevated/45 px-2.5 py-2 font-mono-code text-[11px] text-secondary space-y-0.5">
                    <div>
                      hc-core: <span className="text-primary">{daemonHealth?.hc?.version ?? 'online'}</span>
                    </div>
                    {daemonHealth?.hc && (
                      <div>
                        live panes: <span className="text-primary">{daemonHealth.hc.live}</span> · finished:{' '}
                        <span className="text-primary">{daemonHealth.hc.finished}</span>
                      </div>
                    )}
                  </div>

                  <div className="space-y-1">
                    <div className="text-[10.5px] font-semibold uppercase tracking-wider text-muted">
                      跨机健康状态
                    </div>
                    <div className="flex items-center justify-between rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 font-mono-code text-[11px]">
                      <span className="text-primary">local</span>
                      <span className="text-emerald-600 dark:text-emerald-400">connected</span>
                    </div>
                    {(daemonHealth?.machines ?? []).map((m) => (
                      <div
                        key={m.name}
                        className="flex items-center justify-between gap-2 rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 font-mono-code text-[11px]"
                      >
                        <span className="truncate text-primary">{m.name}</span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span
                            className={
                              m.state === 'connected'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            }
                          >
                            {m.state}
                          </span>
                          {m.state !== 'connected' && (
                            <button
                              type="button"
                              onClick={() => copyLoginCmd(m.name)}
                              title={`复制 hc machine login ${m.name}`}
                              className="inline-flex items-center gap-0.5 rounded border border-hairline bg-surface px-1.5 py-0.5 text-[10px] text-secondary hover:text-primary cursor-pointer"
                            >
                              {copiedMachine === m.name ? (
                                <Check className="h-2.5 w-2.5 text-emerald-500" />
                              ) : (
                                <Copy className="h-2.5 w-2.5" />
                              )}
                              login
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    setConnMenuOpen(false);
                    onReconnectDaemon?.(bootstrapDraft.trim() || undefined);
                    setBootstrapDraft('');
                  }}
                  className="space-y-2.5"
                >
                  <p className="text-[11.5px] text-secondary leading-relaxed">
                    在终端运行 <code className="font-mono-code text-primary">muho serve</code>{' '}
                    后，直接打开打印的一键链接，或粘贴一次性登录码：
                  </p>
                  <div className="flex gap-1.5">
                    <div className="relative flex-1">
                      <KeyRound className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-muted" />
                      <input
                        value={bootstrapDraft}
                        onChange={(e) => setBootstrapDraft(e.target.value)}
                        placeholder="粘贴 bootstrap code（可选）"
                        className="w-full rounded-lg border border-hairline bg-canvas pl-7 pr-2.5 py-1.5 font-mono-code text-[11px] text-primary focus:border-accent focus:outline-none"
                      />
                    </div>
                    <button
                      type="submit"
                      className="rounded-lg bg-accent px-3 py-1.5 text-[11.5px] font-medium hover:opacity-90 cursor-pointer shrink-0"
                    >
                      连接
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}
        </div>

        {/* Priority Inbox quick entry (always 1 click away) */}
        {onOpenInbox && (
          <button
            onClick={onOpenInbox}
            title="打开 Priority Inbox 处理待拍板事项 (I)"
            className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-2 text-[11.5px] font-medium transition-colors cursor-pointer ${
              openInboxCount > 0
                ? 'border-amber-500/45 bg-amber-500/12 text-amber-800 dark:text-amber-300 hover:bg-amber-500/20'
                : 'border-hairline bg-surface text-secondary hover:bg-elevated hover:text-primary'
            }`}
          >
            <Inbox className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Inbox</span>
            {openInboxCount > 0 && (
              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 font-mono-code text-[10px] font-bold text-zinc-950">
                {openInboxCount}
              </span>
            )}
          </button>
        )}

        {/* Sync status pill (+ Demo-only chevron for drift simulation) */}
        <div ref={menuRef} className="relative inline-flex items-center">
          <div
            className={`inline-flex h-7 items-center rounded-lg border text-[11.5px] overflow-hidden ${
              reconcileIssues.length > 0
                ? hasOffline
                  ? 'border-rose-500/40 bg-rose-500/10'
                  : 'border-amber-500/40 bg-amber-500/10'
                : 'border-hairline bg-surface'
            }`}
          >
            <button
              onClick={onOpenReconcileModal}
              title={
                reconcileIssues.length > 0
                  ? '点击打开 Reconcile Dry-Run 预览并对齐'
                  : 'hc-core 拓扑已对齐，点击执行 Dry-Run 检查'
              }
              className="inline-flex h-full items-center gap-1.5 px-2 font-medium hover:bg-elevated/70 transition-colors cursor-pointer"
            >
              {reconcileIssues.length > 0 ? (
                <>
                  <AlertTriangle
                    className={`h-3 w-3 ${
                      hasOffline
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-amber-600 dark:text-amber-400'
                    }`}
                  />
                  <span
                    className={
                      hasOffline
                        ? 'text-rose-700 dark:text-rose-300'
                        : 'text-amber-800 dark:text-amber-300'
                    }
                  >
                    {reconcileIssues.length} 漂移
                  </span>
                </>
              ) : (
                <>
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  <span className="text-secondary">已对齐</span>
                </>
              )}
            </button>

            {!liveMode && (
              <button
                onClick={() => setSimMenuOpen((v) => !v)}
                title="模拟 hc-core 异常场景 (Demo)"
                className="inline-flex h-full items-center border-l border-hairline px-1.5 text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
              >
                <ChevronDown className="h-3 w-3" />
              </button>
            )}
          </div>

          {!liveMode && simMenuOpen && (
            <div className="absolute right-0 top-full mt-1.5 z-40 w-64 rounded-xl border border-strong bg-surface p-1.5 shadow-xl text-[12px]">
              <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted">
                模拟 hc-core 异常 (Demo)
              </div>
              <button
                onClick={() => {
                  setSimMenuOpen(false);
                  onSimulateDrift('stopped');
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-primary hover:bg-elevated cursor-pointer"
              >
                <PowerOff className="h-3.5 w-3.5 text-rose-500 shrink-0" />
                <span>Pane 意外退出 (stopped)</span>
              </button>
              <button
                onClick={() => {
                  setSimMenuOpen(false);
                  onSimulateDrift('drifted');
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-primary hover:bg-elevated cursor-pointer"
              >
                <Tag className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                <span>标签热漂移 (drifted)</span>
              </button>
              <button
                onClick={() => {
                  setSimMenuOpen(false);
                  onSimulateDrift('machine_offline');
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-primary hover:bg-elevated cursor-pointer"
              >
                <WifiOff className="h-3.5 w-3.5 text-rose-500 shrink-0" />
                <span>SSH 过期 (machine_offline)</span>
              </button>
            </div>
          )}
        </div>

        {/* .muho button */}
        <button
          onClick={onOpenMissionTree}
          title="控制树与 AGENTS.md (M)"
          className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-hairline bg-surface px-2 font-mono-code text-[11.5px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
        >
          <FileCode2 className="h-3.5 w-3.5" />
          <span className="hidden md:inline">.muho</span>
        </button>

        {/* 5-Theme Picker */}
        <ThemePicker theme={theme} onChange={onChangeTheme} align="right" />
      </div>
    </header>
  );
};
