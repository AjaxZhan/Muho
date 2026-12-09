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
  ChevronRight,
  BellRing,
  SlidersHorizontal,
  Zap,
  RefreshCw,
  GitBranch,
  User,
  ExternalLink,
} from 'lucide-react';
import { AuditEvent, InboxItem, Mission, MuhoNode, NodeStatus } from '../types/muho';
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

type TraceIconKind =
  | 'terminal'
  | 'shared'
  | 'scheduler'
  | 'rules'
  | 'node_add'
  | 'node_remove'
  | 'node_update'
  | 'node_resume'
  | 'node_archive'
  | 'mission'
  | 'system';

type FocusKind = 'inbox_open' | 'inbox_closed' | 'error' | 'comm' | 'delegate' | 'diff';

interface DetailRow {
  label: string;
  value: string;
}

interface FocusTimelineItem {
  tier: 'focus';
  id: string;
  kind: FocusKind;
  category: 'comm' | 'diff';
  sortTs: number | null;
  sortTime: string;
  time: string;
  actor: string;
  actorDisplay: string;
  isHumanActor?: boolean;
  target?: string;
  actorStatus?: NodeStatus;
  badge?: { label: string; cls: string };
  headline: string;
  fullBody?: string;
  details?: DetailRow[];
  diffNodeId?: string;
  diffStats?: { count: number; additions: number; deletions: number };
  diffFiles?: DiffChip[];
}

interface TraceTimelineItem {
  tier: 'trace';
  id: string;
  iconKind: TraceIconKind;
  groupTag: string;
  sortTs: number | null;
  sortTime: string;
  time: string;
  actor: string;
  target?: string;
  headline: string;
  detailText?: string;
  details?: DetailRow[];
}

type RawTimelineItem = FocusTimelineItem | TraceTimelineItem;

interface TraceGroupBlock {
  blockType: 'trace_group';
  id: string;
  items: TraceTimelineItem[];
  latestTime: string;
  summaryText: string;
  primaryIcon: TraceIconKind;
}

type RenderBlock =
  | { blockType: 'focus'; item: FocusTimelineItem }
  | TraceGroupBlock;

const SYSTEM_ACTORS = new Set([
  'system',
  'system:rules',
  'system:scheduler',
  'system:delivery',
  'system:recovery',
  'system:watchdog',
  'muho-control',
  'muho-reconciler',
]);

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
    label: '待介入',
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

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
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

