import { tr } from '../i18n';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  Handle,
  Position,
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  MarkerType,
  useNodesState,
  useReactFlow,
  type Node,
  type Edge,
  type NodeProps,
  type EdgeProps,
  type Connection,
} from '@xyflow/react';
import {
  CheckCircle2,
  Lock,
  ListChecks,
  Eye,
  CircleDashed,
  Flame,
  RotateCcw,
  ArrowRight,
  ArrowDown,
  ExternalLink,
  X,
  Plus,
  GitBranch,
  AlertCircle,
  PanelRightOpen,
} from 'lucide-react';
import { KanbanCard, Mission } from '../types/muho';
import { requirementLabel } from './RequirementReview';
import {
  computeKanbanDagLayout,
  DAG_CARD_WIDTH,
  dagEdgeId,
  DagDirection,
  DagNodeMeta,
  DagSemanticStatus,
  getRelatedChain,
  wouldCreateCycle,
} from '../utils/kanbanDagLayout';

interface KanbanDagNodeData extends Record<string, unknown> {
  card: KanbanCard;
  meta: DagNodeMeta;
  direction: DagDirection;
  isFocused: boolean;
  isFocusAnchor: boolean;
  isDimmed: boolean;
  isFilterMatch: boolean;
  hasActiveFilter: boolean;
  isCritical: boolean;
  assigneeExists: boolean;
  onInspect: (cardId: string) => void;
  onJumpToNode: (nodeId: string) => void;
  onHoverChange: (cardId: string | null) => void;
}

interface KanbanDagEdgeData extends Record<string, unknown> {
  sourceCardId: string;
  targetCardId: string;
  upstreamStatus: DagSemanticStatus;
  isHighlighted: boolean;
  isDimmed: boolean;
  isCritical: boolean;
  onDeleteDependency: (targetCardId: string, sourceCardId: string) => void;
}

const FIT_VIEW_OPTIONS = { padding: 0.16, maxZoom: 1 } as const;

const STATUS_META: Record<
  DagSemanticStatus,
  {
    label: string;
    barClass: string;
    pillClass: string;
    dotColor: string;
    badgeClass: string;
  }
> = {
  done: {
    get label() { return tr('已完成'); },
    barClass: 'bg-emerald-500',
    pillClass: 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/12 border-emerald-500/30',
    dotColor: '#10b981',
    badgeClass: 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/12',
  },
  review: {
    get label() { return tr('待验收'); },
    barClass: 'bg-amber-500',
    pillClass: 'text-amber-700 dark:text-amber-300 bg-amber-500/12 border-amber-500/30',
    dotColor: '#f59e0b',
    badgeClass: 'text-amber-700 dark:text-amber-300 bg-amber-500/12',
  },
  running: {
    get label() { return tr('执行中'); },
    barClass: 'bg-sky-500',
    pillClass: 'text-sky-700 dark:text-sky-300 bg-sky-500/12 border-sky-500/30',
    dotColor: '#0ea5e9',
    badgeClass: 'text-sky-700 dark:text-sky-300 bg-sky-500/12',
  },
  ready: {
    get label() { return tr('前置已满足'); },
    barClass: 'bg-indigo-500',
    pillClass: 'text-indigo-700 dark:text-indigo-300 bg-indigo-500/12 border-indigo-500/30',
    dotColor: '#6366f1',
    badgeClass: 'text-indigo-700 dark:text-indigo-300 bg-indigo-500/12',
  },
  blocked: {
    get label() { return tr('等前置'); },
    barClass: 'bg-zinc-400 dark:bg-zinc-500',
    pillClass: 'text-secondary bg-elevated border-hairline',
    dotColor: '#71717a',
    badgeClass: 'text-secondary bg-elevated',
  },
  backlog: {
    get label() { return tr('草稿'); },
    barClass: 'bg-zinc-300 dark:bg-zinc-600',
    pillClass: 'text-muted bg-subtle border-hairline',
    dotColor: '#a1a1aa',
    badgeClass: 'text-muted bg-subtle',
  },
};

const PRIORITY_BADGE: Record<'P0' | 'P1' | 'P2', string> = {
  P0: 'text-rose-600 dark:text-rose-400 bg-rose-500/12 border-rose-500/25',
  P1: 'text-amber-600 dark:text-amber-400 bg-amber-500/12 border-amber-500/25',
  P2: 'text-muted bg-elevated border-hairline',
};

