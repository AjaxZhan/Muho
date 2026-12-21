import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  Controls,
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
  Terminal,
  GitBranch,
  Plus,
  AlertTriangle,
  Clock,
  RotateCcw,
  Share2,
  GitFork,
  X,
  PanelRight,
  Cpu,
  Sparkles,
  Bot,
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
} from '../types/muho';
import { shortHost, StatusDot } from './StatusBadge';
import { NodeTerminalPanel } from './NodeTerminalPanel';
import { MissionLogPanel } from './MissionLogPanel';
import { ConstellationView } from './topology/ConstellationView';
import { FlightDeckView } from './topology/FlightDeckView';

type TopologyViewMode = 'tree' | 'constellation' | 'deck';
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
  onSpawnChild: (parentId: string) => void;
  onEditNode: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
}

const CLIENT_ICON: Record<HarnessClient, React.ReactNode> = {
  codex: <Cpu className="h-3 w-3 text-blue-600 dark:text-blue-400 shrink-0" />,
  claude: <Sparkles className="h-3 w-3 text-amber-600 dark:text-amber-400 shrink-0" />,
  agy: <Sparkles className="h-3 w-3 text-violet-600 dark:text-violet-400 shrink-0" />,
  pi: <Bot className="h-3 w-3 text-cyan-600 dark:text-cyan-400 shrink-0" />,
  opencode: <Terminal className="h-3 w-3 text-emerald-600 dark:text-emerald-400 shrink-0" />,
  kimi: <Sparkles className="h-3 w-3 text-rose-600 dark:text-rose-400 shrink-0" />,
};

const CARD_CLIENT_ICON: Record<HarnessClient, React.ReactNode> = {
  codex: <Cpu className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" />,
  claude: <Sparkles className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 shrink-0" />,
  agy: <Sparkles className="h-3.5 w-3.5 text-violet-600 dark:text-violet-400 shrink-0" />,
  pi: <Bot className="h-3.5 w-3.5 text-cyan-600 dark:text-cyan-400 shrink-0" />,
  opencode: <Terminal className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />,
  kimi: <Sparkles className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400 shrink-0" />,
};

const FIT_VIEW_OPTIONS = { padding: 0.22, maxZoom: 1 } as const;