function isHumanActor(raw: string): boolean {
  return (
    raw === 'human (Web 工作台)' ||
    raw === 'operator:web' ||
    raw === 'user:web' ||
    raw === 'operator:cli' ||
    raw === 'user:cli'
  );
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

function cleanMessageSummary(raw: string): string {
  return raw
    .replace(/^待拍板[：:]\s*/, '')
    .replace(/^已拍板[：:]\s*/, '')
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
}

function buildTracePresentation(
  ev: AuditEvent,
  wasSchedulerWakeup: boolean,
): {
  iconKind: TraceIconKind;
  groupTag: string;
  headline: string;
  detailText?: string;
  details: DetailRow[];
} {
  const action = ev.hcTrace?.action ?? '';
  const p = ev.payload ?? {};
  const actorName = formatActor(ev.from);
  const target = ev.to && ev.to !== ev.from ? ev.to : '';
  const fullBody =
    typeof p.fullBody === 'string' && p.fullBody.trim().length > 0
      ? p.fullBody.trim()
      : typeof p.preview === 'string' && p.preview.trim().length > 0
        ? p.preview.trim()
        : undefined;

  if (action === 'terminal.read') {
    const lines = typeof p.lines === 'number' ? p.lines : 80;
    return {
      iconKind: 'terminal',
      groupTag: '读取终端',
      headline: `${actorName} 读取 ${target || '终端'}`,
      details: [
        ...(target ? [{ label: '目标节点', value: target }] : []),
        { label: '读取范围', value: `最近 ${lines} 行输出` },
      ],
    };
  }

  if (action === 'shared.write' || action === 'shared.stage') {
    const relPath = typeof p.path === 'string' ? p.path : '';
    const fileName = relPath ? basename(relPath) : '共享文件';
    const bytes = typeof p.bytes === 'number' ? formatBytes(p.bytes) : '';
    const details: DetailRow[] = [];
    if (relPath) details.push({ label: '路径', value: `shared/${relPath}` });
    if (bytes) details.push({ label: '大小', value: bytes });
    if (typeof p.mode === 'string') details.push({ label: '模式', value: p.mode });
    if (typeof p.machine === 'string') details.push({ label: '目标机器', value: p.machine });
    return {
      iconKind: 'shared',
      groupTag: action === 'shared.stage' ? '分发文件' : '写入共享文件',
      headline:
        action === 'shared.stage'
          ? `${actorName} 分发 ${fileName}`
          : `${actorName} 写入 ${fileName}`,
      details,
    };
  }

  if (
    wasSchedulerWakeup ||
    ev.from === 'system:scheduler' ||
    action === 'scheduler.dispatcher_woken' ||
    action === 'scheduler.node_handover'
  ) {
    const readyIds = Array.isArray(p.readyCardIds) ? p.readyCardIds.map(String) : [];
    const details: DetailRow[] = [];
    if (target) details.push({ label: '目标节点', value: target });
    if (readyIds.length > 0) details.push({ label: '待派发卡片', value: readyIds.join(', ') });
    if (typeof p.reason === 'string') details.push({ label: '触发原因', value: p.reason });
    return {
      iconKind: 'scheduler',
      groupTag: '自动调度',
      headline:
        action === 'scheduler.node_handover'
          ? `自动交接至 ${target || '下游节点'}`
          : `自动调度唤醒 ${target || 'dispatcher'}${readyIds.length > 0 ? ` (${readyIds[0]})` : ''}`,
      detailText: fullBody,
      details,
    };
  }

  if (ev.from === 'system:rules') {
    return {
      iconKind: 'rules',
      groupTag: '规则同步',
      headline: `通知 ${target || '节点'} 刷新上下文`,
      detailText: fullBody,
      details: target ? [{ label: '目标节点', value: target }] : [],
    };
  }

  if (ev.from === 'system:recovery' || action === 'recovery.auto_resume_triggered') {
    return {
      iconKind: 'node_resume',
      groupTag: '自愈恢复',
      headline: target ? `自愈恢复通知 ${target}` : '触发断网/休眠自愈恢复',
      detailText: fullBody,
      details: typeof p.trigger === 'string' ? [{ label: '触发源', value: p.trigger }] : [],
    };
  }

  if (action === 'mission.updated') {
    const parts: string[] = [];
    if (p.backgroundUpdated) parts.push('背景');
    if (p.knowledgeUpdated) parts.push('知识库');
    if (p.schedulerUpdated) parts.push('自动调度');
    if (p.recoveryUpdated) parts.push('恢复策略');
    return {
      iconKind: 'mission',
      groupTag: '更新配置',
      headline: '更新 Mission 配置',
      details:
        parts.length > 0
          ? [{ label: '变更项', value: parts.join('、') }]
          : [{ label: '操作者', value: actorName }],
    };
  }

  if (action === 'mission.created' || action === 'agents_md.updated') {
    return {
      iconKind: 'mission',
      groupTag: action === 'mission.created' ? '创建 Mission' : '更新规则',
      headline: ev.summary,
      details: [{ label: '操作者', value: actorName }],
    };
  }

  if (action === 'node.added' || action === 'node.adopted') {
    const machine = typeof p.machine === 'string' ? p.machine : '';
    const agent = typeof p.agent === 'string' ? p.agent : '纯终端';
    const details: DetailRow[] = [];
    if (machine) details.push({ label: '机器', value: machine });
    details.push({ label: '类型', value: agent });
    if (typeof p.address === 'string') details.push({ label: '终端地址', value: p.address });
    return {
      iconKind: 'node_add',
      groupTag: action === 'node.adopted' ? '接入终端' : '新增节点',
      headline: `${action === 'node.adopted' ? '接入终端' : '添加节点'} ${target}`,
      details,
    };
  }

  if (action === 'node.removed') {
    return {
      iconKind: 'node_remove',
      groupTag: '删除节点',
      headline: `删除节点 ${target}`,
      details: [
        { label: '终端处理', value: p.killTerminal ? '已同时终止终端' : '保留终端进程' },
        { label: '操作者', value: actorName },
      ],
    };
  }

  if (action === 'node.updated') {
    return {
      iconKind: 'node_update',
      groupTag: '更新节点',
      headline: `更新节点 ${target}`,
      details: [{ label: '操作者', value: actorName }],
    };
  }

  if (action === 'node.resumed' || action === 'archive.restored') {
    const addr = typeof p.address === 'string' ? p.address : '';
    return {
      iconKind: 'node_resume',
      groupTag: '恢复节点',
      headline: `${p.action === 'spawn' ? '重启节点' : '恢复节点'} ${target}`,
      details: [
        ...(addr ? [{ label: '终端地址', value: addr }] : []),
        ...(typeof p.action === 'string' ? [{ label: '方式', value: p.action }] : []),
      ],
    };
  }

  if (action === 'node.archived') {
    return {
      iconKind: 'node_archive',
      groupTag: '归档节点',
      headline: `归档节点 ${target}`,
      details: typeof p.title === 'string' ? [{ label: '归档标题', value: p.title }] : [],
    };
  }

  if (action === 'inbox.cleared' || action === 'inbox.deleted' || action === 'inbox.resolved_all') {
    const count = Number(p.deletedCount ?? p.updatedCount ?? 0);
    return {
      iconKind: 'system',
      groupTag: '清理 Inbox',
      headline:
        action === 'inbox.cleared'
          ? `清空 Inbox${count > 0 ? ` (${count} 条)` : ''}`
          : action === 'inbox.resolved_all'
            ? `批量已读 Inbox${count > 0 ? ` (${count} 条)` : ''}`
            : '删除 Inbox 记录',
      details: [{ label: '操作者', value: actorName }],
    };
  }

  if (action.startsWith('reconcile')) {
    const count = Array.isArray(p.applied) ? p.applied.length : Number(p.appliedCount ?? 0);
    return {
      iconKind: 'rules',
      groupTag: '拓扑对齐',
      headline: count > 0 ? `对齐拓扑（更新 ${count} 节点）` : '拓扑已对齐',
      details: [],
    };
  }

  return {
    iconKind: 'system',
    groupTag: '系统操作',
    headline: cleanMessageSummary(ev.summary) || action || '系统事件',
    detailText: fullBody,
    details: [],
  };
}

function summarizeTraceGroup(items: TraceTimelineItem[]): string {
  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(item.groupTag, (counts.get(item.groupTag) ?? 0) + 1);
  }
  const entries = Array.from(counts.entries());
  const top = entries.slice(0, 2).map(([tag, n]) => (n > 1 ? `${tag} ×${n}` : tag));
  if (entries.length > 2) {
    return `${top.join('、')} 等`;
  }
  return top.join('、');
}

