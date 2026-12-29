import { tr, getLocale } from '../i18n';
import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  FileDiff,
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
  Bot,
  X,
} from 'lucide-react';
import { AuditEvent, InboxItem, Mission, MuhoNode, nodeDisplayName, NodeStatus } from '../types/muho';
import { StatusDot } from './StatusBadge';

type StreamFilter = 'all' | 'comm' | 'diff';

interface MissionLogPanelProps {
  mission: Mission;
  activeNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
  onJumpToDiff: (nodeId: string) => void;
  onOpenSharedFile?: (relPath?: string) => void;
  onClose?: () => void;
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
  actorIsMono?: boolean;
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
  actorDisplay: string;
  actorKind: 'human' | 'system' | 'node';
  target?: string;
  actionText: string;
  detailText?: string;
  details?: DetailRow[];
  sharedRelPath?: string;
}

type RawTimelineItem = FocusTimelineItem | TraceTimelineItem;

interface TraceGroupBlock {
  blockType: 'trace_group';
  id: string;
  items: TraceTimelineItem[];
  latestTime: string;
  actorsLabel: string;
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
    get label() { return tr('运行中'); },
    cls: 'text-sky-700 dark:text-sky-300 bg-sky-500/12',
  },
  done: {
    get label() { return tr('已完成'); },
    cls: 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/12',
  },
  blocked: {
    get label() { return tr('阻塞'); },
    cls: 'text-amber-700 dark:text-amber-300 bg-amber-500/12',
  },
  need_human: {
    get label() { return tr('待介入'); },
    cls: 'text-amber-700 dark:text-amber-300 bg-amber-500/12',
  },
  disconnected: {
    get label() { return tr('已断开'); },
    cls: 'text-rose-700 dark:text-rose-300 bg-rose-500/12',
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

function isHumanActor(raw: string): boolean {
  return (
    raw === 'human (Web 工作台)' ||
    raw === 'operator:web' ||
    raw === 'user:web' ||
    raw === 'operator:cli' ||
    raw === 'user:cli'
  );
}

function formatActor(
  raw: string,
  nodeMap?: Map<string, MuhoNode>,
): { label: string; kind: 'human' | 'system' | 'node' } {
  if (raw === 'human (Web 工作台)' || raw === 'operator:web' || raw === 'user:web') {
    return { label: tr('你'), kind: 'human' };
  }
  if (raw === 'operator:cli' || raw === 'user:cli') {
    return { label: 'CLI', kind: 'human' };
  }
  if (SYSTEM_ACTORS.has(raw) || raw.startsWith('system:')) {
    return { label: 'System', kind: 'system' };
  }
  const matched = nodeMap?.get(raw);
  return { label: matched ? nodeDisplayName(matched) : raw, kind: 'node' };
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
    .replace(/^(?:待拍板|等待确认|机器离线|异常告警|状态漂移|终端已结束)[：:]\s*/, '')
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
  actorDisplay: string;
  actorKind: 'human' | 'system' | 'node';
  actionText: string;
  detailText?: string;
  details: DetailRow[];
  sharedRelPath?: string;
} {
  const action = ev.hcTrace?.action ?? '';
  const p = ev.payload ?? {};
  const actor = formatActor(ev.from);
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
      groupTag: tr('读取终端'),
      actorDisplay: actor.label,
      actorKind: actor.kind,
      actionText: tr('读取 {0}', target || tr('终端')),
      details: [
        ...(target ? [{ label: tr('目标节点'), value: target }] : []),
        { label: tr('读取范围'), value: tr('最近 {0} 行输出', lines) },
      ],
    };
  }

  if (action === 'shared.write' || action === 'shared.stage') {
    const relPath = typeof p.path === 'string' ? p.path : '';
    const fileName = relPath ? basename(relPath) : tr('共享文件');
    const bytes = typeof p.bytes === 'number' ? formatBytes(p.bytes) : '';
    const details: DetailRow[] = [];
    if (relPath) details.push({ label: tr('路径'), value: `shared/${relPath}` });
    if (bytes) details.push({ label: tr('大小'), value: bytes });
    if (typeof p.mode === 'string') details.push({ label: tr('模式'), value: p.mode });
    if (typeof p.machine === 'string') details.push({ label: tr('目标机器'), value: p.machine });
    return {
      iconKind: 'shared',
      groupTag: action === 'shared.stage' ? tr('分发文件') : tr('写共享文件'),
      actorDisplay: actor.label,
      actorKind: actor.kind,
      actionText: action === 'shared.stage' ? tr('分发 {0}', fileName) : tr('写入 {0}', fileName),
      details,
      sharedRelPath: relPath || undefined,
    };
  }

  if (
    wasSchedulerWakeup ||
    ev.from === 'system:scheduler' ||
    action === 'scheduler.dispatcher_woken' ||
    action === 'scheduler.node_handover'
  ) {
    const readyIds = Array.isArray(p.readyCardIds) ? p.readyCardIds.map(String) : [];
    const details: DetailRow[] = [{ label: tr('执行角色'), value: tr('System (自动调度器)') }];
    if (target) details.push({ label: tr('目标节点'), value: target });
    if (readyIds.length > 0) details.push({ label: tr('待派发卡片'), value: readyIds.join(', ') });
    if (typeof p.reason === 'string') details.push({ label: tr('触发原因'), value: p.reason });
    return {
      iconKind: 'scheduler',
      groupTag: tr('自动调度'),
      actorDisplay: 'System',
      actorKind: 'system',
      actionText:
        action === 'scheduler.node_handover'
          ? tr('自动交接 → {0}', target || tr('下游节点'))
          : tr('唤醒 {0}{1}', target || 'dispatcher', readyIds.length > 0 ? ` (${readyIds[0]})` : ''),
      detailText: fullBody,
      details,
    };
  }

  if (ev.from === 'system:rules') {
    return {
      iconKind: 'rules',
      groupTag: tr('规则同步'),
      actorDisplay: 'System',
      actorKind: 'system',
      actionText: tr('通知 {0} 刷新上下文', target || tr('节点')),
      detailText: fullBody,
      details: [
        { label: tr('执行角色'), value: tr('System (规则同步)') },
        ...(target ? [{ label: tr('目标节点'), value: target }] : []),
      ],
    };
  }

  if (ev.from === 'system:recovery' || action === 'recovery.auto_resume_triggered') {
    return {
      iconKind: 'node_resume',
      groupTag: tr('自愈恢复'),
      actorDisplay: 'System',
      actorKind: 'system',
      actionText: target ? tr('自愈恢复 {0}', target) : tr('触发断网/休眠自愈恢复'),
      detailText: fullBody,
      details: [
        { label: tr('执行角色'), value: tr('System (自愈监控)') },
        ...(typeof p.trigger === 'string' ? [{ label: tr('触发源'), value: p.trigger }] : []),
      ],
    };
  }

  if (action === 'mission.updated') {
    const parts: string[] = [];
    if (p.backgroundUpdated) parts.push(tr('背景'));
    if (p.knowledgeUpdated) parts.push(tr('知识库'));
    if (p.schedulerUpdated) parts.push(tr('自动调度'));
    if (p.recoveryUpdated) parts.push(tr('恢复策略'));
    return {
      iconKind: 'mission',
      groupTag: tr('更新配置'),
      actorDisplay: actor.label,
      actorKind: actor.kind,
      actionText: tr('更新 Mission 配置'),
      details:
        parts.length > 0
          ? [{ label: tr('变更项'), value: parts.join(tr('、')) }]
          : [{ label: tr('操作者'), value: actor.label }],
    };
  }

  if (action === 'mission.created' || action === 'agents_md.updated') {
    return {
      iconKind: 'mission',
      groupTag: action === 'mission.created' ? tr('创建 Mission') : tr('更新规则'),
      actorDisplay: actor.label,
      actorKind: actor.kind,
      actionText: action === 'mission.created' ? tr('创建了 Mission') : tr('更新了 AGENTS.md'),
      details: [{ label: tr('操作者'), value: actor.label }],
    };
  }

  if (action === 'node.added' || action === 'node.adopted') {
    const machine = typeof p.machine === 'string' ? p.machine : '';
    const agent = typeof p.agent === 'string' ? p.agent : tr('纯终端');
    const details: DetailRow[] = [];
    if (machine) details.push({ label: tr('机器'), value: machine });
    details.push({ label: tr('类型'), value: agent });
    if (typeof p.address === 'string') details.push({ label: tr('终端地址'), value: p.address });
    return {
      iconKind: 'node_add',
      groupTag: action === 'node.adopted' ? tr('接入终端') : tr('新增节点'),
      actorDisplay: actor.label,
      actorKind: actor.kind,
      actionText: `${action === 'node.adopted' ? tr('接入终端') : tr('添加节点')} ${target}`,
      details,
    };
  }

  if (action === 'node.removed') {
    return {
      iconKind: 'node_remove',
      groupTag: tr('删除节点'),
      actorDisplay: actor.label,
      actorKind: actor.kind,
      actionText: tr('删除节点 {0}', target),
      details: [
        { label: tr('终端处理'), value: p.killTerminal ? tr('已同时终止终端') : tr('保留终端进程') },
        { label: tr('操作者'), value: actor.label },
      ],
    };
  }

  if (action === 'node.updated') {
    return {
      iconKind: 'node_update',
      groupTag: tr('更新节点'),
      actorDisplay: actor.label,
      actorKind: actor.kind,
      actionText: tr('更新节点 {0}', target),
      details: [{ label: tr('操作者'), value: actor.label }],
    };
  }

  if (action === 'node.resumed' || action === 'archive.restored') {
    const addr = typeof p.address === 'string' ? p.address : '';
    return {
      iconKind: 'node_resume',
      groupTag: tr('恢复节点'),
      actorDisplay: actor.label,
      actorKind: actor.kind,
      actionText: `${p.action === 'spawn' ? tr('重启节点') : tr('恢复节点')} ${target}`,
      details: [
        ...(addr ? [{ label: tr('终端地址'), value: addr }] : []),
        ...(typeof p.action === 'string' ? [{ label: tr('方式'), value: p.action }] : []),
      ],
    };
  }

  if (action === 'node.archived') {
    return {
      iconKind: 'node_archive',
      groupTag: tr('归档节点'),
      actorDisplay: actor.label,
      actorKind: actor.kind,
      actionText: tr('归档节点 {0}', target),
      details: typeof p.title === 'string' ? [{ label: tr('归档标题'), value: p.title }] : [],
    };
  }

  if (action === 'inbox.cleared' || action === 'inbox.deleted' || action === 'inbox.resolved_all') {
    const count = Number(p.deletedCount ?? p.updatedCount ?? 0);
    return {
      iconKind: 'system',
      groupTag: tr('清理 Inbox'),
      actorDisplay: actor.label,
      actorKind: actor.kind,
      actionText:
        action === 'inbox.cleared'
          ? tr('清空 Inbox{0}', count > 0 ? tr(' ({0} 条)', count) : '')
          : action === 'inbox.resolved_all'
            ? tr('批量已读 Inbox{0}', count > 0 ? tr(' ({0} 条)', count) : '')
            : tr('删除 Inbox 记录'),
      details: [{ label: tr('操作者'), value: actor.label }],
    };
  }

  if (action.startsWith('reconcile')) {
    const count = Array.isArray(p.applied) ? p.applied.length : Number(p.appliedCount ?? 0);
    return {
      iconKind: 'rules',
      groupTag: tr('拓扑对齐'),
      actorDisplay: actor.label,
      actorKind: actor.kind,
      actionText: count > 0 ? tr('对齐拓扑（更新 {0} 节点）', count) : tr('拓扑已对齐'),
      details: [],
    };
  }

  return {
    iconKind: 'system',
    groupTag: tr('系统操作'),
    actorDisplay: actor.label,
    actorKind: actor.kind,
    actionText: cleanMessageSummary(ev.summary) || action || tr('系统事件'),
    detailText: fullBody,
    details: [],
  };
}

