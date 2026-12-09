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
  FileText,
  Terminal,
  AlertCircle,
  Archive,
  ChevronDown,
  ChevronUp,
  BellRing,
  SlidersHorizontal,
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
  | 'inbox'
  | 'diff'
  | 'node_add'
  | 'node_remove'
  | 'node_update'
  | 'node_resume'
  | 'node_archive'
  | 'mission'
  | 'shared'
  | 'terminal'
  | 'system';

interface TimelineItem {
  id: string;
  kind: TimelineKind;
  category: 'comm' | 'diff' | 'status';
  sortTs: number | null;
  sortTime: string;
  time: string;
  actor: string;
  actorDisplay: string;
  target?: string;
  actorStatus?: NodeStatus;
  badge?: { label: string; cls: string };
  message: string;
  fullMessage?: string;
  diffNodeId?: string;
  diffStats?: { count: number; additions: number; deletions: number };
  diffFiles?: DiffChip[];
  isMeta?: boolean;
  isUrgent?: boolean;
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

function formatEventTime(ts: string, epochMs?: number): string {
  if (typeof epochMs === 'number' && Number.isFinite(epochMs)) {
    const d = new Date(epochMs);
    const now = new Date();
    const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    if (
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate()
    ) {
      return hhmm;
    }
    return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${hhmm}`;
  }
  return ts.slice(0, 5);
}

function basename(path: string): string {
  const parts = path.split('/');
  return parts[parts.length - 1] || path;
}

function formatActor(raw: string): string {
  if (raw === 'human (Web 工作台)' || raw === 'operator:web' || raw === 'user:web') return '你';
  if (raw === 'operator:cli' || raw === 'user:cli') return 'CLI';
  if (raw === 'system:scheduler') return '调度器';
  if (raw === 'system:rules') return '规则同步';
  if (raw === 'system:delivery') return '消息投递';
  if (raw === 'system:recovery') return '自愈恢复';
  if (raw === 'muho-control' || raw === 'muho-reconciler' || raw === 'system') return '系统';
  return raw;
}

function extractEventMessageIds(ev: AuditEvent): string[] {
  const ids: string[] = [];
  const p = ev.payload ?? {};
  if (typeof p.messageId === 'string' && p.messageId) {
    ids.push(p.messageId);
  }
  if (Array.isArray(p.messageIds)) {
    for (const raw of p.messageIds) {
      if (typeof raw === 'string' && raw && !ids.includes(raw)) {
        ids.push(raw);
      }
    }
  }
  return ids;
}

function classifyEvent(ev: AuditEvent): { kind: TimelineKind; isComm: boolean } {
  const action = ev.hcTrace?.action ?? '';
  if (action === 'node.added' || action === 'node.adopted') {
    return { kind: 'node_add', isComm: false };
  }
  if (action === 'node.removed') return { kind: 'node_remove', isComm: false };
  if (action === 'node.updated') return { kind: 'node_update', isComm: false };
  if (action === 'node.resumed' || action === 'archive.restored') {
    return { kind: 'node_resume', isComm: false };
  }
  if (action === 'node.archived') return { kind: 'node_archive', isComm: false };
  if (
    action === 'mission.created' ||
    action === 'mission.updated' ||
    action === 'agents_md.updated'
  ) {
    return { kind: 'mission', isComm: false };
  }
  if (action === 'shared.write' || action === 'shared.stage') {
    return { kind: 'shared', isComm: false };
  }
  if (action === 'terminal.read') {
    return { kind: 'terminal', isComm: false };
  }
  if (
    action === 'inbox.cleared' ||
    action === 'inbox.deleted' ||
    action === 'inbox.resolved_all' ||
    action === 'message.cancelled' ||
    action === 'recovery.auto_resume_triggered' ||
    action.startsWith('reconcile') ||
    ev.deliveryType === 'reconcile' ||
    ev.deliveryType === 'system'
  ) {
    return { kind: 'system', isComm: false };
  }
  if (action === 'inbox.created') {
    return { kind: 'inbox', isComm: true };
  }
  if (
    action.startsWith('message.') ||
    action === 'node.delegated' ||
    action === 'inbox.resolved' ||
    action === 'scheduler.dispatcher_woken' ||
    action === 'scheduler.node_handover' ||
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

  if (text.length > 96) {
    return `${text.slice(0, 94).trimEnd()}…`;
  }
  return text;
}

function eventBadge(
  ev: AuditEvent,
  wasSchedulerWakeup: boolean,
): { label: string; cls: string } | undefined {
  const action = ev.hcTrace?.action ?? '';
  const finalStatus = typeof ev.payload?.finalStatus === 'string' ? ev.payload.finalStatus : '';

  if (action === 'inbox.created') {
    return {
      label: '待拍板',
      cls: 'text-amber-700 dark:text-amber-300 bg-amber-500/15',
    };
  }
  if (action === 'inbox.resolved') {
    return {
      label: '已拍板',
      cls: 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/12',
    };
  }
  if (action === 'message.unconfirmed') {
    return {
      label: '待确认',
      cls: 'text-amber-700 dark:text-amber-300 bg-amber-500/14',
    };
  }
  if (action === 'message.delivery_error') {
    return {
      label: '失败',
      cls: 'text-rose-700 dark:text-rose-300 bg-rose-500/12',
    };
  }
  if (wasSchedulerWakeup || action === 'scheduler.dispatcher_woken' || action === 'scheduler.node_handover') {
    return {
      label: '自动调度',
      cls: 'text-cyan-700 dark:text-cyan-300 bg-cyan-500/12',
    };
  }

  switch (ev.deliveryType) {
    case 'queued':
      if (finalStatus === 'delivered') {
        return {
          label: '已送达',
          cls: 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/10',
        };
      }
      if (finalStatus === 'cancelled') {
        return {
          label: '已取消',
          cls: 'text-muted bg-elevated',
        };
      }
      return {
        label: '排队中',
        cls: 'text-violet-700 dark:text-violet-300 bg-violet-500/12',
      };
    case 'steer':
      return {
        label: 'Steer',
        cls: 'text-amber-700 dark:text-amber-300 bg-amber-500/14',
      };
    case 'delegate':
      return {
        label: '派发',
        cls: 'text-sky-700 dark:text-sky-300 bg-sky-500/12',
      };
    case 'delivered':
      if (action === 'message.delivered') {
        return {
          label: '已送达',
          cls: 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/10',
        };
      }
      return undefined;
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
    case 'node_archive':
      return <Archive className="h-3.5 w-3.5 text-violet-500 shrink-0" />;
    case 'mission':
      return <SlidersHorizontal className="h-3.5 w-3.5 text-muted shrink-0" />;
    case 'shared':
      return <FileText className="h-3.5 w-3.5 text-indigo-500/80 dark:text-indigo-400 shrink-0" />;
    case 'terminal':
      return <Terminal className="h-3.5 w-3.5 text-muted shrink-0" />;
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
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const nodeMap = useMemo(
    () => new Map<string, MuhoNode>(mission.nodes.map((n) => [n.id, n])),
    [mission.nodes],
  );

  const toggleExpanded = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const items = useMemo<TimelineItem[]>(() => {
    const list: TimelineItem[] = [];

    // 1. Live diff summaries from nodes with changes
    for (const node of mission.nodes) {
      const files = node.diffs?.lastTurn ?? [];
      if (files.length === 0) continue;

      const additions = files.reduce((s, f) => s + f.additions, 0);
      const deletions = files.reduce((s, f) => s + f.deletions, 0);
      const latestAuditForNode = mission.auditEvents.find(
        (ev) => ev.relatedNodeId === node.id || ev.from === node.id || ev.to === node.id,
      );
      const latestLineTime =
        node.terminalLines[node.terminalLines.length - 1]?.time ??
        latestAuditForNode?.timestamp ??
        mission.auditEvents[0]?.timestamp ??
        'now';

      const latestEpoch =
        latestAuditForNode?.ts ?? mission.auditEvents[0]?.ts ?? null;

      list.push({
        id: `diff-${node.id}`,
        kind: 'diff',
        category: 'diff',
        sortTs: latestEpoch !== null ? latestEpoch + 1 : null,
        sortTime: normalizeTime(latestLineTime) + '1',
        time: formatEventTime(latestLineTime, latestEpoch ?? undefined),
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

    // 2. Pre-scan delivery outcomes so we deduplicate queued + woken + delivered triples
    const resolvedMessageIds = new Set<string>();
    const schedulerWakeupMessageIds = new Set<string>();
    for (const ev of mission.auditEvents) {
      const action = ev.hcTrace?.action ?? '';
      const ids = extractEventMessageIds(ev);
      if (
        action === 'message.delivered' ||
        action === 'message.unconfirmed' ||
        action === 'message.cancelled' ||
        action === 'message.delivery_error'
      ) {
        for (const id of ids) resolvedMessageIds.add(id);
      }
      if (action === 'scheduler.dispatcher_woken') {
        for (const id of ids) schedulerWakeupMessageIds.add(id);
      }
    }

    // 3. Activity timeline & communication events
    for (const ev of mission.auditEvents) {
      const action = ev.hcTrace?.action ?? '';
      if (ev.deliveryType === 'kanban') continue;
      if (action === 'node.interrupted' || action === 'subscription.created') continue;

      const msgIds = extractEventMessageIds(ev);

      // Suppress redundant queued event once its final outcome (delivered/unconfirmed/cancelled) exists
      if (action === 'message.queued') {
        if (msgIds.some((id) => resolvedMessageIds.has(id))) {
          continue;
        }
        if (ev.payload?.finalStatus === 'cancelled') {
          continue;
        }
      }

      // Suppress duplicate scheduler wakeup card when the actual delivered message is already shown
      if (
        action === 'scheduler.dispatcher_woken' &&
        msgIds.some((id) => resolvedMessageIds.has(id))
      ) {
        continue;
      }

      const { kind, isComm } = classifyEvent(ev);
      const isMeta =
        ev.from === 'meta-codex' || ev.from === 'muho-reconciler' || ev.from === 'muho-control';
      const fromNode = nodeMap.get(ev.from);
      const showTarget =
        Boolean(ev.to) &&
        ev.to !== 'shared/kanban/' &&
        ev.to !== ev.from &&
        ev.to !== mission.id &&
        !ev.to.includes(',');

      const wasSchedulerWakeup = msgIds.some((id) => schedulerWakeupMessageIds.has(id));
      const fullBody =
        typeof ev.payload?.fullBody === 'string' && ev.payload.fullBody.trim().length > 0
          ? ev.payload.fullBody.trim()
          : undefined;
      const summary = condenseEventText(ev);

      // For compact status rows, include concise actor context when a node wrote a shared file or read a terminal
      let displayMessage = summary;
      if (!isComm && (action === 'shared.write' || action === 'shared.stage' || action === 'terminal.read')) {
        const actorName = formatActor(ev.from);
        if (actorName && !summary.startsWith(actorName)) {
          displayMessage = `${actorName} ${summary}`;
        }
      }

      list.push({
        id: `ev-${ev.id}`,
        kind,
        category: isComm ? 'comm' : 'status',
        sortTs: typeof ev.ts === 'number' ? ev.ts : null,
        sortTime: normalizeTime(ev.timestamp),
        time: formatEventTime(ev.timestamp, ev.ts),
        actor: ev.from,
        actorDisplay: formatActor(ev.from),
        target: showTarget ? ev.to : undefined,
        actorStatus: fromNode?.status,
        badge: isComm ? eventBadge(ev, wasSchedulerWakeup) : undefined,
        message: displayMessage,
        fullMessage: fullBody && fullBody !== summary ? fullBody : undefined,
        isMeta,
        isUrgent: action === 'inbox.created' || action === 'message.delivery_error',
      });
    }

    return list.sort((a, b) => {
      if (a.sortTs !== null && b.sortTs !== null && a.sortTs !== b.sortTs) {
        return b.sortTs - a.sortTs;
      }
      return b.sortTime.localeCompare(a.sortTime);
    });
  }, [mission.id, mission.nodes, mission.auditEvents, nodeMap]);

  const counts = useMemo(() => {
    let comm = 0;
    let diff = 0;
    for (const item of items) {
      if (item.category === 'comm') comm++;
      else if (item.category === 'diff') diff++;
    }
    return { all: items.length, comm, diff };
  }, [items]);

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
              { id: 'all', label: '全部', count: counts.all },
              { id: 'comm', label: '通信', count: counts.comm },
              { id: 'diff', label: '改动', count: counts.diff },
            ] as { id: StreamFilter; label: string; count: number }[]
          ).map((tab) => (
            <button
              key={tab.id}
              onClick={() => setFilter(tab.id)}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors cursor-pointer ${
                filter === tab.id
                  ? 'bg-elevated text-primary'
                  : 'text-muted hover:text-secondary'
              }`}
            >
              <span>{tab.label}</span>
              {tab.id !== 'all' && tab.count > 0 && (
                <span className="font-mono-code text-[10px] opacity-65">{tab.count}</span>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* Layered Activity Stream: lightweight rows for ops, structured cards for messages/inbox/diffs */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-2.5 space-y-1.5">
        {visibleItems.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <Layers className="h-5 w-5 text-muted/40 mb-2" />
            <span className="text-[12px] text-muted">
              {filter === 'comm' ? '暂无通信记录' : filter === 'diff' ? '暂无代码改动' : '暂无动态'}
            </span>
          </div>
        ) : (
          visibleItems.map((item) => {
            const actorClickable = nodeMap.has(item.actor);
            const targetClickable = Boolean(item.target && nodeMap.has(item.target));
            const isRelatedToActive =
              activeNodeId !== null &&
              (item.actor === activeNodeId || item.target === activeNodeId);

            // Tier B: Compact, borderless operational timeline row
            if (item.category === 'status') {
              const jumpNode = targetClickable
                ? item.target
                : actorClickable
                  ? item.actor
                  : undefined;

              return (
                <div
                  key={item.id}
                  onClick={() => {
                    if (jumpNode) onSelectNode(jumpNode);
                  }}
                  className={`group flex items-start justify-between gap-2 rounded-lg px-2 py-1.5 transition-colors ${
                    jumpNode ? 'hover:bg-elevated/60 cursor-pointer' : ''
                  } ${isRelatedToActive ? 'bg-elevated/40' : ''}`}
                >
                  <div className="flex items-start gap-2 min-w-0">
                    <span className="mt-[2px] opacity-80">{renderSystemIcon(item.kind)}</span>
                    <span className="min-w-0 text-[12px] leading-snug text-secondary group-hover:text-primary transition-colors break-words">
                      {item.message}
                    </span>
                  </div>
                  <span className="font-mono-code text-[10.5px] text-muted/80 shrink-0 mt-[1px]">
                    {item.time}
                  </span>
                </div>
              );
            }

            // Tier A: Structured card for communication, pending decisions, and code diffs
            const isExpanded = Boolean(expandedIds[item.id]);
            const canExpand = Boolean(item.fullMessage);
            const cardTone = item.isUrgent
              ? 'border-amber-500/35 bg-amber-500/[0.04]'
              : isRelatedToActive
                ? 'border-accent/60 bg-canvas/70'
                : 'border-hairline bg-canvas/45';

            return (
              <div
                key={item.id}
                className={`rounded-xl border px-3 py-2.5 transition-colors ${cardTone}`}
              >
                {/* Header row: sender -> receiver + badge + time */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {item.kind === 'inbox' ? (
                      <BellRing className="h-3 w-3 text-amber-500 shrink-0" />
                    ) : item.isUrgent ? (
                      <AlertCircle className="h-3 w-3 text-rose-500 shrink-0" />
                    ) : item.isMeta ? (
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
                        className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] leading-none font-medium ${item.badge.cls}`}
                      >
                        {item.badge.label}
                      </span>
                    )}
                  </div>

                  <span className="font-mono-code text-[10.5px] text-muted shrink-0">
                    {item.time}
                  </span>
                </div>

                {/* Body row */}
                <div className="mt-1.5 flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    {isExpanded && item.fullMessage ? (
                      <p className="text-[12.5px] text-primary leading-relaxed whitespace-pre-wrap break-words">
                        {item.fullMessage}
                      </p>
                    ) : (
                      <p className="text-[12.5px] text-primary/90 leading-relaxed break-words line-clamp-2">
                        {item.message}
                      </p>
                    )}

                    {canExpand && (
                      <button
                        type="button"
                        onClick={() => toggleExpanded(item.id)}
                        className="mt-1 inline-flex items-center gap-0.5 text-[11px] text-muted hover:text-primary transition-colors cursor-pointer"
                      >
                        {isExpanded ? (
                          <>
                            <ChevronUp className="h-3 w-3" />
                            <span>收起</span>
                          </>
                        ) : (
                          <>
                            <ChevronDown className="h-3 w-3" />
                            <span>展开全文</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>

                  {item.diffStats && (
                    <span className="shrink-0 font-mono-code text-[11px] mt-0.5">
                      <span className="text-emerald-600 dark:text-emerald-400">
                        +{item.diffStats.additions}
                      </span>{' '}
                      <span className="text-rose-600 dark:text-rose-400">
                        -{item.diffStats.deletions}
                      </span>
                    </span>
                  )}
                </div>

                {/* Diff file chips */}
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
