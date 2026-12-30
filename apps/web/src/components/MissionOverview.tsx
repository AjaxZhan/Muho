import { MissionMonogram } from './MissionMonogram';
import { tr } from '../i18n';
import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  Compass,
  Cpu,
  GraduationCap,
  Inbox,
  Kanban,
  Layers,
  Brain,
  Pencil,
  Plus,
  Search,
  Server,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import { Mission } from '../types/muho';
import { computeMissionReconcileIssues } from '../utils/missionYaml';
import { shortHost, StatusDot } from './StatusBadge';

interface MissionOverviewProps {
  missions: Mission[];
  onSelectMission: (missionId: string) => void;
  onOpenMemory?: (missionId: string) => void;
  onEditMission?: (missionId: string) => void;
  onArchiveMission?: (target: Mission | 'list') => void;
  onDeleteMission?: (missionId: string) => void;
  onOpenWizard: () => void;
  onOpenOnboarding?: () => void;
  onOpenOperator?: () => void;
}

export const MissionOverview: React.FC<MissionOverviewProps> = ({
  missions,
  onSelectMission,
  onOpenMemory,
  onEditMission,
  onArchiveMission,
  onDeleteMission,
  onOpenWizard,
  onOpenOnboarding,
  onOpenOperator,
}) => {
  const [query, setQuery] = useState('');

  const filteredMissions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return missions;
    return missions.filter(
      (m) =>
        m.id.toLowerCase().includes(q) ||
        m.name.toLowerCase().includes(q) ||
        m.background.toLowerCase().includes(q) ||
        m.nodes.some((n) => n.id.toLowerCase().includes(q)),
    );
  }, [missions, query]);

  const archiveButton = onArchiveMission && (
    <button
      type="button"
      onClick={() => onArchiveMission('list')}
      title={tr('已归档的 Mission')}
      aria-label={tr('已归档的 Mission')}
      className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[13px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
    >
      <Archive className="h-4 w-4" />
      <span className={missions.length ? 'hidden lg:inline' : ''}>{tr('已归档的 Mission')}</span>
    </button>
  );

  // Spacious desktop welcome screen when no missions exist
  if (missions.length === 0) {
    return (
      <div className="mission-welcome flex h-full flex-col items-center justify-center bg-canvas px-8 select-none">
        <div className="flex w-full max-w-md flex-col items-center text-center">
          <img src="/muho-mark.svg" alt="Muho" className="h-16 w-16 rounded-2xl shadow-sm" draggable={false} />

          <h1 className="mt-5 text-[26px] font-bold tracking-[0.08em] text-primary">MUHO</h1>
          <p className="mt-2 text-[14.5px] text-secondary">
            {tr('从侧边栏选择一个 Mission，或创建新任务开始')}
          </p>

          <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
            {onOpenOperator && (
              <button
                type="button"
                onClick={onOpenOperator}
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-accent px-5 text-[14px] font-medium hover:opacity-90 transition-opacity cursor-pointer"
              >
                <Sparkles className="h-4 w-4" />
                {tr('打开 Muho Bot')}
              </button>
            )}
            <button
              type="button"
              onClick={onOpenWizard}
              className="inline-flex h-10 items-center gap-2 rounded-lg border border-strong bg-surface px-5 text-[14px] font-medium text-primary hover:bg-elevated transition-colors cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              {tr('新建 Mission')}
            </button>
          </div>

          {archiveButton && <div className="mt-3">{archiveButton}</div>}
          {onOpenOnboarding && (
            <button
              type="button"
              onClick={onOpenOnboarding}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
            >
              <Compass className="h-3.5 w-3.5 text-accent" />
              <span>{tr('1 分钟新手引导')}</span>
            </button>
          )}

          <div className="mt-8 w-full max-w-[300px] space-y-3 text-[13.5px]">
            <div className="flex items-center justify-between text-muted">
              <span>{tr('打开 Muho Bot 抽屉')}</span>
              <span className="inline-flex items-center gap-1.5">
                <kbd className="kbd-cap">⌘</kbd>
                <kbd className="kbd-cap">J</kbd>
              </span>
            </div>
            <div className="flex items-center justify-between text-muted">
              <span>{tr('新建 Mission')}</span>
              <span className="inline-flex items-center gap-1.5">
                <kbd className="kbd-cap">⌘</kbd>
                <kbd className="kbd-cap">N</kbd>
              </span>
            </div>
            <div className="flex items-center justify-between text-muted">
              <span>{tr('快速搜索')}</span>
              <span className="inline-flex items-center gap-1.5">
                <kbd className="kbd-cap">⌘</kbd>
                <kbd className="kbd-cap">K</kbd>
              </span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const totalNodes = missions.reduce((sum, m) => sum + m.nodes.length, 0);
  const workingNodes = missions.reduce(
    (sum, m) => sum + m.nodes.filter((n) => n.status === 'working').length,
    0,
  );
  const scheduledMissions = missions.filter((m) => m.scheduler?.enabled).length;
  const totalOpenInbox = missions.reduce(
    (sum, m) => sum + m.inboxItems.filter((i) => !i.resolved).length,
    0,
  );
  const allMachines = Array.from(
    new Set(missions.flatMap((m) => m.nodes.map((n) => n.hc.machine))),
  );

  return (
    <div className="mission-overview flex h-full flex-col overflow-y-auto bg-canvas">
      <div
        data-tauri-drag-region
        className="muho-toolbar flex h-12 shrink-0 items-center justify-between gap-4 border-b border-hairline bg-surface px-6 select-none"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="text-[15px] font-semibold text-primary">{tr('Mission列表')}</span>
          <span className="rounded-full bg-elevated px-2 py-0.5 font-mono-code text-[11.5px] text-secondary">
            {missions.length}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {missions.length > 2 && (
            <div className="relative hidden sm:block">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={tr('筛选 Mission 或节点…')}
                className="h-8 w-44 rounded-lg border border-hairline bg-canvas pl-8 pr-2.5 text-[12.5px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
              />
            </div>
          )}
          <div className="toolbar-group contents">
            {archiveButton}
            {onOpenOperator && (
              <button
                type="button"
                onClick={onOpenOperator}
                aria-label="Muho Bot"
                className="overview-bot inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3 text-[13px] font-medium text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
              >
                <Sparkles className="h-3.5 w-3.5 text-accent" />
                <span>Muho Bot</span>
              </button>
            )}
            {onOpenOnboarding && (
              <button
                type="button"
                onClick={onOpenOnboarding}
                className="hidden md:inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
              >
                <Compass className="h-4 w-4" />
                <span>{tr('新手引导')}</span>
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={onOpenWizard}
            className="toolbar-primary inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[13px] font-medium hover:opacity-90 transition-opacity cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            <span>{tr('新建 Mission')}</span>
          </button>
        </div>
      </div>

      <div className="mx-auto w-full max-w-5xl px-6 sm:px-8 py-7 space-y-7">
        {/* Quiet 4-Card Workspace Pulse Strip */}
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-3 select-none">
          <div className="rounded-xl border border-hairline bg-surface px-4 py-3.5">
            <div className="flex items-center justify-between text-[12px] text-muted">
              <span>Missions</span>
              <Layers className="h-3.5 w-3.5 text-muted/80" />
            </div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="text-[22px] font-semibold tracking-tight text-primary tabular-nums">
                {missions.length}
              </span>
              <span className="text-[12px] text-secondary truncate">
                {scheduledMissions > 0 ? tr('{0} 个自动调度中', scheduledMissions) : tr('手动模式')}
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-hairline bg-surface px-4 py-3.5">
            <div className="flex items-center justify-between text-[12px] text-muted">
              <span>{tr('受管节点')}</span>
              <Cpu className="h-3.5 w-3.5 text-muted/80" />
            </div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="text-[22px] font-semibold tracking-tight text-primary tabular-nums">
                {totalNodes}
              </span>
              <span className="inline-flex items-center gap-1.5 text-[12px] text-secondary">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    workingNodes > 0 ? 'bg-yellow-500 dark:bg-yellow-400' : 'bg-emerald-500/70'
                  }`}
                />
                {workingNodes > 0 ? tr('{0} 运行中', workingNodes) : tr('全部就绪')}
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-hairline bg-surface px-4 py-3.5">
            <div className="flex items-center justify-between text-[12px] text-muted">
              <span>{tr('待处理 Inbox')}</span>
              <Inbox
                className={`h-3.5 w-3.5 ${totalOpenInbox > 0 ? 'text-sky-500' : 'text-muted/80'}`}
              />
            </div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span
                className={`text-[22px] font-semibold tracking-tight tabular-nums ${
                  totalOpenInbox > 0 ? 'text-sky-600 dark:text-sky-400' : 'text-primary'
                }`}
              >
                {totalOpenInbox}
              </span>
              <span className="text-[12px] text-secondary">
                {totalOpenInbox > 0 ? tr('需要人工关注') : tr('当前清空')}
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-hairline bg-surface px-4 py-3.5">
            <div className="flex items-center justify-between text-[12px] text-muted">
              <span>{tr('在线机器')}</span>
              <Server className="h-3.5 w-3.5 text-muted/80" />
            </div>
            <div className="mt-1.5 flex items-baseline gap-2 min-w-0">
              <span className="text-[22px] font-semibold tracking-tight text-primary tabular-nums">
                {Math.max(1, allMachines.length)}
              </span>
              <span className="truncate font-mono-code text-[11.5px] text-secondary">
                {allMachines.length > 0 ? allMachines.map(shortHost).join(' · ') : 'local'}
              </span>
            </div>
          </div>
        </section>

        {/* Mission Cards Section */}
        <section className="space-y-3">
          <div className="flex items-center justify-between px-0.5">
            <h2 className="text-[12.5px] font-semibold uppercase tracking-[0.06em] text-muted">
              {tr('任务空间')}
            </h2>
            {query.trim() && (
              <span className="text-[12px] text-muted">
                {tr('匹配')} {filteredMissions.length} / {missions.length}
              </span>
            )}
          </div>

          {filteredMissions.length === 0 ? (
            <div className="rounded-xl border border-dashed border-hairline bg-surface/50 px-6 py-10 text-center text-[13px] text-muted">
              {tr('没有匹配「')}{query}{tr('」的 Mission')}
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {filteredMissions.map((mission) => {
                const machines = Array.from(new Set(mission.nodes.map((n) => n.hc.machine)));
                const pendingInbox = mission.inboxItems.filter((i) => !i.resolved).length;
                const totalCards = mission.kanbanCards.length;
                const doneCards = mission.kanbanCards.filter((c) => c.status === 'done').length;
                const progressPct = totalCards > 0 ? Math.round((doneCards / totalCards) * 100) : 0;
                const issues = computeMissionReconcileIssues(mission.nodes);
                const visibleNodes = mission.nodes.slice(0, 5);
                const extraNodes = Math.max(0, mission.nodes.length - visibleNodes.length);
                const showDisplayName =
                  mission.name && mission.name.trim() && mission.name.trim() !== mission.id;

                return (
                  <div
                    key={mission.id}
                    onClick={() => onSelectMission(mission.id)}
                    className="mission-card group relative flex flex-col justify-between rounded-xl border border-hairline bg-surface p-5 shadow-[0_1px_2px_rgba(0,0,0,0.02)] hover:border-strong hover:shadow-[0_6px_20px_rgba(0,0,0,0.06)] transition-all cursor-pointer"
                  >
                    {/* Tier 1: Monogram + Title/ID + Status Pills + Hover Actions */}
                    <div className="space-y-3.5">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <MissionMonogram id={mission.id} />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="truncate text-[15px] font-semibold text-primary">
                                {showDisplayName ? mission.name : mission.id}
                              </span>
                              {issues.length > 0 && (
                                <span
                                  title={tr('{0} 个节点待对齐', issues.length)}
                                  className="inline-flex items-center text-amber-500 shrink-0"
                                >
                                  <AlertTriangle className="h-3.5 w-3.5" />
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 flex items-center gap-2 text-[11.5px] text-muted">
                              <span className="font-mono-code truncate">{mission.id}</span>
                              {mission.template === 'research' && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/12 px-1.5 py-0.2 text-[10.5px] font-medium text-amber-700 dark:text-amber-300 shrink-0">
                                  <GraduationCap className="h-2.5 w-2.5" />
                                  {tr('科研')}
                                </span>
                              )}
                              {mission.scheduler?.enabled && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-1.5 py-0.2 text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300 shrink-0">
                                  <Zap className="h-2.5 w-2.5" />
                                  {tr('自动调度')}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          {pendingInbox > 0 && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/14 px-2 py-0.5 text-[11.5px] font-medium text-sky-700 dark:text-sky-300">
                              <span className="h-1.5 w-1.5 rounded-full bg-sky-500" />
                              {pendingInbox}
                            </span>
                          )}
                          {onEditMission && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onEditMission(mission.id);
                              }}
                              title={tr('编辑 Mission {0}', mission.id)}
                              className="flex h-7 w-7 items-center justify-center rounded-md text-muted opacity-0 group-hover:opacity-100 hover:bg-elevated hover:text-primary transition-all cursor-pointer"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {onOpenMemory && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenMemory(mission.id);
                              }}
                              title={tr('查看 {0} 的记忆', mission.id)}
                              className="flex h-7 w-7 items-center justify-center rounded-md text-muted opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-elevated hover:text-primary transition-all cursor-pointer"
                            >
                              <Brain className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {onArchiveMission && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onArchiveMission(mission);
                              }}
                              title={tr('归档 Mission {0}', mission.id)}
                              className="flex h-7 w-7 items-center justify-center rounded-md text-muted opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-elevated hover:text-primary transition-all cursor-pointer"
                            >
                              <Archive className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {onDeleteMission && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onDeleteMission(mission.id);
                              }}
                              title={tr('删除 Mission {0}', mission.id)}
                              className="flex h-7 w-7 items-center justify-center rounded-md text-muted opacity-0 group-hover:opacity-100 hover:bg-rose-500/12 hover:text-rose-600 dark:hover:text-rose-400 transition-all cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Tier 2: Background + Node Chips */}
                      <p className="text-[13px] text-secondary line-clamp-2 leading-relaxed min-h-[38px]">
                        {mission.background?.trim() || tr('暂无任务背景描述，点击进入工作台配置。')}
                      </p>

                      <div className="flex flex-wrap items-center gap-1.5 min-h-[28px]">
                        {visibleNodes.length > 0 ? (
                          <>
                            {visibleNodes.map((n) => (
                              <span
                                key={n.id}
                                className="inline-flex items-center gap-1.5 rounded-md border border-hairline/80 bg-canvas/70 px-2 py-0.5 font-mono-code text-[11.5px] text-secondary"
                              >
                                <StatusDot status={n.status} size="sm" />
                                <span className="max-w-[130px] truncate">{n.id}</span>
                              </span>
                            ))}
                            {extraNodes > 0 && (
                              <span className="rounded-md bg-elevated px-2 py-0.5 font-mono-code text-[11px] text-muted">
                                +{extraNodes}
                              </span>
                            )}
                          </>
                        ) : (
                          <span className="inline-flex items-center rounded-md border border-dashed border-hairline px-2 py-0.5 text-[11.5px] text-muted">
                            {tr('尚未添加节点')}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Tier 3: Footer with Machines + Kanban Progress Bar + Enter CTA */}
                    <div className="mt-4 flex items-center justify-between gap-3 border-t border-hairline pt-3 text-[12px] text-muted">
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="inline-flex items-center gap-1 font-mono-code text-[11.5px] truncate">
                          <Server className="h-3 w-3 shrink-0 text-muted/80" />
                          {machines.length > 0 ? machines.map(shortHost).join(' · ') : 'local'}
                        </span>

                        <span className="inline-flex items-center gap-1.5 shrink-0">
                          <Kanban className="h-3 w-3 text-muted/80" />
                          <span className="font-mono-code text-[11.5px]">
                            {doneCards}/{totalCards}
                          </span>
                          {totalCards > 0 && (
                            <span className="h-1.5 w-12 overflow-hidden rounded-full bg-elevated">
                              <span
                                style={{ width: `${progressPct}%` }}
                                className="block h-full rounded-full bg-emerald-500/80 transition-all"
                              />
                            </span>
                          )}
                        </span>
                      </div>

                      <span className="inline-flex items-center gap-1 font-medium text-secondary group-hover:text-primary group-hover:translate-x-0.5 transition-all shrink-0">
                        {tr('进入')}
                        <ArrowRight className="h-3.5 w-3.5" />
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