function renderTraceIcon(kind: TraceIconKind, sizeClass = 'h-3.5 w-3.5') {
  switch (kind) {
    case 'terminal':
      return <Terminal className={`${sizeClass} text-slate-500 dark:text-slate-400 shrink-0`} />;
    case 'shared':
      return <FileText className={`${sizeClass} text-indigo-500/85 dark:text-indigo-400 shrink-0`} />;
    case 'scheduler':
      return <Zap className={`${sizeClass} text-cyan-600 dark:text-cyan-400 shrink-0`} />;
    case 'rules':
      return <RefreshCw className={`${sizeClass} text-teal-600 dark:text-teal-400 shrink-0`} />;
    case 'node_add':
      return <PlusCircle className={`${sizeClass} text-emerald-600 dark:text-emerald-400 shrink-0`} />;
    case 'node_remove':
      return <Trash2 className={`${sizeClass} text-rose-500 shrink-0`} />;
    case 'node_update':
      return <Pencil className={`${sizeClass} text-sky-600 dark:text-sky-400 shrink-0`} />;
    case 'node_resume':
      return <RotateCcw className={`${sizeClass} text-cyan-600 dark:text-cyan-400 shrink-0`} />;
    case 'node_archive':
      return <Archive className={`${sizeClass} text-violet-500 shrink-0`} />;
    case 'mission':
      return <SlidersHorizontal className={`${sizeClass} text-muted shrink-0`} />;
    default:
      return <CheckCircle2 className={`${sizeClass} text-muted shrink-0`} />;
  }
}