const MuhoFlowNode: React.FC<NodeProps<Node<MuhoNodeCardData>>> = ({ data }) => {
  const { muhoNode, selected, isOpenTab, onSpawnChild, onEditNode, onDeleteNode } = data;
  const isTerminal = muhoNode.agent === null;
  const isNeedHuman = muhoNode.status === 'need_human';
  const isBlocked = muhoNode.status === 'blocked';
  const hasReconcileIssue =
    muhoNode.reconcileState !== 'synced' || muhoNode.status === 'disconnected';
  const queuedCount = muhoNode.queuedMessages.length;

  return (
    <div
      style={
        selected
          ? {
              borderColor: 'var(--accent)',
              boxShadow: '0 0 0 1px var(--accent), 0 4px 12px rgba(0,0,0,0.06)',
            }
          : undefined
      }
      className={`group relative w-[308px] rounded-xl border px-[18px] py-4 transition-colors duration-150 bg-surface cursor-pointer ${
        selected
          ? ''
          : hasReconcileIssue
          ? 'border-rose-500/45 hover:border-rose-500/70'
          : isBlocked
          ? 'border-orange-500/45 hover:border-orange-500/70'
          : isNeedHuman
          ? 'border-sky-500/45 hover:border-sky-500/70'
          : 'border-hairline hover:border-strong shadow-[0_1px_2px_rgba(0,0,0,0.03)]'
      }`}
    >
      {muhoNode.parent && (
        <Handle
          id="top"
          type="target"
          position={Position.Top}
          className="!h-2 !w-2 !border !border-surface !bg-zinc-400 dark:!bg-zinc-500"
        />
      )}

      {/* Side handles for lateral cross-tree communication edges */}
      <Handle id="left" type="target" position={Position.Left} className="!h-1.5 !w-1.5 !opacity-0 !border-0" />
      <Handle id="right" type="source" position={Position.Right} className="!h-1.5 !w-1.5 !opacity-0 !border-0" />
      <Handle id="left-src" type="source" position={Position.Left} className="!h-1.5 !w-1.5 !opacity-0 !border-0" />
      <Handle id="right-tgt" type="target" position={Position.Right} className="!h-1.5 !w-1.5 !opacity-0 !border-0" />

      {/* Row 1: Status dot + node display name + indicators */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <StatusDot status={muhoNode.status} />
          <span
            title={
              muhoNode.name && muhoNode.name !== muhoNode.id
                ? `${muhoNode.name} (${muhoNode.id})`
                : muhoNode.id
            }
            className="truncate text-[15.5px] font-semibold text-primary"
          >
            {nodeDisplayName(muhoNode)}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {queuedCount > 0 && (
            <span
              title={`${queuedCount} 条消息待投递`}
              className="inline-flex items-center gap-0.5 rounded-full bg-elevated px-1.5 py-0.5 font-mono-code text-[10.5px] font-medium text-secondary"
            >
              <Clock className="h-3 w-3" />
              {queuedCount}
            </span>
          )}
          {hasReconcileIssue && (
            <span title={muhoNode.reconcileNote ?? muhoNode.reconcileState}>
              <AlertTriangle className="h-4 w-4 text-rose-500" />
            </span>
          )}
          {isTerminal ? (
            <span
              title={muhoNode.ownership === 'adopted' ? '接入的已有终端 (Adopted)' : '纯终端'}
              className="group-hover:hidden inline-flex items-center gap-1"
            >
              {muhoNode.ownership === 'adopted' && (
                <span className="rounded border border-emerald-500/35 bg-emerald-500/10 px-1 py-0.2 font-mono-code text-[10px] text-emerald-700 dark:text-emerald-300">
                  已接入
                </span>
              )}
              <Terminal className="h-4 w-4 text-muted" />
            </span>
          ) : (
            <span
              title={
                muhoNode.ownership === 'adopted'
                  ? `接入的已有 Agent (${muhoNode.agent!.client})`
                  : muhoNode.agent!.client
              }
              className="group-hover:hidden inline-flex items-center gap-1"
            >
              {muhoNode.ownership === 'adopted' && (
                <span className="rounded border border-emerald-500/35 bg-emerald-500/10 px-1 py-0.2 font-mono-code text-[10px] text-emerald-700 dark:text-emerald-300">
                  已接入
                </span>
              )}
              {CARD_CLIENT_ICON[muhoNode.agent!.client]}
            </span>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onEditNode(muhoNode.id);
            }}
            title={`编辑节点 ${muhoNode.id}`}
            className="nodrag nopan hidden group-hover:flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDeleteNode(muhoNode.id);
            }}
            title={`删除节点 ${muhoNode.id}`}
            className="nodrag nopan hidden group-hover:flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-rose-500/12 hover:text-rose-600 dark:hover:text-rose-400 transition-colors cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Row 2: Role / status snippet */}
      <div className="mt-2 truncate text-[13.5px] leading-snug text-secondary">
        {muhoNode.statusReason ?? muhoNode.description}
      </div>

      {/* Row 3: Compact coordinate + client/worktree micro-meta */}
      <div className="mt-3 flex items-center justify-between gap-2 font-mono-code text-[12.5px] text-muted">
        <span className="truncate">
          {shortHost(muhoNode.hc.machine)} · {muhoNode.hc.tag}/{muhoNode.hc.paneId ?? '—'}
        </span>

        <span className="inline-flex items-center gap-1 shrink-0">
          {(muhoNode.workspace.isolation === 'git-worktree' || muhoNode.workspace.inheritFrom) && (
            <GitBranch
              className="h-3 w-3 text-secondary"
              aria-label="worktree"
            />
          )}
          <span className="group-hover:hidden">
            {muhoNode.agent ? muhoNode.agent.client : 'pty'}
          </span>
          <span className="hidden group-hover:inline text-accent font-medium">
            {isOpenTab ? '切到终端 →' : '打开终端 →'}
          </span>
        </span>
      </div>

      <Handle
        id="bottom"
        type="source"
        position={Position.Bottom}
        className="!h-2 !w-2 !border !border-surface !bg-zinc-400 dark:!bg-zinc-500"
      />

      {/* Visual child-node spawn handle revealed on hover */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onSpawnChild(muhoNode.id);
        }}
        title={`在 ${muhoNode.id} 下添加子节点`}
        className="nodrag nopan absolute -bottom-3 left-1/2 -translate-x-1/2 z-20 flex h-6 w-6 items-center justify-center rounded-full border border-strong bg-surface text-secondary shadow-sm opacity-0 group-hover:opacity-100 hover:bg-accent hover:text-[var(--accent-fg)] hover:border-transparent transition-[opacity,background-color,color,border-color] duration-150 cursor-pointer"
      >
        <Plus className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};

const nodeTypes = {
  muhoNode: MuhoFlowNode,
};