const KanbanDagNode: React.FC<NodeProps<Node<KanbanDagNodeData>>> = ({ data }) => {
  const {
    card,
    meta,
    direction,
    isFocused,
    isFocusAnchor,
    isDimmed,
    isFilterMatch,
    hasActiveFilter,
    isCritical,
    assigneeExists,
    onInspect,
    onJumpToNode,
    onHoverChange,
  } = data;

  const statusCfg = STATUS_META[meta.semanticStatus];
  const targetPos = direction === 'LR' ? Position.Left : Position.Top;
  const sourcePos = direction === 'LR' ? Position.Right : Position.Bottom;

  const customTags = useMemo(() => {
    const entries = Object.entries(card.customValues ?? {})
      .filter(([k, v]) => Boolean(v && v.trim()) && k !== 'inbox')
      .slice(0, 2);
    return entries.map(([, v]) => v.trim());
  }, [card.customValues]);

  const borderClass = isFocusAnchor
    ? 'border-accent ring-1 ring-[var(--accent)] shadow-md'
    : isCritical
      ? 'border-rose-500/75 ring-1 ring-rose-500/35 shadow-sm'
      : isFocused
        ? 'border-strong shadow-sm'
        : hasActiveFilter && isFilterMatch
          ? 'border-accent/80 ring-1 ring-[var(--accent)]/30'
          : meta.semanticStatus === 'running'
            ? 'border-sky-500/55'
            : meta.semanticStatus === 'review'
              ? 'border-amber-500/50'
              : meta.semanticStatus === 'ready'
                ? 'border-indigo-500/45'
                : meta.semanticStatus === 'blocked'
                  ? 'border-dashed border-strong/80'
                  : meta.semanticStatus === 'done'
                    ? 'border-emerald-500/35'
                    : 'border-hairline';

  const surfaceOpacityClass = isDimmed
    ? 'opacity-20'
    : meta.semanticStatus === 'backlog' && !isFocused && !isFocusAnchor && !isCritical
      ? 'opacity-78'
      : meta.semanticStatus === 'done' && !isFocused && !isFocusAnchor
        ? 'opacity-88'
        : 'opacity-100';

  return (
    <div
      style={{ width: DAG_CARD_WIDTH }}
      onMouseEnter={() => onHoverChange(card.id)}
      onMouseLeave={() => onHoverChange(null)}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onInspect(card.id);
      }}
      className={`group relative overflow-hidden rounded-xl border bg-surface transition-colors duration-150 cursor-pointer ${borderClass} ${surfaceOpacityClass}`}
    >
      {/* Left semantic status bar */}
      <span
        className={`pointer-events-none absolute inset-y-0 left-0 w-[3px] ${statusCfg.barClass}`}
      />

      {/* Dependency input handle (upstream -> this card) */}
      <Handle
        id="in"
        type="target"
        position={targetPos}
        title={tr('拖入前置依赖')}
        className="!h-2.5 !w-2.5 !border-2 !border-surface !bg-zinc-400 dark:!bg-zinc-500 hover:!bg-[var(--accent)]"
      />

      <div className="pl-3.5 pr-3 py-2.5 space-y-1.5">
        {/* Row 1: Status icon + ID + Priority + Semantic badge / Inspect */}
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5 min-w-0">
            {meta.semanticStatus === 'done' ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
            ) : meta.semanticStatus === 'running' ? (
              <span className="relative flex h-2.5 w-2.5 shrink-0 items-center justify-center">
                <span className="status-pulse absolute inset-0 rounded-full text-yellow-500 dark:text-yellow-400" />
                <span className="relative h-2 w-2 rounded-full bg-yellow-500 dark:bg-yellow-400" />
              </span>
            ) : meta.semanticStatus === 'review' ? (
              <Eye className="h-3.5 w-3.5 shrink-0 text-amber-500" />
            ) : meta.semanticStatus === 'ready' ? (
              <ListChecks className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
            ) : meta.semanticStatus === 'blocked' ? (
              <Lock className="h-3 w-3 shrink-0 text-muted" />
            ) : (
              <CircleDashed className="h-3.5 w-3.5 shrink-0 text-muted" />
            )}

            <span className="truncate font-mono-code text-[11px] font-semibold text-primary">
              {card.id}
            </span>

            <span
              className={`shrink-0 rounded border px-1 py-px font-mono-code text-[9.5px] font-medium leading-tight ${PRIORITY_BADGE[card.priority]}`}
            >
              {card.priority}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {meta.semanticStatus === 'blocked' && meta.depTotalCount > 0 ? (
              <span
                title={tr('前置已完成 {0}/{1}', meta.depDoneCount, meta.depTotalCount)}
                className="rounded px-1.5 py-0.5 font-mono-code text-[9.5px] font-medium bg-elevated text-secondary"
              >
                {meta.depDoneCount}/{meta.depTotalCount}
              </span>
            ) : (
              <span
                className={`rounded px-1.5 py-0.5 text-[9.5px] font-medium ${statusCfg.badgeClass}`}
              >
                {meta.semanticStatus === 'ready' && card.requirement
                  ? requirementLabel(card)
                  : statusCfg.label}
              </span>
            )}

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onInspect(card.id);
              }}
              title={tr('打开卡片详情')}
              className="nodrag nopan flex h-5 w-5 items-center justify-center rounded text-muted opacity-0 group-hover:opacity-100 hover:bg-elevated hover:text-primary transition-opacity cursor-pointer"
            >
              <PanelRightOpen className="h-3 w-3" />
            </button>
          </div>
        </div>

        {/* Row 2: Task title */}
        <div
          title={card.title}
          className={`line-clamp-2 text-[12.5px] font-medium leading-[1.35] min-h-[34px] ${
            meta.semanticStatus === 'done' ? 'text-secondary' : 'text-primary'
          }`}
        >
          {card.title}
        </div>

        {/* Row 3: Assignee + generic custom tags + downstream count */}
        <div className="flex items-center justify-between gap-1.5 pt-0.5 text-[10.5px]">
          <div className="flex items-center gap-1.5 min-w-0">
            {card.assigneeNodeId ? (
              assigneeExists ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onJumpToNode(card.assigneeNodeId!);
                  }}
                  title={tr('跳转到节点 {0}', card.assigneeNodeId)}
                  className="nodrag nopan inline-flex max-w-[118px] items-center gap-1 truncate rounded bg-elevated px-1.5 py-0.5 font-mono-code text-[10px] text-secondary hover:text-primary cursor-pointer"
                >
                  <span className="truncate">{card.assigneeNodeId}</span>
                  <ExternalLink className="h-2.5 w-2.5 shrink-0 opacity-70" />
                </button>
              ) : (
                <span className="max-w-[118px] truncate rounded bg-elevated px-1.5 py-0.5 font-mono-code text-[10px] text-muted">
                  {card.assigneeNodeId}
                </span>
              )
            ) : (
              <span className="text-[10px] text-muted">{tr('未认领')}</span>
            )}

            {card.complexity && (
              <span className="shrink-0 rounded bg-subtle px-1 py-0.5 font-mono-code text-[9.5px] uppercase text-muted">
                {card.complexity[0]}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0 max-w-[120px]">
            {customTags.slice(0, 1).map((tag) => (
              <span
                key={tag}
                title={tag}
                className="truncate max-w-[78px] rounded border border-hairline bg-subtle px-1.5 py-0.5 font-mono-code text-[9.5px] text-muted"
              >
                {tag}
              </span>
            ))}
            {meta.dependents.length > 0 && (
              <span
                title={tr('被 {0} 个下游任务依赖', meta.dependents.length)}
                className="inline-flex items-center gap-0.5 rounded bg-subtle px-1 py-0.5 font-mono-code text-[9.5px] text-muted"
              >
                <GitBranch className="h-2.5 w-2.5" />
                {meta.dependents.length}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Dependency output handle (this card -> downstream dependent) */}
      <Handle
        id="out"
        type="source"
        position={sourcePos}
        title={tr('拖出连线添加到下游任务依赖')}
        className="!h-2.5 !w-2.5 !border-2 !border-surface !bg-zinc-400 dark:!bg-zinc-500 hover:!bg-[var(--accent)]"
      />
    </div>
  );
};

const KanbanDagEdge: React.FC<EdgeProps<Edge<KanbanDagEdgeData>>> = ({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  selected,
  markerEnd,
  data,
}) => {
  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    curvature: 0.28,
  });

  const upstreamStatus = data?.upstreamStatus ?? 'blocked';
  const isHighlighted = Boolean(data?.isHighlighted);
  const isDimmed = Boolean(data?.isDimmed);
  const isCritical = Boolean(data?.isCritical);

  let stroke = 'var(--edge-default)';
  let strokeDasharray: string | undefined;
  let animatedClass = '';

  if (selected) {
    stroke = 'var(--accent)';
  } else if (isCritical) {
    stroke = '#f43f5e';
  } else if (upstreamStatus === 'done') {
    stroke = '#10b981';
  } else if (upstreamStatus === 'running') {
    stroke = '#0ea5e9';
    strokeDasharray = '5 4';
    animatedClass = 'kanban-dag-edge-flow';
  } else if (upstreamStatus === 'review') {
    stroke = '#f59e0b';
    strokeDasharray = '5 4';
    animatedClass = 'kanban-dag-edge-flow';
  } else if (isHighlighted) {
    stroke = 'var(--accent)';
  }

  const strokeWidth = selected ? 2.4 : isCritical || isHighlighted ? 2 : 1.35;
  const opacity = isDimmed && !selected ? 0.14 : isHighlighted || isCritical || selected ? 0.95 : 0.72;

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        markerEnd={markerEnd}
        interactionWidth={18}
        className={animatedClass}
        style={{
          stroke,
          strokeWidth,
          strokeDasharray,
          opacity,
        }}
      />
      {selected && data && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              pointerEvents: 'all',
            }}
            className="nodrag nopan z-30"
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                data.onDeleteDependency(data.targetCardId, data.sourceCardId);
              }}
              title={tr('移除依赖：{0} → {1}', data.sourceCardId, data.targetCardId)}
              className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-surface px-2 py-0.5 text-[10.5px] font-medium text-rose-600 dark:text-rose-400 shadow-md hover:bg-rose-500 hover:text-white transition-colors cursor-pointer"
            >
              <X className="h-3 w-3" />
              {tr('移除依赖')}
            </button>
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
};

