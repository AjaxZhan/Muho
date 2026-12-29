import { tr } from '../i18n';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  BaseEdge,
  type EdgeProps,
  useStore,
  Handle,
  Position,
  Node,
  Edge,
  NodeProps,
  BackgroundVariant,
  useNodesState,
  useReactFlow,
} from '@xyflow/react';
import {
  Activity,
  ArrowLeftRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  Columns2,
  FolderTree,
  GitBranch,
  Maximize2,
  Plus,
  AlertTriangle,
  Clock,
  RotateCcw,
  Share2,
  GitFork,
  X,
  Sparkles,
  Pencil,
  Trash2,
  PowerOff,
} from 'lucide-react';
import {
  GlossaryTriggerModifier,
  HarnessClient,
  Mission,
  MuhoNode,
  nodeDisplayName,
  TerminalTermCapture,
  ThemeId,
  WorkspaceSplitPane,
} from '../types/muho';
import { shortHost, StatusDot } from './StatusBadge';
import { NodeTerminalPanel } from './NodeTerminalPanel';
import { MissionLogPanel } from './MissionLogPanel';
import { ConstellationView } from './topology/ConstellationView';
import { SwarmView } from './topology/SwarmView';
import { FlightDeckView } from './topology/FlightDeckView';

import { NodeAppIcon } from './NodeAppIcon';
import { buildForest } from './topology/forest';
import {
  NodeIcon,
  NodeState,
  nodeTitle,
  ToolButton,
  TopologyFooter,
  TopologyToolbar,
  type TopologyViewMode,
  type TopologyViewProps,
  ZoomControls,
} from './topology/TopologyView';

const TOPOLOGY_VIEW_STORAGE_KEY = 'muho_topology_view_v1';
const SPLIT_RATIO_STORAGE_KEY = 'muho_split_ratio_v1';
const ACTIVITY_WIDTH_STORAGE_KEY = 'muho_activity_width_v1';

function readSavedSplitRatio(): number {
  try {
    if (typeof window !== 'undefined') {
      const raw = window.localStorage.getItem(SPLIT_RATIO_STORAGE_KEY);
      if (raw) {
        const parsed = Number.parseFloat(raw);
        if (Number.isFinite(parsed)) {
          return Math.min(0.75, Math.max(0.25, parsed));
        }
      }
    }
  } catch {
    // Ignore storage errors
  }
  return 0.48;
}

function readSavedActivityWidth(): number {
  try {
    if (typeof window !== 'undefined') {
      const raw = window.localStorage.getItem(ACTIVITY_WIDTH_STORAGE_KEY);
      if (raw) {
        const parsed = Number.parseInt(raw, 10);
        if (Number.isFinite(parsed)) {
          return Math.min(480, Math.max(220, parsed));
        }
      }
    }
  } catch {
    // Ignore storage errors
  }
  return 324;
}

function readSavedTopologyView(): TopologyViewMode | null {
  try {
    const raw = window.localStorage.getItem(TOPOLOGY_VIEW_STORAGE_KEY);
    if (raw === 'tree' || raw === 'constellation' || raw === 'deck') return raw;
  } catch {
    // Ignore storage read errors
  }
  return null;
}

interface MuhoNodeCardData extends Record<string, unknown> {
  muhoNode: MuhoNode;
  selected: boolean;
  isOpenTab: boolean;
  compact: boolean;
  onOpenNodeTab: (id: string) => void;
  onOpenNodeInSplit?: (id: string) => void;
  onSpawnChild: (parentId: string) => void;
  onEditNode: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
}

const regularCard = { width: 260, height: 112 };
const compactCard = { width: 214, height: 78 };
const FIT_VIEW_OPTIONS = { padding: 0.12, maxZoom: 1 } as const;

const MuhoFlowNode: React.FC<NodeProps<Node<MuhoNodeCardData>>> = ({ data }) => {
  const { muhoNode: node, selected, isOpenTab, onSpawnChild, onEditNode, onDeleteNode } = data;
  const issue = node.reconcileState !== 'synced' || node.status === 'disconnected';
  const queued = node.queuedMessages.length;
  const description = node.statusReason || node.agent?.role || node.description;
  const activeBorder = selected
    ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]'
    : 'border-strong hover:border-[var(--text-muted)]';

  return (
    <div
      style={data.compact ? compactCard : regularCard}
      title={nodeTitle(node)}
      className={`group relative flex cursor-pointer flex-col justify-between rounded-xl border bg-surface px-3 py-2.5 shadow-xs transition-colors ${activeBorder}`}
    >
      {node.parent && (
        <Handle
          id="top"
          type="target"
          position={Position.Top}
          className="!border-strong !bg-surface"
        />
      )}
      <Handle id="left" type="target" position={Position.Left} className="!opacity-0" />
      <Handle id="right" type="source" position={Position.Right} className="!opacity-0" />
      <Handle id="left-src" type="source" position={Position.Left} className="!opacity-0" />
      <Handle id="right-tgt" type="target" position={Position.Right} className="!opacity-0" />
      <div className="flex items-center gap-2.5">
        <NodeIcon node={node} />
        <span
          title={nodeTitle(node)}
          className="min-w-0 flex-1 truncate text-[15px] font-semibold text-primary"
        >
          {nodeDisplayName(node)}
        </span>
        <NodeState status={node.status} />
      </div>
      {!data.compact && (
        <div className="truncate text-[13px] text-secondary" title={description}>
          {description}
        </div>
      )}
      <div className="flex items-center gap-1.5 text-[11.5px] text-secondary">
        <span className="min-w-0 flex-1 truncate font-mono-code" title={nodeTitle(node)}>
          {shortHost(node.hc.machine)} · {node.hc.tag}/{node.hc.paneId ?? '—'}
        </span>
        {(node.workspace.isolation === 'git-worktree' || node.workspace.inheritFrom) && (
          <GitBranch size={13} aria-label="worktree" />
        )}
        {queued > 0 && (
          <span title={tr('{0} 条消息待投递', queued)} className="inline-flex items-center gap-1">
            <Clock size={12} />
            {queued}
          </span>
        )}
        {issue && (
          <span title={node.reconcileNote ?? node.reconcileState}>
            <AlertTriangle size={14} className="text-rose-500" />
          </span>
        )}
        {node.ownership === 'adopted' && <span className="shrink-0">{tr('已接入')}</span>}
        <span className="group-hover:hidden group-focus-within:hidden">
          {node.agent?.client ?? tr('终端')}
        </span>
        <div
          onClick={(event) => event.stopPropagation()}
          className="nodrag nopan -my-1.5 hidden gap-0.5 group-hover:flex group-focus-within:flex"
        >
          <ToolButton
            icon={ArrowUpRight}
            label={isOpenTab ? tr('切到终端') : tr('打开终端')}
            onClick={() => data.onOpenNodeTab(node.id)}
          />
          {data.onOpenNodeInSplit && (
            <ToolButton
              icon={Columns2}
              label={tr('在右侧分屏打开')}
              onClick={() => data.onOpenNodeInSplit?.(node.id)}
            />
          )}
          <ToolButton
            icon={Pencil}
            label={tr('编辑节点 {0}', node.id)}
            onClick={() => onEditNode(node.id)}
          />
          <ToolButton
            icon={Trash2}
            label={tr('删除节点 {0}', node.id)}
            onClick={() => onDeleteNode(node.id)}
          />
        </div>
      </div>
      <Handle
        id="bottom"
        type="source"
        position={Position.Bottom}
        className="!border-strong !bg-surface"
      />
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          onSpawnChild(node.id);
        }}
        title={tr('在 {0} 下添加子节点', node.id)}
        className="nodrag nopan absolute -bottom-3 left-1/2 z-20 flex size-6 -translate-x-1/2 cursor-pointer items-center justify-center rounded-full border border-strong bg-surface text-secondary opacity-0 shadow-sm transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-accent hover:text-[var(--accent-fg)]"
      >
        <Plus size={14} />
      </button>
    </div>
  );
};

