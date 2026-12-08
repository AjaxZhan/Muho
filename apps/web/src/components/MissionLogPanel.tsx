import React, { useMemo, useState } from 'react';
import { ArrowRight, FileDiff, Sparkles } from 'lucide-react';
import { AuditEvent, Mission, MuhoNode, NodeStatus } from '../types/muho';
import { StatusDot } from './StatusBadge';

type StreamFilter = 'all' | 'comm' | 'diff';

interface MissionLogPanelProps {
  mission: Mission;
  activeNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
  onJumpToDiff: (nodeId: string) => void;
}

interface DiffChip {
  name: string;
  additions: number;
  deletions: number;
}

interface BubbleItem {
  id: string;
  category: 'comm' | 'diff' | 'status';
  sortTime: string;
  time: string;
  actor: string;
  target?: string;
  actorStatus?: NodeStatus;
  badge?: { label: string; cls: string };
  message: string;
  diffNodeId?: string;
  diffStats?: { count: number; additions: number; deletions: number };
  diffFiles?: DiffChip[];
  isMeta?: boolean;
}

const STATUS_CHIP: Partial<Record<NodeStatus, { label: string; cls: string }>> = {
  working: {
    label: '运行中',
    cls: 'text-sky-700 dark:text-sky-300 bg-sky-500/10',
  },
  done: {
    label: '已完成',
    cls: 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/10',
  },
  blocked: {
    label: '阻塞',
    cls: 'text-amber-700 dark:text-amber-300 bg-amber-500/12',
  },
  need_human: {
    label: '等待中',
    cls: 'text-amber-700 dark:text-amber-300 bg-amber-500/12',
  },
  disconnected: {
    label: '已断开',
    cls: 'text-rose-700 dark:text-rose-300 bg-rose-500/10',
  },
};

function normalizeTime(ts: string): string {
  if (/^\d{2}:\d{2}$/.test(ts)) return `${ts}:00`;
  return ts;
}

function shortTime(ts: string): string {
  return ts.slice(0, 5);
}

function basename(path: string): string {
  const parts = path.split('/');
  return parts[parts.length - 1] || path;
}

/** Condense verbose audit event summaries into crisp 1-line dynamic updates */
function condenseEventText(ev: AuditEvent): string {
  let text = ev.summary
    .replace(/^状态感知暂存队列[：:]\s*/, '')
    .replace(/^横向通知暂存队列[：:]\s*/, '')
    .replace(/^排队消息已空闲直达[：:]\s*/, '')
    .replace(/^纵向阻塞上报[：:]\s*/, '')
    .replace(/^核验结论汇报[：:]\s*/, '')
    .replace(/^派发独立核验任务[：:]\s*/, '')
    .replace(/^纵向完工汇报[：:]\s*/, '')
    .replace(/^跨机并行委托[：:]\s*/, '')
    .replace(/^看板回填[：:]\s*/, '')
    .replace(/^状态感知直达（[^）]+）[：:]\s*/, '')
    .replace(/^状态感知入队（[^）]+）[：:]\s*/, '')
    .replace(/^紧急 Steer 直注[：:]\s*/, '')
    .trim();

  if (text.length > 44) {
    text = `${text.slice(0, 42).trimEnd()}…`;
  }
  return text;
}

function eventBadge(ev: AuditEvent): { label: string; cls: string } | undefined {
  switch (ev.deliveryType) {
    case 'queued':
      return {
        label: '排队',
        cls: 'text-violet-700 dark:text-violet-300 bg-violet-500/10',
      };
    case 'steer':
      return {
        label: 'Steer',
        cls: 'text-amber-700 dark:text-amber-300 bg-amber-500/12',
      };
    case 'delegate':
      return {
        label: '派发',
        cls: 'text-sky-700 dark:text-sky-300 bg-sky-500/10',
      };
    case 'reconcile':
      return {
        label: '恢复',
        cls: 'text-cyan-700 dark:text-cyan-300 bg-cyan-500/10',
      };
    default:
      return undefined;
  }
}

