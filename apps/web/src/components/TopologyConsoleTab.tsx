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
  ArrowDown,
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  Columns2,
  Equal,
  FolderTree,
  GitBranch,
  Maximize2,
  Minimize2,
  Plus,
  AlertTriangle,
  Clock,
  RotateCcw,
  Rows2,
  Share2,
  GitFork,
  X,
  Sparkles,
  Pencil,
  Trash2,
  PowerOff,
} from 'lucide-react';
import {
  getNodeDisplayStatus,
  GlossaryTriggerModifier,
  HarnessClient,
  Mission,
  MuhoNode,
  NodeResumeOptions,
  nodeDisplayName,
  TerminalTermCapture,
  ThemeId,
  WorkspaceSplitPane,
} from '../types/muho';
import {
  clampSplitRatio,
  collectLeaves,
  computeLayoutGeometry,
  createInitialLayout,
  findLeafById,
  LayoutRect,
  PaneContent,
  PaneLeaf,
  PaneLayoutNode,
  PositionedDivider,
  PositionedLeaf,
  SplitDirection,
  SplitSide,
} from '../utils/paneLayout';
import { isMacPlatform } from '../utils/terminalLinks';
import { shortHost, StatusDot } from './StatusBadge';
import { NodeTerminalPanel } from './NodeTerminalPanel';
const PaperWorkspace = React.lazy(() => import('./overleaf/PaperWorkspace'));
const PaperSyncControls = React.lazy(() => import('./overleaf/PaperSyncControls'));
import type { PtyPresentationState } from './XtermCanvas';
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
        <NodeState status={getNodeDisplayStatus(node)} />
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
  /** Full recursive binary split tree (controlled by App). */
  paneTree?: PaneLayoutNode;
  focusedLeafId?: string;
  zoomedLeafId?: string | null;
  focusRequest?: { leafId: string; nonce: number };
  onFocusLeaf?: (leafId: string) => void;
  onSplitPane?: (side: SplitSide, targetLeafId?: string, contentOverride?: PaneContent) => void;
  onClosePaneLeaf?: (leafId: string) => void;
  onReplaceLeafContent?: (leafId: string, content: PaneContent) => void;
  onUpdateSplitRatio?: (splitId: string, ratio: number) => void;
  onToggleZoomLeaf?: (leafId?: string) => void;
  onEqualizeSplits?: () => void;
  onCloseAllSplits?: () => void;
  /** Legacy 2-pane split prop (kept for SSR tests & uncontrolled fallback). */
  splitPane?: WorkspaceSplitPane;
  onSetSplitPane?: (next: WorkspaceSplitPane) => void;
  onOpenNodeInSplit?: (nodeId: string, side?: SplitSide) => void;
  onSwapSplitPanes?: () => void;
  onToggleSplitNode?: () => void;
  onToggleSplitFiles?: (side?: SplitSide) => void;
  onToggleSplitActivity?: () => void;
  renderCompanionFiles?: () => React.ReactNode;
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
  onRestartNode?: (nodeId: string, options?: NodeResumeOptions) => void;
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
  onPaperSettings?: () => void;
  forceLogPanelOpen?: boolean;
  onNodePtyPresentationChange?: (nodeId: string, state: PtyPresentationState) => void;
  onNodeUserInteraction?: (nodeId: string) => void;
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

function synthesizeFallbackTree(
  activePane: 'topology' | string,
  splitPane: WorkspaceSplitPane,
  nodeMap: Map<string, MuhoNode>,
): PaneLayoutNode {
  const leftContent: PaneContent =
    activePane !== 'topology' && nodeMap.has(activePane)
      ? { kind: 'node', nodeId: activePane }
      : { kind: 'topology' };
  const leftLeaf = createInitialLayout(leftContent);
  if (!splitPane) return leftLeaf;
  let rightContent: PaneContent;
  if (splitPane.kind === 'files') {
    rightContent = { kind: 'files' };
  } else if (splitPane.kind === 'activity') {
    rightContent = { kind: 'activity' };
  } else {
    const validRight =
      splitPane.nodeId && splitPane.nodeId !== activePane && nodeMap.has(splitPane.nodeId);
    rightContent = validRight ? { kind: 'node', nodeId: splitPane.nodeId } : { kind: 'picker' };
  }
  return {
    type: 'split',
    id: 'split-legacy',
    direction: 'horizontal',
    ratio: splitPane.kind === 'activity' ? 0.72 : 0.52,
    first: leftLeaf,
    second: {
      type: 'leaf',
      id: 'leaf-split',
      content: rightContent,
    },
  };
}

function rectToAbsoluteStyle(rect: LayoutRect): React.CSSProperties {
  return {
    position: 'absolute',
    left: `${rect.x * 100}%`,
    top: `${rect.y * 100}%`,
    width: `${rect.w * 100}%`,
    height: `${rect.h * 100}%`,
  };
}

