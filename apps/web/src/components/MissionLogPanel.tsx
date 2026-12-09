import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  FileDiff,
  Sparkles,
  PlusCircle,
  Trash2,
  Pencil,
  RotateCcw,
  Layers,
  CheckCircle2,
  MessageSquare,
} from 'lucide-react';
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

type TimelineKind =
  | 'comm'
  | 'diff'
  | 'node_add'
  | 'node_remove'
  | 'node_update'
  | 'node_resume'
  | 'mission'
  | 'system';

interface TimelineItem {
  id: string;
  kind: TimelineKind;
  category: 'comm' | 'diff' | 'status';
  sortTime: string;
  time: string;
  actor: string;
  actorDisplay: string;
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

function formatActor(raw: string): string {
  if (raw === 'human (Web 工作台)' || raw === 'operator:web') return '你';
  if (raw === 'operator:cli') return 'CLI';
  if (raw === 'muho-control' || raw === 'muho-reconciler') return '系统';
  return raw;
}

function classifyEvent(ev: AuditEvent): { kind: TimelineKind; isComm: boolean } {
  const action = ev.hcTrace?.action ?? '';
  if (action === 'node.added') return { kind: 'node_add', isComm: false };
  if (action === 'node.removed') return { kind: 'node_remove', isComm: false };
  if (action === 'node.updated') return { kind: 'node_update', isComm: false };
  if (action === 'node.resumed') return { kind: 'node_resume', isComm: false };
  if (action === 'mission.created' || action === 'agents_md.updated') {
    return { kind: 'mission', isComm: false };
  }
  if (action.startsWith('reconcile') || ev.deliveryType === 'reconcile') {
    return { kind: 'system', isComm: false };
  }
  if (
    action.startsWith('message.') ||
    action === 'node.delegated' ||
    action.startsWith('inbox.') ||
    ev.deliveryType === 'queued' ||
    ev.deliveryType === 'steer' ||
    ev.deliveryType === 'delegate' ||
    ev.deliveryType === 'delivered'
  ) {
    return { kind: 'comm', isComm: true };
  }
  return { kind: 'system', isComm: false };
}

function condenseEventText(ev: AuditEvent): string {
  const text = ev.summary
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

  if (text.length > 72) {
    return `${text.slice(0, 70).trimEnd()}…`;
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
    default:
      return undefined;
  }
}

function renderSystemIcon(kind: TimelineKind) {
  switch (kind) {
    case 'node_add':
      return <PlusCircle className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />;
    case 'node_remove':
      return <Trash2 className="h-3.5 w-3.5 text-rose-500 shrink-0" />;
    case 'node_update':
      return <Pencil className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400 shrink-0" />;
    case 'node_resume':
      return <RotateCcw className="h-3.5 w-3.5 text-cyan-600 dark:text-cyan-400 shrink-0" />;
    case 'mission':
      return <Layers className="h-3.5 w-3.5 text-secondary shrink-0" />;
    default:
      return <CheckCircle2 className="h-3.5 w-3.5 text-muted shrink-0" />;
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

  const items = useMemo<TimelineItem[]>(() => {
    const list: TimelineItem[] = [];

    // 1. Live diff summaries from nodes with changes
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
        kind: 'diff',
        category: 'diff',
        sortTime: normalizeTime(latestLineTime) + '1',
        time: shortTime(latestLineTime),
        actor: node.id,
        actorDisplay: node.id,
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

    // 2. Activity timeline & communication events
    for (const ev of mission.auditEvents) {
      if (ev.deliveryType === 'kanban') continue;
      // Internal transient-interrupt tag belongs in full Audit tab, not the live activity bubble stream
      if (ev.hcTrace?.action === 'node.interrupted') continue;

      const { kind, isComm } = classifyEvent(ev);
      const isMeta =
        ev.from === 'meta-codex' || ev.from === 'muho-reconciler' || ev.from === 'muho-control';
      const fromNode = nodeMap.get(ev.from);
      const showTarget =
        ev.to &&
        ev.to !== 'shared/kanban/' &&
        ev.to !== ev.from &&
        ev.to !== mission.id &&
        !ev.to.includes(',');

      list.push({
        id: `ev-${ev.id}`,
        kind,
        category: isComm ? 'comm' : 'status',
        sortTime: normalizeTime(ev.timestamp),
        time: shortTime(ev.timestamp),
        actor: ev.from,
        actorDisplay: formatActor(ev.from),
        target: showTarget ? ev.to : undefined,
        actorStatus: fromNode?.status,
        badge: isComm ? eventBadge(ev) : undefined,
        message: condenseEventText(ev),
        isMeta,
      });
    }

    return list.sort((a, b) => b.sortTime.localeCompare(a.sortTime));
  }, [mission.id, mission.nodes, mission.auditEvents, nodeMap]);

  const visibleItems = useMemo(() => {
    if (filter === 'all') return items;
    if (filter === 'comm') return items.filter((b) => b.category === 'comm');
    return items.filter((b) => b.category === 'diff');
  }, [items, filter]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      {/* Clean 40px Header */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-hairline px-3.5 select-none">
        <div className="flex items-center gap-2">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          <span className="text-[13px] font-semibold text-primary">动态</span>
        </div>

        <div className="flex items-center gap-0.5 text-[11.5px]">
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

      {/* Crisp Timeline & Message Stream */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3.5 py-3 space-y-2.5">
        {visibleItems.length === 0 ? (
          <div className="py-12 text-center text-[12.5px] text-muted">暂无动态</div>
        ) : (
          visibleItems.map((item) => {
            const actorClickable = nodeMap.has(item.actor);
            const targetClickable = Boolean(item.target && nodeMap.has(item.target));
            const isRelatedToActive =
              activeNodeId !== null &&
              (item.actor === activeNodeId || item.target === activeNodeId);

            // Compact 1-line timeline item for lifecycle / operational events (add/edit/delete/create)
            if (item.category === 'status') {
              return (
                <div
                  key={item.id}
                  onClick={() => {
                    if (targetClickable && item.target) onSelectNode(item.target);
                  }}
                  className={`flex items-start justify-between gap-2.5 rounded-lg px-2 py-1.5 transition-colors ${
                    targetClickable ? 'hover:bg-elevated/70 cursor-pointer' : ''
                  } ${isRelatedToActive ? 'bg-elevated/55' : ''}`}
                >
                  <div className="flex items-start gap-2 min-w-0">
                    <span className="mt-0.5">{renderSystemIcon(item.kind)}</span>
                    <div className="min-w-0 text-[13px] leading-snug text-primary">
                      <span>{item.message}</span>
                    </div>
                  </div>
                  <span className="font-mono-code text-[11px] text-muted shrink-0 mt-0.5">
                    {item.time}
                  </span>
                </div>
              );
            }

            // Rich card for actual Agent / Human messages and file diffs
            return (
              <div
                key={item.id}
                className={`rounded-xl border px-3 py-2.5 bg-canvas/50 transition-colors ${
                  isRelatedToActive ? 'border-accent' : 'border-hairline'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {item.isMeta ? (
                      <Sparkles className="h-3 w-3 text-accent shrink-0" />
                    ) : item.actorStatus ? (
                      <StatusDot status={item.actorStatus} size="sm" />
                    ) : (
                      <MessageSquare className="h-3 w-3 text-muted shrink-0" />
                    )}

                    {actorClickable ? (
                      <button
                        onClick={() => onSelectNode(item.actor)}
                        className="truncate font-mono-code text-[12px] font-semibold text-primary hover:text-accent transition-colors cursor-pointer"
                      >
                        {item.actorDisplay}
                      </button>
                    ) : (
                      <span className="truncate text-[12px] font-semibold text-primary">
                        {item.actorDisplay}
                      </span>
                    )}

                    {item.target && (
                      <>
                        <ArrowRight className="h-3 w-3 text-muted shrink-0" />
                        {targetClickable ? (
                          <button
                            onClick={() => onSelectNode(item.target!)}
                            className="truncate font-mono-code text-[12px] text-secondary hover:text-accent transition-colors cursor-pointer"
                          >
                            {item.target}
                          </button>
                        ) : (
                          <span className="truncate font-mono-code text-[12px] text-secondary">
                            {item.target}
                          </span>
                        )}
                      </>
                    )}

                    {item.badge && (
                      <span
                        className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${item.badge.cls}`}
                      >
                        {item.badge.label}
                      </span>
                    )}
                  </div>

                  <span className="font-mono-code text-[11px] text-muted shrink-0">
                    {item.time}
                  </span>
                </div>

                <div className="mt-1.5 flex items-baseline justify-between gap-2">
                  <p className="text-[13px] text-primary leading-relaxed break-words">
                    {item.message}
                  </p>
                  {item.diffStats && (
                    <span className="shrink-0 font-mono-code text-[11px]">
                      <span className="text-emerald-600 dark:text-emerald-400">
                        +{item.diffStats.additions}
                      </span>{' '}
                      <span className="text-rose-600 dark:text-rose-400">
                        -{item.diffStats.deletions}
                      </span>
                    </span>
                  )}
                </div>

                {item.diffFiles && item.diffNodeId && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {item.diffFiles.map((f) => (
                      <button
                        key={f.name}
                        onClick={() => onJumpToDiff(item.diffNodeId!)}
                        title={`查看 ${f.name} 改动 (+${f.additions} -${f.deletions})`}
                        className="inline-flex items-center gap-1 rounded-md border border-hairline bg-surface px-1.5 py-0.5 font-mono-code text-[11px] text-secondary hover:border-accent hover:text-primary transition-colors cursor-pointer"
                      >
                        <FileDiff className="h-3 w-3 text-muted" />
                        <span className="truncate max-w-[140px]">{f.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