export const MissionLogPanel: React.FC<MissionLogPanelProps> = ({
  mission,
  activeNodeId,
  onSelectNode,
  onJumpToDiff,
}) => {
  const [filter, setFilter] = useState<StreamFilter>('all');

  const nodeMap = useMemo(
    () => new Map<string, MuhoNode>(mission.nodes.map((n) => [n.id, n])),
    [mission.nodes]
  );

  const bubbles = useMemo<BubbleItem[]>(() => {
    const list: BubbleItem[] = [];

    // 1. Diff change bubbles from nodes that have live diffs
    for (const node of mission.nodes) {
      const files = node.diffs?.lastTurn ?? [];
      if (files.length === 0) continue;

      const additions = files.reduce((s, f) => s + f.additions, 0);
      const deletions = files.reduce((s, f) => s + f.deletions, 0);
      const latestAuditForNode = mission.auditEvents.find(
        (ev) => ev.relatedNodeId === node.id || ev.from === node.id || ev.to === node.id
      );
      const latestLineTime =
        node.terminalLines[node.terminalLines.length - 1]?.time ??
        latestAuditForNode?.timestamp ??
        mission.auditEvents[0]?.timestamp ??
        'now';

      list.push({
        id: `diff-${node.id}`,
        category: 'diff',
        sortTime: normalizeTime(latestLineTime) + '1',
        time: shortTime(latestLineTime),
        actor: node.id,
        actorStatus: node.status,
        badge: STATUS_CHIP[node.status],
        message: `更新了 ${files.length} 个文件`,
        diffNodeId: node.id,
        diffStats: { count: files.length, additions, deletions },
        diffFiles: files.map((f) => ({
          name: basename(f.path),
          additions: f.additions,
          deletions: f.deletions,
        })),
      });
    }

    // 2. Concise communication & agent lifecycle bubbles (skip pure kanban bookkeeping noise)
    for (const ev of mission.auditEvents) {
      if (ev.deliveryType === 'kanban') continue;

      const isMeta =
        ev.from === 'meta-codex' || ev.from === 'muho-reconciler' || ev.from === 'muho-control';
      const isComm =
        ev.deliveryType === 'delegate' ||
        ev.deliveryType === 'queued' ||
        ev.deliveryType === 'delivered' ||
        ev.deliveryType === 'steer';

      const fromNode = nodeMap.get(ev.from);
      const showTarget =
        ev.to &&
        ev.to !== 'shared/kanban/' &&
        ev.to !== ev.from &&
        !ev.to.includes(',');

      list.push({
        id: `ev-${ev.id}`,
        category: isComm ? 'comm' : 'status',
        sortTime: normalizeTime(ev.timestamp),
        time: shortTime(ev.timestamp),
        actor: ev.from === 'human (Web 工作台)' ? '你' : ev.from,
        target: showTarget ? ev.to : undefined,
        actorStatus: fromNode?.status,
        badge: eventBadge(ev),
        message: condenseEventText(ev),
        isMeta,
      });
    }

    return list.sort((a, b) => b.sortTime.localeCompare(a.sortTime));
  }, [mission.nodes, mission.auditEvents, nodeMap]);

  const visibleBubbles = useMemo(() => {
    if (filter === 'all') return bubbles;
    if (filter === 'comm') return bubbles.filter((b) => b.category === 'comm');
    return bubbles.filter((b) => b.category === 'diff');
  }, [bubbles, filter]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      {/* Ultra-minimal 40px Header */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-hairline px-3.5 select-none">
        <div className="flex items-center gap-2">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          <span className="text-[12.5px] font-semibold text-primary">动态</span>
        </div>

        <div className="flex items-center gap-0.5 text-[11px]">
          {(
            [
              { id: 'all', label: '全部' },
              { id: 'comm', label: '通信' },
              { id: 'diff', label: '改动' },
            ] as { id: StreamFilter; label: string }[]
          ).map((tab) => (
            <button
              key={tab.id}
              onClick={() => setFilter(tab.id)}
              className={`rounded-md px-2 py-0.5 font-medium transition-colors cursor-pointer ${
                filter === tab.id
                  ? 'bg-elevated text-primary'
                  : 'text-muted hover:text-secondary'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Airy Real-Time Bubble Stream */}
      <div className="flex-1 min-h-0 overflow-y-auto bg-canvas/55 px-3 py-3 space-y-3">
        {visibleBubbles.length === 0 ? (
          <div className="py-12 text-center text-[12px] text-muted">暂无动态</div>
        ) : (
          visibleBubbles.map((item) => {
            const actorClickable = nodeMap.has(item.actor);
            const targetClickable = Boolean(item.target && nodeMap.has(item.target));
            const isRelatedToActive =
              activeNodeId !== null &&
              (item.actor === activeNodeId || item.target === activeNodeId);

            return (
              <div key={item.id} className="space-y-1">
                {/* Quiet Meta Row: Dot + Node(s) + Tiny Tag + Time */}
                <div className="flex items-center justify-between gap-2 px-0.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {item.isMeta ? (
                      <Sparkles className="h-3 w-3 text-accent shrink-0" />
                    ) : item.actorStatus ? (
                      <StatusDot status={item.actorStatus} size="sm" />
                    ) : (
                      <span className="h-1.5 w-1.5 rounded-full bg-zinc-400 shrink-0" />
                    )}

                    {actorClickable ? (
                      <button
                        onClick={() => onSelectNode(item.actor)}
                        className="truncate font-mono-code text-[11px] font-semibold text-primary hover:text-accent transition-colors cursor-pointer"
                      >
                        {item.actor}
                      </button>
                    ) : (
                      <span className="truncate font-mono-code text-[11px] font-semibold text-primary">
                        {item.actor}
                      </span>
                    )}

                    {item.target && (
                      <>
                        <ArrowRight className="h-2.5 w-2.5 text-muted shrink-0" />
                        {targetClickable ? (
                          <button
                            onClick={() => onSelectNode(item.target!)}
                            className="truncate font-mono-code text-[11px] text-secondary hover:text-accent transition-colors cursor-pointer"
                          >
                            {item.target}
                          </button>
                        ) : (
                          <span className="truncate font-mono-code text-[11px] text-secondary">
                            {item.target}
                          </span>
                        )}
                      </>
                    )}

                    {item.badge && (
                      <span
                        className={`shrink-0 rounded-full px-1.5 py-0.2 text-[9.5px] font-medium ${item.badge.cls}`}
                      >
                        {item.badge.label}
                      </span>
                    )}
                  </div>

                  <span className="font-mono-code text-[10px] text-muted shrink-0">
                    {item.time}
                  </span>
                </div>

                {/* Clean Bubble Card */}
                <div
                  className={`rounded-2xl rounded-tl-sm border px-3 py-2 bg-surface shadow-2xs transition-colors ${
                    isRelatedToActive ? 'border-accent' : 'border-hairline'
                  }`}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <p className="text-[12px] text-primary leading-relaxed">
                      {item.message}
                    </p>
                    {item.diffStats && (
                      <span className="shrink-0 font-mono-code text-[10.5px]">
                        <span className="text-emerald-600 dark:text-emerald-400">
                          +{item.diffStats.additions}
                        </span>{' '}
                        <span className="text-rose-600 dark:text-rose-400">
                          -{item.diffStats.deletions}
                        </span>
                      </span>
                    )}
                  </div>

                  {/* Clickable Diff File Pills */}
                  {item.diffFiles && item.diffNodeId && (
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {item.diffFiles.map((f) => (
                        <button
                          key={f.name}
                          onClick={() => onJumpToDiff(item.diffNodeId!)}
                          title={`查看 ${f.name} 改动 (+${f.additions} -${f.deletions})`}
                          className="inline-flex items-center gap-1 rounded-md border border-hairline bg-canvas px-1.5 py-0.5 font-mono-code text-[10.5px] text-secondary hover:border-accent hover:text-primary transition-colors cursor-pointer"
                        >
                          <FileDiff className="h-2.5 w-2.5 text-muted" />
                          <span className="truncate max-w-[140px]">{f.name}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
