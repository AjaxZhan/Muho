import React from 'react';
import { Plus, ArrowRight, AlertTriangle, Radio, RefreshCw, GitFork, Sparkles, BookOpen } from 'lucide-react';
import { Mission, ThemeId } from '../types/muho';
import { computeMissionReconcileIssues } from '../utils/missionYaml';
import { shortHost, StatusDot } from './StatusBadge';
import { ThemePicker } from './ThemePicker';

interface MissionOverviewProps {
  missions: Mission[];
  theme: ThemeId;
  liveMode?: boolean;
  onReconnectDaemon?: () => void;
  onChangeTheme: (theme: ThemeId) => void;
  onSelectMission: (missionId: string) => void;
  onOpenWizard: (mode?: 'agent' | 'manual') => void;
  onOpenAgentGuide: () => void;
}

export const MissionOverview: React.FC<MissionOverviewProps> = ({
  missions,
  theme,
  liveMode = false,
  onReconnectDaemon,
  onChangeTheme,
  onSelectMission,
  onOpenWizard,
  onOpenAgentGuide,
}) => {
  const totalNodes = missions.reduce((sum, m) => sum + m.nodes.length, 0);
  const totalPending = missions.reduce(
    (sum, m) => sum + m.inboxItems.filter((i) => !i.resolved).length,
    0
  );
  const allMachines = Array.from(
    new Set(missions.flatMap((m) => m.nodes.map((n) => n.hc.machine)))
  );

  return (
    <div className="flex h-full flex-col overflow-y-auto bg-canvas">
      {/* Slim 48px header matching ConsoleHeader */}
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-hairline bg-surface px-5">
        <div className="flex items-center gap-3 text-[13px]">
          <span className="font-semibold text-primary">Missions</span>
          <span className="font-mono-code text-[11px] text-muted">
            {missions.length} 任务 · {totalNodes} 节点 · {allMachines.length} 机器
            {totalPending > 0 ? ` · ${totalPending} 待处理` : ''}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {onReconnectDaemon && (
            <button
              type="button"
              onClick={onReconnectDaemon}
              title={liveMode ? '已连接本地 Muho Daemon，点击刷新' : '离线 Demo 模式，点击尝试连接本地 Daemon'}
              className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-2 text-[11px] font-medium transition-colors cursor-pointer ${
                liveMode
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-hairline bg-surface text-muted hover:text-primary hover:bg-elevated'
              }`}
            >
              <Radio className={`h-3 w-3 ${liveMode ? 'text-emerald-500' : 'text-muted'}`} />
              <span>{liveMode ? 'Live' : 'Demo'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onOpenAgentGuide}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-surface px-2.5 text-[11.5px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
          >
            <BookOpen className="h-3.5 w-3.5 text-accent" />
            <span>Agent 引导</span>
          </button>
          <ThemePicker theme={theme} onChange={onChangeTheme} align="right" />
          <button
            onClick={() => onOpenWizard('agent')}
            className="inline-flex h-7 items-center gap-1 rounded-lg bg-accent px-2.5 text-[11.5px] font-medium hover:opacity-90 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            新建 Mission
          </button>
        </div>
      </div>

      <div className="mx-auto w-full max-w-5xl px-6 py-6 flex-1">
        {missions.length === 0 ? (
          <div className="mx-auto mt-12 max-w-lg rounded-2xl border border-hairline bg-surface p-8 text-center shadow-2xs space-y-4">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-accent-soft text-accent">
              <GitFork className="h-5 w-5" />
            </div>
            <div className="space-y-1">
              <h2 className="text-[15.5px] font-semibold text-primary">
                还没有运行中的 Mission
              </h2>
              <p className="text-[12px] text-secondary">
                创建一个 Mission，统一编排本地与远端 Agent 节点。
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => onOpenWizard('agent')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-[12.5px] font-medium hover:opacity-90 cursor-pointer"
              >
                <Sparkles className="h-4 w-4" />
                让 Agent 创建
              </button>
              <button
                type="button"
                onClick={() => onOpenWizard('manual')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3.5 py-2 text-[12.5px] text-primary hover:bg-elevated cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                手动新建
              </button>
              <button
                type="button"
                onClick={onOpenAgentGuide}
                className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3.5 py-2 text-[12.5px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
              >
                <BookOpen className="h-3.5 w-3.5" />
                客户端配置引导
              </button>
              {onReconnectDaemon && (
                <button
                  type="button"
                  onClick={onReconnectDaemon}
                  title="刷新列表"
                  className="inline-flex items-center justify-center rounded-lg border border-hairline bg-surface p-2 text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {missions.map((mission) => {
              const machines = Array.from(new Set(mission.nodes.map((n) => n.hc.machine)));
              const pendingInbox = mission.inboxItems.filter((i) => !i.resolved).length;
              const doneCards = mission.kanbanCards.filter((c) => c.status === 'done').length;
              const issues = computeMissionReconcileIssues(mission.nodes);

              return (
                <div
                  key={mission.id}
                  onClick={() => onSelectMission(mission.id)}
                  className="group flex flex-col justify-between rounded-xl border border-hairline bg-surface p-4 hover:border-strong transition-all cursor-pointer space-y-3"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="truncate font-mono-code text-[13.5px] font-semibold text-primary">
                          {mission.id}
                        </span>
                        {issues.length > 0 && (
                          <AlertTriangle className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                        )}
                      </div>

                      {pendingInbox > 0 && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/14 px-2 py-0.5 font-mono-code text-[10.5px] font-semibold text-amber-800 dark:text-amber-300">
                          <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                          {pendingInbox}
                        </span>
                      )}
                    </div>

                    <p className="text-[12px] text-secondary line-clamp-2 leading-relaxed">
                      {mission.background}
                    </p>

                    {/* Live node status dots row */}
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      {mission.nodes.map((n) => (
                        <span
                          key={n.id}
                          className="inline-flex items-center gap-1.5 rounded-md border border-hairline bg-elevated/50 px-2 py-0.5 font-mono-code text-[10.5px] text-secondary"
                        >
                          <StatusDot status={n.status} size="sm" />
                          {n.id}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-between border-t border-hairline pt-2.5 text-[11px] font-mono-code text-muted">
                    <span>
                      {machines.map(shortHost).join(' + ')} · 看板 {doneCards}/
                      {mission.kanbanCards.length}
                    </span>
                    <span className="inline-flex items-center gap-1 font-sans font-medium text-primary group-hover:translate-x-0.5 transition-transform">
                      进入
                      <ArrowRight className="h-3 w-3" />
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