const nodeTypes = { muhoNode: MuhoFlowNode };

const INDENT = 28;

function BranchEdge({ id, sourceX, sourceY, targetX, targetY, style, type }: EdgeProps) {
  const startX = type === 'outline' ? sourceX - compactCard.width / 2 + 12 : sourceX;
  const spineX = targetX - 16;
  const bendY = sourceY + 24;
  const path = `M ${startX} ${sourceY} V ${bendY} H ${spineX} V ${targetY - 6} q 0 6 6 6 H ${targetX}`;
  return <BaseEdge id={id} path={path} style={style} />;
}

const edgeTypes = { branch: BranchEdge, outline: BranchEdge };

function layoutForest(nodes: MuhoNode[], aspect: number) {
  const { roots, children } = buildForest(nodes);
  const positions = new Map<string, { x: number; y: number }>();
  const edges: Edge[] = [];
  const leaves = nodes.filter((node) => !children.get(node.id)?.length);
  const stacked = leaves.length > 5 && leaves.length < nodes.length;
  const compact = stacked || nodes.length > 8;
  const card = compact ? compactCard : regularCard;
  const column = card.width + 26;
  const row = card.height + (compact ? 48 : 64);
  const columns = Math.max(
    1,
    Math.round(Math.sqrt((nodes.length * aspect * (card.height + 22)) / column)),
  );
  const singleRoot = roots.length === 1 ? roots[0] : undefined;

  function connect(parent: MuhoNode, child: MuhoNode, type: string) {
    edges.push({
      id: `tree-${parent.id}->${child.id}`,
      source: parent.id,
      sourceHandle: 'bottom',
      target: child.id,
      targetHandle: type === 'smoothstep' ? 'top' : 'left',
      type,
    });
  }

  if (stacked) {
    const heads = singleRoot ? (children.get(singleRoot.id) ?? []) : roots;
    const count = Math.min(columns, heads.length);
    const heights = Array<number>(count).fill(singleRoot ? row : 0);
    const widths = Array<number>(count).fill(column);
    const stacks: Array<{ node: MuhoNode; index: number; depth: number; y: number }> = [];
    function stack(node: MuhoNode, index: number, depth: number) {
      const y = heights[index] ?? 0;
      heights[index] = y + card.height + 22;
      widths[index] = Math.max(widths[index] ?? 0, column + depth * INDENT);
      stacks.push({ node, index, depth, y });
      for (const child of children.get(node.id) ?? []) {
        connect(node, child, 'outline');
        stack(child, index, depth + 1);
      }
    }
    for (const head of heads) {
      if (singleRoot) connect(singleRoot, head, 'branch');
      const index = heights.indexOf(Math.min(...heights));
      stack(head, index, 0);
    }
    let width = 0;
    const offsets = widths.map((size) => {
      width += size + 14;
      return width - size - 14;
    });
    if (singleRoot) positions.set(singleRoot.id, { x: (width - column - 14) / 2, y: 0 });
    for (const { node, index, depth, y } of stacks) {
      positions.set(node.id, { x: (offsets[index] ?? 0) + depth * INDENT, y });
    }
  } else {
    let cursor = 0;
    let offset = 0;
    let nextRow = 0;
    function place(node: MuhoNode, depth: number) {
      const start = cursor;
      const kids = children.get(node.id) ?? [];
      if (!kids.length) cursor += column;
      for (const child of kids) {
        connect(node, child, 'smoothstep');
        place(child, depth + 1);
      }
      const y = offset + depth * row;
      positions.set(node.id, { x: (start + cursor - column) / 2, y });
      nextRow = Math.max(nextRow, y + card.height + (kids.length ? 64 : 32));
    }
    roots.forEach((root, index) => {
      if (index % columns === 0) {
        cursor = 0;
        offset = nextRow;
      }
      place(root, 0);
    });
  }
  return { positions, columns, edges, compact };
}

function TreeFooter({ nodes }: { nodes: MuhoNode[] }) {
  const { zoomIn, zoomOut, fitView } = useReactFlow();
  const zoom = useStore((state) => state.transform[2]);
  return (
    <TopologyFooter nodes={nodes}>
      <ZoomControls
        zoom={zoom}
        onZoomIn={() => zoomIn()}
        onZoomOut={() => zoomOut()}
        onFit={() => fitView(FIT_VIEW_OPTIONS)}
      />
    </TopologyFooter>
  );
}

export interface TopologyConsoleTabProps {
  renderHeader?: (paneTabs: React.ReactNode) => React.ReactNode;
  mission: Mission;
  theme: ThemeId;
  liveMode?: boolean;
  activePane: 'topology' | string;
  openNodeTabs: string[];
  selectedNodeId: string;
  splitPane?: WorkspaceSplitPane;
  focusedSplitSide?: 'left' | 'right';
  onFocusSplitSide?: (side: 'left' | 'right') => void;
  onSetSplitPane?: (next: WorkspaceSplitPane) => void;
  onOpenNodeInSplit?: (nodeId: string) => void;
  onSwapSplitPanes?: () => void;
  onToggleSplitNode?: () => void;
  onToggleSplitFiles?: () => void;
  onToggleSplitActivity?: () => void;
  renderCompanionFiles?: () => React.ReactNode;
  onPromoteCompanionFiles?: () => void;
  onActivateTopology: () => void;
  onOpenNodeTab: (nodeId: string) => void;
  onCloseNodeTab: (nodeId: string) => void;
  onSendMessage: (nodeId: string, text: string, mode: 'aware' | 'steer') => void;
  onCompleteTurnFlush: (nodeId: string) => void;
  onFlushQueuedSteer: (nodeId: string) => void;
  onCancelMessage?: (messageId: string, missionId: string) => Promise<void>;
  cancellingMessageId?: string | null;
  onOpenInbox?: () => void;
  onTerminalQuickCommand: (nodeId: string, cmd: string) => void;
  onAppendTerminalLine: (nodeId: string, text: string) => void;
  onOpenSpawnModal: (parentId: string | null) => void;
  onOpenOperatorDrawer?: () => void;
  onEditNode: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onToggleWindowClose: (nodeId: string) => void;
  onRestartNode?: (nodeId: string, options?: { fresh?: boolean }) => void;
  onSwitchNodeHarness?: (nodeId: string, nextClient: HarnessClient) => void;
  onEnsureNodeAlive?: (nodeId: string) => Promise<{ ok: boolean; status: string; error?: string }>;
  restartingNodeIds?: Set<string>;
  onOpenSessionMirror: (nodeId: string) => void;
  onJumpToDiff: (nodeId: string) => void;
  onJumpToFiles?: (nodeId: string) => void;
  onOpenShared?: (relPath?: string) => void;
  onOpenPathInFiles?: (nodeId: string, target: string, fallbackTarget?: string) => boolean;
  glossaryEnabled?: boolean;
  glossaryTrigger?: GlossaryTriggerModifier;
  glossaryContextLines?: number;
  onCaptureGlossaryTerm?: (capture: TerminalTermCapture) => void;
  onOpenSystemUpdates?: () => void;
  forceLogPanelOpen?: boolean;
}

const TopologyCanvasInner: React.FC<
  TopologyViewProps & {
    openNodeTabSet: Set<string>;
    onOpenNodeInSplit?: (nodeId: string) => void;
    onOpenOperatorDrawer?: () => void;
    onEditNode: (nodeId: string) => void;
    onDeleteNode: (nodeId: string) => void;
  }