const nodeTypes = {
  kanbanDagNode: KanbanDagNode,
};

const edgeTypes = {
  kanbanDagEdge: KanbanDagEdge,
};

export interface KanbanDagViewProps {
  mission: Mission;
  allCards: KanbanCard[];
  matchedCardIds: Set<string>;
  hasActiveFilter: boolean;
  onInspectCard: (cardId: string) => void;
  onJumpToNode: (nodeId: string) => void;
  onUpdateCard: (cardId: string, patch: Partial<KanbanCard>) => void;
  onOpenNewCard: () => void;
}

const KanbanDagInner: React.FC<KanbanDagViewProps> = ({
  mission,
  allCards,
  matchedCardIds,
  hasActiveFilter,
  onInspectCard,
  onJumpToNode,
  onUpdateCard,
  onOpenNewCard,
}) => {
  const { fitView } = useReactFlow();
  const [direction, setDirection] = useState<DagDirection>('LR');
  const [showCriticalPath, setShowCriticalPath] = useState(false);
  const [statusHighlight, setStatusHighlight] = useState<DagSemanticStatus | null>(null);
  const [hoveredCardId, setHoveredCardId] = useState<string | null>(null);
  const [lockedFocusId, setLockedFocusId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);
  const [flowNodes, setFlowNodes, onNodesChange] = useNodesState<Node<KanbanDagNodeData>>([]);

  const prevLayoutSignatureRef = useRef<string>('');
  const noticeTimerRef = useRef<number | null>(null);

  const showNotice = useCallback((tone: 'info' | 'error', text: string) => {
    setNotice({ tone, text });
    if (noticeTimerRef.current) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null);
    }, 3200);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  const nodeIdSet = useMemo(() => new Set(mission.nodes.map((n) => n.id)), [mission.nodes]);
  const cardById = useMemo(() => new Map(allCards.map((c) => [c.id, c])), [allCards]);

  const dag = useMemo(
    () => computeKanbanDagLayout(allCards, direction),
    [allCards, direction],
  );

  // Clear locked focus if card was deleted
  useEffect(() => {
    if (lockedFocusId && !cardById.has(lockedFocusId)) {
      setLockedFocusId(null);
    }
  }, [lockedFocusId, cardById]);

  const activeFocusId = lockedFocusId ?? hoveredCardId;

  const focusChain = useMemo(() => {
    if (!activeFocusId) return null;
    return getRelatedChain(activeFocusId, dag.metaById);
  }, [activeFocusId, dag.metaById]);

  const handleAddDependency = useCallback(
    (targetCardId: string, sourceCardId: string) => {
      const targetCard = cardById.get(targetCardId);
      if (!targetCard) return;
      if (targetCardId === sourceCardId) {
        showNotice('error', tr('任务不能依赖自身'));
        return;
      }
      const existingDeps = targetCard.dependsOn ?? [];
      if (existingDeps.includes(sourceCardId)) {
        showNotice('info', tr('依赖 {0} → {1} 已存在', sourceCardId, targetCardId));
        return;
      }
      if (wouldCreateCycle(allCards, targetCardId, sourceCardId)) {
        showNotice('error', tr('无法添加依赖：{0} → {1} 会形成循环依赖', sourceCardId, targetCardId));
        return;
      }
      onUpdateCard(targetCardId, {
        dependsOn: [...existingDeps, sourceCardId],
      });
      showNotice('info', tr('已添加依赖：{0} → {1}', sourceCardId, targetCardId));
    },
    [allCards, cardById, onUpdateCard, showNotice],
  );

  const handleDeleteDependency = useCallback(
    (targetCardId: string, sourceCardId: string) => {
      const targetCard = cardById.get(targetCardId);
      if (!targetCard) return;
      const nextDeps = (targetCard.dependsOn ?? []).filter((d) => d !== sourceCardId);
      onUpdateCard(targetCardId, { dependsOn: nextDeps });
      setSelectedEdgeId(null);
      showNotice('info', tr('已移除依赖：{0} → {1}', sourceCardId, targetCardId));
    },
    [cardById, onUpdateCard, showNotice],
  );

  const handleConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target) return;
      handleAddDependency(connection.target, connection.source);
    },
    [handleAddDependency],
  );

  // Build topology signature to decide when to auto-relayout & fitView
  const topologySignature = useMemo(() => {
    const depSig = allCards
      .map((c) => `${c.id}:${(c.dependsOn ?? []).slice().sort().join(',')}`)
      .sort()
      .join('|');
    return `${mission.id}::${direction}::${depSig}`;
  }, [mission.id, direction, allCards]);

  useEffect(() => {
    const structureChanged = prevLayoutSignatureRef.current !== topologySignature;

    setFlowNodes((prevNodes) => {
      const prevPosMap = new Map(prevNodes.map((n) => [n.id, n.position]));
      return allCards.map((card) => {
        const meta: DagNodeMeta = dag.metaById[card.id] ?? {
          id: card.id,
          semanticStatus: 'backlog',
          layer: 0,
          isolated: true,
          validDeps: [],
          missingDeps: [],
          dependents: [],
          depDoneCount: 0,
          depTotalCount: 0,
        };
        const isFilterMatch = matchedCardIds.has(card.id);
        const isCriticalNode = showCriticalPath && dag.criticalNodeIds.has(card.id);

        let isFocused = false;
        let isDimmed = false;

        if (focusChain) {
          isFocused = focusChain.relatedNodes.has(card.id);
          isDimmed = !isFocused;
        } else if (showCriticalPath && dag.criticalLength >= 2) {
          isFocused = isCriticalNode;
          isDimmed = !isCriticalNode;
        } else if (statusHighlight) {
          isFocused = meta.semanticStatus === statusHighlight;
          isDimmed = !isFocused;
        } else if (hasActiveFilter) {
          isDimmed = !isFilterMatch;
        }

        const position =
          !structureChanged && prevPosMap.has(card.id)
            ? prevPosMap.get(card.id)!
            : dag.positions[card.id] ?? { x: 36, y: 36 };

        return {
          id: card.id,
          type: 'kanbanDagNode',
          position,
          data: {
            card,
            meta,
            direction,
            isFocused,
            isFocusAnchor: activeFocusId === card.id,
            isDimmed,
            isFilterMatch,
            hasActiveFilter,
            isCritical: isCriticalNode,
            assigneeExists: Boolean(card.assigneeNodeId && nodeIdSet.has(card.assigneeNodeId)),
            onInspect: onInspectCard,
            onJumpToNode,
            onHoverChange: setHoveredCardId,
          },
        };
      });
    });

    if (structureChanged) {
      prevLayoutSignatureRef.current = topologySignature;
      requestAnimationFrame(() => {
        fitView({ duration: 240, ...FIT_VIEW_OPTIONS });
      });
    }
  }, [
    allCards,
    dag,
    direction,
    topologySignature,
    focusChain,
    activeFocusId,
    showCriticalPath,
    statusHighlight,
    hasActiveFilter,
    matchedCardIds,
    nodeIdSet,
    setFlowNodes,
    fitView,
    onInspectCard,
    onJumpToNode,
  ]);

  const flowEdges = useMemo<Edge<KanbanDagEdgeData>[]>(() => {
    const edges: Edge<KanbanDagEdgeData>[] = [];
    for (const card of allCards) {
      const meta = dag.metaById[card.id];
      if (!meta) continue;
      for (const depId of meta.validDeps) {
        const edgeId = dagEdgeId(depId, card.id);
        const upstreamMeta = dag.metaById[depId];
        const upstreamStatus: DagSemanticStatus = upstreamMeta?.semanticStatus ?? 'blocked';
        const isCritical = showCriticalPath && dag.criticalEdgeIds.has(edgeId);

        let isHighlighted = false;
        let isDimmed = false;

        if (focusChain) {
          isHighlighted = focusChain.relatedEdges.has(edgeId);
          isDimmed = !isHighlighted;
        } else if (showCriticalPath && dag.criticalLength >= 2) {
          isHighlighted = isCritical;
          isDimmed = !isCritical;
        } else if (statusHighlight) {
          const touchesStatus =
            upstreamMeta?.semanticStatus === statusHighlight ||
            meta.semanticStatus === statusHighlight;
          isHighlighted = touchesStatus;
          isDimmed = !touchesStatus;
        } else if (hasActiveFilter) {
          const touchesFilter = matchedCardIds.has(depId) || matchedCardIds.has(card.id);
          isDimmed = !touchesFilter;
        }

        const markerColor =
          selectedEdgeId === edgeId
            ? 'var(--accent)'
            : isCritical
              ? '#f43f5e'
              : upstreamStatus === 'done'
                ? '#10b981'
                : upstreamStatus === 'running'
                  ? '#0ea5e9'
                  : upstreamStatus === 'review'
                    ? '#f59e0b'
                    : isHighlighted
                      ? 'var(--accent)'
                      : '#9ca3af';

        edges.push({
          id: edgeId,
          source: depId,
          sourceHandle: 'out',
          target: card.id,
          targetHandle: 'in',
          type: 'kanbanDagEdge',
          selected: selectedEdgeId === edgeId,
          markerEnd: {
            type: MarkerType.ArrowClosed,
            width: 14,
            height: 14,
            color: markerColor,
          },
          data: {
            sourceCardId: depId,
            targetCardId: card.id,
            upstreamStatus,
            isHighlighted,
            isDimmed,
            isCritical,
            onDeleteDependency: handleDeleteDependency,
          },
        });
      }
    }
    return edges;
  }, [
    allCards,
    dag,
    focusChain,
    showCriticalPath,
    statusHighlight,
    hasActiveFilter,
    matchedCardIds,
    selectedEdgeId,
    handleDeleteDependency,
  ]);

  // Support Backspace / Delete keyboard shortcut to remove selected edge
  useEffect(() => {
    if (!selectedEdgeId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Backspace' && e.key !== 'Delete') return;
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      const edge = flowEdges.find((item) => item.id === selectedEdgeId);
      if (edge?.data) {
        e.preventDefault();
        handleDeleteDependency(edge.data.targetCardId, edge.data.sourceCardId);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedEdgeId, flowEdges, handleDeleteDependency]);

  const handleResetLayout = useCallback(() => {
    setLockedFocusId(null);
    setSelectedEdgeId(null);
    setFlowNodes((prev) =>
      prev.map((n) => ({
        ...n,
        position: dag.positions[n.id] ?? n.position,
      })),
    );
    requestAnimationFrame(() => {
      fitView({ duration: 240, ...FIT_VIEW_OPTIONS });
    });
  }, [dag.positions, setFlowNodes, fitView]);

  if (allCards.length === 0) {
    return (
      <div className="flex h-full min-h-0 flex-col items-center justify-center bg-canvas px-6 text-center select-none">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-hairline bg-rail text-secondary">
          <GitBranch className="h-5 w-5" />
        </div>
        <h3 className="mt-3 text-[15px] font-semibold text-primary">{tr('暂无看板任务卡片')}</h3>
        <p className="mt-1 max-w-sm text-[12.5px] text-secondary">
          {tr('创建任务卡片并配置前置依赖（depends_on）后，这里将自动呈现完整的任务依赖 DAG 与执行进度。')}
        </p>
        <button
          type="button"
          onClick={onOpenNewCard}
          className="mt-4 inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[12.5px] font-medium hover:opacity-90 cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" />
          {tr('新建首张卡片')}
        </button>
      </div>
    );
  }

  const donePct =
    dag.summary.total > 0 ? Math.round((dag.summary.done / dag.summary.total) * 100) : 0;

  const statusOrder: DagSemanticStatus[] = [
    'done',
    'review',
    'running',
    'ready',
    'blocked',
    'backlog',
  ];

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas">
      {/* Slim progress & interactive status filter bar */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-surface/50 px-4 py-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-2">
          {/* Segmented progress bar */}
          <div className="flex items-center gap-2">
            <div className="flex h-1.5 w-24 overflow-hidden rounded-full bg-elevated">
              {statusOrder.map((st) => {
                const count = dag.summary[st];
                if (count === 0 || dag.summary.total === 0) return null;
                return (
                  <span
                    key={st}
                    style={{
                      width: `${(count / dag.summary.total) * 100}%`,
                      backgroundColor: STATUS_META[st].dotColor,
                    }}
                    title={`${STATUS_META[st].label}: ${count}`}
                  />
                );
              })}
            </div>
            <span className="font-mono-code text-[11px] font-medium text-primary">
              {dag.summary.done}/{dag.summary.total}
            </span>
            <span className="font-mono-code text-[10.5px] text-muted">({donePct}%)</span>
          </div>

          <span className="hidden sm:inline-block h-3.5 w-px bg-[var(--border-hairline)]" />

          {/* Status quick-highlight pills */}
          <div className="flex flex-wrap items-center gap-1">
            {statusOrder.map((st) => {
              const count = dag.summary[st];
              if (count === 0 && st !== 'done') return null;
              const active = statusHighlight === st;
              return (
                <button
                  key={st}
                  type="button"
                  onClick={() => {
                    setLockedFocusId(null);
                    setShowCriticalPath(false);
                    setStatusHighlight((prev) => (prev === st ? null : st));
                  }}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition-colors cursor-pointer ${
                    active
                      ? STATUS_META[st].pillClass
                      : 'border-transparent text-secondary hover:bg-elevated hover:text-primary'
                  }`}
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: STATUS_META[st].dotColor }}
                  />
                  <span>{STATUS_META[st].label}</span>
                  <span className="font-mono-code text-[10px] opacity-80">{count}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Active focus / isolated stats */}
        <div className="flex items-center gap-2 text-[10.5px] text-muted">
          {lockedFocusId && (
            <button
              type="button"
              onClick={() => setLockedFocusId(null)}
              className="inline-flex items-center gap-1 rounded-md border border-accent/40 bg-accent-soft px-2 py-0.5 font-mono-code text-[10.5px] text-primary hover:opacity-90 cursor-pointer"
            >
              <span>{tr('聚焦:')} {lockedFocusId}</span>
              <X className="h-3 w-3" />
            </button>
          )}
          <span className="hidden md:inline font-mono-code">
            {dag.layerCount > 0 ? tr('{0} 层', dag.layerCount) : tr('无依赖边')}
            {dag.isolatedCount > 0 ? tr(' · {0} 独立', dag.isolatedCount) : ''}
          </span>
        </div>
      </div>

      {/* Main DAG canvas */}
      <div className="relative flex-1 min-h-0 min-w-0">
        {/* Top-right floating DAG controls */}
        <div className="pointer-events-auto absolute right-3 top-3 z-10 flex items-center gap-1.5">
          <div className="inline-flex rounded-lg border border-hairline bg-surface/90 backdrop-blur-md p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setDirection('LR')}
              title={tr('从左到右流水线布局')}
              className={`inline-flex h-6 items-center gap-1 rounded-md px-2 font-medium transition-colors cursor-pointer ${
                direction === 'LR'
                  ? 'bg-elevated text-primary'
                  : 'text-secondary hover:text-primary'
              }`}
            >
              <ArrowRight className="h-3 w-3" />
              {tr('横向')}
            </button>
            <button
              type="button"
              onClick={() => setDirection('TB')}
              title={tr('从上到下分层布局')}
              className={`inline-flex h-6 items-center gap-1 rounded-md px-2 font-medium transition-colors cursor-pointer ${
                direction === 'TB'
                  ? 'bg-elevated text-primary'
                  : 'text-secondary hover:text-primary'
              }`}
            >
              <ArrowDown className="h-3 w-3" />
              {tr('纵向')}
            </button>
          </div>

          <button
            type="button"
            disabled={dag.criticalLength < 2}
            onClick={() => {
              setLockedFocusId(null);
              setStatusHighlight(null);
              setShowCriticalPath((v) => !v);
            }}
            title={
              dag.criticalLength >= 2
                ? tr('高亮未完成任务中的最长阻塞依赖链（{0} 个节点）', dag.criticalLength)
                : tr('当前无未完成的串联阻塞链')
            }
            className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium backdrop-blur-md transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
              showCriticalPath
                ? 'border-rose-500/50 bg-rose-500/12 text-rose-600 dark:text-rose-400'
                : 'border-hairline bg-surface/90 text-secondary hover:text-primary'
            }`}
          >
            <Flame className="h-3 w-3" />
            <span>{tr('关键路径')}</span>
            {dag.criticalLength >= 2 && (
              <span className="font-mono-code text-[10px] opacity-85">{dag.criticalLength}</span>
            )}
          </button>

          <button
            type="button"
            onClick={handleResetLayout}
            title={tr('重置布局并适配视图')}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-surface/90 backdrop-blur-md px-2 text-[11px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
          >
            <RotateCcw className="h-3 w-3" />
            {tr('重置')}
          </button>
        </div>

        {/* Inline feedback banner (cycle rejected / dependency added or removed) */}
        {notice && (
          <div
            className={`pointer-events-none absolute left-1/2 top-3 z-20 -translate-x-1/2 inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[11.5px] font-medium shadow-lg backdrop-blur-md ${
              notice.tone === 'error'
                ? 'border-rose-500/40 bg-surface text-rose-600 dark:text-rose-400'
                : 'border-hairline bg-surface/95 text-primary'
            }`}
          >
            {notice.tone === 'error' && <AlertCircle className="h-3.5 w-3.5 shrink-0" />}
            <span>{notice.text}</span>
          </div>
        )}

        {/* Bottom-left calm legend & interaction hint */}
        <div className="pointer-events-none absolute bottom-3 left-12 z-10 hidden md:flex items-center gap-2.5 rounded-lg border border-hairline bg-surface/90 backdrop-blur-md px-3 py-1.5 text-[10.5px] text-secondary shadow-2xs">
          <span>{tr('单击聚焦依赖链 · 双击编辑卡片 · 拖端点连线加依赖 · 点连线移除')}</span>
        </div>

        <ReactFlow
          nodes={flowNodes}
          edges={flowEdges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onConnect={handleConnect}
          onNodeClick={(_, node) => {
            setSelectedEdgeId(null);
            setLockedFocusId((prev) => (prev === node.id ? null : node.id));
          }}
          onEdgeClick={(_, edge) => {
            setSelectedEdgeId((prev) => (prev === edge.id ? null : edge.id));
          }}
          onPaneClick={() => {
            setLockedFocusId(null);
            setSelectedEdgeId(null);
          }}
          fitView
          fitViewOptions={FIT_VIEW_OPTIONS}
          minZoom={0.28}
          maxZoom={1}
          proOptions={{ hideAttribution: true }}
        >
          <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="var(--flow-dot)" />
          <Controls showInteractive={false} fitViewOptions={FIT_VIEW_OPTIONS} />
          <MiniMap
            pannable
            zoomable
            nodeStrokeWidth={2}
            nodeColor={(n) => {
              const meta = (n.data as KanbanDagNodeData | undefined)?.meta;
              return meta ? STATUS_META[meta.semanticStatus].dotColor : '#71717a';
            }}
            maskColor="var(--bg-canvas)"
            className="kanban-dag-minimap"
          />
        </ReactFlow>
      </div>
    </div>
  );
};

export const KanbanDagView: React.FC<KanbanDagViewProps> = (props) => (
  <ReactFlowProvider>
    <KanbanDagInner {...props} />
  </ReactFlowProvider>
);
