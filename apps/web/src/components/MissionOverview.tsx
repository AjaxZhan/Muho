import React from 'react';
import { Plus, ArrowRight, AlertTriangle, Layers, Sparkles, BookOpen, Pencil, Trash2 } from 'lucide-react';
import { Mission } from '../types/muho';
import { computeMissionReconcileIssues } from '../utils/missionYaml';
import { shortHost, StatusDot } from './StatusBadge';

interface MissionOverviewProps {
  missions: Mission[];
  onSelectMission: (missionId: string) => void;
  onEditMission?: (missionId: string) => void;
  onDeleteMission?: (missionId: string) => void;
  onOpenWizard: (mode?: 'agent' | 'manual') => void;
  onOpenAgentGuide: () => void;
}

export const MissionOverview: React.FC<MissionOverviewProps> = ({
  missions,
  onSelectMission,
  onEditMission,
  onDeleteMission,
  onOpenWizard,
  onOpenAgentGuide,
}) => {
  // Spacious desktop welcome screen when no missions exist
  if (missions.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center bg-canvas px-8 select-none">
        <div className="flex w-full max-w-md flex-col items-center text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-accent shadow-sm">
            <Layers className="h-8 w-8 stroke-[1.8]" />
          </div>

          <h1 className="mt-5 text-[26px] font-bold tracking-[0.08em] text-primary">
            MUHO
          </h1>
          <p className="mt-2 text-[14.5px] text-secondary">
            从侧边栏选择一个 Mission，或创建新任务开始
          </p>

          <div className="mt-6 flex items-center gap-3">
            <button
              type="button"
              onClick={() => onOpenWizard('agent')}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-accent px-5 text-[14px] font-medium hover:opacity-90 transition-opacity cursor-pointer"
            >
              <Sparkles className="h-4 w-4" />
              让 Agent 创建
            </button>
            <button
              type="button"
              onClick={() => onOpenWizard('manual')}
              className="inline-flex h-10 items-center gap-2 rounded-lg border border-strong bg-surface px-5 text-[14px] font-medium text-primary hover:bg-elevated transition-colors cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              新建 Mission
            </button>
          </div>

          <div className="mt-10 w-full max-w-[300px] space-y-3 text-[13.5px]">
            <div className="flex items-center justify-between text-muted">
              <span>新建 Mission</span>
              <span className="inline-flex items-center gap-1.5">
                <kbd className="kbd-cap">⌘</kbd>
                <kbd className="kbd-cap">N</kbd>
              </span>
            </div>
            <div className="flex items-center justify-between text-muted">
              <span>快速搜索</span>
              <span className="inline-flex items-center gap-1.5">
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
      {/* Generous 48px header matching ConsoleHeader */}
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-hairline bg-surface px-6">
        <div className="flex items-center gap-3">
          <span className="text-[15px] font-semibold text-primary">Missions</span>
          <span className="text-[13px] text-muted">
            {missions.length} 任务 · {totalNodes} 节点 · {allMachines.length} 机器
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenAgentGuide}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-[13px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
          >
            <BookOpen className="h-4 w-4" />
            <span>Agent 引导</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenWizard('agent')}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[13px] font-medium hover:opacity-90 transition-opacity cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            <span>新建 Mission</span>
          </button>
        </div>
      </div>

      <div className="mx-auto w-full max-w-5xl px-8 py-8">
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
                className="group flex flex-col justify-between rounded-xl border border-hairline bg-surface p-5 hover:border-strong hover:bg-rail/40 transition-all cursor-pointer space-y-3.5"
              >
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="truncate text-[15.5px] font-semibold text-primary">
                        {mission.id}
                      </span>
                      {issues.length > 0 && (
                        <AlertTriangle className="h-4 w-4 text-amber-500 shrink-0" />
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      {pendingInbox > 0 && (
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/14 px-2.5 py-0.5 text-[12px] font-medium text-amber-800 dark:text-amber-300">
                          <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                          {pendingInbox} 待处理
                        </span>
                      )}
                      {onEditMission && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onEditMission(mission.id);
                          }}
                          title={`编辑 Mission ${mission.id}`}
                          className="flex h-7 w-7 items-center justify-center rounded-md text-muted opacity-0 group-hover:opacity-100 hover:bg-elevated hover:text-primary transition-all cursor-pointer"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                      )}
                      {onDeleteMission && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteMission(mission.id);
                          }}
                          title={`删除 Mission ${mission.id}`}
                          className="flex h-7 w-7 items-center justify-center rounded-md text-muted opacity-0 group-hover:opacity-100 hover:bg-rose-500/12 hover:text-rose-600 transition-all cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <p className="text-[13.5px] text-secondary line-clamp-2 leading-relaxed">
                    {mission.background}
                  </p>

                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    {mission.nodes.map((n) => (
                      <span
                        key={n.id}
                        className="inline-flex items-center gap-1.5 rounded-md bg-elevated/80 px-2.5 py-1 text-[12.5px] text-secondary"
                      >
                        <StatusDot status={n.status} size="sm" />
                        {n.id}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between border-t border-hairline pt-3 text-[12.5px] text-muted">
                  <span>
                    {machines.length > 0 ? machines.map(shortHost).join(' · ') : '暂无节点'} · 看板{' '}
                    {doneCards}/{mission.kanbanCards.length}
                  </span>
                  <span className="inline-flex items-center gap-1 font-medium text-secondary group-hover:text-primary group-hover:translate-x-0.5 transition-all">
                    打开
                    <ArrowRight className="h-3.5 w-3.5" />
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