> = ({
  mission,
  selectedNodeId,
  openNodeTabSet,
  onChangeView,
  onOverview,
  onOpenNodeTab,
  onOpenNodeInSplit,
  onOpenSpawnModal,
  onOpenOperatorDrawer,
  onEditNode,
  onDeleteNode,
}) => {
  const { fitView } = useReactFlow();
  const [showLateralEdges, setShowLateralEdges] = useState(true);
  const [flowNodes, setFlowNodes, onNodesChange] = useNodesState<Node<MuhoNodeCardData>>([]);
  const width = useStore((state) => state.width);
  const height = useStore((state) => state.height);
  const aspect = width && height ? width / height : 1;
  const { positions, columns, edges, compact } = useMemo(
    () => layoutForest(mission.nodes, aspect),
    [mission.nodes, aspect],
  );
  const structure = JSON.stringify([
    mission.id,
    mission.nodes.map((node) => [node.id, node.parent]),
  ]);
  const previousStructure = useRef('');
  const dragged = useRef(false);
  const previousColumns = useRef(columns);

  useEffect(() => {
    if (previousStructure.current !== structure) dragged.current = false;
    const relayout =
      !dragged.current &&
      (previousStructure.current !== structure || previousColumns.current !== columns);
    previousColumns.current = columns;
    previousStructure.current = structure;
    setFlowNodes((existing) => {
      // React Flow hides unmeasured nodes. Keep measurements and drag state across live updates.
      const previous = new Map(existing.map((node) => [node.id, node]));
      return mission.nodes.map((node) => ({
        ...previous.get(node.id),
        id: node.id,
        type: 'muhoNode',
        ...(compact ? compactCard : regularCard),
        position: (!relayout && previous.get(node.id)?.position) || positions.get(node.id) || { x: 0, y: 0 },
        data: {
          muhoNode: node,
          compact,
          selected: node.id === selectedNodeId,
          isOpenTab: openNodeTabSet.has(node.id),
          onSpawnChild: onOpenSpawnModal,
          onOpenNodeTab,
          onOpenNodeInSplit,
          onEditNode,
          onDeleteNode,
        },
      }));
    });
  }, [
    structure,
    columns,
    mission.nodes,
    positions,
    compact,
    selectedNodeId,
    openNodeTabSet,
    setFlowNodes,
    onOpenSpawnModal,
    onOpenNodeTab,
    onOpenNodeInSplit,
    onEditNode,
    onDeleteNode,
  ]);

  useEffect(() => {
    if (!width || !height) return;
    const frame = requestAnimationFrame(() => fitView(FIT_VIEW_OPTIONS));
    return () => cancelAnimationFrame(frame);
  }, [width, height, structure, fitView]);

  const handleResetLayout = () => {
    dragged.current = false;
    setFlowNodes((previous) =>
      previous.map((node) => ({
        ...node,
        position: positions.get(node.id) ?? node.position,
      })),
    );
    requestAnimationFrame(() => fitView({ ...FIT_VIEW_OPTIONS, duration: 240 }));
  };

  const flowEdges = useMemo<Edge[]>(() => {
    const parentEdges = edges.map((edge) => ({
      ...edge,
      style: {
        stroke: edge.target === selectedNodeId ? 'var(--accent)' : 'var(--edge-default)',
        strokeWidth: 1.5,
      },
    }));
    if (!showLateralEdges) return parentEdges;

    const seenPairs = new Set<string>();
    const lateralEdges: Edge[] = [];
    const posMap = new Map(flowNodes.map((fn) => [fn.id, fn.position]));

    const nodes = new Map(mission.nodes.map((node) => [node.id, node]));
    for (const ev of mission.auditEvents) {
      const fromNode = nodes.get(ev.from);
      const toNode = nodes.get(ev.to);
      if (!fromNode || !toNode || ev.from === ev.to) continue;
      if (fromNode.parent === toNode.id || toNode.parent === fromNode.id) continue;
      const pairKey = `${ev.from}->${ev.to}`;
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);

      const fromX = (posMap.get(ev.from) ?? positions.get(ev.from))?.x ?? 0;
      const toX = (posMap.get(ev.to) ?? positions.get(ev.to))?.x ?? 0;
      const goingLeft = toX < fromX;

      lateralEdges.push({
        id: `lateral-${pairKey}`,
        source: ev.from,
        sourceHandle: goingLeft ? 'left-src' : 'right',
        target: ev.to,
        targetHandle: goingLeft ? 'right-tgt' : 'left',
        type: 'default',
        animated: true,

        style: {
          stroke: 'var(--edge-lateral)',
          strokeWidth: 1.5,
          opacity: 0.65,
          strokeDasharray: '5 4',
        },
      });
    }

    return [...parentEdges, ...lateralEdges];
  }, [
    mission.nodes,
    mission.auditEvents,
    selectedNodeId,
    showLateralEdges,
    flowNodes,
    positions,
    edges,
  ]);

  if (mission.nodes.length === 0) {
    return (
      <div className="relative flex flex-1 min-h-0 min-w-0 flex-col items-center justify-center bg-canvas px-6 select-none">
        <div className="flex flex-col items-center text-center max-w-sm">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-hairline bg-rail text-secondary">
            <GitFork className="h-6 w-6" />
          </div>
          <h3 className="mt-4 text-[16px] font-semibold text-primary">{tr('在拓扑画布中添加首个节点')}</h3>
          <p className="mt-1.5 text-[13.5px] text-secondary">
            {tr('添加本机或远端节点开始协作，悬停节点底部可随时向下派生子节点')}
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => onOpenSpawnModal(null)}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-4 text-[13.5px] font-medium hover:opacity-90 transition-opacity cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              {tr('添加首个节点')}
            </button>
            {onOpenOperatorDrawer && (
              <button
                type="button"
                onClick={onOpenOperatorDrawer}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-strong bg-surface px-4 text-[13.5px] font-medium text-primary hover:bg-elevated transition-colors cursor-pointer"
              >
                <Sparkles className="h-4 w-4 text-accent" />
                {tr('让总控 Agent 编排')}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      <TopologyToolbar
        onOverview={onOverview}
        view="tree"
        onChangeView={onChangeView}
        onOpenSpawnModal={onOpenSpawnModal}
      >
        <ToolButton
          icon={Share2}
          label={tr('横向通信流')}
          active={showLateralEdges}
          onClick={() => setShowLateralEdges((value) => !value)}
        >
          <span className="hidden @[600px]:inline">{tr('横向通信流')}</span>
        </ToolButton>
        <ToolButton icon={RotateCcw} label={tr('重置布局')} onClick={handleResetLayout} />
      </TopologyToolbar>
      <div className="topology-tree relative min-h-0 flex-1 bg-rail/60">
        <ReactFlow
          nodes={flowNodes}
          edges={flowEdges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onNodeDragStart={() => {
            dragged.current = true;
          }}
          onNodeClick={(_, node) => onOpenNodeTab(node.id)}
          fitView
          fitViewOptions={FIT_VIEW_OPTIONS}
          minZoom={0.05}
          maxZoom={1.6}
          nodesConnectable={false}
          deleteKeyCode={null}
          proOptions={{ hideAttribution: true }}
        >
          <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="var(--flow-dot)" />
        </ReactFlow>
      </div>
      <TreeFooter nodes={mission.nodes} />
    </>
  );
};

export const TopologyConsoleTab: React.FC<TopologyConsoleTabProps> = ({
  renderHeader,
  mission,
  theme,
  liveMode = false,
  activePane,
  openNodeTabs,
  selectedNodeId,
  splitPane,
  focusedSplitSide = 'left',
  onFocusSplitSide,
  onSetSplitPane,
  onOpenNodeInSplit,
  onSwapSplitPanes,
  onToggleSplitNode,
  onToggleSplitFiles,
  onToggleSplitActivity,
  renderCompanionFiles,
  onPromoteCompanionFiles,
  onActivateTopology,
  onOpenNodeTab,
  onCloseNodeTab,
  onSendMessage,
  onCompleteTurnFlush,
  onFlushQueuedSteer,
  onCancelMessage,
  cancellingMessageId,
  onOpenInbox,
  onTerminalQuickCommand,
  onAppendTerminalLine,
  onOpenSpawnModal,
  onOpenOperatorDrawer,
  onEditNode,
  onDeleteNode,
  onToggleWindowClose,
  onRestartNode,
  onSwitchNodeHarness,
  onEnsureNodeAlive,
  restartingNodeIds,
  onOpenSessionMirror,
  onJumpToDiff,
  onJumpToFiles,
  onOpenShared,
  onOpenPathInFiles,
  glossaryEnabled = true,
  glossaryTrigger = 'meta',
  glossaryContextLines = 8,
  onCaptureGlossaryTerm,
  onOpenSystemUpdates,
  forceLogPanelOpen = false,
}) => {
  const [internalSplitPane, setInternalSplitPane] = useState<WorkspaceSplitPane>(null);
  const resolvedSplitPane: WorkspaceSplitPane =
    splitPane !== undefined ? splitPane : internalSplitPane;
  const effectiveSplitPane: WorkspaceSplitPane = forceLogPanelOpen
    ? { kind: 'activity' }
    : resolvedSplitPane;
  const setSplit = useCallback(
    (next: WorkspaceSplitPane) => {
      if (onSetSplitPane) onSetSplitPane(next);
      else setInternalSplitPane(next);
    },
    [onSetSplitPane],
  );

  const [splitRatio, setSplitRatio] = useState<number>(() => readSavedSplitRatio());
  const [activityWidth, setActivityWidth] = useState<number>(() => readSavedActivityWidth());
  const [splitNodeMenuOpen, setSplitNodeMenuOpen] = useState(false);
  const splitNodeMenuRef = useRef<HTMLDivElement>(null);
  const [topologyViewOverride, setTopologyViewOverride] = useState<TopologyViewMode | null>(() =>
    readSavedTopologyView(),
  );
  const topologyView: TopologyViewMode =
    topologyViewOverride ?? (mission.nodes.length > 15 ? 'constellation' : 'tree');

  const [expandedMission, setExpandedMission] = useState<string | null>(null);
  const large = mission.nodes.length >= 40;
  const onOverview = large ? () => setExpandedMission(null) : undefined;

  const handleChangeTopologyView = useCallback((mode: TopologyViewMode) => {
    setExpandedMission(null);
    setTopologyViewOverride(mode);
    try {
      window.localStorage.setItem(TOPOLOGY_VIEW_STORAGE_KEY, mode);
    } catch {
      // Ignore storage write errors
    }
  }, []);

  const [containerWidth, setContainerWidth] = useState(0);
  const [tabMenu, setTabMenu] = useState<{ nodeId: string; x: number; y: number } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const tabStripRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef<'ratio' | 'activity' | null>(null);
  const splitRatioRef = useRef(splitRatio);
  splitRatioRef.current = splitRatio;
  const activityWidthRef = useRef(activityWidth);
  activityWidthRef.current = activityWidth;

  useEffect(() => {
    const el = stageRef.current ?? containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    setContainerWidth(el.clientWidth);
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setContainerWidth(entry.contentRect.width);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!tabMenu) return;
    const dismiss = () => setTabMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTabMenu(null);
    };
    window.addEventListener('mousedown', dismiss);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', dismiss);
      window.removeEventListener('keydown', onKey);
    };
  }, [tabMenu]);

  useEffect(() => {
    if (!splitNodeMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (
        splitNodeMenuRef.current &&
        e.target instanceof globalThis.Node &&
        !splitNodeMenuRef.current.contains(e.target)
      ) {
        setSplitNodeMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSplitNodeMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [splitNodeMenuOpen]);

  const mergedHeader = Boolean(renderHeader);
  const nodeMap = useMemo(
    () => new Map(mission.nodes.map((n) => [n.id, n])),
    [mission.nodes]
  );

  const validOpenTabs = useMemo(
    () => openNodeTabs.filter((id) => nodeMap.has(id)),
    [openNodeTabs, nodeMap]
  );

  const openNodeTabSet = useMemo(() => new Set(validOpenTabs), [validOpenTabs]);

  const activeNode: MuhoNode | undefined =
    activePane !== 'topology'
      ? nodeMap.get(activePane)
      : undefined;

  // Enforce single-mount invariant: never show the exact same node in both panes at once.
  const splitNode: MuhoNode | undefined =
    effectiveSplitPane?.kind === 'node' &&
    effectiveSplitPane.nodeId &&
    effectiveSplitPane.nodeId !== activePane
      ? nodeMap.get(effectiveSplitPane.nodeId)
      : undefined;

  const mountedNodeIds = useMemo(() => {
    if (!splitNode || openNodeTabSet.has(splitNode.id)) return validOpenTabs;
    return [...validOpenTabs, splitNode.id];
  }, [validOpenTabs, openNodeTabSet, splitNode]);

  const hasSplit = effectiveSplitPane !== null;

  useEffect(() => {
    const strip = tabStripRef.current;
    if (!strip) return;
    const activeEl = strip.querySelector<HTMLElement>('[data-active-tab="true"]');
    activeEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
  }, [activePane, validOpenTabs.length, mergedHeader]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const mode = draggingRef.current;
      if (!mode) return;
      const rect = (stageRef.current ?? containerRef.current)?.getBoundingClientRect();
      const totalWidth = rect ? rect.width : window.innerWidth;
      const rightEdge = rect ? rect.right : window.innerWidth;
      const rawRight = rightEdge - e.clientX;
      if (mode === 'activity') {
        const maxWidth = Math.min(520, Math.max(240, Math.floor(totalWidth * 0.5)));
        const next = Math.min(maxWidth, Math.max(220, Math.round(rawRight)));
        setActivityWidth(next);
      } else {
        const ratio = totalWidth > 0 ? rawRight / totalWidth : 0.48;
        const clamped = Math.min(0.75, Math.max(0.25, ratio));
        setSplitRatio(clamped);
      }
    };
    const onUp = () => {
      const mode = draggingRef.current;
      if (!mode) return;
      draggingRef.current = null;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      try {
        if (mode === 'activity') {
          window.localStorage.setItem(ACTIVITY_WIDTH_STORAGE_KEY, String(activityWidthRef.current));
        } else {
          window.localStorage.setItem(SPLIT_RATIO_STORAGE_KEY, splitRatioRef.current.toFixed(3));
        }
      } catch {
        // Ignore storage errors
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const startResize = () => {
    draggingRef.current = effectiveSplitPane?.kind === 'activity' ? 'activity' : 'ratio';
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  const resetSplitSize = () => {
    if (effectiveSplitPane?.kind === 'activity') {
      setActivityWidth(324);
      try {
        window.localStorage.setItem(ACTIVITY_WIDTH_STORAGE_KEY, '324');
      } catch {
        // Ignore storage errors
      }
    } else {
      const next = effectiveSplitPane?.kind === 'files' ? 0.45 : 0.5;
      setSplitRatio(next);
      try {
        window.localStorage.setItem(SPLIT_RATIO_STORAGE_KEY, next.toFixed(3));
      } catch {
        // Ignore storage errors
      }
    }
  };

  const handleToggleNodeSplitAction = () => {
    if (onToggleSplitNode) {
      onToggleSplitNode();
      return;
    }
    if (effectiveSplitPane?.kind === 'node') {
      setSplit(null);
      return;
    }
    const candidate =
      validOpenTabs.find((id) => id !== activePane) ??
      mission.nodes.find((n) => n.id !== activePane)?.id ??
      '';
    setSplit({ kind: 'node', nodeId: candidate });
  };

  const handleToggleFilesSplitAction = () => {
    if (onToggleSplitFiles) {
      onToggleSplitFiles();
      return;
    }
    setSplit(effectiveSplitPane?.kind === 'files' ? null : { kind: 'files' });
  };

  const handleToggleActivitySplitAction = () => {
    if (onToggleSplitActivity) {
      onToggleSplitActivity();
      return;
    }
    setSplit(effectiveSplitPane?.kind === 'activity' ? null : { kind: 'activity' });
  };

  const handleSelectSplitNode = (nodeId: string) => {
    setSplitNodeMenuOpen(false);
    if (onOpenNodeInSplit) {
      onOpenNodeInSplit(nodeId);
      return;
    }
    if (nodeId === activePane && splitNode && onSwapSplitPanes) {
      onSwapSplitPanes();
      return;
    }
    setSplit({ kind: 'node', nodeId });
  };

  const effectiveRightWidth = useMemo(() => {
    if (!effectiveSplitPane) return 0;
    if (effectiveSplitPane.kind === 'activity') {
      return containerWidth > 0
        ? Math.min(activityWidth, Math.max(220, Math.floor(containerWidth * 0.45)))
        : activityWidth;
    }
    if (containerWidth > 0) {
      const minRight = Math.min(280, Math.floor(containerWidth * 0.45));
      const maxRight = Math.max(minRight, containerWidth - 260);
      return Math.min(maxRight, Math.max(minRight, Math.round(containerWidth * splitRatio)));
    }
    return 460;
  }, [effectiveSplitPane, containerWidth, activityWidth, splitRatio]);

  const availableSplitCandidates = useMemo(
    () => mission.nodes.filter((n) => n.id !== activePane),
    [mission.nodes, activePane],
  );

  const renderRightSplitHeader = (
    mode: 'node' | 'files' | 'activity',
    currentSplitNode?: MuhoNode,
  ) => (
    <div className="split-pane-header @container/split-bar flex h-9 shrink-0 items-center justify-between gap-1.5 border-b border-hairline bg-surface px-2 select-none">
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {/* Compact 3-mode switcher: Session / Files / Activity */}
        <div className="inline-flex shrink-0 items-center rounded-lg border border-hairline bg-elevated/60 p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => {
              if (mode === 'node') return;
              const candidate =
                validOpenTabs.find((id) => id !== activePane) ??
                mission.nodes.find((n) => n.id !== activePane)?.id ??
                '';
              if (candidate && onOpenNodeInSplit) {
                onOpenNodeInSplit(candidate);
              } else {
                setSplit({ kind: 'node', nodeId: candidate });
              }
            }}
            title={tr('在右侧分屏查看另一个会话')}
            className={`inline-flex h-5 items-center gap-1 rounded-md px-1.5 font-medium transition-colors cursor-pointer ${
              mode === 'node'
                ? 'bg-surface text-primary shadow-2xs'
                : 'text-secondary hover:text-primary'
            }`}
          >
            <Columns2 className="h-3 w-3 shrink-0" />
            <span className="hidden @[360px]/split-bar:inline">{tr('会话')}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              if (mode !== 'files') {
                if (onToggleSplitFiles && effectiveSplitPane?.kind !== 'files') {
                  onToggleSplitFiles();
                } else {
                  setSplit({ kind: 'files' });
                }
              }
            }}
            title={tr('在右侧打开只读文件与 Git 变更辅佐视图')}
            className={`inline-flex h-5 items-center gap-1 rounded-md px-1.5 font-medium transition-colors cursor-pointer ${
              mode === 'files'
                ? 'bg-surface text-primary shadow-2xs'
                : 'text-secondary hover:text-primary'
            }`}
          >
            <FolderTree className="h-3 w-3 shrink-0" />
            <span className="hidden @[360px]/split-bar:inline">{tr('文件')}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              if (mode !== 'activity') setSplit({ kind: 'activity' });
            }}
            title={tr('在右侧查看实时动态流')}
            className={`inline-flex h-5 items-center gap-1 rounded-md px-1.5 font-medium transition-colors cursor-pointer ${
              mode === 'activity'
                ? 'bg-surface text-primary shadow-2xs'
                : 'text-secondary hover:text-primary'
            }`}
          >
            <Activity className="h-3 w-3 shrink-0" />
            <span className="hidden @[420px]/split-bar:inline">{tr('动态')}</span>
          </button>
        </div>

        {/* Node Selector Dropdown when in Session Split mode */}
        {mode === 'node' && (
          <div ref={splitNodeMenuRef} className="relative min-w-0 flex-1 max-w-[240px]">
            <button
              type="button"
              onClick={() => setSplitNodeMenuOpen((v) => !v)}
              aria-expanded={splitNodeMenuOpen}
              title={tr('切换右侧分屏会话')}
              className="flex h-6 w-full items-center justify-between gap-1.5 rounded-md border border-hairline bg-elevated/45 px-2 text-[11.5px] text-primary hover:bg-elevated transition-colors cursor-pointer"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                {currentSplitNode ? (
                  <>
                    <StatusDot status={currentSplitNode.status} size="sm" />
                    <NodeAppIcon node={currentSplitNode} />
                    <span className="truncate font-mono-code font-medium">
                      {nodeDisplayName(currentSplitNode)}
                    </span>
                  </>
                ) : (
                  <span className="truncate text-muted">{tr('选择分屏会话…')}</span>
                )}
              </span>
              <ChevronDown className="h-3 w-3 shrink-0 text-muted" />
            </button>

            {splitNodeMenuOpen && (
              <div className="muho-popover absolute left-0 top-full mt-1 z-40 w-60 max-h-72 overflow-y-auto rounded-xl border border-strong bg-surface p-1 shadow-xl text-[12px]">
                <div className="px-2 py-1 text-[10.5px] font-medium text-muted">
                  {tr('选择右侧分屏会话')}
                </div>
                {mission.nodes.length === 0 ? (
                  <div className="px-2.5 py-2 text-[11.5px] text-muted">
                    {tr('当前 Mission 暂无节点')}
                  </div>
                ) : (
                  mission.nodes.map((node) => {
                    const isCurrentRight = currentSplitNode?.id === node.id;
                    const isCurrentLeft = activePane === node.id;
                    return (
                      <button
                        key={node.id}
                        type="button"
                        disabled={isCurrentRight}
                        onClick={() => handleSelectSplitNode(node.id)}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
                          isCurrentRight
                            ? 'bg-elevated/75 text-primary font-medium cursor-default'
                            : 'text-primary hover:bg-elevated cursor-pointer'
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <StatusDot status={node.status} size="sm" />
                          <NodeAppIcon node={node} />
                          <span className="truncate font-mono-code">
                            {nodeDisplayName(node)}
                          </span>
                        </span>
                        {isCurrentRight ? (
                          <Check className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                        ) : isCurrentLeft ? (
                          <span className="shrink-0 rounded bg-elevated px-1.5 py-0.5 text-[10px] text-muted">
                            {currentSplitNode ? tr('交换') : tr('左侧')}
                          </span>
                        ) : (
                          <span className="shrink-0 font-mono-code text-[10px] text-muted">
                            {shortHost(node.hc.machine)}
                          </span>
                        )}
                      </button>
                    );
                  })
                )}
                <div className="my-1 h-px bg-[var(--border-hairline)]" />
                <button
                  type="button"
                  onClick={() => {
                    setSplitNodeMenuOpen(false);
                    onOpenSpawnModal(activeNode?.id ?? selectedNodeId ?? null);
                  }}
                  className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5 shrink-0" />
                  <span>{tr('派生新节点')}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        {mode === 'node' && currentSplitNode && activeNode && onSwapSplitPanes && (
          <button
            type="button"
            onClick={onSwapSplitPanes}
            title={tr('交换左右分屏会话')}
            aria-label={tr('交换左右分屏会话')}
            className="flex h-6 w-6 items-center justify-center rounded-md text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" />
          </button>
        )}
        {mode === 'files' && onPromoteCompanionFiles && (
          <button
            type="button"
            onClick={onPromoteCompanionFiles}
            title={tr('在独立「文件」页签全屏打开')}
            aria-label={tr('全屏打开文件')}
            className="flex h-6 w-6 items-center justify-center rounded-md text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
        )}
        {!forceLogPanelOpen && (
          <button
            type="button"
            onClick={() => setSplit(null)}
            title={tr('关闭右侧分屏')}
            aria-label={tr('关闭右侧分屏')}
            className="flex h-6 w-6 items-center justify-center rounded-md text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );

  const paneTabs = (
    <div className="topology-tabs @container/tab-strip flex w-full h-10 shrink-0 items-center justify-between gap-2 border-b border-hairline bg-rail/60 px-2 select-none">
      <div
        data-tauri-drag-region={mergedHeader || undefined}
        ref={tabStripRef}
        className="flex flex-1 items-center gap-1 min-w-0 overflow-x-auto no-scrollbar"
      >
        {/* Pinned Topology Tab */}
        <button
          aria-current={activePane === 'topology' ? 'page' : undefined}
          data-active-tab={activePane === 'topology' ? 'true' : undefined}
          onClick={onActivateTopology}
          className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-[12px] font-medium transition-colors cursor-pointer ${
            activePane === 'topology'
              ? 'bg-surface text-primary border border-hairline shadow-2xs'
              : 'text-secondary hover:bg-elevated/70 hover:text-primary border border-transparent'
          }`}
        >
          <GitFork className={`h-3.5 w-3.5 ${activePane === 'topology' ? 'text-accent' : 'text-muted'}`} />
          <span>{tr('拓扑')}</span>
          {!mergedHeader && (
            <span className="font-mono-code text-[10px] text-muted">
              {mission.nodes.length}
            </span>
          )}
        </button>

        {validOpenTabs.length > 0 && (
          <span className="h-4 w-px bg-[var(--border-hairline)] mx-0.5 shrink-0" />
        )}

        {/* Open Node Terminal Tabs (Herdr style + Split indicator) */}
        {validOpenTabs.map((nodeId) => {
          const node = nodeMap.get(nodeId)!;
          const isLeftActive = activePane === nodeId;
          const isRightActive = splitNode?.id === nodeId;
          const isVisible = isLeftActive || isRightActive;
          return (
            <div
              key={nodeId}
              data-active-tab={isLeftActive ? 'true' : undefined}
              data-split-tab={isRightActive ? 'true' : undefined}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setTabMenu({ nodeId, x: e.clientX, y: e.clientY });
              }}
              title={tr('{0}{1} · {2} ({3}) — Alt+点击右侧分屏，右键打开菜单', nodeDisplayName(node), node.name && node.name !== node.id ? ` (${node.id})` : '', node.hc.machine, node.status)}
              className={`group inline-flex h-7 max-w-[210px] shrink-0 items-center whitespace-nowrap rounded-lg pr-1.5 text-[12px] transition-colors cursor-pointer ${
                isLeftActive
                  ? 'bg-surface text-primary border border-hairline shadow-2xs font-medium'
                  : isRightActive
                    ? 'bg-accent-soft/60 text-primary border border-[var(--accent)]/35 font-medium'
                    : 'text-secondary hover:bg-elevated/70 hover:text-primary border border-transparent'
              }`}
            >
              <button
                type="button"
                aria-current={isVisible ? 'page' : undefined}
                onClick={(e) => {
                  if (e.altKey && onOpenNodeInSplit) {
                    e.preventDefault();
                    onOpenNodeInSplit(nodeId);
                    return;
                  }
                  onOpenNodeTab(nodeId);
                }}
                className="inline-flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-lg pl-2.5 pr-1.5"
              >
                <StatusDot status={node.status} size="sm" />
                <NodeAppIcon node={node} />
                <span className="truncate font-mono-code text-[11.5px]">
                  {nodeDisplayName(node)}
                </span>
                {isRightActive && (
                  <span
                    title={tr('正在右侧分屏显示')}
                    className="inline-flex items-center rounded bg-[var(--accent)]/15 px-1 py-0.2 text-[9.5px] font-semibold text-accent shrink-0"
                  >
                    <Columns2 className="h-2.5 w-2.5" />
                  </span>
                )}
                {node.queuedMessages.length > 0 && (
                  <span className="rounded-full bg-violet-500/15 px-1 font-mono-code text-[9.5px] font-semibold text-violet-600 dark:text-violet-300 shrink-0">
                    {node.queuedMessages.length}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => onCloseNodeTab(nodeId)}
                aria-label={`${tr('关闭标签')} · ${nodeDisplayName(node)}`}
                title={tr('关闭标签')}
                className={`ml-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted hover:bg-elevated hover:text-primary transition-opacity cursor-pointer ${
                  isVisible ? 'opacity-75 hover:opacity-100' : 'opacity-0 group-hover:opacity-80 focus-visible:opacity-100'
                }`}
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          );
        })}

        {/* "+" Spawn Node button right after tabs */}
        <button
          onClick={() => onOpenSpawnModal(activeNode?.id ?? selectedNodeId ?? null)}
          title={tr('派生新节点')}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Right side: Split Session + Companion Files + Activity toggle */}
      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          aria-label={tr('分屏会话')}
          aria-expanded={effectiveSplitPane?.kind === 'node'}
          onClick={handleToggleNodeSplitAction}
          title={
            effectiveSplitPane?.kind === 'node'
              ? tr('关闭会话分屏 (⌘\\)')
              : tr('分屏查看另一个会话 (⌘\\)')
          }
          className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[11.5px] font-medium transition-colors cursor-pointer ${
            effectiveSplitPane?.kind === 'node'
              ? 'bg-surface border border-hairline text-primary shadow-2xs'
              : 'text-secondary hover:bg-elevated hover:text-primary border border-transparent'
          }`}
        >
          <Columns2 className="h-3.5 w-3.5 shrink-0" />
          {!mergedHeader && <span className="hidden @[380px]/tab-strip:inline">{tr('分屏')}</span>}
        </button>
        <button
          type="button"
          aria-label={tr('文件视图')}
          aria-expanded={effectiveSplitPane?.kind === 'files'}
          onClick={handleToggleFilesSplitAction}
          title={
            effectiveSplitPane?.kind === 'files'
              ? tr('关闭右侧文件辅佐视图 (⌘⇧E)')
              : tr('在右侧打开文件与 Git 辅佐视图 (⌘⇧E)')
          }
          className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[11.5px] font-medium transition-colors cursor-pointer ${
            effectiveSplitPane?.kind === 'files'
              ? 'bg-surface border border-hairline text-primary shadow-2xs'
              : 'text-secondary hover:bg-elevated hover:text-primary border border-transparent'
          }`}
        >
          <FolderTree className="h-3.5 w-3.5 shrink-0" />
          {!mergedHeader && <span className="hidden @[440px]/tab-strip:inline">{tr('文件')}</span>}
        </button>
        <button
          type="button"
          aria-label={tr('动态')}
          aria-expanded={effectiveSplitPane?.kind === 'activity'}
          onClick={handleToggleActivitySplitAction}
          title={
            effectiveSplitPane?.kind === 'activity'
              ? tr('收起右侧动态流')
              : tr('展开右侧动态流')
          }
          className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[11.5px] font-medium transition-colors cursor-pointer ${
            effectiveSplitPane?.kind === 'activity'
              ? 'bg-surface border border-hairline text-primary shadow-2xs'
              : 'text-secondary hover:bg-elevated hover:text-primary border border-transparent'
          }`}
        >
          <Activity className="h-3.5 w-3.5 shrink-0" />
          {!mergedHeader && <span className="hidden @[500px]/tab-strip:inline">{tr('动态')}</span>}
        </button>
      </div>
    </div>
  );

  // Keep the pane subtree in the same React position as the sidebar toggles.
  const workspace = (
    <div ref={containerRef} className="flex flex-1 min-w-0 min-h-0 flex-col bg-canvas overflow-hidden">
      {!mergedHeader && paneTabs}

      {/* Custom Node Tab Right-Click Context Menu (replaces WebView native Reload menu) */}
      {tabMenu && (() => {
        const targetNode = nodeMap.get(tabMenu.nodeId);
        if (!targetNode) return null;
        const isRestarting = Boolean(restartingNodeIds?.has(targetNode.id));
        const isTargetInRightSplit = splitNode?.id === targetNode.id;
        return (
          <div
            style={{
              left: Math.min(tabMenu.x, window.innerWidth - 236),
              top: Math.min(tabMenu.y, window.innerHeight - 230),
            }}
            onMouseDown={(e) => e.stopPropagation()}
            className="fixed z-50 w-56 rounded-xl border border-strong bg-surface p-1 shadow-xl text-[12px] select-none"
          >
            <div className="px-2.5 py-1 text-[10.5px] font-mono-code text-muted truncate border-b border-hairline mb-1">
              {targetNode.id} · {targetNode.hc.machine}
            </div>
            {isTargetInRightSplit ? (
              <>
                {activeNode && onSwapSplitPanes && (
                  <button
                    type="button"
                    onClick={() => {
                      setTabMenu(null);
                      onSwapSplitPanes();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-primary hover:bg-elevated cursor-pointer"
                  >
                    <ArrowLeftRight className="h-3.5 w-3.5 shrink-0 text-accent" />
                    <span className="whitespace-nowrap">{tr('与左侧交换位置')}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setTabMenu(null);
                    setSplit(null);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                >
                  <X className="h-3.5 w-3.5 shrink-0" />
                  <span className="whitespace-nowrap">{tr('关闭右侧分屏')}</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setTabMenu(null);
                  handleSelectSplitNode(targetNode.id);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-primary hover:bg-elevated cursor-pointer"
              >
                <Columns2 className="h-3.5 w-3.5 shrink-0 text-accent" />
                <span className="whitespace-nowrap">{tr('在右侧分屏打开')}</span>
              </button>
            )}
            <div className="my-1 h-px bg-[var(--border-hairline)]" />
            {liveMode && onRestartNode && (
              <>
                <button
                  type="button"
                  disabled={isRestarting}
                  onClick={() => {
                    setTabMenu(null);
                    onRestartNode(targetNode.id, { fresh: false });
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-primary hover:bg-elevated disabled:opacity-50 cursor-pointer"
                >
                  <RotateCcw
                    className={`h-3.5 w-3.5 shrink-0 text-emerald-500 ${isRestarting ? 'animate-spin' : ''}`}
                  />
                  <span className="whitespace-nowrap">
                    {isRestarting
                      ? tr('重启中…')
                      : targetNode.agent
                        ? tr('重启并恢复会话')
                        : tr('重启终端')}
                  </span>
                </button>
                {targetNode.agent && (
                  <button
                    type="button"
                    disabled={isRestarting}
                    onClick={() => {
                      setTabMenu(null);
                      onRestartNode(targetNode.id, { fresh: true });
                    }}
                    title={tr('清空当前 Session ID 并重启终端新建会话')}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 cursor-pointer"
                  >
                    <PowerOff className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                    <span className="whitespace-nowrap">{tr('重启并新建会话')}</span>
                  </button>
                )}
              </>
            )}
            <button
              type="button"
              onClick={() => {
                setTabMenu(null);
                onEditNode(targetNode.id);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
            >
              <Pencil className="h-3.5 w-3.5 shrink-0" />
              <span className="whitespace-nowrap">{tr('编辑节点')}</span>
            </button>
            <div className="my-1 h-px bg-[var(--border-hairline)]" />
            <button
              type="button"
              onClick={() => {
                setTabMenu(null);
                onCloseNodeTab(targetNode.id);
              }}
              title={tr('关闭标签页（不停止后台终端）')}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
            >
              <X className="h-3.5 w-3.5 shrink-0" />
              <span className="whitespace-nowrap">{tr('关闭标签页')}</span>
            </button>
          </div>
        );
      })()}

      {/* Unified Split Stage: Left (order: 1) | Divider (order: 2) | Right Split (order: 3) */}
      <div ref={stageRef} className="relative flex flex-1 min-w-0 min-h-0 overflow-hidden">
        {/* Main Left Pane: Topology Canvas when activePane === 'topology' */}
        {!activeNode && (
          <div
            data-tour="topology-canvas"
            style={{ order: 1 }}
            onMouseDown={() => onFocusSplitSide?.('left')}
            className="relative flex flex-1 min-w-0 min-h-0 flex-col"
          >
            {large && expandedMission !== mission.id ? (
              <SwarmView
                width={containerWidth - (hasSplit ? effectiveRightWidth + 4 : 0)}
                key={mission.id}
                view={topologyView}
                mission={mission}
                selectedNodeId={selectedNodeId}
                onChangeView={handleChangeTopologyView}
                onOpenNodeTab={onOpenNodeTab}
                onOpenSpawnModal={onOpenSpawnModal}
                onFullView={() => setExpandedMission(mission.id)}
              />
            ) : mission.nodes.length > 0 && topologyView === 'constellation' ? (
              <ConstellationView
                onOverview={onOverview}
                onChangeView={handleChangeTopologyView}
                mission={mission}
                selectedNodeId={selectedNodeId}
                onOpenNodeTab={onOpenNodeTab}
                onOpenSpawnModal={onOpenSpawnModal}
              />
            ) : mission.nodes.length > 0 && topologyView === 'deck' ? (
              <FlightDeckView
                onOverview={onOverview}
                onChangeView={handleChangeTopologyView}
                mission={mission}
                selectedNodeId={selectedNodeId}
                onOpenNodeTab={onOpenNodeTab}
                onOpenSpawnModal={onOpenSpawnModal}
              />
            ) : (
              <ReactFlowProvider>
                <TopologyCanvasInner
                  onOverview={onOverview}
                  onChangeView={handleChangeTopologyView}
                  mission={mission}
                  selectedNodeId={selectedNodeId}
                  openNodeTabSet={openNodeTabSet}
                  onOpenNodeTab={onOpenNodeTab}
                  onOpenNodeInSplit={handleSelectSplitNode}
                  onOpenSpawnModal={onOpenSpawnModal}
                  onOpenOperatorDrawer={onOpenOperatorDrawer}
                  onEditNode={onEditNode}
                  onDeleteNode={onDeleteNode}
                />
              </ReactFlowProvider>
            )}
          </div>
        )}

        {/* Single flat list of persistent mounted terminals: swapping Left <-> Right never drops WS or replays history */}
        {mountedNodeIds.map((nodeId) => {
          const tabNode = nodeMap.get(nodeId)!;
          const isLeft = activePane === nodeId;
          const isRight = splitNode?.id === nodeId;
          const isVisible = isLeft || isRight;
          const isDualTerminals = Boolean(activeNode && splitNode);
          const isFocusedPane = isLeft
            ? !hasSplit || focusedSplitSide === 'left'
            : isRight
              ? focusedSplitSide === 'right'
              : false;
          return (
            <div
              key={`${mission.id}:${nodeId}`}
              style={
                isRight
                  ? { width: effectiveRightWidth, order: 3 }
                  : isLeft
                    ? { order: 1 }
                    : undefined
              }
              onMouseDown={
                isLeft
                  ? () => onFocusSplitSide?.('left')
                  : isRight
                    ? () => onFocusSplitSide?.('right')
                    : undefined
              }
              className={
                isLeft
                  ? 'flex flex-1 min-w-0 min-h-0 flex-col'
                  : isRight
                    ? 'flex shrink-0 min-w-0 min-h-0 flex-col bg-canvas'
                    : 'hidden'
              }
            >
              {isRight && renderRightSplitHeader('node', tabNode)}
              <div className="flex flex-1 min-h-0 flex-col">
                <NodeTerminalPanel
                  missionId={mission.id}
                  node={tabNode}
                  theme={theme}
                  visible={isVisible}
                  focused={isFocusedPane}
                  splitActiveHighlight={isDualTerminals && isFocusedPane}
                  liveMode={liveMode}
                  onSendMessage={onSendMessage}
                  onCompleteTurnFlush={() => onCompleteTurnFlush(tabNode.id)}
                  onFlushQueuedSteer={() => onFlushQueuedSteer(tabNode.id)}
                  onCancelMessage={onCancelMessage}
                  cancellingMessageId={cancellingMessageId}
                  onOpenInbox={onOpenInbox}
                  onTerminalQuickCommand={(cmd) => onTerminalQuickCommand(tabNode.id, cmd)}
                  onAppendTerminalLine={(text) => onAppendTerminalLine(tabNode.id, text)}
                  onOpenSpawnModal={() => onOpenSpawnModal(tabNode.id)}
                  onEditNode={() => onEditNode(tabNode.id)}
                  onToggleWindowClose={() => onToggleWindowClose(tabNode.id)}
                  onRestartNode={
                    onRestartNode
                      ? (opts) => onRestartNode(tabNode.id, opts)
                      : undefined
                  }
                  onSwitchHarness={
                    onSwitchNodeHarness
                      ? (client) => onSwitchNodeHarness(tabNode.id, client)
                      : undefined
                  }
                  onEnsureNodeAlive={
                    onEnsureNodeAlive
                      ? () => onEnsureNodeAlive(tabNode.id)
                      : undefined
                  }
                  restarting={restartingNodeIds?.has(tabNode.id) ?? false}
                  onDeleteNode={() => onDeleteNode(tabNode.id)}
                  onOpenSessionMirror={() => onOpenSessionMirror(tabNode.id)}
                  onJumpToDiff={() => onJumpToDiff(tabNode.id)}
                  onJumpToFiles={onJumpToFiles ? () => onJumpToFiles(tabNode.id) : undefined}
                  onOpenPathInFiles={
                    onOpenPathInFiles
                      ? (target, fallbackTarget) =>
                          onOpenPathInFiles(tabNode.id, target, fallbackTarget)
                      : undefined
                  }
                  glossaryEnabled={glossaryEnabled}
                  glossaryTrigger={glossaryTrigger}
                  glossaryContextLines={glossaryContextLines}
                  onCaptureGlossaryTerm={onCaptureGlossaryTerm}
                  onOpenSystemUpdates={onOpenSystemUpdates}
                />
              </div>
            </div>
          );
        })}

        {/* Shared Drag-to-Resize Divider (order: 2) */}
        {hasSplit && (
          <div
            style={{ order: 2 }}
            onMouseDown={startResize}
            onDoubleClick={resetSplitSize}
            title={tr('拖拽调整分屏宽度（双击重置）')}
            className="group relative w-1 shrink-0 cursor-col-resize bg-transparent hover:bg-[var(--accent)]/40 transition-colors border-l border-hairline"
          />
        )}

        {/* Right Split Empty / Session Picker State (when kind === 'node' without a distinct node selected) */}
        {effectiveSplitPane?.kind === 'node' && !splitNode && (
          <div
            style={{ width: effectiveRightWidth, order: 3 }}
            onMouseDown={() => onFocusSplitSide?.('right')}
            className="flex shrink-0 min-w-0 min-h-0 flex-col bg-surface"
          >
            {renderRightSplitHeader('node', undefined)}
            <div className="flex flex-1 min-h-0 flex-col items-center justify-center p-6 text-center select-none">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-hairline bg-elevated/60 text-secondary">
                <Columns2 className="h-5 w-5" />
              </div>
              <h3 className="mt-3 text-[14px] font-semibold text-primary">
                {availableSplitCandidates.length > 0
                  ? tr('选择要在右侧分屏打开的会话')
                  : tr('当前没有可分屏的其他会话')}
              </h3>
              <p className="mt-1 max-w-[260px] text-[12px] text-secondary">
                {availableSplitCandidates.length > 0
                  ? tr('同一会话不会在左右两侧重复打开，可从下方选择另一个节点或切换为文件视图')
                  : tr('可派生新节点并行协作，或切换右侧为文件视图辅佐当前会话')}
              </p>

              {availableSplitCandidates.length > 0 && (
                <div className="mt-4 w-full max-w-[260px] max-h-52 overflow-y-auto rounded-xl border border-hairline bg-canvas p-1 text-left space-y-0.5">
                  {availableSplitCandidates.map((node) => (
                    <button
                      key={node.id}
                      type="button"
                      onClick={() => handleSelectSplitNode(node.id)}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[12px] text-primary hover:bg-elevated transition-colors cursor-pointer"
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <StatusDot status={node.status} size="sm" />
                        <NodeAppIcon node={node} />
                        <span className="truncate font-mono-code">
                          {nodeDisplayName(node)}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono-code text-[10px] text-muted">
                        {shortHost(node.hc.machine)}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => onOpenSpawnModal(activeNode?.id ?? selectedNodeId ?? null)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12px] font-medium hover:opacity-90 transition-opacity cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{tr('派生新节点')}</span>
                </button>
                <button
                  type="button"
                  onClick={handleToggleFilesSplitAction}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-strong bg-surface px-3 text-[12px] font-medium text-primary hover:bg-elevated transition-colors cursor-pointer"
                >
                  <FolderTree className="h-3.5 w-3.5" />
                  <span>{tr('打开文件视图')}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Right Companion Files Pane (kept mounted once opened for 0ms switching) */}
        {renderCompanionFiles && (
          <div
            data-split-pane="files"
            aria-hidden={effectiveSplitPane?.kind !== 'files'}
            style={
              effectiveSplitPane?.kind === 'files'
                ? { width: effectiveRightWidth, order: 3 }
                : undefined
            }
            onMouseDown={
              effectiveSplitPane?.kind === 'files'
                ? () => onFocusSplitSide?.('right')
                : undefined
            }
            className={
              effectiveSplitPane?.kind === 'files'
                ? 'flex shrink-0 min-w-0 min-h-0 flex-col bg-canvas'
                : 'hidden'
            }
          >
            {renderRightSplitHeader('files')}
            <div className="flex flex-1 min-h-0 flex-col overflow-hidden">
              {renderCompanionFiles()}
            </div>
          </div>
        )}

        {/* Right Activity Panel (opt-in, off by default; forced open only during OnboardingTour step 5) */}
        {effectiveSplitPane?.kind === 'activity' && (
          <div
            data-tour="activity-feed"
            style={{ width: effectiveRightWidth, order: 3 }}
            onMouseDown={() => onFocusSplitSide?.('right')}
            className="flex shrink-0 min-w-0 min-h-0 flex-col bg-surface"
          >
            {renderRightSplitHeader('activity')}
            <div className="flex flex-1 min-h-0 flex-col overflow-hidden">
              <MissionLogPanel
                mission={mission}
                activeNodeId={activeNode?.id ?? null}
                onSelectNode={onOpenNodeTab}
                onJumpToDiff={onJumpToDiff}
                onOpenSharedFile={onOpenShared}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <>
      {renderHeader?.(paneTabs)}
      {workspace}
    </>
  );
};
