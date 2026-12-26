import { tr } from '../../i18n';
import {
  CircleDot,
  Layers,
  GitFork,
  LayoutGrid,
  Maximize,
  Minus,
  Plus,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { nodeDisplayName, type Mission, type MuhoNode, type NodeStatus } from '../../types/muho';
import { NodeAppIcon } from '../NodeAppIcon';
import { shortHost, StatusDot } from '../StatusBadge';

export type TopologyViewMode = 'tree' | 'constellation' | 'deck';

export interface TopologyViewProps {
  mission: Mission;
  selectedNodeId: string;
  onOpenNodeTab: (nodeId: string) => void;
  onOpenSpawnModal: (parentId: string | null) => void;
  onChangeView: (view: TopologyViewMode) => void;
  onOverview?: () => void;
}

const views = [
  { id: 'tree', get label() { return tr('结构图'); }, icon: GitFork },
  { id: 'constellation', get label() { return tr('星图'); }, icon: CircleDot },
  { id: 'deck', get label() { return tr('甲板'); }, icon: LayoutGrid },
] as const;

export function ToolButton({
  icon: Icon,
  label,
  active,
  onClick,
  children,
}: {
  icon: LucideIcon;
  label: string;
  active?: boolean;
  onClick: () => void;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      className={`inline-flex h-7 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 text-[12px] font-medium transition-colors ${
        active ? 'bg-elevated text-primary' : 'text-secondary hover:bg-rail hover:text-primary'
      }`}
    >
      <Icon size={14} />
      {children}
    </button>
  );
}

export function TopologyToolbar({
  view,
  onOverview,
  onChangeView,
  onOpenSpawnModal,
  children,
}: Pick<TopologyViewProps, 'onChangeView' | 'onOpenSpawnModal' | 'onOverview'> & {
  view: TopologyViewMode;
  children: ReactNode;
}) {
  return (
    <div className="topology-toolbar @container flex shrink-0 flex-wrap items-center gap-1.5 border-b border-hairline bg-surface px-3 py-2">
      <div role="group" aria-label={tr('拓扑视图')} className="toolbar-tabs mr-auto flex items-center gap-0.5">
        {views.map(({ id, label, icon }) => (
          <ToolButton
            key={id}
            icon={icon}
            label={label}
            active={view === id}
            onClick={() => onChangeView(id)}
          >
            <span className="hidden @[480px]:inline">{label}</span>
          </ToolButton>
        ))}
      </div>
      {onOverview && (
        <ToolButton icon={Layers} label={tr('返回总览')} onClick={onOverview}>
          {tr('总览')}
        </ToolButton>
      )}
      <div className="flex flex-wrap items-center gap-0.5">{children}</div>
      {children && <span className="hidden h-4 w-px bg-subtle @[380px]:block" />}
      <button
        type="button"
        title={tr('添加根节点')}
        aria-label={tr('添加节点')}
        onClick={() => onOpenSpawnModal(null)}
        className="toolbar-primary inline-flex h-7 cursor-pointer items-center gap-1 rounded-md bg-accent px-2 text-[12px] font-medium hover:opacity-85"
      >
        <Plus size={14} />
        <span className="hidden @[540px]:inline">{tr('添加节点')}</span>
      </button>
    </div>
  );
}

export const statusLabels: Record<NodeStatus, string> = {
  get working() { return tr('运行中'); },
  get need_human() { return tr('待人工'); },
  get blocked() { return tr('受阻'); },
  get disconnected() { return tr('离线'); },
  get done() { return tr('已完成'); },
  get idle() { return tr('空闲'); },
};

export const stateFill: Record<NodeStatus, string> = {
  working: 'bg-[#dba238] dark:bg-[#e2b558]',
  done: 'bg-[#48a88b] dark:bg-[#5bb99f]',
  idle: 'bg-subtle',
  blocked: 'bg-orange-600 dark:bg-orange-400',
  need_human: 'bg-sky-500 dark:bg-sky-400',
  disconnected: 'bg-rose-500 dark:bg-rose-400',
};

export const orderedStatuses = Object.keys(statusLabels) as NodeStatus[];

export function statusCounts(nodes: MuhoNode[]) {
  const counts = new Map<NodeStatus, number>();
  for (const { status } of nodes) counts.set(status, (counts.get(status) ?? 0) + 1);
  return counts;
}

export function needsAttention(node: MuhoNode) {
  return (
    node.hasPendingRequest || node.status === 'blocked' ||
    node.status === 'need_human' || node.status === 'disconnected'
  );
}

export function nodeTitle(node: MuhoNode) {
  const name = nodeDisplayName(node);
  return [
    name === node.id ? name : `${name} (${node.id})`,
    `${node.agent?.client ?? tr('终端')} · ${shortHost(node.hc.machine)} · ${statusLabels[node.status] ?? node.status}`,
    node.hasPendingRequest && tr('收件箱有待确认事项'),
    node.statusReason || node.agent?.role || node.description,
  ]
    .filter(Boolean)
    .join('\n');
}

export function NodeIcon({ node }: { node: MuhoNode }) {
  return (
    <span className="inline-flex size-[32px] shrink-0 items-center justify-center rounded-lg border border-hairline bg-rail">
      <NodeAppIcon node={node} className="size-[18px]" />
    </span>
  );
}

export function NodeState({ status, count }: { status: NodeStatus; count?: number }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[12px] text-secondary">
      <StatusDot status={status} size="sm" />
      {statusLabels[status] ?? status}
      {count !== undefined && (
        <span className="font-medium tabular-nums text-primary">{count}</span>
      )}
    </span>
  );
}

export function TopologyFooter({ nodes, children }: { nodes: MuhoNode[]; children?: ReactNode }) {
  const counts = statusCounts(nodes);
  return (
    <div className="topology-footer flex min-h-10 shrink-0 items-center justify-between gap-3 border-t border-hairline bg-surface px-4 py-1">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {orderedStatuses.map(
          (status) =>
            counts.has(status) && (
              <NodeState key={status} status={status} count={counts.get(status)} />
            ),
        )}
      </div>
      {children}
    </div>
  );
}

export function ZoomControls({
  zoom,
  onZoomOut,
  onZoomIn,
  onFit,
}: {
  zoom: number;
  onZoomOut: () => void;
  onZoomIn: () => void;
  onFit: () => void;
}) {
  return (
    <div className="flex items-center text-xs tabular-nums text-secondary">
      <ToolButton label={tr('缩小')} icon={Minus} onClick={onZoomOut} />
      <span className="min-w-10 text-center">{Math.round(zoom * 100)}%</span>
      <ToolButton label={tr('放大')} icon={Plus} onClick={onZoomIn} />
      <span className="mx-1 h-4 w-px bg-subtle" />
      <ToolButton label={tr('居中适应')} icon={Maximize} onClick={onFit} />
    </div>
  );
}