export const TopologyConsoleTab: React.FC<TopologyConsoleTabProps> = ({
  renderHeader,
  mission,
  theme,
  liveMode = false,
  activePane,
  openNodeTabs,
  selectedNodeId,
  paneTree,
  focusedLeafId,
  zoomedLeafId = null,
  focusRequest,
  onFocusLeaf,
  onSplitPane,
  onClosePaneLeaf,
  onReplaceLeafContent,
  onUpdateSplitRatio,
  onToggleZoomLeaf,
  onEqualizeSplits,
  onCloseAllSplits,
  splitPane,
  onSetSplitPane,
  onOpenNodeInSplit,
  onSwapSplitPanes,
  onToggleSplitNode,
  onToggleSplitFiles,
  onToggleSplitActivity,
  renderCompanionFiles,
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
  onPaperSettings,
  forceLogPanelOpen = false,
  onNodePtyPresentationChange,
  onNodeUserInteraction,
}) => {
  const [internalSplitPane, setInternalSplitPane] = useState<WorkspaceSplitPane>(null);
  const resolvedLegacySplit: WorkspaceSplitPane =
    splitPane !== undefined ? splitPane : internalSplitPane;
  const setLegacySplit = useCallback(
    (next: WorkspaceSplitPane) => {
      if (onSetSplitPane) onSetSplitPane(next);
      else setInternalSplitPane(next);
    },
    [onSetSplitPane],
  );

  const [activeDrag, setActiveDrag] = useState<{
    splitId: string;
    direction: SplitDirection;
    parentRect: LayoutRect;
  } | null>(null);
  const activeDragRef = useRef(activeDrag);
  activeDragRef.current = activeDrag;

  const [openLeafMenuId, setOpenLeafMenuId] = useState<string | null>(null);
  const leafMenuContainerRef = useRef<HTMLDivElement | null>(null);

  const [splitMenuPos, setSplitMenuPos] = useState<{ x: number; y: number } | null>(null);
  const splitMenuBtnRef = useRef<HTMLButtonElement>(null);
  const splitMenuPopoverRef = useRef<HTMLDivElement>(null);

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
    if (!openLeafMenuId) return;
    const onDown = (e: MouseEvent) => {
      if (
        leafMenuContainerRef.current &&
        e.target instanceof globalThis.Node &&
        !leafMenuContainerRef.current.contains(e.target)
      ) {
        setOpenLeafMenuId(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenLeafMenuId(null);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [openLeafMenuId]);

  useEffect(() => {
    if (!splitMenuPos) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target instanceof globalThis.Node ? e.target : null;
      if (
        target &&
        (splitMenuPopoverRef.current?.contains(target) || splitMenuBtnRef.current?.contains(target))
      ) {
        return;
      }
      setSplitMenuPos(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSplitMenuPos(null);
    };
    const onResize = () => setSplitMenuPos(null);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [splitMenuPos]);

  const mergedHeader = Boolean(renderHeader);
  const nodeMap = useMemo(
    () => new Map(mission.nodes.map((n) => [n.id, n])),
    [mission.nodes],
  );

  const validOpenTabs = useMemo(
    () => openNodeTabs.filter((id) => nodeMap.has(id)),
    [openNodeTabs, nodeMap],
  );

  const openNodeTabSet = useMemo(() => new Set(validOpenTabs), [validOpenTabs]);

  // Effective layout tree: controlled `paneTree` OR legacy synthesized 1-2 pane fallback,
  // with OnboardingTour step 5 override (`forceLogPanelOpen`).
  const effectiveTree = useMemo<PaneLayoutNode>(() => {
    const base =
      paneTree ?? synthesizeFallbackTree(activePane, resolvedLegacySplit, nodeMap);
    if (!forceLogPanelOpen) return base;
    const hasActivity = collectLeaves(base).some((l) => l.content.kind === 'activity');
    if (hasActivity) return base;
    return {
      type: 'split',
      id: 'split-tour-activity',
      direction: 'horizontal',
      ratio: 0.72,
      first: base,
      second: {
        type: 'leaf',
        id: 'leaf-tour-activity',
        content: { kind: 'activity' },
      },
    };
  }, [paneTree, activePane, resolvedLegacySplit, nodeMap, forceLogPanelOpen]);

  const allLeaves = useMemo(() => collectLeaves(effectiveTree), [effectiveTree]);
  const totalLeaves = allLeaves.length;
  const isMultiPane = totalLeaves > 1;

  const effectiveFocusedLeafId = useMemo(() => {
    if (focusedLeafId && findLeafById(effectiveTree, focusedLeafId)) {
      return focusedLeafId;
    }
    return allLeaves[0]?.id ?? 'leaf-root';
  }, [effectiveTree, focusedLeafId, allLeaves]);

  const zoomedLeaf = useMemo(() => {
    if (!isMultiPane || !zoomedLeafId) return null;
    return findLeafById(effectiveTree, zoomedLeafId);
  }, [effectiveTree, isMultiPane, zoomedLeafId]);

  const { leaves: visibleLeaves, dividers: visibleDividers } = useMemo(() => {
    if (zoomedLeaf) {
      return {
        leaves: [{ leaf: zoomedLeaf, rect: { x: 0, y: 0, w: 1, h: 1 } }] as PositionedLeaf[],
        dividers: [] as PositionedDivider[],
      };
    }
    return computeLayoutGeometry(effectiveTree);
  }, [effectiveTree, zoomedLeaf]);

  const focusedLeaf = findLeafById(effectiveTree, effectiveFocusedLeafId);
  const focusedNode: MuhoNode | undefined =
    focusedLeaf?.content.kind === 'node'
      ? nodeMap.get(focusedLeaf.content.nodeId)
      : activePane !== 'topology'
        ? nodeMap.get(activePane)
        : undefined;

  // Map every visible leaf by its content kind / nodeId so each persistent component renders ONCE.
  const leafByNodeId = useMemo(() => {
    const map = new Map<string, PositionedLeaf>();
    for (const item of visibleLeaves) {
      if (item.leaf.content.kind === 'node') {
        const nid = item.leaf.content.nodeId;
        if (nodeMap.has(nid) && !map.has(nid)) {
          map.set(nid, item);
        }
      }
    }
    return map;
  }, [visibleLeaves, nodeMap]);

  const allTreeNodeIds = useMemo(() => {
    const set = new Set<string>();
    for (const l of allLeaves) {
      if (l.content.kind === 'node' && nodeMap.has(l.content.nodeId)) {
        set.add(l.content.nodeId);
      }
    }
    return set;
  }, [allLeaves, nodeMap]);

  const mountedNodeIds = useMemo(() => {
    const extra: string[] = [];
    for (const nid of allTreeNodeIds) {
      if (!openNodeTabSet.has(nid)) extra.push(nid);
    }
    return extra.length > 0 ? [...validOpenTabs, ...extra] : validOpenTabs;
  }, [validOpenTabs, openNodeTabSet, allTreeNodeIds]);

  const topologyLeaf = visibleLeaves.find((item) => item.leaf.content.kind === 'topology');
  const filesLeaf = visibleLeaves.find((item) => item.leaf.content.kind === 'files');
  const activityLeaf = visibleLeaves.find((item) => item.leaf.content.kind === 'activity');
  const pickerLeaves = visibleLeaves.filter(
    (item) =>
      item.leaf.content.kind === 'picker' ||
      (item.leaf.content.kind === 'node' && !nodeMap.has(item.leaf.content.nodeId)),
  );

  const hasFilesLeaf = allLeaves.some((l) => l.content.kind === 'files');
  const hasActivityLeaf = allLeaves.some((l) => l.content.kind === 'activity');
  const hasSessionSplit =
    allLeaves.filter((l) => l.content.kind === 'node' || l.content.kind === 'picker').length > 1 ||
    (isMultiPane && !hasFilesLeaf && !hasActivityLeaf);

  useEffect(() => {
    const strip = tabStripRef.current;
    if (!strip) return;
    const activeEl = strip.querySelector<HTMLElement>('[data-active-tab="true"]');
    activeEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
  }, [activePane, focusedNode?.id, validOpenTabs.length, mergedHeader]);

  // Dragging ANY horizontal or vertical split divider smoothly across the stage
  useEffect(() => {
    if (!activeDrag) return;
    const onMove = (e: MouseEvent) => {
      const drag = activeDragRef.current;
      const stage = stageRef.current;
      if (!drag || !stage) return;
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      if (drag.direction === 'horizontal') {
        const normX = (e.clientX - rect.left) / rect.width;
        const localRatio = (normX - drag.parentRect.x) / Math.max(0.01, drag.parentRect.w);
        onUpdateSplitRatio?.(drag.splitId, clampSplitRatio(localRatio));
      } else {
        const normY = (e.clientY - rect.top) / rect.height;
        const localRatio = (normY - drag.parentRect.y) / Math.max(0.01, drag.parentRect.h);
        onUpdateSplitRatio?.(drag.splitId, clampSplitRatio(localRatio));
      }
    };
    const onUp = () => {
      setActiveDrag(null);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [activeDrag, onUpdateSplitRatio]);

  const startDividerDrag = (divider: PositionedDivider) => {
    setActiveDrag({
      splitId: divider.splitId,
      direction: divider.direction,
      parentRect: divider.parentRect,
    });
    document.body.style.cursor =
      divider.direction === 'horizontal' ? 'col-resize' : 'row-resize';
    document.body.style.userSelect = 'none';
  };

  const triggerSplit = (side: SplitSide, targetLeafId?: string, contentOverride?: PaneContent) => {
    setSplitMenuPos(null);
    if (onSplitPane) {
      onSplitPane(side, targetLeafId, contentOverride);
      return;
    }
    if (contentOverride?.kind === 'files') {
      if (onToggleSplitFiles) onToggleSplitFiles(side);
      else setLegacySplit({ kind: 'files' });
      return;
    }
    if (contentOverride?.kind === 'node') {
      if (onOpenNodeInSplit) onOpenNodeInSplit(contentOverride.nodeId, side);
      else setLegacySplit({ kind: 'node', nodeId: contentOverride.nodeId });
      return;
    }
    if (onToggleSplitNode) {
      onToggleSplitNode();
    } else {
      const candidate =
        validOpenTabs.find((id) => id !== activePane) ??
        mission.nodes.find((n) => n.id !== activePane)?.id ??
        '';
      setLegacySplit({ kind: 'node', nodeId: candidate });
    }
  };

  const handleToggleFilesAction = (side: SplitSide = 'right') => {
    setSplitMenuPos(null);
    if (onToggleSplitFiles) {
      onToggleSplitFiles(side);
      return;
    }
    setLegacySplit(hasFilesLeaf ? null : { kind: 'files' });
  };

  const handleToggleActivityAction = () => {
    setSplitMenuPos(null);
    if (onToggleSplitActivity) {
      onToggleSplitActivity();
      return;
    }
    setLegacySplit(hasActivityLeaf ? null : { kind: 'activity' });
  };

  const handleCloseLeafAction = (leafId: string) => {
    if (onClosePaneLeaf) {
      onClosePaneLeaf(leafId);
      return;
    }
    setLegacySplit(null);
  };

  const handleSelectNodeForLeaf = (leafId: string, nodeId: string) => {
    setOpenLeafMenuId(null);
    if (onReplaceLeafContent) {
      onReplaceLeafContent(leafId, { kind: 'node', nodeId });
      return;
    }
    if (onOpenNodeInSplit) {
      onOpenNodeInSplit(nodeId);
      return;
    }
    setLegacySplit({ kind: 'node', nodeId });
  };

  const mac = isMacPlatform();
  const modKey = mac ? '⌘' : 'Ctrl+';

  // Per-pane inline Node Switcher Dropdown (used inside `term-bar` whenever multi-pane is active)
  const renderPaneNodeSwitcher = (leaf: PaneLeaf, currentNode?: MuhoNode) => {
    const isOpen = openLeafMenuId === leaf.id;
    return (
      <div
        ref={isOpen ? leafMenuContainerRef : undefined}
        className="relative shrink-0 max-w-[180px]"
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onFocusLeaf?.(leaf.id);
            setOpenLeafMenuId((cur) => (cur === leaf.id ? null : leaf.id));
          }}
          aria-expanded={isOpen}
          title={tr('切换该窗格会话')}
          className="inline-flex h-6 max-w-full items-center gap-1.5 rounded-md border border-hairline bg-elevated/60 px-2 text-[11.5px] font-medium text-primary hover:bg-elevated transition-colors cursor-pointer"
        >
          {currentNode ? (
            <>
              <StatusDot status={getNodeDisplayStatus(currentNode)} size="sm" />
              <NodeAppIcon node={currentNode} />
              <span className="truncate font-mono-code">
                {nodeDisplayName(currentNode)}
              </span>
            </>
          ) : (
            <span className="truncate text-muted">{tr('选择分屏会话…')}</span>
          )}
          <ChevronDown className="h-3 w-3 shrink-0 text-muted" />
        </button>

        {isOpen && (
          <div
            onMouseDown={(e) => e.stopPropagation()}
            className="muho-popover absolute left-0 top-full mt-1.5 z-50 w-60 max-h-80 overflow-y-auto rounded-xl border border-strong bg-surface p-1 shadow-xl text-[12px]"
          >
            <div className="px-2 py-1 text-[10.5px] font-medium text-muted">
              {tr('切换该窗格内容')}
            </div>
            {mission.nodes.length === 0 ? (
              <div className="px-2.5 py-2 text-[11.5px] text-muted">
                {tr('当前 Mission 暂无节点')}
              </div>
            ) : (
              mission.nodes.map((node) => {
                const isThisLeaf = currentNode?.id === node.id;
                const inOtherLeaf = !isThisLeaf && allTreeNodeIds.has(node.id);
                return (
                  <button
                    key={node.id}
                    type="button"
                    disabled={isThisLeaf}
                    onClick={() => handleSelectNodeForLeaf(leaf.id, node.id)}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
                      isThisLeaf
                        ? 'bg-elevated/75 text-primary font-medium cursor-default'
                        : 'text-primary hover:bg-elevated cursor-pointer'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <StatusDot status={getNodeDisplayStatus(node)} size="sm" />
                      <NodeAppIcon node={node} />
                      <span className="truncate font-mono-code">
                        {nodeDisplayName(node)}
                      </span>
                    </span>
                    {isThisLeaf ? (
                      <Check className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                    ) : inOtherLeaf ? (
                      <span className="shrink-0 rounded bg-elevated px-1.5 py-0.5 text-[10px] text-muted">
                        {tr('交换')}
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
            <div className="px-2 py-1 text-[10px] font-medium text-muted">
              {tr('从此窗格继续分屏')}
            </div>
            <div className="grid grid-cols-4 gap-1 px-1 pb-1">
              {(
                [
                  { side: 'right', label: tr('右'), icon: ArrowRight },
                  { side: 'down', label: tr('下'), icon: ArrowDown },
                  { side: 'left', label: tr('左'), icon: ArrowLeft },
                  { side: 'up', label: tr('上'), icon: ArrowUp },
                ] as const
              ).map(({ side, label, icon: Icon }) => (
                <button
                  key={side}
                  type="button"
                  onClick={() => {
                    setOpenLeafMenuId(null);
                    triggerSplit(side, leaf.id);
                  }}
                  title={
                    side === 'right'
                      ? tr('向右分屏')
                      : side === 'down'
                        ? tr('向下分屏')
                        : side === 'left'
                          ? tr('向左分屏')
                          : tr('向上分屏')
                  }
                  className="inline-flex h-7 items-center justify-center gap-0.5 rounded-lg border border-hairline bg-elevated/45 text-[11px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                >
                  <Icon className="h-3 w-3" />
                  <span>{label}</span>
                </button>
              ))}
            </div>
            <div className="my-1 h-px bg-[var(--border-hairline)]" />
            <button
              type="button"
              onClick={() => {
                setOpenLeafMenuId(null);
                onOpenSpawnModal(currentNode?.id ?? selectedNodeId ?? null);
              }}
              className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5 shrink-0" />
              <span>{tr('派生新节点')}</span>
            </button>
          </div>
        )}
      </div>
    );
  };

  // Per-pane end controls in `term-bar` when multi-pane is active
  const renderPaneEndControls = (leaf: PaneLeaf) => {
    const isThisZoomed = zoomedLeaf?.id === leaf.id;
    const twoTerminals =
      allLeaves.length === 2 && allLeaves.every((l) => l.content.kind === 'node');
    return (
      <>
        <span className="mx-0.5 h-3.5 w-px bg-[var(--border-hairline)] shrink-0" />
        {twoTerminals && !isThisZoomed && onSwapSplitPanes && leaf.id !== allLeaves[0]?.id && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSwapSplitPanes();
            }}
            title={tr('交换左右分屏会话')}
            aria-label={tr('交换左右分屏会话')}
            className="flex h-6 w-6 items-center justify-center rounded-md text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" />
          </button>
        )}
        {onToggleZoomLeaf && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleZoomLeaf(leaf.id);
            }}
            title={
              isThisZoomed
                ? tr('还原分屏布局 ({0}⇧↵)', modKey)
                : tr('放大当前窗格 ({0}⇧↵)', modKey)
            }
            aria-label={isThisZoomed ? tr('还原分屏布局') : tr('放大当前窗格')}
            className={`inline-flex h-6 items-center justify-center gap-1 rounded-md px-1.5 text-[11px] font-medium transition-colors cursor-pointer ${
              isThisZoomed
                ? 'bg-accent-soft text-accent hover:bg-accent-soft/80'
                : 'w-6 px-0 text-secondary hover:bg-elevated hover:text-primary'
            }`}
          >
            {isThisZoomed ? (
              <>
                <Minimize2 className="h-3 w-3 shrink-0" />
                <span className="hidden @[340px]/term-bar:inline">{tr('还原')}</span>
              </>
            ) : (
              <Maximize2 className="h-3 w-3 shrink-0" />
            )}
          </button>
        )}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            handleCloseLeafAction(leaf.id);
          }}
          title={tr('关闭当前分屏 ({0}⇧W)', modKey)}
          aria-label={tr('关闭右侧分屏')}
          className="flex h-6 w-6 items-center justify-center rounded-md text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </>
    );
  };

  const openTopSplitMenu = () => {
    if (splitMenuPos) {
      setSplitMenuPos(null);
      return;
    }
    const rect = splitMenuBtnRef.current?.getBoundingClientRect();
    if (rect) {
      setSplitMenuPos({
        x: Math.min(Math.max(8, rect.right - 236), window.innerWidth - 244),
        y: rect.bottom + 6,
      });
    } else {
      setSplitMenuPos({ x: 16, y: 48 });
    }
  };

  const availableCandidatesForPicker = useMemo(
    () => mission.nodes.filter((n) => !allTreeNodeIds.has(n.id)),
    [mission.nodes, allTreeNodeIds],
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
          aria-current={focusedLeaf?.content.kind === 'topology' ? 'page' : undefined}
          data-active-tab={focusedLeaf?.content.kind === 'topology' ? 'true' : undefined}
          onClick={onActivateTopology}
          className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-[12px] font-medium transition-colors cursor-pointer ${
            focusedLeaf?.content.kind === 'topology'
              ? 'bg-surface text-primary border border-hairline shadow-2xs'
              : 'text-secondary hover:bg-elevated/70 hover:text-primary border border-transparent'
          }`}
        >
          <GitFork
            className={`h-3.5 w-3.5 ${
              focusedLeaf?.content.kind === 'topology' ? 'text-accent' : 'text-muted'
            }`}
          />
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

        {/* Open Node Terminal Tabs (Herdr style + Multi-Pane Split Indicator) */}
        {validOpenTabs.map((nodeId) => {
          const node = nodeMap.get(nodeId)!;
          const isFocusedTab = focusedNode?.id === nodeId;
          const isOtherSplitTab = !isFocusedTab && allTreeNodeIds.has(nodeId);
          const isVisibleTab = isFocusedTab || isOtherSplitTab;
          return (
            <div
              key={nodeId}
              data-active-tab={isFocusedTab ? 'true' : undefined}
              data-split-tab={isOtherSplitTab ? 'true' : undefined}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setTabMenu({ nodeId, x: e.clientX, y: e.clientY });
              }}
              title={tr(
                '{0}{1} · {2} ({3}) — Alt+点击右侧分屏，右键打开菜单',
                nodeDisplayName(node),
                node.name && node.name !== node.id ? ` (${node.id})` : '',
                node.hc.machine,
                node.status,
              )}
              className={`group inline-flex h-7 max-w-[210px] shrink-0 items-center whitespace-nowrap rounded-lg pr-1.5 text-[12px] transition-colors cursor-pointer ${
                isFocusedTab
                  ? 'bg-surface text-primary border border-hairline shadow-2xs font-medium'
                  : isOtherSplitTab
                    ? 'bg-accent-soft/60 text-primary border border-[var(--accent)]/35 font-medium'
                    : 'text-secondary hover:bg-elevated/70 hover:text-primary border border-transparent'
              }`}
            >
              <button
                type="button"
                aria-current={isVisibleTab ? 'page' : undefined}
                onClick={(e) => {
                  if (e.altKey) {
                    e.preventDefault();
                    triggerSplit('right', undefined, { kind: 'node', nodeId });
                    return;
                  }
                  onOpenNodeTab(nodeId);
                }}
                className="inline-flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-lg pl-2.5 pr-1.5"
              >
                <StatusDot status={getNodeDisplayStatus(node)} size="sm" />
                <NodeAppIcon node={node} />
                <span className="truncate font-mono-code text-[11.5px]">
                  {nodeDisplayName(node)}
                </span>
                {isOtherSplitTab && (
                  <span
                    title={tr('正在分屏中显示')}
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
                  isVisibleTab
                    ? 'opacity-75 hover:opacity-100'
                    : 'opacity-0 group-hover:opacity-80 focus-visible:opacity-100'
                }`}
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          );
        })}

        {/* "+" Spawn Node button right after tabs */}
        <button
          onClick={() => onOpenSpawnModal(focusedNode?.id ?? selectedNodeId ?? null)}
          title={tr('派生新节点')}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Right side: Split Menu + Companion Files + Activity toggle */}
      <div className="flex items-center gap-1 shrink-0">
        <button
          ref={splitMenuBtnRef}
          type="button"
          aria-label={tr('分屏会话')}
          aria-expanded={Boolean(splitMenuPos) || hasSessionSplit}
          onClick={openTopSplitMenu}
          title={tr('分屏菜单（向右 {0}D / 向下 {0}⌥D / 向左 / 向上）', modKey)}
          className={`inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-[11.5px] font-medium transition-colors cursor-pointer ${
            splitMenuPos || hasSessionSplit
              ? 'bg-surface border border-hairline text-primary shadow-2xs'
              : 'text-secondary hover:bg-elevated hover:text-primary border border-transparent'
          }`}
        >
          <Columns2
            className={`h-3.5 w-3.5 shrink-0 ${hasSessionSplit ? 'text-accent' : ''}`}
          />
          {!mergedHeader && (
            <>
              <span className="hidden @[380px]/tab-strip:inline">{tr('分屏')}</span>
              <ChevronDown className="hidden @[380px]/tab-strip:inline h-3 w-3 text-muted" />
            </>
          )}
        </button>
        <button
          type="button"
          aria-label={tr('文件视图')}
          aria-expanded={hasFilesLeaf}
          onClick={() => handleToggleFilesAction('right')}
          title={
            hasFilesLeaf
              ? tr('关闭右侧文件辅佐视图 ({0}⇧E)', modKey)
              : tr('在右侧打开文件与 Git 辅佐视图 ({0}⇧E)', modKey)
          }
          className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[11.5px] font-medium transition-colors cursor-pointer ${
            hasFilesLeaf
              ? 'bg-surface border border-hairline text-primary shadow-2xs'
              : 'text-secondary hover:bg-elevated hover:text-primary border border-transparent'
          }`}
        >
          <FolderTree
            className={`h-3.5 w-3.5 shrink-0 ${hasFilesLeaf ? 'text-accent' : ''}`}
          />
          {!mergedHeader && <span className="hidden @[440px]/tab-strip:inline">{tr('文件')}</span>}
        </button>
        <button
          type="button"
          aria-label={tr('动态')}
          aria-expanded={hasActivityLeaf}
          onClick={handleToggleActivityAction}
          title={hasActivityLeaf ? tr('收起右侧动态流') : tr('展开右侧动态流')}
          className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[11.5px] font-medium transition-colors cursor-pointer ${
            hasActivityLeaf
              ? 'bg-surface border border-hairline text-primary shadow-2xs'
              : 'text-secondary hover:bg-elevated hover:text-primary border border-transparent'
          }`}
        >
          <Activity
            className={`h-3.5 w-3.5 shrink-0 ${hasActivityLeaf ? 'text-accent' : ''}`}
          />
          {!mergedHeader && <span className="hidden @[500px]/tab-strip:inline">{tr('动态')}</span>}
        </button>
      </div>
    </div>
  );

  // Keep the pane subtree in the same React position as the sidebar toggles.
  const workspace = (
    <div
      ref={containerRef}
      className="flex flex-1 min-w-0 min-h-0 flex-col bg-canvas overflow-hidden"
    >
      {!mergedHeader && paneTabs}

      {/* Top Split Menu Popover (fixed-positioned so Frost header overflow-hidden never clips it) */}
      {splitMenuPos && (
        <div
          ref={splitMenuPopoverRef}
          role="menu"
          aria-label={tr('分屏菜单')}
          style={{ left: splitMenuPos.x, top: splitMenuPos.y }}
          className="muho-popover fixed z-[60] w-60 rounded-xl border border-strong bg-surface p-1.5 shadow-2xl text-[12px] select-none"
        >
          <div className="px-2.5 py-1 text-[10.5px] font-medium text-muted">
            {tr('向任意方向分屏')}
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => triggerSplit('right')}
            className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-primary hover:bg-elevated cursor-pointer"
          >
            <span className="inline-flex items-center gap-2">
              <Columns2 className="h-3.5 w-3.5 text-accent shrink-0" />
              <span>{tr('向右分屏')}</span>
            </span>
            <kbd className="font-mono-code text-[10.5px] text-muted">{mac ? '⌘D' : 'Ctrl+Alt+\\'}</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => triggerSplit('down')}
            className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-primary hover:bg-elevated cursor-pointer"
          >
            <span className="inline-flex items-center gap-2">
              <Rows2 className="h-3.5 w-3.5 text-accent shrink-0" />
              <span>{tr('向下分屏')}</span>
            </span>
            <kbd className="font-mono-code text-[10.5px] text-muted">{mac ? '⌘⌥D' : 'Ctrl+Alt+-'}</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => triggerSplit('left')}
            className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-primary hover:bg-elevated cursor-pointer"
          >
            <span className="inline-flex items-center gap-2">
              <ArrowLeft className="h-3.5 w-3.5 text-secondary shrink-0" />
              <span>{tr('向左分屏')}</span>
            </span>
            <kbd className="font-mono-code text-[10.5px] text-muted">{mac ? '⌘⌥⇧←' : 'Ctrl+Alt+⇧←'}</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => triggerSplit('up')}
            className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-primary hover:bg-elevated cursor-pointer"
          >
            <span className="inline-flex items-center gap-2">
              <ArrowUp className="h-3.5 w-3.5 text-secondary shrink-0" />
              <span>{tr('向上分屏')}</span>
            </span>
            <kbd className="font-mono-code text-[10.5px] text-muted">{mac ? '⌘⌥⇧↑' : 'Ctrl+Alt+⇧↑'}</kbd>
          </button>

          <div className="my-1 h-px bg-[var(--border-hairline)]" />
          <div className="px-2.5 py-1 text-[10.5px] font-medium text-muted">
            {tr('文件辅佐视图')}
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => handleToggleFilesAction('right')}
            className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-primary hover:bg-elevated cursor-pointer"
          >
            <span className="inline-flex items-center gap-2">
              <FolderTree className="h-3.5 w-3.5 text-sky-500 shrink-0" />
              <span>{hasFilesLeaf ? tr('关闭文件辅佐') : tr('右侧文件辅佐')}</span>
            </span>
            <kbd className="font-mono-code text-[10.5px] text-muted">{mac ? '⌘⇧E' : 'Ctrl+⇧E'}</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => triggerSplit('down', undefined, { kind: 'files' })}
            className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-primary hover:bg-elevated cursor-pointer"
          >
            <span className="inline-flex items-center gap-2">
              <FolderTree className="h-3.5 w-3.5 text-sky-500 shrink-0" />
              <span>{tr('下方文件辅佐')}</span>
            </span>
          </button>

          {isMultiPane && (
            <>
              <div className="my-1 h-px bg-[var(--border-hairline)]" />
              {onToggleZoomLeaf && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setSplitMenuPos(null);
                    onToggleZoomLeaf();
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-primary hover:bg-elevated cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2">
                    {zoomedLeaf ? (
                      <Minimize2 className="h-3.5 w-3.5 text-accent shrink-0" />
                    ) : (
                      <Maximize2 className="h-3.5 w-3.5 text-secondary shrink-0" />
                    )}
                    <span>{zoomedLeaf ? tr('还原分屏布局') : tr('放大当前窗格')}</span>
                  </span>
                  <kbd className="font-mono-code text-[10.5px] text-muted">{mac ? '⌘⇧↵' : 'Ctrl+⇧↵'}</kbd>
                </button>
              )}
              {onEqualizeSplits && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setSplitMenuPos(null);
                    onEqualizeSplits();
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-primary hover:bg-elevated cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2">
                    <Equal className="h-3.5 w-3.5 text-secondary shrink-0" />
                    <span>{tr('均分窗格尺寸')}</span>
                  </span>
                  <kbd className="font-mono-code text-[10.5px] text-muted">{mac ? '⌘⌥=' : 'Ctrl+Alt+='}</kbd>
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setSplitMenuPos(null);
                  handleCloseLeafAction(effectiveFocusedLeafId);
                }}
                className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
              >
                <span className="inline-flex items-center gap-2">
                  <X className="h-3.5 w-3.5 shrink-0" />
                  <span>{tr('关闭当前分屏')}</span>
                </span>
                <kbd className="font-mono-code text-[10.5px] text-muted">{mac ? '⌘⇧W' : 'Ctrl+⇧W'}</kbd>
              </button>
              {onCloseAllSplits && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setSplitMenuPos(null);
                    onCloseAllSplits();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                >
                  <X className="h-3.5 w-3.5 shrink-0 opacity-70" />
                  <span>{tr('关闭所有分屏')}</span>
                </button>
              )}
            </>
          )}
        </div>
      )}

      {/* Custom Node Tab Right-Click Context Menu */}
      {tabMenu && (() => {
        const targetNode = nodeMap.get(tabMenu.nodeId);
        if (!targetNode) return null;
        const isRestarting = Boolean(restartingNodeIds?.has(targetNode.id));
        const targetLeaf = allLeaves.find(
          (l) => l.content.kind === 'node' && l.content.nodeId === targetNode.id,
        );
        return (
          <div
            style={{
              left: Math.min(tabMenu.x, window.innerWidth - 236),
              top: Math.min(tabMenu.y, window.innerHeight - 260),
            }}
            onMouseDown={(e) => e.stopPropagation()}
            className="muho-popover fixed z-50 w-56 rounded-xl border border-strong bg-surface p-1 shadow-xl text-[12px] select-none"
          >
            <div className="px-2.5 py-1 text-[10.5px] font-mono-code text-muted truncate border-b border-hairline mb-1">
              {targetNode.id} · {targetNode.hc.machine}
            </div>
            <div className="px-2 py-0.5 text-[10px] font-medium text-muted">
              {tr('分屏打开此会话')}
            </div>
            <div className="grid grid-cols-4 gap-1 px-1 pb-1">
              {(
                [
                  { side: 'right', label: tr('右'), icon: ArrowRight },
                  { side: 'down', label: tr('下'), icon: ArrowDown },
                  { side: 'left', label: tr('左'), icon: ArrowLeft },
                  { side: 'up', label: tr('上'), icon: ArrowUp },
                ] as const
              ).map(({ side, label, icon: Icon }) => (
                <button
                  key={side}
                  type="button"
                  onClick={() => {
                    setTabMenu(null);
                    triggerSplit(side, undefined, { kind: 'node', nodeId: targetNode.id });
                  }}
                  className="inline-flex h-7 items-center justify-center gap-0.5 rounded-lg border border-hairline bg-elevated/45 text-[11px] text-primary hover:bg-elevated cursor-pointer"
                >
                  <Icon className="h-3 w-3 text-accent" />
                  <span>{label}</span>
                </button>
              ))}
            </div>
            {targetLeaf && isMultiPane && (
              <button
                type="button"
                onClick={() => {
                  setTabMenu(null);
                  handleCloseLeafAction(targetLeaf.id);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
              >
                <X className="h-3.5 w-3.5 shrink-0" />
                <span className="whitespace-nowrap">{tr('移出分屏')}</span>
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

      {/* Zero-Unmount Geometric Split Stage: flat absolute rects keep every terminal & WS mounted forever */}
      <div ref={stageRef} className="relative flex-1 min-w-0 min-h-0 overflow-hidden">
        {activeDrag && (
          <div
            className={`fixed inset-0 z-50 select-none ${
              activeDrag.direction === 'horizontal' ? 'cursor-col-resize' : 'cursor-row-resize'
            }`}
          />
        )}

        {/* Topology Canvas Leaf (if visible in tree) */}
        {topologyLeaf && (
          <div
            data-tour="topology-canvas"
            data-pane-leaf={topologyLeaf.leaf.id}
            style={rectToAbsoluteStyle(topologyLeaf.rect)}
            onMouseDown={() => onFocusLeaf?.(topologyLeaf.leaf.id)}
            className="flex min-w-0 min-h-0 flex-col overflow-hidden"
          >
            {large && expandedMission !== mission.id ? (
              <SwarmView
                width={Math.round(containerWidth * topologyLeaf.rect.w)}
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
                  onOpenNodeInSplit={(nid) => triggerSplit('right', undefined, { kind: 'node', nodeId: nid })}
                  onOpenSpawnModal={onOpenSpawnModal}
                  onOpenOperatorDrawer={onOpenOperatorDrawer}
                  onEditNode={onEditNode}
                  onDeleteNode={onDeleteNode}
                />
              </ReactFlowProvider>
            )}
          </div>
        )}

        {/* Single flat list of persistent mounted terminals: arbitrary splits/swaps/zoom never drop WS! */}
        {mountedNodeIds.map((nodeId) => {
          const tabNode = nodeMap.get(nodeId)!;
          const positioned = leafByNodeId.get(nodeId);
          const isVisible = Boolean(positioned);
          const isFocusedPane = Boolean(
            positioned && (!isMultiPane || positioned.leaf.id === effectiveFocusedLeafId),
          );
          const isZoomedPane = Boolean(positioned && zoomedLeaf?.id === positioned.leaf.id);
          const binding = mission.template === 'research' && mission.overleaf?.state === 'ready' &&
            mission.overleaf.nodeId === nodeId ? mission.overleaf : null;
          const terminal = (
              <NodeTerminalPanel
                missionId={mission.id}
                node={tabNode}
                theme={theme}
                visible={isVisible}
                focused={isFocusedPane}
                splitActiveHighlight={isMultiPane && !isZoomedPane && isFocusedPane}
                splitDimmed={isMultiPane && !isZoomedPane && !isFocusedPane}
                focusNonce={
                  positioned && focusRequest?.leafId === positioned.leaf.id
                    ? focusRequest.nonce
                    : 0
                }
                paneTitleSlot={
                  positioned && isMultiPane
                    ? renderPaneNodeSwitcher(positioned.leaf, tabNode)
                    : undefined
                }
                paneEndSlot={
                  positioned && isMultiPane ? renderPaneEndControls(positioned.leaf) : undefined
                }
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
                  onRestartNode ? (opts) => onRestartNode(tabNode.id, opts) : undefined
                }
                onSwitchHarness={
                  onSwitchNodeHarness
                    ? (client) => onSwitchNodeHarness(tabNode.id, client)
                    : undefined
                }
                onEnsureNodeAlive={
                  onEnsureNodeAlive ? () => onEnsureNodeAlive(tabNode.id) : undefined
                }
                restarting={restartingNodeIds?.has(tabNode.id) ?? false}
                onDeleteNode={() => onDeleteNode(tabNode.id)}
                onOpenSessionMirror={() => onOpenSessionMirror(tabNode.id)}
                onPtyPresentationChange={
                  onNodePtyPresentationChange
                    ? (st) => onNodePtyPresentationChange(tabNode.id, st)
                    : undefined
                }
                onUserInteraction={
                  onNodeUserInteraction
                    ? () => onNodeUserInteraction(tabNode.id)
                    : undefined
                }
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
          );
          return (
            <div
              key={`${mission.id}:${nodeId}`}
              data-pane-leaf={positioned?.leaf.id}
              style={positioned ? rectToAbsoluteStyle(positioned.rect) : undefined}
              onMouseDown={positioned ? () => onFocusLeaf?.(positioned.leaf.id) : undefined}
              className={isVisible ? 'flex min-w-0 min-h-0 flex-col overflow-hidden bg-canvas' : 'hidden'}
            >
              {binding ? (
                <React.Suspense fallback={<div className="flex-1 bg-canvas animate-pulse"/>}>
                  <div data-paper-workspace className="relative flex min-h-0 min-w-0 flex-1 flex-col">
                    <PaperWorkspace key={binding.generation} missionId={mission.id} nodeId={nodeId}
                      visible={isVisible} generation={binding.generation} rootDoc={binding.rootDoc}
                      actions={<PaperSyncControls missionId={mission.id} nodeId={nodeId}
                        generation={binding.generation} visible={isVisible} onReconnect={onPaperSettings}/>}>
                      {terminal}
                    </PaperWorkspace>
                  </div>
                </React.Suspense>
              ) : terminal}
            </div>
          );
        })}

        {/* Persistent Companion Files Pane (mounted once, movable to any side/bottom/zoom with 0ms loss) */}
        {renderCompanionFiles && (
          <div
            data-split-pane="files"
            data-pane-leaf={filesLeaf?.leaf.id}
            aria-hidden={!filesLeaf}
            style={filesLeaf ? rectToAbsoluteStyle(filesLeaf.rect) : undefined}
            onMouseDown={
              filesLeaf ? () => onFocusLeaf?.(filesLeaf.leaf.id) : undefined
            }
            className={
              filesLeaf
                ? 'flex min-w-0 min-h-0 flex-col overflow-hidden bg-canvas'
                : 'hidden'
            }
          >
            {renderCompanionFiles()}
          </div>
        )}

        {/* Activity Stream Pane (opt-in; forced only during OnboardingTour step 5) */}
        {activityLeaf && (
          <div
            data-tour="activity-feed"
            data-pane-leaf={activityLeaf.leaf.id}
            style={rectToAbsoluteStyle(activityLeaf.rect)}
            onMouseDown={() => onFocusLeaf?.(activityLeaf.leaf.id)}
            className="flex min-w-0 min-h-0 flex-col overflow-hidden bg-surface"
          >
            <MissionLogPanel
              mission={mission}
              activeNodeId={focusedNode?.id ?? null}
              onSelectNode={onOpenNodeTab}
              onJumpToDiff={onJumpToDiff}
              onOpenSharedFile={onOpenShared}
              onClose={
                forceLogPanelOpen ? undefined : () => handleCloseLeafAction(activityLeaf.leaf.id)
              }
            />
          </div>
        )}

        {/* Empty / Picker Split Leaves (when splitting with all existing nodes already on screen) */}
        {pickerLeaves.map(({ leaf, rect }) => {
          const isFocusedPicker = isMultiPane && leaf.id === effectiveFocusedLeafId;
          return (
            <div
              key={leaf.id}
              data-pane-leaf={leaf.id}
              style={rectToAbsoluteStyle(rect)}
              onMouseDown={() => onFocusLeaf?.(leaf.id)}
              className="flex min-w-0 min-h-0 flex-col overflow-hidden bg-surface"
            >
              <div
                className={`split-pane-header flex h-10 shrink-0 items-center justify-between gap-2 border-b border-hairline bg-surface px-2.5 select-none ${
                  isFocusedPicker ? 'shadow-[inset_0_2px_0_0_var(--accent)]' : ''
                }`}
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <Columns2 className="h-3.5 w-3.5 shrink-0 text-accent" />
                  <span className="truncate text-[12px] font-medium text-primary">
                    {tr('分屏会话')}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => handleCloseLeafAction(leaf.id)}
                  title={tr('关闭当前分屏 ({0}⇧W)', modKey)}
                  aria-label={tr('关闭右侧分屏')}
                  className="flex h-6 w-6 items-center justify-center rounded-md text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="flex flex-1 min-h-0 flex-col items-center justify-center p-5 text-center overflow-y-auto select-none">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-hairline bg-elevated/60 text-secondary">
                  <Columns2 className="h-4.5 w-4.5" />
                </div>
                <h3 className="mt-2.5 text-[13.5px] font-semibold text-primary">
                  {availableCandidatesForPicker.length > 0
                    ? tr('选择要在右侧分屏打开的会话')
                    : tr('当前没有可分屏的其他会话')}
                </h3>
                <p className="mt-1 max-w-[260px] text-[12px] text-secondary">
                  {availableCandidatesForPicker.length > 0
                    ? tr('同一会话不会在左右两侧重复打开，可从下方选择另一个节点或切换为文件视图')
                    : tr('可派生新节点并行协作，或切换右侧为文件视图辅佐当前会话')}
                </p>

                {availableCandidatesForPicker.length > 0 && (
                  <div className="mt-3.5 w-full max-w-[260px] max-h-48 overflow-y-auto rounded-xl border border-hairline bg-canvas p-1 text-left space-y-0.5">
                    {availableCandidatesForPicker.map((node) => (
                      <button
                        key={node.id}
                        type="button"
                        onClick={() => handleSelectNodeForLeaf(leaf.id, node.id)}
                        className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[12px] text-primary hover:bg-elevated transition-colors cursor-pointer"
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <StatusDot status={getNodeDisplayStatus(node)} size="sm" />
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

                <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenSpawnModal(focusedNode?.id ?? selectedNodeId ?? null)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12px] font-medium hover:opacity-90 transition-opacity cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>{tr('派生新节点')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (onReplaceLeafContent) {
                        onReplaceLeafContent(leaf.id, { kind: 'files' });
                      } else {
                        handleToggleFilesAction('right');
                      }
                    }}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-strong bg-surface px-3 text-[12px] font-medium text-primary hover:bg-elevated transition-colors cursor-pointer"
                  >
                    <FolderTree className="h-3.5 w-3.5" />
                    <span>{tr('打开文件视图')}</span>
                  </button>
                </div>
              </div>
            </div>
          );
        })}

        {/* Interactive Split Dividers (both horizontal Left|Right and vertical Top/Bottom!) */}
        {visibleDividers.map((divider) => {
          const isHoriz = divider.direction === 'horizontal';
          const isDraggingThis = activeDrag?.splitId === divider.splitId;
          return (
            <div
              key={divider.splitId}
              data-split-divider={divider.direction}
              style={
                isHoriz
                  ? {
                      position: 'absolute',
                      left: `${divider.x * 100}%`,
                      top: `${divider.y * 100}%`,
                      height: `${divider.h * 100}%`,
                      width: 1,
                    }
                  : {
                      position: 'absolute',
                      left: `${divider.x * 100}%`,
                      top: `${divider.y * 100}%`,
                      width: `${divider.w * 100}%`,
                      height: 1,
                    }
              }
              onMouseDown={(e) => {
                e.preventDefault();
                startDividerDrag(divider);
              }}
              onDoubleClick={() => onUpdateSplitRatio?.(divider.splitId, 0.5)}
              title={tr('拖拽调整分屏尺寸（双击均分）')}
              className={`group z-30 bg-[var(--border-hairline)] select-none ${
                isHoriz ? 'cursor-col-resize' : 'cursor-row-resize'
              }`}
            >
              <div
                className={
                  isHoriz
                    ? 'absolute inset-y-0 -left-1 -right-1'
                    : 'absolute inset-x-0 -top-1 -bottom-1'
                }
              />
              <div
                className={`pointer-events-none absolute transition-colors ${
                  isHoriz
                    ? 'inset-y-0 left-[-1px] w-[3px]'
                    : 'inset-x-0 top-[-1px] h-[3px]'
                } ${
                  isDraggingThis
                    ? 'bg-[var(--accent)]'
                    : 'bg-transparent group-hover:bg-[var(--accent)]/60'
                }`}
              />
              <div
                className={`pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full transition-opacity ${
                  isHoriz ? 'h-8 w-1' : 'w-8 h-1'
                } ${
                  isDraggingThis
                    ? 'bg-[var(--accent)] opacity-100'
                    : 'bg-[var(--text-muted)]/60 opacity-0 group-hover:opacity-100'
                }`}
              />
            </div>
          );
        })}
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