function summarizeTraceGroup(items: TraceTimelineItem[]): {
  actorsLabel: string;
  summaryText: string;
} {
  const actorOrder: string[] = [];
  const tagCounts = new Map<string, number>();

  for (const item of items) {
    if (!actorOrder.includes(item.actorDisplay)) {
      actorOrder.push(item.actorDisplay);
    }
    tagCounts.set(item.groupTag, (tagCounts.get(item.groupTag) ?? 0) + 1);
  }

  const actorsLabel =
    actorOrder.length <= 2
      ? actorOrder.join(' / ')
      : tr('{0} 等', actorOrder.slice(0, 2).join(' / '));

  const entries = Array.from(tagCounts.entries());
  const top = entries.slice(0, 2).map(([tag, n]) => (n > 1 ? `${tag} ×${n}` : tag));
  const summaryText = entries.length > 2 ? tr('{0} 等', top.join(tr('、'))) : top.join(tr('、'));

  return { actorsLabel, summaryText };
}

function renderTraceIcon(kind: TraceIconKind, sizeClass = 'h-3.5 w-3.5') {
  switch (kind) {
    case 'terminal':
      return <Terminal className={`${sizeClass} text-slate-500 dark:text-slate-400 shrink-0`} />;
    case 'shared':
      return <FileText className={`${sizeClass} text-indigo-500 dark:text-indigo-400 shrink-0`} />;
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
  onOpenSharedFile,
  onClose,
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
        actorDisplay: nodeDisplayName(node),
        actorIsMono: true,
        actorStatus: node.status,
        badge: STATUS_CHIP[node.status],
        headline: tr('修改了 {0} 个文件', files.length),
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
      const actorInfo = formatActor(ev.from, nodeMap);
      const showTarget =
        Boolean(ev.to) &&
        ev.to !== 'shared/kanban/' &&
        ev.to !== ev.from &&
        ev.to !== mission.id &&
        !ev.to.includes(',');
      const sortTs = typeof ev.ts === 'number' ? ev.ts : null;
      const sortTime = normalizeTime(ev.timestamp);
      const time = formatEventTime(ev.timestamp, ev.ts);

      // --- Level 1 Focus: Human Decision / Node Alert (inbox.created) ---
      if (action === 'inbox.created') {
        const inboxId = typeof ev.payload?.inboxId === 'string' ? ev.payload.inboxId : '';
        const liveInbox = inboxId ? inboxMap.get(inboxId) : undefined;
        const isOpen = liveInbox ? !liveInbox.resolved : false;
        const inboxKind =
          liveInbox?.kind ??
          (typeof ev.payload?.inboxKind === 'string' ? ev.payload.inboxKind : 'need_human');
        const title = cleanMessageSummary(
          (typeof ev.payload?.title === 'string' && ev.payload.title) || ev.summary,
        );
        const rawDetailBody =
          liveInbox?.detail ||
          (liveInbox?.summary && liveInbox.summary !== title ? liveInbox.summary : undefined);
        const detailBody =
          rawDetailBody &&
          rawDetailBody.trim() !==
            'Please inspect the terminal or provide guidance to unblock this node.'
            ? rawDetailBody
            : undefined;
        const details: DetailRow[] = [];
        if (liveInbox?.resolvedNote) {
          details.push({
            label: inboxKind === 'need_human' ? tr('拍板结论') : tr('处理记录'),
            value: liveInbox.resolvedNote,
          });
        }

        const openBadge =
          inboxKind === 'machine_offline'
            ? { label: tr('机器离线'), cls: 'text-rose-700 dark:text-rose-300 bg-rose-500/15' }
            : inboxKind === 'blocked_dialog'
              ? { label: tr('等待确认'), cls: 'text-amber-700 dark:text-amber-300 bg-amber-500/15' }
              : inboxKind === 'drift'
                ? { label: tr('状态漂移'), cls: 'text-amber-700 dark:text-amber-300 bg-amber-500/15' }
                : inboxKind === 'error'
                  ? /\bfinished\b/i.test(title)
                    ? { label: tr('已结束'), cls: 'text-muted bg-elevated' }
                    : { label: tr('异常告警'), cls: 'text-rose-700 dark:text-rose-300 bg-rose-500/15' }
                  : { label: tr('待拍板'), cls: 'text-amber-700 dark:text-amber-300 bg-amber-500/15' };

        list.push({
          tier: 'focus',
          id: `ev-${ev.id}`,
          kind: isOpen ? 'inbox_open' : 'inbox_closed',
          category: 'comm',
          sortTs,
          sortTime,
          time,
          actor: ev.from,
          actorDisplay: actorInfo.label,
          actorIsMono: actorInfo.kind === 'node',
          actorStatus: fromNode?.status,
          badge: isOpen
            ? openBadge
            : {
                label: liveInbox?.resolved
                  ? inboxKind === 'need_human'
                    ? tr('已拍板')
                    : tr('已处理')
                  : tr('已清理'),
                cls: 'text-muted bg-elevated',
              },
          headline: title || tr('需要人工确认'),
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
          actorDisplay: actorInfo.label,
          actorIsMono: actorInfo.kind === 'node',
          target: showTarget ? ev.to : undefined,
          badge: { label: tr('投递失败'), cls: 'text-rose-700 dark:text-rose-300 bg-rose-500/12' },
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
          badge = { label: tr('派发'), cls: 'text-sky-700 dark:text-sky-300 bg-sky-500/12' };
        } else if (action === 'inbox.resolved') {
          badge = {
            label: tr('已拍板'),
            cls: 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/12',
          };
        } else if (action === 'message.steer') {
          badge = { label: 'Steer', cls: 'text-amber-700 dark:text-amber-300 bg-amber-500/14' };
        } else if (action === 'message.unconfirmed') {
          badge = { label: tr('待确认'), cls: 'text-amber-700 dark:text-amber-300 bg-amber-500/14' };
        } else if (action === 'message.queued' && finalStatus !== 'delivered') {
          badge = {
            label: tr('排队中'),
            cls: 'text-violet-700 dark:text-violet-300 bg-violet-500/12',
          };
        }

        const details: DetailRow[] = [];
        if (typeof ev.payload?.deliveryMode === 'string') {
          details.push({ label: tr('投递模式'), value: ev.payload.deliveryMode });
        }
        if (finalStatus) {
          details.push({
            label: tr('投递状态'),
            value:
              finalStatus === 'delivered'
                ? tr('已送达')
                : finalStatus === 'queued'
                  ? tr('排队等待空闲')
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
          actorDisplay: actorInfo.label,
          actorIsMono: actorInfo.kind === 'node',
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
        actorDisplay: trace.actorDisplay,
        actorKind: trace.actorKind,
        target: showTarget ? ev.to : undefined,
        actionText: trace.actionText,
        detailText: trace.detailText,
        details: trace.details.length > 0 ? trace.details : undefined,
        sharedRelPath: trace.sharedRelPath,
      });
    }

    return list.sort((a, b) => {
      if (a.sortTs !== null && b.sortTs !== null && a.sortTs !== b.sortTs) {
        return b.sortTs - a.sortTs;
      }
      return b.sortTime.localeCompare(a.sortTime);
    });
  }, [getLocale(), mission.id, mission.nodes, mission.auditEvents, nodeMap, inboxMap]);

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
      const firstTrace = pendingTraces[0];
      if (!firstTrace) return;
      const { actorsLabel, summaryText } = summarizeTraceGroup(pendingTraces);
      result.push({
        blockType: 'trace_group',
        id: `grp-${firstTrace.id}`,
        items: pendingTraces,
        latestTime: firstTrace.time,
        actorsLabel,
        summaryText,
        primaryIcon: firstTrace.iconKind,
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

  const renderTraceActorTag = (trace: TraceTimelineItem) => {
    if (trace.actorKind === 'system') {
      return (
        <span className="inline-flex items-center gap-0.5 shrink-0 rounded bg-elevated px-1 py-0.5 text-[10px] leading-none font-medium text-secondary">
          <Bot className="h-2.5 w-2.5 text-muted" />
          <span>{trace.actorDisplay}</span>
        </span>
      );
    }
    if (trace.actorKind === 'human') {
      return (
        <span className="shrink-0 text-[11.5px] font-medium text-primary">
          {trace.actorDisplay}
        </span>
      );
    }
    return (
      <span className="shrink-0 font-mono-code text-[11px] font-medium text-primary">
        {trace.actorDisplay}
      </span>
    );
  };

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
          className={`group flex w-full items-center justify-between gap-2 rounded-lg text-left transition-colors ${
            nested
              ? 'px-2 py-1.5 hover:bg-rail'
              : 'px-2.5 py-1.5 bg-rail hover:bg-elevated'
          } ${hasDetails || jumpNode ? 'cursor-pointer' : 'cursor-default'}`}
        >
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            {renderTraceIcon(trace.iconKind, 'h-3 w-3')}
            {renderTraceActorTag(trace)}
            <span className="truncate text-[11.5px] text-secondary group-hover:text-primary transition-colors">
              {trace.actionText}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {trace.sharedRelPath && onOpenSharedFile && (
              <span
                role="button"
                tabIndex={0}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenSharedFile(trace.sharedRelPath);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    e.stopPropagation();
                    onOpenSharedFile(trace.sharedRelPath);
                  }
                }}
                title={tr('在文件中打开 shared/{0}', trace.sharedRelPath)}
                className="rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 dark:text-sky-300 hover:bg-sky-500/20 cursor-pointer"
              >
                {tr('打开')}
              </span>
            )}
            <span className="font-mono-code text-[10px] text-muted">{trace.time}</span>
            {hasDetails && (
              <span className="text-muted group-hover:text-secondary">
                {isExpanded ? (
                  <ChevronDown className="h-3 w-3" />
                ) : (
                  <ChevronRight className="h-3 w-3" />
                )}
              </span>
            )}
          </div>
        </button>

        {/* Level 3: On-demand inline detail drawer (soft tonal surface, no black border) */}
        {isExpanded && hasDetails && (
          <div className="mt-1 mb-1.5 ml-4 rounded-lg bg-rail border border-hairline px-2.5 py-2 space-y-1.5">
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
              <p className="text-[11px] leading-relaxed text-secondary whitespace-pre-wrap break-words border-t border-hairline pt-1.5 first:border-t-0 first:pt-0">
                {trace.detailText}
              </p>
            )}

            {(jumpNode || (trace.sharedRelPath && onOpenSharedFile)) && (
              <div className="pt-0.5 flex items-center justify-end gap-3">
                {trace.sharedRelPath && onOpenSharedFile && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenSharedFile(trace.sharedRelPath);
                    }}
                    className="inline-flex items-center gap-1 text-[10.5px] font-medium text-sky-700 dark:text-sky-300 hover:underline cursor-pointer"
                  >
                    <span>{tr('在文件中预览')}</span>
                    <ExternalLink className="h-2.5 w-2.5" />
                  </button>
                )}
                {jumpNode && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectNode(jumpNode);
                    }}
                    className="inline-flex items-center gap-1 text-[10.5px] font-medium text-secondary hover:text-primary cursor-pointer"
                  >
                    <span>{tr('打开')} {jumpNode}</span>
                    <ExternalLink className="h-2.5 w-2.5" />
                  </button>
                )}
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
      <div className="@container/log-header flex h-10 shrink-0 items-center justify-between gap-2 border-b border-hairline px-3 select-none">
        <div className="flex items-center gap-1.5 min-w-0 overflow-hidden">
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              counts.openInbox > 0 ? 'bg-amber-500 animate-pulse' : 'bg-emerald-500'
            }`}
          />
          <span className="whitespace-nowrap shrink-0 text-[13px] font-semibold text-primary">{tr('动态')}</span>
          {counts.openInbox > 0 && (
            <span
              title={tr('{0} 项待拍板', counts.openInbox)}
              className="whitespace-nowrap shrink-0 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] leading-none font-medium text-amber-700 dark:text-amber-300"
            >
              <span>{counts.openInbox}</span>
              <span className="hidden @[265px]/log-header:inline"> {tr('待拍板')}</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0 text-[11.5px]">
          {(
            [
              { id: 'all', label: tr('全部'), count: 0 },
              { id: 'comm', label: tr('通信'), count: counts.comm },
              { id: 'diff', label: tr('改动'), count: counts.diff },
            ] as { id: StreamFilter; label: string; count: number }[]
          ).map((tab) => (
            <button
              key={tab.id}
              onClick={() => setFilter(tab.id)}
              className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 @[280px]/log-header:px-2 py-0.5 font-medium transition-colors cursor-pointer ${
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
          {onClose && (
            <>
              <span className="mx-0.5 h-3.5 w-px bg-[var(--border-hairline)] shrink-0" />
              <button
                type="button"
                onClick={onClose}
                title={tr('关闭右侧分屏')}
                aria-label={tr('关闭右侧分屏')}
                className="flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Progressive Disclosure Stream */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-2.5 space-y-2">
        {blocks.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <Layers className="h-5 w-5 text-muted opacity-50 mb-2" />
            <span className="text-[12px] text-muted">
              {filter === 'comm'
                ? tr('暂无对话或待拍板记录')
                : filter === 'diff'
                  ? tr('暂无代码改动')
                  : tr('暂无动态')}
            </span>
          </div>
        ) : (
          blocks.map((block) => {
            // Level 2: Folded background trace group (soft tonal pill, zero black borders)
            if (block.blockType === 'trace_group') {
              if (block.items.length === 1 && block.items[0]) {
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
                        ? 'bg-elevated text-primary'
                        : 'bg-rail hover:bg-elevated text-secondary'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 min-w-0 flex-1">
                      <span className="text-muted group-hover:text-secondary shrink-0">
                        {isOpen ? (
                          <ChevronDown className="h-3 w-3" />
                        ) : (
                          <ChevronRight className="h-3 w-3" />
                        )}
                      </span>
                      {renderTraceIcon(block.primaryIcon, 'h-3 w-3')}
                      <span className="truncate text-[11.5px]">
                        <span className="font-medium text-primary">{block.actorsLabel}</span>
                        <span className="mx-1 text-muted">·</span>
                        <span className="text-secondary">{block.summaryText}</span>
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="rounded-full bg-surface px-1.5 py-0.5 font-mono-code text-[9.5px] leading-none text-muted">
                        {block.items.length}
                      </span>
                      <span className="font-mono-code text-[10px] text-muted">
                        {block.latestTime}
                      </span>
                    </div>
                  </button>

                  {isOpen && (
                    <div className="mt-1 ml-3 border-l border-hairline pl-2 space-y-0.5">
                      {block.items.map((trace) => renderTraceRow(trace, true))}
                    </div>
                  )}
                </div>
              );
            }

            // Level 1: High-Signal Focus Card (soft borderless/tonal surface, zero harsh black box)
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
                ? 'bg-amber-500/[0.07] border border-amber-500/25'
                : item.kind === 'error'
                  ? 'bg-rose-500/[0.06] border border-rose-500/25'
                  : item.kind === 'inbox_closed'
                    ? 'bg-rail hover:bg-elevated'
                    : 'bg-rail hover:bg-elevated';

            return (
              <div
                key={item.id}
                onClick={() => {
                  if (hasMore) toggleItem(item.id);
                }}
                className={`rounded-xl px-3 py-2.5 transition-colors ${cardClass} ${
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
                        className={`truncate text-[12px] font-semibold hover:text-accent transition-colors cursor-pointer ${
                          item.actorIsMono ? 'font-mono-code' : ''
                        } ${isActiveContext ? 'text-primary' : 'text-primary'}`}
                      >
                        {item.actorDisplay}
                      </button>
                    ) : (
                      <span
                        className={`truncate text-[12px] font-semibold text-primary ${
                          item.actorIsMono ? 'font-mono-code' : ''
                        }`}
                      >
                        {item.actorDisplay}
                      </span>
                    )}

                    {item.target && (
                      <>
                        <ArrowRight className="h-3 w-3 text-muted shrink-0" />
                        {targetClickable ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectNode(item.target!);
                            }}
                            className="truncate font-mono-code text-[12px] text-secondary hover:text-primary transition-colors cursor-pointer"
                          >
                            {(() => {
                              const tNode = nodeMap.get(item.target!);
                              return tNode ? nodeDisplayName(tNode) : item.target;
                            })()}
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
                    <span className="font-mono-code text-[10.5px] text-muted">{item.time}</span>
                    {hasMore && (
                      <span className="text-muted">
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
                        item.kind === 'inbox_closed' ? 'text-secondary' : 'text-primary'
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
                    <div className="mt-2 space-y-1.5 rounded-lg bg-surface border border-hairline px-2.5 py-2">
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
                          title={tr('查看 {0} 改动 (+{1} -{2})', f.name, f.additions, f.deletions)}
                          className="inline-flex items-center gap-1 rounded-md bg-surface border border-hairline px-1.5 py-0.5 font-mono-code text-[11px] text-secondary hover:text-primary transition-colors cursor-pointer"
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