function layoutForest(nodes: MuhoNode[]): Record<string, { x: number; y: number }> {
  const childrenMap = new Map<string | null, MuhoNode[]>();
  const idSet = new Set(nodes.map((n) => n.id));
  for (const n of nodes) {
    const key = n.parent && n.parent !== n.id && idSet.has(n.parent) ? n.parent : null;
    const list = childrenMap.get(key) ?? [];
    list.push(n);
    childrenMap.set(key, list);
  }

  const NODE_W = 336;
  const LEVEL_H = 188;
  const positions: Record<string, { x: number; y: number }> = {};
  const placed = new Set<string>();

  function subtreeWidth(id: string, stack: Set<string>): number {
    if (stack.has(id)) return NODE_W;
    const kids = (childrenMap.get(id) ?? []).filter((k) => !placed.has(k.id) && !stack.has(k.id));
    if (kids.length === 0) return NODE_W;
    stack.add(id);
    const total = kids.reduce((acc, k) => acc + subtreeWidth(k.id, stack), 0);
    stack.delete(id);
    return Math.max(NODE_W, total);
  }

  function place(node: MuhoNode, leftX: number, depth: number) {
    if (placed.has(node.id)) return;
    placed.add(node.id);
    const w = subtreeWidth(node.id, new Set<string>());
    positions[node.id] = {
      x: leftX + w / 2 - NODE_W / 2,
      y: depth * LEVEL_H + 36,
    };
    const kids = (childrenMap.get(node.id) ?? []).filter((k) => !placed.has(k.id));
    let cursor = leftX;
    for (const child of kids) {
      const cw = subtreeWidth(child.id, new Set<string>());
      place(child, cursor, depth + 1);
      cursor += cw;
    }
  }

  const roots = childrenMap.get(null) ?? [];
  let rootCursor = 24;
  for (const r of roots) {
    if (placed.has(r.id)) continue;
    const rw = subtreeWidth(r.id, new Set<string>());
    place(r, rootCursor, 0);
    rootCursor += rw + 72;
  }
  // Place any cycle members that were unreachable from roots
  for (const n of nodes) {
    if (placed.has(n.id)) continue;
    const rw = subtreeWidth(n.id, new Set<string>());
    place(n, rootCursor, 0);
    rootCursor += rw + 72;
  }

  return positions;
}

export interface TopologyConsoleTabProps {
  mission: Mission;
  theme: ThemeId;
  liveMode?: boolean;
  activePane: 'topology' | string;
  openNodeTabs: string[];
  selectedNodeId: string;
  onActivateTopology: () => void;
  onOpenNodeTab: (nodeId: string) => void;
  onCloseNodeTab: (nodeId: string) => void;
  onSendMessage: (nodeId: string, text: string, mode: 'aware' | 'steer') => void;
  onCompleteTurnFlush: (nodeId: string) => void;
  onFlushQueuedSteer: (nodeId: string) => void;
  onTerminalQuickCommand: (nodeId: string, cmd: string) => void;
  onAppendTerminalLine: (nodeId: string, text: string) => void;
  onOpenSpawnModal: (parentId: string | null) => void;
  onOpenOperatorDrawer?: () => void;
  onEditNode: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onToggleWindowClose: (nodeId: string) => void;
  onRestartNode?: (nodeId: string, options?: { fresh?: boolean }) => void;
  onSwitchNodeHarness?: (nodeId: string, nextClient: HarnessClient) => void;
  onEnsureNodeAlive?: (
    nodeId: string,
  ) => Promise<{ ok: boolean; status: string; error?: string }>;
  restartingNodeIds?: Set<string>;
  onOpenSessionMirror: (nodeId: string) => void;
  onJumpToDiff: (nodeId: string) => void;
  onJumpToFiles?: (nodeId: string) => void;
  onOpenPathInFiles?: (nodeId: string, target: string, fallbackTarget?: string) => boolean;
  glossaryEnabled?: boolean;
  glossaryTrigger?: GlossaryTriggerModifier;
  glossaryContextLines?: number;
  onCaptureGlossaryTerm?: (capture: TerminalTermCapture) => void;
  onOpenSystemUpdates?: () => void;
  forceLogPanelOpen?: boolean;
}

