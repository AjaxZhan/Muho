import React from 'react';
import { Plus, ArrowRight, AlertTriangle, Layers, Sparkles, BookOpen } from 'lucide-react';
import { Mission } from '../types/muho';
import { computeMissionReconcileIssues } from '../utils/missionYaml';
import { shortHost, StatusDot } from './StatusBadge';

interface MissionOverviewProps {
  missions: Mission[];
  onSelectMission: (missionId: string) => void;
  onOpenWizard: (mode?: 'agent' | 'manual') => void;
  onOpenAgentGuide: () => void;
}

export const MissionOverview: React.FC<MissionOverviewProps> = ({
  missions,
  onSelectMission,
  onOpenWizard,
  onOpenAgentGuide,
}) => {
  // Orca-style calm centered desktop welcome screen when no missions exist
  if (missions.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center bg-canvas px-6 select-none">
        <div className="flex w-full max-w-sm flex-col items-center text-center">
          {/* Crisp Monochrome App Emblem */}
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-accent shadow-sm">
            <Layers className="h-7 w-7 stroke-[1.8]" />
          </div>

          <h1 className="mt-4 text-[22px] font-bold tracking-[0.08em] text-primary">
            MUHO
          </h1>
          <p className="mt-1.5 text-[13px] text-secondary">
            从侧边栏选择一个 Mission，或创建新任务开始
          </p>

          {/* Clean Orca-style Dual Neutral Action Buttons */}
          <div className="mt-5 flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => onOpenWizard('agent')}
              className="inline-flex h-9 items-center gap-2 rounded-lg border border-strong bg-surface px-4 text-[13px] font-medium text-primary hover:bg-elevated transition-colors cursor-pointer"
            >
              <Sparkles className="h-3.5 w-3.5" />
              让 Agent 创建
            </button>
            <button
              type="button"
              onClick={() => onOpenWizard('manual')}
              className="inline-flex h-9 items-center gap-2 rounded-lg border border-strong bg-surface px-4 text-[13px] font-medium text-primary hover:bg-elevated transition-colors cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              新建 Mission
            </button>
          </div>

          {/* Orca-style Keyboard Shortcut Table */}
          <div className="mt-9 w-full max-w-[260px] space-y-2.5 text-[12.5px]">
            <div className="flex items-center justify-between text-muted">
              <span>新建 Mission</span>
              <span className="inline-flex items-center gap-1">
                <kbd className="kbd-cap">⌘</kbd>
                <kbd className="kbd-cap">N</kbd>
              </span>
            </div>
            <div className="flex items-center justify-between text-muted">
              <span>快速搜索</span>
              <span className="inline-flex items-center gap-1">
                <kbd className="kbd-cap">⌘</kbd>
                <kbd className="kbd-cap">K</kbd>
              </span>
            </div>
            <div className="flex items-center justify-between text-muted">
              <span>Agent 客户端引导</span>
              <button
                type="button"
                onClick={onOpenAgentGuide}
                className="inline-flex items-center gap-1 text-secondary hover:text-primary cursor-pointer"
              >
                <kbd className="kbd-cap">G</kbd>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const totalNodes = missions.reduce((sum, m) => sum + m.nodes.length, 0);
  const allMachines = Array.from(
    new Set(missions.flatMap((m) => m.nodes.map((n) => n.hc.machine)))
  );

  return (
    <div className="flex h-full flex-col overflow-y-auto bg-canvas">
      {/* Slim 40px header matching ConsoleHeader */}
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-hairline bg-surface px-5">
        <div className="flex items-center gap-2.5 text-[13px]">
          <span className="font-semibold text-primary">Missions</span>
          <span className="text-[12px] text-muted">
            {missions.length} 任务 · {totalNodes} 节点 · {allMachines.length} 机器
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onOpenAgentGuide}
            className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
          >
            <BookOpen className="h-3.5 w-3.5" />
            <span>Agent 引导</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenWizard('agent')}
            className="inline-flex h-7 items-center gap-1.5 rounded-md bg-accent px-2.5 text-[12px] font-medium hover:opacity-90 transition-opacity cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新建 Mission</span>
          </button>
        </div>
      </div>

      <div className="mx-auto w-full max-w-4xl px-6 py-7">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {missions.map((mission) => {
            const machines = Array.from(new Set(mission.nodes.map((n) => n.hc.machine)));
            const pendingInbox = mission.inboxItems.filter((i) => !i.resolved).length;
            const doneCards = mission.kanbanCards.filter((c) => c.status === 'done').length;
            const issues = computeMissionReconcileIssues(mission.nodes);

            return (
              <div
                key={mission.id}
                onClick={() => onSelectMission(mission.id)}
                className="group flex flex-col justify-between rounded-xl border border-hairline bg-surface p-4 hover:border-strong hover:bg-rail/40 transition-all cursor-pointer space-y-3"
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="truncate text-[14px] font-semibold text-primary">
                        {mission.id}
                      </span>
                      {issues.length > 0 && (
                        <AlertTriangle className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                      )}
                    </div>

                    {pendingInbox > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/14 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-300">
                        <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                        {pendingInbox} 待处理
                      </span>
                    )}
                  </div>

                  <p className="text-[12.5px] text-secondary line-clamp-2 leading-relaxed">
                    {mission.background}
                  </p>

                  {/* Quiet node chips */}
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    {mission.nodes.map((n) => (
                      <span
                        key={n.id}
                        className="inline-flex items-center gap-1.5 rounded-md bg-elevated/70 px-2 py-0.5 text-[11.5px] text-secondary"
                      >
                        <StatusDot status={n.status} size="sm" />
                        {n.id}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between border-t border-hairline pt-2.5 text-[11.5px] text-muted">
                  <span>
                    {machines.map(shortHost).join(' · ')} · 看板 {doneCards}/
                    {mission.kanbanCards.length}
                  </span>
                  <span className="inline-flex items-center gap-1 font-medium text-secondary group-hover:text-primary group-hover:translate-x-0.5 transition-all">
                    打开
                    <ArrowRight className="h-3 w-3" />
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