function renderFocusIconBadge(item: FocusTimelineItem) {
  switch (item.kind) {
    case 'inbox_open':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-amber-500/15 text-amber-600 dark:text-amber-400">
          <BellRing className="h-3 w-3" />
        </span>
      );
    case 'inbox_closed':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-elevated text-muted">
          <CheckCircle2 className="h-3 w-3" />
        </span>
      );
    case 'error':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-rose-500/15 text-rose-600 dark:text-rose-400">
          <AlertCircle className="h-3 w-3" />
        </span>
      );
    case 'diff':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
          <FileDiff className="h-3 w-3" />
        </span>
      );
    case 'delegate':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-sky-500/12 text-sky-600 dark:text-sky-400">
          <GitBranch className="h-3 w-3" />
        </span>
      );
    default:
      if (item.isHumanActor) {
        return (
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-sky-500/12 text-sky-600 dark:text-sky-400">
            <User className="h-3 w-3" />
          </span>
        );
      }
      if (item.actorStatus) {
        return (
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-elevated">
            <StatusDot status={item.actorStatus} size="sm" />
          </span>
        );
      }
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-elevated text-muted">
          <MessageSquare className="h-3 w-3" />
        </span>
      );
  }
}

export const MissionLogPanel: React.FC<MissionLogPanelProps> = ({
  mission,
  activeNodeId,
  onSelectNode,
  onJumpToDiff,
}) => {
  const [filter, setFilter] = useState<StreamFilter>('all');
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [expandedItems, setExpandedItems] = useState<Record<string, boolean>>({});

  const nodeMap = useMemo(
    () => new Map<string, MuhoNode>(mission.nodes.map((n) => [n.id, n])),
    [mission.nodes],
  );

  const inboxMap = useMemo(
    () => new Map<string, InboxItem>(mission.inboxItems.map((it) => [it.id, it])),
    [mission.inboxItems],
  );

  const toggleGroup = (groupId: string) => {
    setExpandedGroups((prev) => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  const toggleItem = (itemId: string) => {
    setExpandedItems((prev) => ({ ...prev, [itemId]: !prev[itemId] }));
  };

  const rawItems = useMemo<RawTimelineItem[]>(() => {
    const list: RawTimelineItem[] = [];

    // 1. Live diff summaries from nodes with changes (Level 1 Focus)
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
      const latestEpoch = latestAuditForNode?.ts ?? mission.auditEvents[0]?.ts ?? null;

      list.push({
        tier: 'focus',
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
        headline: `修改了 ${files.length} 个文件`,
        diffNodeId: node.id,
        diffStats: { count: files.length, additions, deletions },
        diffFiles: files.map((f) => ({
          name: basename(f.path),
          additions: f.additions,
          deletions: f.deletions,
        })),
      });
    }

    // 2. Pre-scan delivery outcomes to deduplicate queued + scheduler_woken + delivered triples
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

    // 3. Classify every event into Level 1 Focus vs Level 2 Trace
    for (const ev of mission.auditEvents) {
      const action = ev.hcTrace?.action ?? '';
      if (ev.deliveryType === 'kanban') continue;
      if (action === 'node.interrupted' || action === 'subscription.created') continue;

      const msgIds = extractEventMessageIds(ev);
      if (action === 'message.queued') {
        if (msgIds.some((id) => resolvedMessageIds.has(id))) continue;
        if (ev.payload?.finalStatus === 'cancelled') continue;
      }
      if (
        action === 'scheduler.dispatcher_woken' &&
        msgIds.some((id) => resolvedMessageIds.has(id))
      ) {
        continue;
      }

      const wasSchedulerWakeup = msgIds.some((id) => schedulerWakeupMessageIds.has(id));
      const isSystemSender = SYSTEM_ACTORS.has(ev.from) || wasSchedulerWakeup;
      const fromNode = nodeMap.get(ev.from);
      const showTarget =
        Boolean(ev.to) &&
        ev.to !== 'shared/kanban/' &&
        ev.to !== ev.from &&
        ev.to !== mission.id &&
        !ev.to.includes(',');
      const sortTs = typeof ev.ts === 'number' ? ev.ts : null;
      const sortTime = normalizeTime(ev.timestamp);
      const time = formatEventTime(ev.timestamp, ev.ts);

      // --- Level 1 Focus: Human Decision (inbox.created) ---
      if (action === 'inbox.created') {
        const inboxId = typeof ev.payload?.inboxId === 'string' ? ev.payload.inboxId : '';
        const liveInbox = inboxId ? inboxMap.get(inboxId) : undefined;
        const isOpen = liveInbox ? !liveInbox.resolved : false;
        const title = cleanMessageSummary(
          (typeof ev.payload?.title === 'string' && ev.payload.title) || ev.summary,
        );
        const detailBody =
          liveInbox?.detail ||
          (liveInbox?.summary && liveInbox.summary !== title ? liveInbox.summary : undefined);
        const details: DetailRow[] = [];
        if (liveInbox?.resolvedNote) {
          details.push({ label: '拍板结论', value: liveInbox.resolvedNote });
        }

        list.push({
          tier: 'focus',
          id: `ev-${ev.id}`,
          kind: isOpen ? 'inbox_open' : 'inbox_closed',
          category: 'comm',
          sortTs,
          sortTime,
          time,
          actor: ev.from,
          actorDisplay: formatActor(ev.from),
          actorStatus: fromNode?.status,
          badge: isOpen
            ? { label: '待拍板', cls: 'text-amber-700 dark:text-amber-300 bg-amber-500/15' }
            : {
                label: liveInbox?.resolved ? '已拍板' : '已清理',
                cls: 'text-muted bg-elevated',
              },
          headline: title || '需要人工确认',
          fullBody: detailBody,
          details: details.length > 0 ? details : undefined,
        });
        continue;
      }

      // --- Level 1 Focus: Delivery Error ---
      if (action === 'message.delivery_error') {
        list.push({
          tier: 'focus',
          id: `ev-${ev.id}`,
          kind: 'error',
          category: 'comm',
          sortTs,
          sortTime,
          time,
          actor: ev.from,
          actorDisplay: formatActor(ev.from),
          target: showTarget ? ev.to : undefined,
          badge: { label: '投递失败', cls: 'text-rose-700 dark:text-rose-300 bg-rose-500/12' },
          headline: cleanMessageSummary(ev.summary),
        });
        continue;
      }

      // --- Level 1 Focus: Real Human/Agent Messages, Delegation, Inbox Resolution ---
      const isRealComm =
        action === 'node.delegated' ||
        action === 'inbox.resolved' ||
        (!isSystemSender &&
          (action === 'message.delivered' ||
            action === 'message.queued' ||
            action === 'message.steer' ||
            action === 'message.unconfirmed'));

      if (isRealComm) {
        const fullBody =
          typeof ev.payload?.fullBody === 'string' && ev.payload.fullBody.trim().length > 0
            ? ev.payload.fullBody.trim()
            : undefined;
        const headline = cleanMessageSummary(ev.summary);
        const finalStatus =
          typeof ev.payload?.finalStatus === 'string' ? ev.payload.finalStatus : '';

        let badge: { label: string; cls: string } | undefined;
        if (action === 'node.delegated') {
          badge = { label: '派发', cls: 'text-sky-700 dark:text-sky-300 bg-sky-500/12' };
        } else if (action === 'inbox.resolved') {
          badge = {
            label: '已拍板',
            cls: 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/12',
          };
        } else if (action === 'message.steer') {
          badge = { label: 'Steer', cls: 'text-amber-700 dark:text-amber-300 bg-amber-500/14' };
        } else if (action === 'message.unconfirmed') {
          badge = { label: '待确认', cls: 'text-amber-700 dark:text-amber-300 bg-amber-500/14' };
        } else if (action === 'message.queued' && finalStatus !== 'delivered') {
          badge = {
            label: '排队中',
            cls: 'text-violet-700 dark:text-violet-300 bg-violet-500/12',
          };
        }

        const details: DetailRow[] = [];
        if (typeof ev.payload?.deliveryMode === 'string') {
          details.push({ label: '投递模式', value: ev.payload.deliveryMode });
        }
        if (finalStatus) {
          details.push({
            label: '投递状态',
            value:
              finalStatus === 'delivered'
                ? '已送达'
                : finalStatus === 'queued'
                  ? '排队等待空闲'
                  : finalStatus,
          });
        }

        list.push({
          tier: 'focus',
          id: `ev-${ev.id}`,
          kind: action === 'node.delegated' ? 'delegate' : 'comm',
          category: 'comm',
          sortTs,
          sortTime,
          time,
          actor: ev.from,
          actorDisplay: formatActor(ev.from),
          isHumanActor: isHumanActor(ev.from),
          target: showTarget ? ev.to : undefined,
          actorStatus: fromNode?.status,
          badge,
          headline,
          fullBody: fullBody && fullBody !== headline ? fullBody : undefined,
          details: details.length > 0 ? details : undefined,
        });
        continue;
      }

      // --- Level 2 Trace: Background / Operational / System Triggers ---
      const trace = buildTracePresentation(ev, wasSchedulerWakeup);
      list.push({
        tier: 'trace',
        id: `ev-${ev.id}`,
        iconKind: trace.iconKind,
        groupTag: trace.groupTag,
        sortTs,
        sortTime,
        time,
        actor: ev.from,
        target: showTarget ? ev.to : undefined,
        headline: trace.headline,
        detailText: trace.detailText,
        details: trace.details.length > 0 ? trace.details : undefined,
      });
    }

    return list.sort((a, b) => {
      if (a.sortTs !== null && b.sortTs !== null && a.sortTs !== b.sortTs) {
        return b.sortTs - a.sortTs;
      }
      return b.sortTime.localeCompare(a.sortTime);
    });
  }, [mission.id, mission.nodes, mission.auditEvents, nodeMap, inboxMap]);

  const counts = useMemo(() => {
    let comm = 0;
    let diff = 0;
    let openInbox = 0;
    for (const item of rawItems) {
      if (item.tier === 'focus') {
        if (item.category === 'comm') comm++;
        if (item.category === 'diff') diff++;
        if (item.kind === 'inbox_open') openInbox++;
      }
    }
    return { comm, diff, openInbox };
  }, [rawItems]);

  // Group consecutive Level-2 trace items into calm collapsible bars
  const blocks = useMemo<RenderBlock[]>(() => {
    const filtered = rawItems.filter((item) => {
      if (filter === 'all') return true;
      if (filter === 'comm') return item.tier === 'focus' && item.category === 'comm';
      return item.tier === 'focus' && item.category === 'diff';
    });

    const result: RenderBlock[] = [];
    let pendingTraces: TraceTimelineItem[] = [];

    const flushTraces = () => {
      if (pendingTraces.length === 0) return;
      result.push({
        blockType: 'trace_group',
        id: `grp-${pendingTraces[0].id}`,
        items: pendingTraces,
        latestTime: pendingTraces[0].time,
        summaryText: summarizeTraceGroup(pendingTraces),
        primaryIcon: pendingTraces[0].iconKind,
      });
      pendingTraces = [];
    };

    for (const item of filtered) {
      if (item.tier === 'trace') {
        pendingTraces.push(item);
      } else {
        flushTraces();
        result.push({ blockType: 'focus', item });
      }
    }
    flushTraces();

    return result;
  }, [rawItems, filter]);

  const renderTraceRow = (trace: TraceTimelineItem, nested: boolean) => {
    const isExpanded = Boolean(expandedItems[trace.id]);
    const hasDetails = Boolean(trace.detailText || (trace.details && trace.details.length > 0));
    const jumpNode =
      trace.target && nodeMap.has(trace.target)
        ? trace.target
        : nodeMap.has(trace.actor)
          ? trace.actor
          : undefined;

    return (
      <div key={trace.id} className="min-w-0">
        <button
          type="button"
          onClick={() => {
            if (hasDetails) {
              toggleItem(trace.id);
            } else if (jumpNode) {
              onSelectNode(jumpNode);
            }
          }}
          className={`group flex w-full items-center justify-between gap-2 rounded-md text-left transition-colors ${
            nested ? 'px-2 py-1' : 'px-2.5 py-1.5 bg-elevated/35 hover:bg-elevated/65'
          } ${
            hasDetails || jumpNode
              ? 'hover:bg-elevated/65 cursor-pointer'
              : 'cursor-default'
          }`}
        >
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            {renderTraceIcon(trace.iconKind, 'h-3 w-3')}
            <span className="truncate text-[11.5px] text-secondary group-hover:text-primary transition-colors">
              {trace.headline}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <span className="font-mono-code text-[10px] text-muted/75">{trace.time}</span>
            {hasDetails && (
              <span className="text-muted/60 group-hover:text-secondary">
                {isExpanded ? (
                  <ChevronDown className="h-3 w-3" />
                ) : (
                  <ChevronRight className="h-3 w-3" />
                )}
              </span>
            )}
          </div>
        </button>

        {/* Level 3: On-demand inline detail drawer */}
        {isExpanded && hasDetails && (
          <div className="mt-1 mb-1.5 ml-5 rounded-lg border border-hairline bg-canvas/75 px-2.5 py-2 space-y-1.5">
            {trace.details && trace.details.length > 0 && (
              <div className="space-y-1">
                {trace.details.map((row) => (
                  <div
                    key={`${row.label}-${row.value}`}
                    className="flex items-baseline justify-between gap-2 text-[11px]"
                  >
                    <span className="text-muted shrink-0">{row.label}</span>
                    <span className="font-mono-code text-secondary truncate text-right">
                      {row.value}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {trace.detailText && (
              <p className="text-[11px] leading-relaxed text-secondary whitespace-pre-wrap break-words border-t border-hairline/70 pt-1.5 first:border-t-0 first:pt-0">
                {trace.detailText}
              </p>
            )}

            {jumpNode && (
              <div className="pt-0.5 flex justify-end">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectNode(jumpNode);
                  }}
                  className="inline-flex items-center gap-1 text-[10.5px] font-medium text-secondary hover:text-primary cursor-pointer"
                >
                  <span>打开 {jumpNode}</span>
                  <ExternalLink className="h-2.5 w-2.5" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      {/* Clean 40px Header */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-hairline px-3.5 select-none">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              counts.openInbox > 0 ? 'bg-amber-500 animate-pulse' : 'bg-emerald-500'
            }`}
          />
          <span className="text-[13px] font-semibold text-primary">动态</span>
          {counts.openInbox > 0 && (
            <span className="rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] leading-none font-medium text-amber-700 dark:text-amber-300">
              {counts.openInbox} 待拍板
            </span>
          )}
        </div>

        <div className="flex items-center gap-0.5 text-[11.5px]">
          {(
            [
              { id: 'all', label: '全部', count: 0 },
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

      {/* Progressive Disclosure Stream */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-2.5 space-y-2">
        {blocks.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <Layers className="h-5 w-5 text-muted/40 mb-2" />
            <span className="text-[12px] text-muted">
              {filter === 'comm'
                ? '暂无对话或待拍板记录'
                : filter === 'diff'
                  ? '暂无代码改动'
                  : '暂无动态'}
            </span>
          </div>
        ) : (
          blocks.map((block) => {
            // Level 2: Folded background trace group (or clean 1-line single trace)
            if (block.blockType === 'trace_group') {
              if (block.items.length === 1) {
                return renderTraceRow(block.items[0], false);
              }

              const isOpen = Boolean(expandedGroups[block.id]);
              return (
                <div key={block.id} className="min-w-0">
                  <button
                    type="button"
                    onClick={() => toggleGroup(block.id)}
                    className={`group flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                      isOpen
                        ? 'bg-elevated/75 text-primary'
                        : 'bg-elevated/40 hover:bg-elevated/70 text-secondary'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <span className="text-muted/75 group-hover:text-secondary shrink-0">
                        {isOpen ? (
                          <ChevronDown className="h-3 w-3" />
                        ) : (
                          <ChevronRight className="h-3 w-3" />
                        )}
                      </span>
                      {renderTraceIcon(block.primaryIcon, 'h-3 w-3')}
                      <span className="truncate text-[11.5px]">
                        <span className="font-medium text-primary/85">
                          {block.items.length} 项过程
                        </span>
                        <span className="mx-1 text-muted/60">·</span>
                        <span className="text-muted group-hover:text-secondary">
                          {block.summaryText}
                        </span>
                      </span>
                    </div>

                    <span className="font-mono-code text-[10px] text-muted/75 shrink-0">
                      {block.latestTime}
                    </span>
                  </button>

                  {isOpen && (
                    <div className="mt-1 ml-3 border-l border-hairline pl-2 space-y-0.5">
                      {block.items.map((trace) => renderTraceRow(trace, true))}
                    </div>
                  )}
                </div>
              );
            }

            // Level 1: High-Signal Focus Card
            const { item } = block;
            const actorClickable = nodeMap.has(item.actor);
            const targetClickable = Boolean(item.target && nodeMap.has(item.target));
            const isActiveContext =
              activeNodeId !== null &&
              (item.actor === activeNodeId || item.target === activeNodeId);
            const isExpanded = Boolean(expandedItems[item.id]);
            const hasMore = Boolean(item.fullBody || (item.details && item.details.length > 0));

            const cardClass =
              item.kind === 'inbox_open'
                ? 'border-amber-500/35 border-l-2 border-l-amber-500 bg-amber-500/[0.04]'
                : item.kind === 'error'
                  ? 'border-rose-500/35 border-l-2 border-l-rose-500 bg-rose-500/[0.04]'
                  : item.kind === 'inbox_closed'
                    ? 'border-hairline/80 bg-canvas/30 opacity-85 hover:opacity-100'
                    : 'border-hairline bg-canvas/55 hover:bg-canvas/85';

            return (
              <div
                key={item.id}
                onClick={() => {
                  if (hasMore) toggleItem(item.id);
                }}
                className={`rounded-xl border px-3 py-2.5 transition-colors ${cardClass} ${
                  hasMore ? 'cursor-pointer' : ''
                }`}
              >
                {/* Header Row */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {renderFocusIconBadge(item)}

                    {actorClickable ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectNode(item.actor);
                        }}
                        className={`truncate font-mono-code text-[12px] font-semibold hover:text-accent transition-colors cursor-pointer ${
                          isActiveContext ? 'text-primary' : 'text-primary/90'
                        }`}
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
                        <ArrowRight className="h-3 w-3 text-muted/70 shrink-0" />
                        {targetClickable ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectNode(item.target!);
                            }}
                            className="truncate font-mono-code text-[12px] text-secondary hover:text-primary transition-colors cursor-pointer"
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

                  <div className="flex items-center gap-1 shrink-0">
                    <span className="font-mono-code text-[10.5px] text-muted/80">{item.time}</span>
                    {hasMore && (
                      <span className="text-muted/60">
                        {isExpanded ? (
                          <ChevronDown className="h-3 w-3" />
                        ) : (
                          <ChevronRight className="h-3 w-3" />
                        )}
                      </span>
                    )}
                  </div>
                </div>

                {/* Body */}
                <div className="mt-1.5 pl-[26px]">
                  <div className="flex items-baseline justify-between gap-2">
                    <p
                      className={`text-[12.5px] leading-relaxed break-words ${
                        item.kind === 'inbox_closed' ? 'text-secondary' : 'text-primary/90'
                      } ${isExpanded ? '' : 'line-clamp-2'}`}
                    >
                      {item.headline}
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

                  {/* Level 3: Expanded message body / metadata */}
                  {isExpanded && hasMore && (
                    <div className="mt-2 space-y-1.5 border-t border-hairline/70 pt-2">
                      {item.fullBody && (
                        <p className="text-[12px] leading-relaxed text-secondary whitespace-pre-wrap break-words">
                          {item.fullBody}
                        </p>
                      )}
                      {item.details && item.details.length > 0 && (
                        <div className="space-y-0.5 pt-0.5">
                          {item.details.map((row) => (
                            <div
                              key={`${row.label}-${row.value}`}
                              className="flex items-baseline justify-between gap-2 text-[11px]"
                            >
                              <span className="text-muted">{row.label}</span>
                              <span className="font-mono-code text-secondary text-right">
                                {row.value}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Diff File Chips */}
                  {item.diffFiles && item.diffNodeId && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {item.diffFiles.map((f) => (
                        <button
                          key={f.name}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onJumpToDiff(item.diffNodeId!);
                          }}
                          title={`查看 ${f.name} 改动 (+${f.additions} -${f.deletions})`}
                          className="inline-flex items-center gap-1 rounded-md border border-hairline bg-surface px-1.5 py-0.5 font-mono-code text-[11px] text-secondary hover:border-accent hover:text-primary transition-colors cursor-pointer"
                        >
                          <Sparkles className="h-2.5 w-2.5 text-muted" />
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
