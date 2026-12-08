import React from 'react';
import { Plus, ArrowRight, AlertTriangle } from 'lucide-react';
import { Mission, ThemeId } from '../types/muho';
import { computeMissionReconcileIssues } from '../utils/missionYaml';
import { shortHost, StatusDot } from './StatusBadge';
import { ThemePicker } from './ThemePicker';

interface MissionOverviewProps {
  missions: Mission[];
  theme: ThemeId;
  onChangeTheme: (theme: ThemeId) => void;
  onSelectMission: (missionId: string) => void;
  onOpenWizard: () => void;
}

export const MissionOverview: React.FC<MissionOverviewProps> = ({
  missions,
  theme,
  onChangeTheme,
  onSelectMission,
  onOpenWizard,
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
          <ThemePicker theme={theme} onChange={onChangeTheme} align="right" />
          <button
            onClick={onOpenWizard}
            className="inline-flex h-7 items-center gap-1 rounded-lg bg-accent px-2.5 text-[11.5px] font-medium hover:opacity-90 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            新建 Mission
          </button>
        </div>
      </div>

      <div className="mx-auto w-full max-w-5xl px-6 py-6">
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
      </div>
    </div>
  );
};