const TopologyCanvasInner: React.FC<{
  mission: Mission;
  selectedNodeId: string;
  openNodeTabSet: Set<string>;
  onOpenNodeTab: (nodeId: string) => void;
  onOpenSpawnModal: (parentId: string | null) => void;
  onOpenOperatorDrawer?: () => void;
  onEditNode: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
}> = ({
  mission,
  selectedNodeId,
  openNodeTabSet,
  onOpenNodeTab,
  onOpenSpawnModal,
  onOpenOperatorDrawer,
  onEditNode,
  onDeleteNode,
}) => {
  const { fitView } = useReactFlow();
  const [showLateralEdges, setShowLateralEdges] = useState(true);
  const [flowNodes, setFlowNodes, onNodesChange] = useNodesState<Node<MuhoNodeCardData>>([]);
  const prevMissionIdRef = useRef<string>(mission.id);
  const prevNodeCountRef = useRef<number>(mission.nodes.length);

  const computedPositions = useMemo(() => layoutForest(mission.nodes), [mission.nodes]);

  useEffect(() => {
    const missionChanged = prevMissionIdRef.current !== mission.id;
    const countChanged = prevNodeCountRef.current !== mission.nodes.length;

    setFlowNodes((existing) => {
      const existingPosMap = new Map(existing.map((n) => [n.id, n.position]));
      return mission.nodes.map((n) => {
        const preservePos = !missionChanged && existingPosMap.has(n.id);
        return {
          id: n.id,
          type: 'muhoNode',
          position: preservePos
            ? existingPosMap.get(n.id)!
            : computedPositions[n.id] ?? { x: 40, y: 40 },
          data: {
            muhoNode: n,
            selected: n.id === selectedNodeId,
            isOpenTab: openNodeTabSet.has(n.id),
            onSpawnChild: (pid: string) => onOpenSpawnModal(pid),
            onEditNode: (nid: string) => onEditNode(nid),
            onDeleteNode: (nid: string) => onDeleteNode(nid),
          },
        };
      });
    });

    if (missionChanged || countChanged) {
      prevMissionIdRef.current = mission.id;
      prevNodeCountRef.current = mission.nodes.length;
      requestAnimationFrame(() => {
        fitView({ duration: 280, ...FIT_VIEW_OPTIONS });
      });
    }
  }, [
    mission.id,
    mission.nodes,
    selectedNodeId,
    openNodeTabSet,
    computedPositions,
    setFlowNodes,
    fitView,
    onOpenSpawnModal,
    onEditNode,
    onDeleteNode,
  ]);

  const handleResetLayout = useCallback(() => {
    const freshPos = layoutForest(mission.nodes);
    setFlowNodes((prev) =>
      prev.map((n) => ({
        ...n,
        position: freshPos[n.id] ?? n.position,
      }))
    );
    requestAnimationFrame(() => {
      fitView({ duration: 280, ...FIT_VIEW_OPTIONS });
    });
  }, [mission.nodes, setFlowNodes, fitView]);

  const flowEdges = useMemo<Edge[]>(() => {
    const nodeIds = new Set(mission.nodes.map((n) => n.id));
    const parentEdges: Edge[] = mission.nodes
      .filter((n) => n.parent !== null && nodeIds.has(n.parent))
      .map((n) => {
        const isWorking = n.status === 'working';
        const isTerminal = n.agent === null;
        const isBlocked = n.status === 'blocked';
        const isNeedHuman = n.status === 'need_human';
        return {
          id: `tree-${n.parent}->${n.id}`,
          source: n.parent!,
          sourceHandle: 'bottom',
          target: n.id,
          targetHandle: 'top',
          type: 'smoothstep',
          animated: isWorking,
          style: {
            stroke: isBlocked
              ? '#f97316'
              : isNeedHuman
              ? '#0ea5e9'
              : isWorking
              ? '#eab308'
              : isTerminal
              ? '#8b5cf6'
              : 'var(--edge-default)',
            strokeWidth: n.id === selectedNodeId ? 2 : 1.4,
            strokeDasharray: isTerminal ? '4 4' : undefined,
          },
        };
      });

    if (!showLateralEdges) return parentEdges;

    const seenPairs = new Set<string>();
    const lateralEdges: Edge[] = [];
    const posMap = new Map(flowNodes.map((fn) => [fn.id, fn.position]));

    for (const ev of mission.auditEvents) {
      if (!nodeIds.has(ev.from) || !nodeIds.has(ev.to) || ev.from === ev.to) continue;
      const fromNode = mission.nodes.find((n) => n.id === ev.from)!;
      const toNode = mission.nodes.find((n) => n.id === ev.to)!;
      if (fromNode.parent === toNode.id || toNode.parent === fromNode.id) continue;
      const pairKey = `${ev.from}->${ev.to}`;
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);

      const fromX = (posMap.get(ev.from) ?? computedPositions[ev.from])?.x ?? 0;
      const toX = (posMap.get(ev.to) ?? computedPositions[ev.to])?.x ?? 0;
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
          strokeWidth: 1.4,
          strokeDasharray: '4 4',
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
    computedPositions,
  ]);

  if (mission.nodes.length === 0) {
    return (
      <div className="relative flex flex-1 min-h-0 min-w-0 flex-col items-center justify-center bg-canvas px-6 select-none">
        <div className="flex flex-col items-center text-center max-w-sm">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-hairline bg-rail text-secondary">
            <GitFork className="h-6 w-6" />
          </div>
          <h3 className="mt-4 text-[16px] font-semibold text-primary">
            在拓扑画布中添加首个节点
          </h3>
          <p className="mt-1.5 text-[13.5px] text-secondary">
            添加本机或远端节点开始协作，悬停节点底部可随时向下派生子节点
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => onOpenSpawnModal(null)}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-4 text-[13.5px] font-medium hover:opacity-90 transition-opacity cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              添加首个节点
            </button>
            {onOpenOperatorDrawer && (
              <button
                type="button"
                onClick={onOpenOperatorDrawer}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-strong bg-surface px-4 text-[13.5px] font-medium text-primary hover:bg-elevated transition-colors cursor-pointer"
              >
                <Sparkles className="h-4 w-4 text-accent" />
                让总控 Agent 编排
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex-1 min-h-0 min-w-0 bg-canvas">
      {/* Minimal top-right floating controls */}
      <div className="pointer-events-auto absolute right-3 top-3 z-10 flex items-center gap-1.5">
        <button
          onClick={() => setShowLateralEdges((v) => !v)}
          title="显示/隐藏横向通信流"
          className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium backdrop-blur-md transition-colors cursor-pointer ${
            showLateralEdges
              ? 'border-accent bg-accent-soft text-primary'
              : 'border-hairline bg-surface/90 text-secondary hover:text-primary'
          }`}
        >
          <Share2 className="h-3 w-3" />
          横向通信流
        </button>

        <button
          onClick={handleResetLayout}
          title="重置布局"
          className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-surface/90 backdrop-blur-md px-2 text-[11px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
        >
          <RotateCcw className="h-3 w-3" />
          重置
        </button>

        <button
          onClick={() => onOpenSpawnModal(null)}
          title="添加根节点（悬停任意节点底部 + 可派生子节点）"
          className="inline-flex h-7 items-center gap-1 rounded-lg border border-strong bg-surface/95 backdrop-blur-md px-2.5 text-[11.5px] font-medium text-primary hover:bg-elevated transition-colors cursor-pointer"
        >
          <Plus className="h-3 w-3" />
          添加节点
        </button>
      </div>

      {/* Bottom-left calm legend + click hint */}
      <div className="pointer-events-none absolute bottom-3 left-12 z-10 hidden sm:flex items-center gap-3 rounded-lg border border-hairline bg-surface/90 backdrop-blur-md px-3 py-1.5 text-[10.5px] text-secondary shadow-2xs">
        <span className="text-primary font-medium">点击任意节点打开受管终端</span>
        <span className="h-3 w-px bg-[var(--border-hairline)]" />
        <span className="flex items-center gap-1 font-mono-code text-[10px] text-muted">
          <span className="h-1.5 w-1.5 rounded-full bg-yellow-500 dark:bg-yellow-400" />
          working
        </span>
        <span className="flex items-center gap-1 font-mono-code text-[10px] text-muted">
          <span className="h-1.5 w-1.5 rounded-full bg-orange-500" />
          blocked
        </span>
        <span className="flex items-center gap-1 font-mono-code text-[10px] text-muted">
          <span className="h-1.5 w-1.5 rounded-full bg-sky-500" />
          need_human
        </span>
        <span className="flex items-center gap-1 font-mono-code text-[10px] text-muted">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          done
        </span>
        <span className="flex items-center gap-1 font-mono-code text-[10px] text-muted">
          <span className="h-1.5 w-1.5 rounded-full bg-violet-500" />
          pty
        </span>
      </div>

      <ReactFlow
        nodes={flowNodes}
        edges={flowEdges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onNodeClick={(_, node) => onOpenNodeTab(node.id)}
        fitView
        fitViewOptions={FIT_VIEW_OPTIONS}
        minZoom={0.35}
        maxZoom={1}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="var(--flow-dot)" />
        <Controls showInteractive={false} fitViewOptions={FIT_VIEW_OPTIONS} />
      </ReactFlow>
    </div>
  );
};

export const TopologyConsoleTab: React.FC<TopologyConsoleTabProps> = ({
  mission,
  theme,
  liveMode = false,
  activePane,
  openNodeTabs,
  selectedNodeId,
  onActivateTopology,
  onOpenNodeTab,
  onCloseNodeTab,
  onSendMessage,
  onCompleteTurnFlush,
  onFlushQueuedSteer,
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
  onOpenPathInFiles,
  glossaryEnabled = true,
  glossaryTrigger = 'meta',
  glossaryContextLines = 8,
  onCaptureGlossaryTerm,
  onOpenSystemUpdates,
  forceLogPanelOpen = false,
}) => {
  const [rightWidth, setRightWidth] = useState(324);
  const [logPanelOpen, setLogPanelOpen] = useState(true);
  const [topologyViewOverride, setTopologyViewOverride] = useState<TopologyViewMode | null>(() =>
    readSavedTopologyView(),
  );
  const topologyView: TopologyViewMode =
    topologyViewOverride ?? (mission.nodes.length > 15 ? 'constellation' : 'tree');

  const handleChangeTopologyView = useCallback((mode: TopologyViewMode) => {
    setTopologyViewOverride(mode);
    try {
      window.localStorage.setItem(TOPOLOGY_VIEW_STORAGE_KEY, mode);
    } catch {
      // Ignore storage write errors
    }
  }, []);

  useEffect(() => {
    if (forceLogPanelOpen) {
      setLogPanelOpen(true);
    }
  }, [forceLogPanelOpen]);
  const [containerWidth, setContainerWidth] = useState(0);
  const [tabMenu, setTabMenu] = useState<{ nodeId: string; x: number; y: number } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const tabStripRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const logPanelOpenRef = useRef(logPanelOpen);
  const autoCollapsedLogRef = useRef(false);
  const manualNarrowLogRef = useRef(false);
  logPanelOpenRef.current = logPanelOpen;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const NARROW_THRESHOLD = 740;
    const applyWidth = (width: number) => {
      setContainerWidth(width);
      if (width > 0 && width < NARROW_THRESHOLD) {
        if (logPanelOpenRef.current && !manualNarrowLogRef.current) {
          autoCollapsedLogRef.current = true;
          setLogPanelOpen(false);
        }
      } else if (width >= NARROW_THRESHOLD) {
        manualNarrowLogRef.current = false;
        if (autoCollapsedLogRef.current) {
          autoCollapsedLogRef.current = false;
          setLogPanelOpen(true);
        }
      }
    };
    applyWidth(el.clientWidth);
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        applyWidth(entry.contentRect.width);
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

  useEffect(() => {
    const strip = tabStripRef.current;
    if (!strip) return;
    const activeEl = strip.querySelector<HTMLElement>('[data-active-tab="true"]');
    activeEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
  }, [activePane, validOpenTabs.length]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingRef.current) return;
      const rect = containerRef.current?.getBoundingClientRect();
      const rightEdge = rect ? rect.right : window.innerWidth;
      const maxWidth = rect
        ? Math.min(480, Math.max(240, Math.floor(rect.width * 0.5)))
        : 480;
      const next = Math.min(maxWidth, Math.max(220, rightEdge - e.clientX));
      setRightWidth(next);
    };
    const onUp = () => {
      if (draggingRef.current) {
        draggingRef.current = false;
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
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
    draggingRef.current = true;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  const handleToggleLogPanel = () => {
    setLogPanelOpen((prev) => {
      const next = !prev;
      autoCollapsedLogRef.current = false;
      if (containerWidth > 0 && containerWidth < 740) {
        manualNarrowLogRef.current = next;
      }
      return next;
    });
  };

  const effectiveRightWidth =
    containerWidth > 0
      ? Math.min(rightWidth, Math.max(220, Math.floor(containerWidth * 0.42)))
      : rightWidth;

  return (
    <div ref={containerRef} className="flex h-full min-h-0 flex-1 overflow-hidden">
      {/* Main Left Big Pane: Herdr Multi-Tab Workspace (Topology + Open Node Terminals) */}
      <div className="flex flex-1 min-w-0 min-h-0 flex-col bg-canvas">
        {/* Herdr-style Top Tab Strip (40px) */}
        <div className="@container/tab-strip flex h-10 shrink-0 items-center justify-between gap-2 border-b border-hairline bg-rail/60 px-2 select-none">
          <div
            ref={tabStripRef}
            className="flex flex-1 items-center gap-1 min-w-0 overflow-x-auto no-scrollbar"
          >
            {/* Pinned Topology Tab */}
            <button
              data-active-tab={activePane === 'topology' ? 'true' : undefined}
              onClick={onActivateTopology}
              className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-[12px] font-medium transition-colors cursor-pointer ${
                activePane === 'topology'
                  ? 'bg-surface text-primary border border-hairline shadow-2xs'
                  : 'text-secondary hover:bg-elevated/70 hover:text-primary border border-transparent'
              }`}
            >
              <GitFork className={`h-3.5 w-3.5 ${activePane === 'topology' ? 'text-accent' : 'text-muted'}`} />
              <span>拓扑</span>
              <span className="font-mono-code text-[10px] text-muted">
                {mission.nodes.length}
              </span>
            </button>

            {validOpenTabs.length > 0 && (
              <span className="h-4 w-px bg-[var(--border-hairline)] mx-0.5 shrink-0" />
            )}

            {/* Open Node Terminal Tabs (Herdr style) */}
            {validOpenTabs.map((nodeId) => {
              const node = nodeMap.get(nodeId)!;
              const isActive = activePane === nodeId;
              return (
                <div
                  key={nodeId}
                  data-active-tab={isActive ? 'true' : undefined}
                  onClick={() => onOpenNodeTab(nodeId)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setTabMenu({ nodeId, x: e.clientX, y: e.clientY });
                  }}
                  title={`${nodeDisplayName(node)}${node.name && node.name !== node.id ? ` (${node.id})` : ''} · ${node.hc.machine} (${node.status}) — 右键打开操作菜单`}
                  className={`group inline-flex h-7 max-w-[200px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg pl-2.5 pr-1.5 text-[12px] transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-surface text-primary border border-hairline shadow-2xs font-medium'
                      : 'text-secondary hover:bg-elevated/70 hover:text-primary border border-transparent'
                  }`}
                >
                  <StatusDot status={node.status} size="sm" />
                  {node.agent ? (
                    CLIENT_ICON[node.agent.client]
                  ) : (
                    <Terminal className="h-3 w-3 text-violet-500 shrink-0" />
                  )}
                  <span className="truncate font-mono-code text-[11.5px]">
                    {nodeDisplayName(node)}
                  </span>
                  {node.queuedMessages.length > 0 && (
                    <span className="rounded-full bg-violet-500/15 px-1 font-mono-code text-[9.5px] font-semibold text-violet-600 dark:text-violet-300 shrink-0">
                      {node.queuedMessages.length}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseNodeTab(nodeId);
                    }}
                    title="关闭标签"
                    className={`ml-0.5 flex h-4 w-4 items-center justify-center rounded text-muted hover:bg-elevated hover:text-primary transition-opacity cursor-pointer ${
                      isActive ? 'opacity-75 hover:opacity-100' : 'opacity-0 group-hover:opacity-80'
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
              title="派生新节点"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Right side: Toggle right Live Activity Stream panel */}
          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={handleToggleLogPanel}
              title={logPanelOpen ? '收起右侧动态流' : '展开右侧动态流'}
              className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[11.5px] font-medium transition-colors cursor-pointer ${
                logPanelOpen
                  ? 'bg-surface border border-hairline text-primary shadow-2xs'
                  : 'text-secondary hover:bg-elevated hover:text-primary border border-transparent'
              }`}
            >
              <PanelRight className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden @[340px]/tab-strip:inline">动态</span>
            </button>
          </div>
        </div>

        {/* Custom Node Tab Right-Click Context Menu (replaces WebView native Reload menu) */}
        {tabMenu && (() => {
          const targetNode = nodeMap.get(tabMenu.nodeId);
          if (!targetNode) return null;
          const isRestarting = Boolean(restartingNodeIds?.has(targetNode.id));
          return (
            <div
              style={{
                left: Math.min(tabMenu.x, window.innerWidth - 236),
                top: Math.min(tabMenu.y, window.innerHeight - 180),
              }}
              onMouseDown={(e) => e.stopPropagation()}
              className="fixed z-50 w-56 rounded-xl border border-strong bg-surface p-1 shadow-xl text-[12px] select-none"
            >
              <div className="px-2.5 py-1 text-[10.5px] font-mono-code text-muted truncate border-b border-hairline mb-1">
                {targetNode.id} · {targetNode.hc.machine}
              </div>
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
                        ? '重启中…'
                        : targetNode.agent
                          ? '重启并恢复会话'
                          : '重启终端'}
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
                      title="清空当前 Session ID 并重启终端新建会话"
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 cursor-pointer"
                    >
                      <PowerOff className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                      <span className="whitespace-nowrap">重启并新建会话</span>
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
                <span className="whitespace-nowrap">编辑节点</span>
              </button>
              <div className="my-1 h-px bg-[var(--border-hairline)]" />
              <button
                type="button"
                onClick={() => {
                  setTabMenu(null);
                  onCloseNodeTab(targetNode.id);
                }}
                title="关闭标签页（不停止后台终端）"
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
              >
                <X className="h-3.5 w-3.5 shrink-0" />
                <span className="whitespace-nowrap">关闭标签页</span>
              </button>
            </div>
          );
        })()}

        {/* Main Left Pane Content: Keep open terminal tabs mounted for 0ms Herdr/Orca-style switching */}
        {!activeNode && (
          <div data-tour="topology-canvas" className="relative flex flex-1 min-h-0 flex-col">
            {mission.nodes.length > 0 && (
              <div className="pointer-events-auto absolute left-3 top-2.5 z-20 inline-flex items-center gap-0.5 rounded-lg border border-hairline bg-surface/90 p-0.5 shadow-2xs backdrop-blur-md">
                {(
                  [
                    { id: 'tree', label: '结构图' },
                    { id: 'constellation', label: '星图' },
                    { id: 'deck', label: '甲板' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleChangeTopologyView(opt.id)}
                    className={`h-6 rounded-md px-2.5 text-[11px] font-medium transition-colors cursor-pointer ${
                      topologyView === opt.id
                        ? 'bg-elevated text-primary'
                        : 'text-secondary hover:text-primary'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            )}

            {mission.nodes.length > 0 && topologyView === 'constellation' ? (
              <ConstellationView
                mission={mission}
                selectedNodeId={selectedNodeId}
                onOpenNodeTab={onOpenNodeTab}
                onOpenSpawnModal={onOpenSpawnModal}
              />
            ) : mission.nodes.length > 0 && topologyView === 'deck' ? (
              <FlightDeckView
                mission={mission}
                selectedNodeId={selectedNodeId}
                onOpenNodeTab={onOpenNodeTab}
                onOpenSpawnModal={onOpenSpawnModal}
              />
            ) : (
              <ReactFlowProvider>
                <TopologyCanvasInner
                  mission={mission}
                  selectedNodeId={selectedNodeId}
                  openNodeTabSet={openNodeTabSet}
                  onOpenNodeTab={onOpenNodeTab}
                  onOpenSpawnModal={onOpenSpawnModal}
                  onOpenOperatorDrawer={onOpenOperatorDrawer}
                  onEditNode={onEditNode}
                  onDeleteNode={onDeleteNode}
                />
              </ReactFlowProvider>
            )}
          </div>
        )}

        {/* Persistent mounted terminal tabs: switching tabs never drops WebSocket or replays history */}
        {validOpenTabs.map((nodeId) => {
          const tabNode = nodeMap.get(nodeId)!;
          const isVisible = activePane === nodeId;
          return (
            <div
              key={`${mission.id}:${nodeId}`}
              className={isVisible ? 'flex flex-1 min-h-0 flex-col' : 'hidden'}
            >
              <NodeTerminalPanel
                missionId={mission.id}
                node={tabNode}
                theme={theme}
                visible={isVisible}
                liveMode={liveMode}
                onSendMessage={onSendMessage}
                onCompleteTurnFlush={() => onCompleteTurnFlush(tabNode.id)}
                onFlushQueuedSteer={() => onFlushQueuedSteer(tabNode.id)}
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
          );
        })}
      </div>

      {/* Right Panel: Minimalist Real-Time Activity Bubble Stream */}
      {logPanelOpen && (
        <>
          <div
            onMouseDown={startResize}
            onDoubleClick={() => setRightWidth(324)}
            title="拖拽调整宽度（双击重置）"
            className="group relative w-1 shrink-0 cursor-col-resize bg-transparent hover:bg-[var(--accent-soft)] transition-colors border-l border-hairline"
          />

          <div
            data-tour="activity-feed"
            style={{ width: effectiveRightWidth }}
            className="shrink-0 bg-surface flex flex-col min-h-0"
          >
            <MissionLogPanel
              mission={mission}
              activeNodeId={activeNode?.id ?? null}
              onSelectNode={onOpenNodeTab}
              onJumpToDiff={onJumpToDiff}
            />
          </div>
        </>
      )}
    </div>
  );
};
