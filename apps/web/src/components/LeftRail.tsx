import { MissionMonogram } from './MissionMonogram';
import { tr, getLocale } from '../i18n';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Layers,
  Compass,
  Search,
  Plus,
  PanelLeftClose,
  PanelLeftOpen,
  Lightbulb,
  Sparkles,
  Pencil,
  Trash2,
  Settings,
  Archive,
  Server,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  ChevronsUpDown,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpCircle,
  Columns2,
  GripVertical,
  Pin,
  PinOff,
  Zap,
  ListFilter,
  History,
  X,
  ArrowUpRight,
} from 'lucide-react';
import {
  ConsoleTab,
  ThemeId,
  isFrostTheme,
  GitSyncStatusMap,
  Mission,
  MuhoNode,
  NodeGitSyncStatus,
  nodeDisplayName,
} from '../types/muho';
import { shortHost, StatusDot, WorkingSpinner } from './StatusBadge';
import { formatCompactRelativeTime, formatLastActiveTitle } from '../utils/relativeTime';
import { NodeAppIcon } from './NodeAppIcon';
import { ServerSwitcher } from './ServerSwitcher';
import { Activity24hWidget } from './Activity24hWidget';
import { useNodeReorder } from './useNodeReorder';
import { MissionNavigation } from './MissionNavigation';
import { ThemePicker } from './ThemePicker';
import { LanguagePicker } from './LanguagePicker';
import { isMacPlatform } from '../utils/terminalLinks';
import type { DesktopBridgeInfo } from '../utils/desktopBridge';

export type RailNavMode = 'classic' | 'smart';

const PINNED_NODES_STORAGE_KEY = 'muho_pinned_nodes_v1';
const COLD_NODE_AGE_MS = 24 * 60 * 60 * 1000;
const COLD_FOLD_MIN_MISSION_NODES = 7;
const COLD_FOLD_MIN_HIDDEN = 2;

function nodeKey(missionId: string, nodeId: string): string {
  return `${missionId}:${nodeId}`;
}

function isUrgentOrActiveNode(node: MuhoNode): boolean {
  return (
    node.status === 'blocked' ||
    node.status === 'need_human' ||
    Boolean(node.hasPendingRequest) ||
    node.status === 'working'
  );
}

function isAttentionNode(node: MuhoNode): boolean {
  return node.status === 'blocked' || node.status === 'need_human' || Boolean(node.hasPendingRequest);
}

function gitSyncTitle(git: NodeGitSyncStatus) {
  const counts = [
    git.ahead > 0 && tr('领先 {0} 个提交', git.ahead),
    git.behind > 0 && tr('落后 {0} 个提交', git.behind),
  ].filter(Boolean).join(tr('，'));
  return [
    `Git · ${git.machine} · ${git.repoRoot || git.workspacePath}`,
    git.repoRoot && git.repoRoot !== git.workspacePath && tr('工作目录 {0}', git.workspacePath),
    tr('{0} 相对 {1} {2}', git.branch || 'HEAD', git.upstream || tr('上游'), counts),
    git.fetchFailed && tr('上次获取上游失败，当前数字来自本地记录'),
    git.fetchedAt ? tr('上次成功获取上游 {0}', new Date(git.fetchedAt).toLocaleString(getLocale())) : tr('尚未确认最新上游'),
    tr('点击刷新此 Mission 的 Git 状态'),
  ].filter(Boolean).join('\n');
}

interface LeftRailProps {
  missions: Mission[];
  liveMode?: boolean;
  activeView: 'overview' | 'console' | 'operator' | 'machines' | 'settings';
  activeTab: ConsoleTab;
  activeMissionId: string;
  activePane: 'topology' | string;
  splitNodeId?: string | null;
  splitNodeIds?: ReadonlySet<string>;
  operatorCount?: number;
  machineStats?: { online: number; total: number };
  width?: number;
  collapsed: boolean;
  theme?: ThemeId;
  navMode?: RailNavMode;
  onChangeNavMode?: (mode: RailNavMode) => void;
  onOpenRecentSwitcher?: () => void;
  recentNodeCount?: number;
  onChangeTheme?: (theme: ThemeId) => void;
  onChangeTab?: (tab: ConsoleTab) => void;
  onToggleCollapse: () => void;
  onSelectOverview: () => void;
  onSelectOperator: () => void;
  onSelectMachines: () => void;
  onSelectMission: (missionId: string) => void;
  onSelectNode: (nodeId: string, missionId?: string) => void;
  onOpenNodeInSplit?: (nodeId: string, missionId?: string) => void;
  onAddNode?: (missionId: string) => void;
  onEditMission?: (missionId: string) => void;
  onDeleteMission?: (missionId: string) => void;
  onEditNode?: (nodeId: string) => void;
  onArchiveNode?: (nodeId: string) => void;
  onDeleteNode?: (nodeId: string) => void;
  onReorderNodes?: (missionId: string, orderedIds: string[]) => void;
  gitSyncStatus?: GitSyncStatusMap;
  gitSyncRefreshingMissionId?: string | null;
  onRefreshGitSync?: (missionId: string) => void;
  onOpenSettings: () => void;
  hasSystemUpdate?: boolean;
  onOpenWizard: () => void;
  onOpenOnboarding?: () => void;
  onOpenTips?: () => void;
  hasNewTips?: boolean;
  forceExpandedMissionId?: string | null;
  onboardingMissionId?: string | null;
  onOpenCommandPalette: () => void;
  desktopBridge?: DesktopBridgeInfo | null;
  serverDisplayName?: string | null;
  restartingServer?: boolean;
  onRestartServer?: () => Promise<void> | void;
  onNotify?: (title: string, message: string, tone?: 'info' | 'success' | 'warning' | 'error') => void;
}

// Only auto-collapse genuinely large sibling leaf groups (e.g. swarm fan-out of 9+ siblings)
// and never fold away fewer than 3 nodes (avoiding a toggle row that saves negligible height).
const AUTO_COLLAPSE_LEAF_THRESHOLD = 9;
const AUTO_COLLAPSE_VISIBLE_HEAD = 5;
const AUTO_COLLAPSE_MIN_HIDDEN = 3;
const AUTO_COLLAPSE_MAX_PINNED_WORKING = 6;

type TreeEntry =
  | { kind: 'node'; node: MuhoNode; depth: number; normalizedParent: string | null }
  | {
      kind: 'ellipsis';
      groupKey: string;
      depth: number;
      hiddenCount: number;
      totalCount: number;
      nodeType: 'agent' | 'pty';
      working: number;
      done: number;
      blocked: number;
      needHuman: number;
      expanded: boolean;
    };

function buildTreeEntries(
  nodes: MuhoNode[],
  expandedGroupKeys: Set<string>,
  activeNodeId: string | null,
  missionId: string,
): TreeEntry[] {
  const idSet = new Set(nodes.map((n) => n.id));
  const normalizedParentMap = new Map<string, string | null>();
  const byParent = new Map<string | null, MuhoNode[]>();
  for (const n of nodes) {
    const p = n.parent && n.parent !== n.id && idSet.has(n.parent) ? n.parent : null;
    normalizedParentMap.set(n.id, p);
    const arr = byParent.get(p) ?? [];
    arr.push(n);
    byParent.set(p, arr);
  }

  const result: TreeEntry[] = [];
  const visited = new Set<string>();

  const emitNode = (node: MuhoNode, depth: number) => {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    result.push({
      kind: 'node',
      node,
      depth,
      normalizedParent: normalizedParentMap.get(node.id) ?? null,
    });
    walk(node.id, depth + 1);
  };

  const collectFoldedLeaves = (
    parentId: string | null,
    depth: number,
    nodeType: 'agent' | 'pty',
    group: MuhoNode[],
    toggles: TreeEntry[],
  ) => {
    if (group.length < AUTO_COLLAPSE_LEAF_THRESHOLD) return;
    const groupKey = `${missionId}:${parentId ?? 'root'}:${nodeType}`;
    const isExpanded = expandedGroupKeys.has(groupKey);
    if (isExpanded) {
      toggles.push({
        kind: 'ellipsis',
        groupKey,
        depth,
        hiddenCount: 0,
        totalCount: group.length,
        nodeType,
        working: 0,
        done: 0,
        blocked: 0,
        needHuman: 0,
        expanded: true,
      });
      return;
    }

    // Smart priority pinning:
    // 1) Always pin active node and urgent attention nodes (blocked / need_human)
    // 2) Pin actively working nodes (up to cap) so live work is never tucked away prematurely
    // 3) Fill remaining visible head slots with the most recently active siblings
    const urgentPinned: MuhoNode[] = [];
    const workingNodes: MuhoNode[] = [];
    const rest: Array<{ node: MuhoNode; idx: number }> = [];
    group.forEach((leaf, idx) => {
      if (
        leaf.id === activeNodeId ||
        leaf.hasPendingRequest ||
        leaf.status === 'blocked' ||
        leaf.status === 'need_human'
      ) {
        urgentPinned.push(leaf);
      } else if (leaf.status === 'working') {
        workingNodes.push(leaf);
      } else {
        rest.push({ node: leaf, idx });
      }
    });

    const pinnedWorking = workingNodes.slice(0, AUTO_COLLAPSE_MAX_PINNED_WORKING);
    const overflowWorking = workingNodes.slice(AUTO_COLLAPSE_MAX_PINNED_WORKING);

    const visibleSet = new Set<string>([
      ...urgentPinned.map((n) => n.id),
      ...pinnedWorking.map((n) => n.id),
    ]);

    const remainingSlots = Math.max(0, AUTO_COLLAPSE_VISIBLE_HEAD - visibleSet.size);
    if (remainingSlots > 0 && rest.length > 0) {
      const byRecency = [...rest].sort((a, b) => {
        const dt = (b.node.lastActiveAt ?? 0) - (a.node.lastActiveAt ?? 0);
        return dt !== 0 ? dt : a.idx - b.idx;
      });
      for (const item of byRecency.slice(0, remainingSlots)) {
        visibleSet.add(item.node.id);
      }
    }

    const hidden = group.filter((n) => !visibleSet.has(n.id));
    // Never replace 1-2 nodes with a collapse toggle row; just show them directly
    if (hidden.length < AUTO_COLLAPSE_MIN_HIDDEN) return;

    let working = overflowWorking.length;
    let done = 0;
    let blocked = 0;
    let needHuman = 0;
    for (const h of hidden) {
      visited.add(h.id);
      if (h.status === 'done') done += 1;
      else if (h.status === 'blocked') blocked += 1;
      else if (h.status === 'need_human') needHuman += 1;
    }
    toggles.push({
      kind: 'ellipsis',
      groupKey,
      depth,
      hiddenCount: hidden.length,
      totalCount: group.length,
      nodeType,
      working,
      done,
      blocked,
      needHuman,
      expanded: false,
    });
  };

  const walk = (parentId: string | null, depth: number) => {
    const kids = (byParent.get(parentId) ?? []).filter((k) => !visited.has(k.id));
    if (kids.length === 0) return;

    // Folding decides visibility only. Keep the saved sibling order across
    // branches, Agent Nodes and Pure Terminals even in a large group.
    const toggles: TreeEntry[] = [];
    if (kids.length >= AUTO_COLLAPSE_LEAF_THRESHOLD) {
      const leaves = kids.filter(node => !byParent.has(node.id));
      collectFoldedLeaves(parentId, depth, 'agent', leaves.filter(n => n.agent !== null), toggles);
      collectFoldedLeaves(parentId, depth, 'pty', leaves.filter(n => n.agent === null), toggles);
    }
    for (const child of kids) emitNode(child, depth);
    result.push(...toggles);
  };

  walk(null, 0);
  // Break cycles cleanly by appending any unreachable cycle members at root depth
  for (const n of nodes) {
    if (!visited.has(n.id)) {
      emitNode(n, 0);
    }
  }
  return result;
}

function missionInitials(label: string, fallbackId?: string): string {
  const clean = label.replace(/[^a-zA-Z0-9]/g, '');
  if (clean) return clean.slice(0, 2).toUpperCase();
  const trimmed = label.trim();
  if (trimmed) return trimmed.slice(0, 1);
  const fb = (fallbackId ?? '').replace(/[^a-zA-Z0-9]/g, '');
  return (fb.slice(0, 2) || 'MU').toUpperCase();
}

const EXPANDED_MISSIONS_STORAGE_KEY = 'muho_expanded_missions_v1';

function summarizeMissionStatuses(mission: Mission) {
  let working = 0;
  let blocked = 0;
  let needHuman = 0;
  let done = 0;
  let disconnected = 0;
  let idle = 0;
  const needHumanNodeIds = new Set<string>();
  for (const n of mission.nodes) {
    if (n.status === 'working') working += 1;
    else if (n.status === 'blocked') blocked += 1;
    else if (n.status === 'need_human') {
      needHuman += 1;
      needHumanNodeIds.add(n.id);
    } else if (n.status === 'done') done += 1;
    else if (n.status === 'disconnected') disconnected += 1;
    else idle += 1;
  }
  const openInboxItems = mission.inboxItems.filter((i) => !i.resolved && !i.autoResolved);
  const openInbox = openInboxItems.length;
  const extraInbox = openInboxItems.filter((i) => !needHumanNodeIds.has(i.nodeId)).length;
  const humanAttention = needHuman + extraInbox;
  const attention = blocked + humanAttention;
  return { working, blocked, needHuman, humanAttention, done, disconnected, idle, openInbox, attention };
}

export const LeftRail: React.FC<LeftRailProps> = ({
  missions,
  liveMode = false,
  activeView,
  activeTab,
  activeMissionId,
  activePane,
  splitNodeId = null,
  splitNodeIds,
  operatorCount = 0,
  machineStats,
  width = 264,
  collapsed,
  theme,
  navMode,
  onChangeNavMode,
  onOpenRecentSwitcher,
  recentNodeCount = 0,
  onChangeTheme,
  onChangeTab,
  onToggleCollapse,
  onSelectOverview,
  onSelectOperator,
  onSelectMachines,
  onSelectMission,
  onSelectNode,
  onOpenNodeInSplit,
  onAddNode,
  onEditMission,
  onDeleteMission,
  onEditNode,
  onArchiveNode,
  onDeleteNode,
  onReorderNodes,
  gitSyncStatus,
  gitSyncRefreshingMissionId,
  onRefreshGitSync,
  onOpenSettings,
  hasSystemUpdate = false,
  onOpenWizard,
  onOpenOnboarding,
  onOpenTips,
  hasNewTips,
  forceExpandedMissionId = null,
  onboardingMissionId = null,
  onOpenCommandPalette,
  desktopBridge = null,
  serverDisplayName = null,
  restartingServer = false,
  onRestartServer,
  onNotify,
}) => {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [expandedGroupKeys, setExpandedGroupKeys] = useState<Set<string>>(() => new Set());
  const [internalNavMode, setInternalNavMode] = useState<RailNavMode>(navMode ?? 'classic');
  const effectiveNavMode: RailNavMode = navMode ?? internalNavMode;
  const isSmart = effectiveNavMode === 'smart';
  const setNavMode = (mode: RailNavMode) => {
    if (onChangeNavMode) onChangeNavMode(mode);
    else setInternalNavMode(mode);
  };

  const [pinnedNodeKeys, setPinnedNodeKeys] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem(PINNED_NODES_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed.filter((x): x is string => typeof x === 'string');
        }
      }
    } catch {
      // Ignore storage read errors
    }
    return [];
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(PINNED_NODES_STORAGE_KEY, JSON.stringify(pinnedNodeKeys));
    } catch {
      // Ignore storage write errors
    }
  }, [pinnedNodeKeys]);

  const pinnedSet = useMemo(() => new Set(pinnedNodeKeys), [pinnedNodeKeys]);
  const togglePinNode = (missionId: string, nodeId: string) => {
    const key = nodeKey(missionId, nodeId);
    setPinnedNodeKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [key, ...prev],
    );
  };

  const [onlyActiveFilter, setOnlyActiveFilter] = useState(false);
  const [inlineFilterOpen, setInlineFilterOpen] = useState(false);
  const [inlineFilterQuery, setInlineFilterQuery] = useState('');
  const inlineFilterInputRef = useRef<HTMLInputElement>(null);
  const [expandedColdMissions, setExpandedColdMissions] = useState<Set<string>>(() => new Set());

  const toggleColdExpanded = (missionId: string) => {
    setExpandedColdMissions((prev) => {
      const next = new Set(prev);
      if (next.has(missionId)) next.delete(missionId);
      else next.add(missionId);
      return next;
    });
  };

  // Smart-mode accordion state: keeps active mission focused without mutating classic expanded list
  const [smartExpandedMissionIds, setSmartExpandedMissionIds] = useState<string[]>(() =>
    activeMissionId ? [activeMissionId] : [],
  );

  useEffect(() => {
    if (!isSmart || !activeMissionId) return;
    setSmartExpandedMissionIds([activeMissionId]);
    setFlyoutMission(null);
  }, [isSmart, activeMissionId]);

  // Hover Flyout for collapsed Missions in Smart Mode
  const railRef = useRef<HTMLElement>(null);
  const [flyoutMission, setFlyoutMission] = useState<{
    missionId: string;
    top: number;
    left: number;
  } | null>(null);
  const [flyoutQuery, setFlyoutQuery] = useState('');
  const flyoutOpenTimerRef = useRef<number | null>(null);
  const flyoutCloseTimerRef = useRef<number | null>(null);

  const clearFlyoutTimers = () => {
    if (flyoutOpenTimerRef.current !== null) {
      window.clearTimeout(flyoutOpenTimerRef.current);
      flyoutOpenTimerRef.current = null;
    }
    if (flyoutCloseTimerRef.current !== null) {
      window.clearTimeout(flyoutCloseTimerRef.current);
      flyoutCloseTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => clearFlyoutTimers();
  }, []);

  useEffect(() => {
    if (!isSmart) {
      clearFlyoutTimers();
      setFlyoutMission(null);
    }
  }, [isSmart]);

  useEffect(() => {
    if (!flyoutMission) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        clearFlyoutTimers();
        setFlyoutMission(null);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [flyoutMission]);

  const scheduleOpenFlyout = (missionId: string, anchorEl: HTMLElement) => {
    if (!isSmart) return;
    clearFlyoutTimers();
    const rowRect = anchorEl.getBoundingClientRect();
    const railRect = railRef.current?.getBoundingClientRect();
    const left = (railRect ? railRect.right : rowRect.right) + 8;
    const viewportH = typeof window !== 'undefined' ? window.innerHeight : 800;
    const estimatedMaxH = Math.min(420, Math.max(220, viewportH - 32));
    const top = Math.max(12, Math.min(rowRect.top - 6, viewportH - estimatedMaxH - 12));
    flyoutOpenTimerRef.current = window.setTimeout(() => {
      flyoutOpenTimerRef.current = null;
      setFlyoutQuery('');
      setFlyoutMission({ missionId, top, left });
    }, 130);
  };

  const scheduleCloseFlyout = () => {
    if (flyoutOpenTimerRef.current !== null) {
      window.clearTimeout(flyoutOpenTimerRef.current);
      flyoutOpenTimerRef.current = null;
    }
    if (flyoutCloseTimerRef.current !== null) {
      window.clearTimeout(flyoutCloseTimerRef.current);
    }
    flyoutCloseTimerRef.current = window.setTimeout(() => {
      flyoutCloseTimerRef.current = null;
      setFlyoutMission(null);
    }, 190);
  };

  const cancelCloseFlyout = () => {
    if (flyoutCloseTimerRef.current !== null) {
      window.clearTimeout(flyoutCloseTimerRef.current);
      flyoutCloseTimerRef.current = null;
    }
  };

  const reorder = useNodeReorder(onReorderNodes);

  const toggleGroupExpanded = (groupKey: string) => {
    setExpandedGroupKeys((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return next;
    });
  };

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const [expandedMissionIds, setExpandedMissionIds] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem(EXPANDED_MISSIONS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed.filter((x): x is string => typeof x === 'string');
        }
      }
    } catch {
      // Ignore storage read errors
    }
    return activeMissionId ? [activeMissionId] : [];
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(
        EXPANDED_MISSIONS_STORAGE_KEY,
        JSON.stringify(expandedMissionIds),
      );
    } catch {
      // Ignore storage write errors
    }
  }, [expandedMissionIds]);

  const expandedSet = useMemo(
    () => new Set(isSmart ? smartExpandedMissionIds : expandedMissionIds),
    [isSmart, smartExpandedMissionIds, expandedMissionIds],
  );

  const toggleMissionExpanded = (missionId: string) => {
    if (isSmart) {
      clearFlyoutTimers();
      setFlyoutMission((prev) => (prev?.missionId === missionId ? null : prev));
      setSmartExpandedMissionIds((prev) =>
        prev.includes(missionId)
          ? prev.filter((id) => id !== missionId)
          : [...prev, missionId],
      );
      return;
    }
    setExpandedMissionIds((prev) =>
      prev.includes(missionId)
        ? prev.filter((id) => id !== missionId)
        : [...prev, missionId],
    );
  };

  const allExpanded =
    missions.length > 0 && missions.every((m) => expandedSet.has(m.id));

  const toggleExpandAllMissions = () => {
    if (isSmart) {
      if (allExpanded) setSmartExpandedMissionIds(activeMissionId ? [activeMissionId] : []);
      else setSmartExpandedMissionIds(missions.map((m) => m.id));
      return;
    }
    if (allExpanded) {
      setExpandedMissionIds([]);
    } else {
      setExpandedMissionIds(missions.map((m) => m.id));
    }
  };

  // Focus Dock data for Smart Mode: live/attention nodes across all Missions + user-pinned favorites
  const liveFocusItems = useMemo(() => {
    if (!isSmart) return [];
    const attention: Array<{ mission: Mission; node: MuhoNode }> = [];
    const working: Array<{ mission: Mission; node: MuhoNode }> = [];
    for (const m of missions) {
      for (const n of m.nodes) {
        if (isAttentionNode(n)) attention.push({ mission: m, node: n });
        else if (n.status === 'working') working.push({ mission: m, node: n });
      }
    }
    return [...attention, ...working];
  }, [isSmart, missions]);

  const pinnedFocusItems = useMemo(() => {
    if (!isSmart || pinnedNodeKeys.length === 0) return [];
    const lookup = new Map<string, { mission: Mission; node: MuhoNode }>();
    for (const m of missions) {
      for (const n of m.nodes) {
        lookup.set(nodeKey(m.id, n.id), { mission: m, node: n });
      }
    }
    const items: Array<{ mission: Mission; node: MuhoNode }> = [];
    for (const key of pinnedNodeKeys) {
      const found = lookup.get(key);
      if (found) items.push(found);
    }
    return items;
  }, [isSmart, missions, pinnedNodeKeys]);

  const normalizedFilter = isSmart ? inlineFilterQuery.trim().toLowerCase() : '';
  const recentShortcutLabel = isMacPlatform() ? '⌥`' : 'Alt+`';

  const hoveredFlyoutMissionObj = useMemo(() => {
    if (!isSmart || !flyoutMission) return null;
    const found = missions.find((m) => m.id === flyoutMission.missionId);
    if (!found || expandedSet.has(found.id) || found.id === forceExpandedMissionId) return null;
    return found;
  }, [isSmart, flyoutMission, missions, expandedSet, forceExpandedMissionId]);

  const frost = isFrostTheme(theme);
  const mission = missions.find(item => item.id === activeMissionId);
  const machineCount = machineStats && machineStats.total > 0
    ? `${machineStats.online}/${machineStats.total}`
    : null;
  const machineLabel = frost && machineCount
    ? `${tr('在线机器')} · ${machineCount}`
    : tr('设备与全局 Skill 同步');
  const themePicker = theme && onChangeTheme && (
    <ThemePicker
      compact
      theme={theme}
      onChange={onChangeTheme}
      direction="up"
      align={frost && !collapsed ? 'right' : 'left'}
    />
  );
  const helpButtonClass = `relative inline-flex shrink-0 items-center justify-center rounded-lg text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer ${collapsed ? 'size-9' : 'size-7'}`;
  const helpIconClass = collapsed ? 'size-[18px]' : 'size-4';
  const helpButtons = (
    <>
      {onOpenTips && (
        <button
          type="button"
          onClick={onOpenTips}
          title={tr('使用技巧')}
          aria-label={tr('使用技巧')}
          className={helpButtonClass}
        >
          <Lightbulb className={helpIconClass} />
          {hasNewTips && (
            <span aria-label={tr('新功能')} className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-sky-500" />
          )}
        </button>
      )}
      {onOpenOnboarding && (
        <button
          type="button"
          onClick={onOpenOnboarding}
          title={tr('新手引导')}
          aria-label={tr('新手引导')}
          className={helpButtonClass}
        >
          <Compass className={helpIconClass} />
        </button>
      )}
    </>
  );
  if (collapsed) {
    return (
      <aside
        data-tauri-drag-region
        className="muho-left-rail-collapsed flex h-full w-[56px] shrink-0 flex-col items-center justify-between border-r border-hairline bg-rail py-3 select-none"
      >
        <div className="flex flex-col items-center gap-2">
          <button
            type="button"
            onClick={onToggleCollapse}
            title={tr('展开侧边栏')}
            aria-label={tr('展开侧边栏')}
            aria-expanded={false}
            className="flex min-h-[66px] w-9 flex-col items-center justify-center gap-3 rounded-lg text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer [@media(max-height:480px)]:min-h-10 [@media(max-height:480px)]:gap-1"
          >
            <img src="/muho-mark.svg" alt="Muho" className="size-7 rounded-lg [@media(max-height:480px)]:size-4" draggable={false} />
            <PanelLeftOpen aria-hidden="true" className="size-[18px]" />
          </button>
          <button
            type="button"
            data-tour="operator-nav"
            aria-label="Muho Bot"
            aria-current={activeView === 'operator' ? 'page' : undefined}
            onClick={onSelectOperator}
            title={tr('Muho Bot（全局总管 · ⌘J）')}
            className={`flex h-9 w-9 items-center justify-center rounded-lg transition-colors cursor-pointer ${
              activeView === 'operator'
                ? 'bg-elevated text-accent'
                : 'text-secondary hover:bg-elevated hover:text-primary'
            }`}
          >
            <Sparkles className="h-[18px] w-[18px]" />
            {frost && operatorCount > 0 && <span className="rail-badge">{operatorCount}</span>}
          </button>
          <button
            type="button"
            aria-current={activeView === 'overview' ? 'page' : undefined}
            onClick={onSelectOverview}
            title={tr('Mission列表')}
            className={`flex h-9 w-9 items-center justify-center rounded-lg transition-colors cursor-pointer ${
              activeView === 'overview'
                ? 'bg-elevated text-primary'
                : 'text-secondary hover:bg-elevated hover:text-primary'
            }`}
          >
            <Layers className="h-[18px] w-[18px]" />
          </button>
          <button
            type="button"
            aria-label={machineLabel}
            aria-current={activeView === 'machines' ? 'page' : undefined}
            onClick={onSelectMachines}
            title={machineLabel}
            className={`flex h-9 w-9 items-center justify-center rounded-lg transition-colors cursor-pointer ${
              activeView === 'machines'
                ? 'bg-elevated text-primary'
                : 'text-secondary hover:bg-elevated hover:text-primary'
            }`}
          >
            <Server className="h-[18px] w-[18px]" />
            {frost && machineCount && machineCount.length <= 7 && (
              <span className="rail-servers">{machineCount}</span>
            )}
          </button>
          <button
            type="button"
            onClick={onOpenWizard}
            title={tr('新建 Mission (⌘N)')}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
          >
            <Plus className="h-[18px] w-[18px]" />
          </button>
        </div>

        <div className="flex flex-col items-center gap-2">
          {helpButtons}
          <LanguagePicker compact />
          {themePicker}
          <button
            type="button"
            aria-current={activeView === 'settings' ? 'page' : undefined}
            onClick={onOpenSettings}
            title={hasSystemUpdate ? tr('设置（有可用更新）') : tr('设置')}
            className={`relative flex h-9 w-9 items-center justify-center rounded-lg transition-colors cursor-pointer ${
              activeView === 'settings'
                ? 'bg-elevated text-primary'
                : 'text-secondary hover:bg-elevated hover:text-primary'
            }`}
          >
            <Settings className="h-[18px] w-[18px]" />
            {hasSystemUpdate && (
              <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-emerald-500 ring-2 ring-[var(--bg-rail)]" />
            )}
          </button>
        </div>
      </aside>
    );
  }

  return (
    <aside
      ref={railRef}
      style={{ width }}
      data-rail-mode={effectiveNavMode}
      className={`muho-panel flex h-full shrink-0 flex-col border-r border-hairline bg-rail select-none ${frost ? 'frost-navigation' : ''} ${isSmart ? 'smart-rail' : ''}`}
    >
      <div
        data-tauri-drag-region
        className="muho-left-rail-header flex h-12 shrink-0 items-center justify-between px-4"
      >
        <button
          type="button"
          onClick={onSelectOverview}
          className="flex items-center gap-2.5 text-left cursor-pointer"
        >
          <img src="/muho-mark.svg" alt="" className="h-7 w-7 rounded-lg" draggable={false} />
          <span className="text-[15px] font-semibold tracking-tight text-primary">Muho</span>
        </button>

        <button
          type="button"
          onClick={onToggleCollapse}
          title={tr('收起侧边栏')}
          aria-label={tr('收起侧边栏')}
          aria-expanded={true}
          className="flex h-7 w-7 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
        >
          <PanelLeftClose className="h-4 w-4" />
        </button>
      </div>

      {/* ADR-0010: Multi-Server Switcher (only shown inside Muho Desktop; unobtrusive when single Local server) */}
      <ServerSwitcher
        bridge={desktopBridge}
        serverDisplayName={serverDisplayName}
        restartingServer={restartingServer}
        onRestartServer={onRestartServer}
        onNotify={onNotify}
      />

      {/* Generous Search Bar (+ Quick Recent MRU trigger in Smart Mode) */}
      <div className="flex items-center gap-1.5 px-3 pb-3">
        <button
          type="button"
          data-rail-search
          onClick={onOpenCommandPalette}
          className="flex h-9 min-w-0 flex-1 items-center justify-between rounded-lg bg-elevated/90 px-3 text-[13.5px] text-muted hover:bg-elevated hover:text-secondary transition-colors cursor-pointer"
        >
          <span className="inline-flex min-w-0 items-center gap-2">
            <Search className="h-4 w-4 shrink-0" />
            <span className="truncate">{tr('搜索…')}</span>
          </span>
          <span className="shrink-0 font-mono-code text-[11.5px] text-muted">⌘K</span>
        </button>
        {isSmart && onOpenRecentSwitcher && (
          <button
            type="button"
            data-rail-recent
            onClick={onOpenRecentSwitcher}
            title={tr('最近节点快速切换 ({0})', recentShortcutLabel)}
            aria-label={tr('最近访问')}
            className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-elevated/90 text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
          >
            <History className="h-4 w-4" />
            {recentNodeCount > 1 && (
              <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-sky-500/80" />
            )}
          </button>
        )}
      </div>

      <div className={frost ? 'frost-shortcuts' : 'px-2.5 pb-2 space-y-0.5'}>
        <button
          type="button"
          data-tour="operator-nav"
          aria-current={activeView === 'operator' ? 'page' : undefined}
          aria-label="Muho Bot"
          onClick={onSelectOperator}
          title={tr('Muho Bot（全局总管）：在所有 Mission 之上运行全局 Agent，支持新建 Mission、派生节点与全量编排 (⌘J)')}
          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[13.5px] font-medium transition-colors cursor-pointer ${
            activeView === 'operator'
              ? 'bg-elevated text-primary'
              : 'text-secondary hover:bg-elevated/60 hover:text-primary'
          }`}
        >
          <span className="flex items-center gap-2.5 min-w-0">
            <Sparkles
              className={`h-4 w-4 shrink-0 ${activeView === 'operator' ? 'text-accent' : 'text-accent/80'}`}
            />
            <span className="truncate">Muho Bot</span>
          </span>
          {operatorCount > 0 ? (
            <span className="rounded-full bg-surface border border-hairline px-1.5 py-0.2 font-mono-code text-[11px] text-secondary">
              {operatorCount}
            </span>
          ) : (
            !frost && <span className="font-mono-code text-[11px] text-muted">⌘J</span>
          )}
        </button>

        {!frost && (
          <button
            type="button"
            onClick={onSelectOverview}
            className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13.5px] font-medium transition-colors cursor-pointer ${
              activeView === 'overview'
                ? 'bg-elevated text-primary'
                : 'text-secondary hover:bg-elevated/60 hover:text-primary'
            }`}
          >
            <Layers className="h-4 w-4 shrink-0" />
            <span>{tr('Mission列表')}</span>
          </button>
        )}

        <button
          type="button"
          aria-current={activeView === 'machines' ? 'page' : undefined}
          aria-label={machineLabel}
          onClick={onSelectMachines}
          title={tr('查看跨机设备状态与全局 Skill 同步库')}
          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[13.5px] font-medium transition-colors cursor-pointer ${
            activeView === 'machines'
              ? 'bg-elevated text-primary'
              : 'text-secondary hover:bg-elevated/60 hover:text-primary'
          }`}
        >
          <span className="flex items-center gap-2.5 min-w-0">
            <Server className="h-4 w-4 shrink-0" />
            <span className="truncate">{tr('设备')}</span>
          </span>
          {machineCount && (
            <span className="rounded-full bg-surface border border-hairline px-1.5 py-0.2 font-mono-code text-[11px] text-secondary">
              {machineCount}
            </span>
          )}
        </button>
      </div>

      {frost && mission && onChangeTab && (
        <MissionNavigation
          missions={missions}
          mission={mission}
          activeTab={activeView === 'console' ? activeTab : undefined}
          compact={isSmart}
          onChangeTab={onChangeTab}
          onSelectMission={onSelectMission}
          onSelectOverview={onSelectOverview}
          onEditMission={onEditMission}
          onOpenWizard={onOpenWizard}
        />
      )}

      <div className="mx-3 my-1.5 h-px bg-[var(--border-hairline)]" />

      <div
        ref={reorder.preview}
        hidden
        aria-hidden="true"
        className="pointer-events-none fixed top-0 left-0 z-50 max-w-52 truncate rounded-lg border border-strong bg-surface px-3 py-1.5 text-[13px] font-medium text-primary shadow-lg"
      />
      {/* Sticky Smart Focus Dock (Live/Attention Pulse + Pinned Favorites) */}
      {isSmart && (liveFocusItems.length > 0 || pinnedFocusItems.length > 0) && (
        <div
          data-smart-focus-dock
          className="smart-focus-dock shrink-0 space-y-2 border-b border-hairline px-2.5 pb-2 pt-1"
        >
          {liveFocusItems.length > 0 && (
            <div className="space-y-1">
              <div className="flex items-center justify-between px-1 text-[10.5px] font-medium text-muted">
                <span className="inline-flex items-center gap-1">
                  <Zap className="h-3 w-3 text-amber-500" />
                  <span>{tr('活跃与受阻')}</span>
                </span>
                <span className="font-mono-code text-[10px] tabular-nums">{liveFocusItems.length}</span>
              </div>
              <div className="flex flex-wrap gap-1">
                {liveFocusItems.slice(0, 6).map(({ mission: m, node: n }) => {
                  const isCurrent =
                    activeView === 'console' &&
                    activeMissionId === m.id &&
                    activeTab === 'topology' &&
                    activePane === n.id;
                  const displayName = nodeDisplayName(n);
                  const isOtherMission = m.id !== activeMissionId;
                  const attention = isAttentionNode(n);
                  return (
                    <button
                      key={nodeKey(m.id, n.id)}
                      type="button"
                      data-focus-node-id={n.id}
                      onClick={(event) => {
                        if (event.altKey && onOpenNodeInSplit) {
                          event.preventDefault();
                          onOpenNodeInSplit(n.id, m.id);
                          return;
                        }
                        onSelectNode(n.id, m.id);
                      }}
                      title={`${m.name?.trim() || m.id} / ${displayName} (${n.status})`}
                      className={`smart-focus-pill inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2 py-1 text-[11.5px] transition-colors cursor-pointer ${
                        isCurrent
                          ? 'border-[var(--accent-border)] bg-accent-soft text-primary font-medium'
                          : attention
                            ? 'border-orange-500/25 bg-orange-500/10 text-primary hover:bg-orange-500/16'
                            : 'border-hairline bg-elevated/60 text-secondary hover:bg-elevated hover:text-primary'
                      }`}
                    >
                      {n.status === 'working' ? (
                        <WorkingSpinner size="xs" />
                      ) : (
                        <StatusDot status={n.status} size="sm" />
                      )}
                      <span className="max-w-[104px] truncate">{displayName}</span>
                      {isOtherMission && (
                        <span className="shrink-0 rounded bg-surface/80 px-1 font-mono-code text-[9.5px] text-muted">
                          {missionInitials(m.name?.trim() || m.id, m.id)}
                        </span>
                      )}
                    </button>
                  );
                })}
                {liveFocusItems.length > 6 && (
                  <button
                    type="button"
                    onClick={() => setOnlyActiveFilter(true)}
                    className="inline-flex items-center rounded-lg border border-hairline bg-elevated/50 px-1.5 py-1 font-mono-code text-[10.5px] text-muted hover:bg-elevated hover:text-primary cursor-pointer"
                  >
                    +{liveFocusItems.length - 6}
                  </button>
                )}
              </div>
            </div>
          )}

          {pinnedFocusItems.length > 0 && (
            <div className="space-y-1">
              <div className="flex items-center justify-between px-1 text-[10.5px] font-medium text-muted">
                <span className="inline-flex items-center gap-1">
                  <Pin className="h-3 w-3 text-accent/80" />
                  <span>{tr('置顶')}</span>
                </span>
                <span className="font-mono-code text-[10px] tabular-nums">{pinnedFocusItems.length}</span>
              </div>
              <div className="grid grid-cols-2 gap-1">
                {pinnedFocusItems.map(({ mission: m, node: n }) => {
                  const isCurrent =
                    activeView === 'console' &&
                    activeMissionId === m.id &&
                    activeTab === 'topology' &&
                    activePane === n.id;
                  const displayName = nodeDisplayName(n);
                  return (
                    <div
                      key={nodeKey(m.id, n.id)}
                      data-focus-node-id={n.id}
                      role="button"
                      tabIndex={0}
                      onClick={(event) => {
                        if (event.altKey && onOpenNodeInSplit) {
                          event.preventDefault();
                          onOpenNodeInSplit(n.id, m.id);
                          return;
                        }
                        onSelectNode(n.id, m.id);
                      }}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onSelectNode(n.id, m.id);
                        }
                      }}
                      title={`${m.name?.trim() || m.id} / ${displayName}`}
                      className={`smart-pin-tile group flex min-w-0 items-center justify-between gap-1 rounded-lg border px-2 py-1 text-left transition-colors cursor-pointer ${
                        isCurrent
                          ? 'border-[var(--accent-border)] bg-accent-soft text-primary font-medium'
                          : 'border-hairline bg-elevated/55 text-secondary hover:bg-elevated hover:text-primary'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <StatusDot status={n.status} size="sm" />
                        <NodeAppIcon node={n} />
                        <span className="truncate text-[11.5px]">{displayName}</span>
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          togglePinNode(m.id, n.id);
                        }}
                        title={tr('取消置顶')}
                        aria-label={tr('取消置顶')}
                        className="hidden h-4 w-4 shrink-0 items-center justify-center rounded text-muted hover:bg-surface hover:text-primary group-hover:flex cursor-pointer"
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Missions & Node Tree */}
      <div data-tour="mission-list" className="flex-1 overflow-y-auto px-2.5 py-1.5">
        <div className="flex items-center justify-between gap-1 px-2 pb-1.5">
          {frost ? (
            <button
              type="button"
              title={tr('Mission列表')}
              aria-current={activeView === 'overview' ? 'page' : undefined}
              onClick={onSelectOverview}
              className="mission-list-link flex min-w-0 cursor-pointer items-center gap-1 text-[13px] font-medium"
            >
              <span className="truncate">Missions</span>
              <ChevronRight size={13} className="shrink-0" />
            </button>
          ) : (
            <span className="truncate text-[12.5px] font-medium text-muted">Missions</span>
          )}
          <div className="flex shrink-0 items-center gap-0.5">
            {/* Classic / Smart Mode Switcher */}
            <div
              role="group"
              aria-label={tr('切换侧边栏交互模式（智能 / 经典）')}
              className="rail-mode-switch inline-flex items-center rounded-md border border-hairline bg-elevated/60 p-0.5 text-[10.5px]"
            >
              <button
                type="button"
                aria-pressed={!isSmart}
                onClick={() => setNavMode('classic')}
                title={tr('经典模式：保留原始全展开节点树布局')}
                className={`rounded px-1.5 py-0.5 leading-none transition-colors cursor-pointer ${
                  !isSmart
                    ? 'bg-surface text-primary font-medium shadow-2xs'
                    : 'text-muted hover:text-primary'
                }`}
              >
                {tr('经典')}
              </button>
              <button
                type="button"
                aria-pressed={isSmart}
                onClick={() => setNavMode('smart')}
                title={tr('智能模式：聚焦当前 Mission、悬停速览、置顶与活跃浮顶')}
                className={`rounded px-1.5 py-0.5 leading-none transition-colors cursor-pointer ${
                  isSmart
                    ? 'bg-surface text-primary font-medium shadow-2xs'
                    : 'text-muted hover:text-primary'
                }`}
              >
                {tr('智能')}
              </button>
            </div>

            {isSmart && (
              <>
                <button
                  type="button"
                  aria-pressed={onlyActiveFilter}
                  onClick={() => setOnlyActiveFilter((v) => !v)}
                  title={
                    onlyActiveFilter
                      ? tr('正在仅看活跃与受阻节点（点击显示全部）')
                      : tr('仅看活跃与受阻')
                  }
                  className={`flex h-6 w-6 items-center justify-center rounded-md transition-colors cursor-pointer ${
                    onlyActiveFilter
                      ? 'bg-amber-500/18 text-amber-600 dark:text-amber-300'
                      : 'text-muted hover:bg-elevated hover:text-primary'
                  }`}
                >
                  <Zap className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-pressed={inlineFilterOpen || Boolean(normalizedFilter)}
                  onClick={() => {
                    setInlineFilterOpen((prev) => {
                      const next = !prev;
                      if (!next) setInlineFilterQuery('');
                      else window.setTimeout(() => inlineFilterInputRef.current?.focus(), 0);
                      return next;
                    });
                  }}
                  title={tr('过滤当前列表')}
                  className={`flex h-6 w-6 items-center justify-center rounded-md transition-colors cursor-pointer ${
                    inlineFilterOpen || normalizedFilter
                      ? 'bg-accent-soft text-accent'
                      : 'text-muted hover:bg-elevated hover:text-primary'
                  }`}
                >
                  <ListFilter className="h-3.5 w-3.5" />
                </button>
              </>
            )}

            {!isSmart && missions.length > 1 && (
              <button
                type="button"
                onClick={toggleExpandAllMissions}
                title={allExpanded ? tr('全部收起') : tr('全部展开')}
                className="flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
              >
                <ChevronsUpDown className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={onOpenWizard}
              title={tr('新建 Mission (⌘N)')}
              className="flex h-6 w-6 items-center justify-center rounded-md text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Smart inline instant filter input */}
        {isSmart && inlineFilterOpen && (
          <div className="mb-1.5 flex items-center gap-1.5 rounded-lg border border-hairline bg-surface/80 px-2 py-1">
            <Search className="h-3.5 w-3.5 shrink-0 text-muted" />
            <input
              ref={inlineFilterInputRef}
              value={inlineFilterQuery}
              onChange={(e) => setInlineFilterQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setInlineFilterQuery('');
                  setInlineFilterOpen(false);
                }
              }}
              placeholder={tr('筛选节点…')}
              className="min-w-0 flex-1 bg-transparent text-[12px] text-primary placeholder:text-muted focus:outline-none"
            />
            {inlineFilterQuery && (
              <button
                type="button"
                onClick={() => setInlineFilterQuery('')}
                aria-label={tr('清除筛选')}
                className="flex h-4 w-4 items-center justify-center rounded text-muted hover:text-primary cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        )}

        {missions.length === 0 ? (
          <button
            type="button"
            onClick={onOpenWizard}
            className="mt-1 flex w-full items-center gap-2 rounded-lg border border-dashed border-strong px-3 py-2.5 text-[13px] text-secondary hover:bg-elevated/60 hover:text-primary transition-colors cursor-pointer"
          >
            <Plus className="h-4 w-4 text-muted" />
            <span>{tr('创建第一个 Mission')}</span>
          </button>
        ) : (
          <div className="space-y-1">
            {missions.map((mission) => {
              const isSelected = activeView === 'console' && activeMissionId === mission.id;
              const isFiltering = isSmart && (onlyActiveFilter || Boolean(normalizedFilter));
              const isExpanded =
                isFiltering ||
                expandedSet.has(mission.id) ||
                mission.id === forceExpandedMissionId;
              const isOnboardingSample = mission.id === onboardingMissionId;
              const rawTreeEntries = isExpanded
                ? buildTreeEntries(
                    mission.nodes,
                    expandedGroupKeys,
                    isSelected && activeTab === 'topology' ? activePane : null,
                    mission.id,
                  )
                : [];

              // Smart Mode filtering & cold-node (>24h idle) folding
              let treeEntries: TreeEntry[] = rawTreeEntries;
              let foldedColdNodes: Array<Extract<TreeEntry, { kind: 'node' }>> = [];
              const coldExpanded = expandedColdMissions.has(mission.id);

              if (isSmart && isExpanded) {
                if (onlyActiveFilter || normalizedFilter) {
                  const missionLabelLower = (mission.name?.trim() || mission.id).toLowerCase();
                  const missionMatchesQuery =
                    Boolean(normalizedFilter) &&
                    (missionLabelLower.includes(normalizedFilter) ||
                      mission.id.toLowerCase().includes(normalizedFilter));

                  treeEntries = rawTreeEntries.filter((entry) => {
                    if (entry.kind !== 'node') return false;
                    const n = entry.node;
                    if (onlyActiveFilter) {
                      const keepActive =
                        isUrgentOrActiveNode(n) ||
                        (isSelected && activeTab === 'topology' && activePane === n.id) ||
                        splitNodeId === n.id ||
                        Boolean(splitNodeIds?.has(n.id)) ||
                        pinnedSet.has(nodeKey(mission.id, n.id));
                      if (!keepActive) return false;
                    }
                    if (normalizedFilter && !missionMatchesQuery) {
                      const dn = nodeDisplayName(n).toLowerCase();
                      const hay = `${dn} ${n.id} ${n.hc.machine} ${n.agent?.role ?? ''} ${n.description}`.toLowerCase();
                      if (!hay.includes(normalizedFilter)) return false;
                    }
                    return true;
                  });
                } else if (
                  mission.nodes.length >= COLD_FOLD_MIN_MISSION_NODES &&
                  !rawTreeEntries.some((e) => e.kind === 'ellipsis')
                ) {
                  // Identify parents so we never fold a parent that has visible children
                  const parentIds = new Set<string>();
                  for (const entry of rawTreeEntries) {
                    if (entry.kind === 'node' && entry.normalizedParent) {
                      parentIds.add(entry.normalizedParent);
                    }
                  }
                  const hasAnyFreshNode = mission.nodes.some(
                    (n) => typeof n.lastActiveAt === 'number' && nowMs - n.lastActiveAt < COLD_NODE_AGE_MS,
                  );
                  const coldCandidates: Array<Extract<TreeEntry, { kind: 'node' }>> = [];
                  for (const entry of rawTreeEntries) {
                    if (entry.kind !== 'node') continue;
                    const n = entry.node;
                    const isActiveOrSplit =
                      (isSelected && activeTab === 'topology' && activePane === n.id) ||
                      splitNodeId === n.id ||
                      Boolean(splitNodeIds?.has(n.id));
                    const isColdStatus = n.status === 'idle' || n.status === 'done';
                    const isStaleTime =
                      typeof n.lastActiveAt === 'number'
                        ? nowMs - n.lastActiveAt >= COLD_NODE_AGE_MS
                        : hasAnyFreshNode;
                    if (
                      isColdStatus &&
                      isStaleTime &&
                      !isActiveOrSplit &&
                      !n.hasPendingRequest &&
                      !pinnedSet.has(nodeKey(mission.id, n.id)) &&
                      !parentIds.has(n.id)
                    ) {
                      coldCandidates.push(entry);
                    }
                  }
                  if (coldCandidates.length >= COLD_FOLD_MIN_HIDDEN) {
                    foldedColdNodes = coldCandidates;
                    if (!coldExpanded) {
                      const hiddenIds = new Set(coldCandidates.map((e) => e.node.id));
                      treeEntries = rawTreeEntries.filter(
                        (e) => e.kind !== 'node' || !hiddenIds.has(e.node.id),
                      );
                    }
                  }
                }
              }

              // When filtering in Smart Mode, hide Missions with 0 matching nodes (unless mission title matches text search)
              if (isFiltering && treeEntries.length === 0) {
                const missionMatchesText =
                  Boolean(normalizedFilter) &&
                  !onlyActiveFilter &&
                  `${mission.name ?? ''} ${mission.id}`.toLowerCase().includes(normalizedFilter);
                if (!missionMatchesText) return null;
              }

              const summary = summarizeMissionStatuses(mission);
              const isRefreshingGit = gitSyncRefreshingMissionId === mission.id;
              const missionLastActive = formatCompactRelativeTime(mission.lastActiveAt, nowMs);
              const missionLastActiveTitle = formatLastActiveTitle(mission.lastActiveAt);
              const statusTooltipParts = [
                summary.working > 0 ? tr('运行中 {0}', summary.working) : null,
                summary.done > 0 ? tr('已完成 {0}', summary.done) : null,
                summary.blocked > 0 ? tr('受阻 {0}', summary.blocked) : null,
                summary.humanAttention > 0 ? tr('待人工 {0}', summary.humanAttention) : null,
                summary.disconnected > 0 ? tr('离线 {0}', summary.disconnected) : null,
                tr('共 {0} 个节点', mission.nodes.length),
                missionLastActiveTitle ?? null,
              ].filter(Boolean);

              const missionLabel = mission.name?.trim() || mission.id;
              const missionTitle =
                missionLabel !== mission.id ? `${missionLabel} (${mission.id})` : mission.id;
              return (
                <div key={mission.id} className="space-y-0.5">
                  <div
                    role="button"
                    tabIndex={0}
                    data-mission-row
                    aria-current={isSelected ? 'true' : undefined}
                    onClick={() => {
                      clearFlyoutTimers();
                      setFlyoutMission(null);
                      onSelectMission(mission.id);
                    }}
                    onMouseEnter={(e) => {
                      if (isSmart && !isExpanded && mission.nodes.length > 0) {
                        scheduleOpenFlyout(mission.id, e.currentTarget);
                      }
                    }}
                    onMouseLeave={() => {
                      if (isSmart && !isExpanded) {
                        scheduleCloseFlyout();
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectMission(mission.id);
                      }
                    }}
                    title={`${missionTitle} · ${statusTooltipParts.join(' · ')}${
                      isSmart && !isExpanded && mission.nodes.length > 0
                        ? ` · ${tr('点击或悬停展开该 Mission 节点')}`
                        : ''
                    }`}
                    className={`group flex w-full items-center justify-between gap-1.5 rounded-lg px-1.5 py-1.5 text-left transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-elevated text-primary font-medium'
                        : flyoutMission?.missionId === mission.id
                          ? 'bg-elevated/80 text-primary'
                          : 'text-secondary hover:bg-elevated/60 hover:text-primary'
                    }`}
                  >
                    <span className="flex items-center gap-1.5 min-w-0">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleMissionExpanded(mission.id);
                        }}
                        aria-expanded={isExpanded}
                        title={isExpanded ? tr('收起节点列表') : tr('展开节点列表')}
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted hover:bg-surface hover:text-primary transition-colors cursor-pointer"
                      >
                        {isExpanded ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <span className="relative flex shrink-0">
                        {frost ? (
                          <MissionMonogram id={mission.id} compact />
                        ) : (
                          <span className="flex h-6 w-6 items-center justify-center rounded-md bg-subtle text-[11px] font-semibold text-primary">
                            {missionInitials(missionLabel, mission.id)}
                          </span>
                        )}
                        {!frost && summary.working > 0 && (
                          <span
                            title={tr('运行中 {0}', summary.working)}
                            className="absolute -bottom-1 -right-1 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-rail ring-1 ring-hairline"
                          >
                            <WorkingSpinner size="xs" title={tr('运行中 {0}', summary.working)} />
                          </span>
                        )}
                      </span>
                      <span className="truncate text-[13.5px]">{missionLabel}</span>
                      {isOnboardingSample && (
                        <span className="shrink-0 rounded bg-accent-soft px-1.5 py-0.2 text-[10px] font-medium text-accent">
                          {tr('示例')}
                        </span>
                      )}
                    </span>

                    {/* Compact live status summary (always visible, especially helpful when collapsed) */}
                    <span className="mission-summary flex items-center gap-1 shrink-0 group-hover:hidden">
                      {summary.blocked > 0 && (
                        <span
                          title={tr('受阻 {0}', summary.blocked)}
                          className="inline-flex h-5 items-center gap-1 rounded-full bg-orange-500/16 px-1.5 font-mono-code text-[11px] font-semibold text-orange-700 dark:text-orange-300"
                        >
                          <StatusDot status="blocked" size="sm" />
                          <span>{summary.blocked}</span>
                        </span>
                      )}
                      {summary.humanAttention > 0 && (
                        <span
                          title={tr('待人工确认 {0}', summary.humanAttention)}
                          className="inline-flex h-5 items-center gap-1 rounded-full bg-sky-500/14 px-1.5 font-mono-code text-[11px] font-semibold text-sky-700 dark:text-sky-300"
                        >
                          <StatusDot status="need_human" size="sm" />
                          <span>{summary.humanAttention}</span>
                        </span>
                      )}
                      {summary.working > 0 && (
                        <span
                          title={tr('运行中 {0}', summary.working)}
                          className="inline-flex h-5 items-center gap-1 rounded-full bg-yellow-500/14 px-1.5 font-mono-code text-[11px] font-medium text-yellow-700 dark:text-yellow-300"
                        >
                          <WorkingSpinner size="xs" title={tr('运行中 {0}', summary.working)} />
                          <span>{summary.working}</span>
                        </span>
                      )}
                      {summary.done > 0 && !missionLastActive && (
                        <span
                          title={tr('已完成 {0}', summary.done)}
                          className="inline-flex h-5 items-center gap-1 rounded-full bg-emerald-500/14 px-1.5 font-mono-code text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
                        >
                          <StatusDot status="done" size="sm" />
                          <span>{summary.done}</span>
                        </span>
                      )}
                      {summary.attention === 0 &&
                        summary.working === 0 &&
                        summary.done === 0 &&
                        summary.disconnected > 0 && (
                          <span
                            title={tr('离线 {0}', summary.disconnected)}
                            className="inline-flex h-5 items-center gap-1 rounded-full bg-rose-500/12 px-1.5 font-mono-code text-[11px] text-rose-600 dark:text-rose-400"
                          >
                            <StatusDot status="disconnected" size="sm" />
                            <span>{summary.disconnected}</span>
                          </span>
                        )}
                      {missionLastActive ? (
                        <span
                          title={missionLastActiveTitle}
                          className="pr-0.5 font-mono-code text-[11px] text-muted tabular-nums"
                        >
                          {missionLastActive}
                        </span>
                      ) : (
                        summary.attention === 0 &&
                        summary.working === 0 &&
                        summary.done === 0 &&
                        summary.disconnected === 0 && (
                          <span className="pr-1 text-[12px] text-muted">
                            {mission.nodes.length}
                          </span>
                        )
                      )}
                    </span>

                    {(onAddNode || onEditMission || onDeleteMission) && (
                      <span className="mission-actions hidden group-hover:flex items-center gap-0.5 shrink-0">
                        {onAddNode && (
                          <span
                            role="button"
                            tabIndex={0}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (!expandedSet.has(mission.id)) {
                                setExpandedMissionIds((prev) =>
                                  prev.includes(mission.id) ? prev : [...prev, mission.id],
                                );
                              }
                              onAddNode(mission.id);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                e.stopPropagation();
                                onAddNode(mission.id);
                              }
                            }}
                            title={tr('向 {0} 添加节点', mission.id)}
                            className="flex h-5 w-5 items-center justify-center rounded-md text-muted hover:bg-surface hover:text-primary transition-colors cursor-pointer"
                          >
                            <Plus className="h-3.5 w-3.5" />
                          </span>
                        )}
                        {onEditMission && (
                          <span
                            role="button"
                            tabIndex={0}
                            onClick={(e) => {
                              e.stopPropagation();
                              onEditMission(mission.id);
                            }}
                            title={tr('编辑 Mission {0}', mission.id)}
                            className="flex h-5 w-5 items-center justify-center rounded-md text-muted hover:bg-surface hover:text-primary transition-colors cursor-pointer"
                          >
                            <Pencil className="h-3 w-3" />
                          </span>
                        )}
                        {onDeleteMission && (
                          <span
                            role="button"
                            tabIndex={0}
                            onClick={(e) => {
                              e.stopPropagation();
                              onDeleteMission(mission.id);
                            }}
                            title={tr('删除 Mission {0}', mission.id)}
                            className="flex h-5 w-5 items-center justify-center rounded-md text-muted hover:bg-rose-500/12 hover:text-rose-600 dark:hover:text-rose-400 transition-colors cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </span>
                        )}
                      </span>
                    )}
                  </div>

                  {isExpanded && (
                    <div
                      data-tour={
                        isOnboardingSample || (isSelected && !onboardingMissionId)
                          ? 'mission-node-tree'
                          : undefined
                      }
                      className="pl-2 pt-0.5 pb-1.5 space-y-0.5"
                    >
                      {treeEntries.length === 0 ? (
                        onAddNode ? (
                          <button
                            type="button"
                            onClick={() => onAddNode(mission.id)}
                            className="ml-5 inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] text-muted hover:bg-elevated/60 hover:text-primary transition-colors cursor-pointer"
                          >
                            <Plus className="h-3 w-3" />
                            <span>{tr('添加节点')}</span>
                          </button>
                        ) : (
                          <div className="pl-7 py-1 text-[12px] text-muted">{tr('暂无节点')}</div>
                        )
                      ) : (
                        treeEntries.map((entry) => {
                          if (entry.kind === 'ellipsis') {
                            const alignOffset = onReorderNodes ? 14 : 0;
                            return (
                              <button
                                key={entry.groupKey + (entry.expanded ? ':collapse' : ':expand')}
                                type="button"
                                onClick={() => toggleGroupExpanded(entry.groupKey)}
                                style={{
                                  paddingLeft: `${12 + Math.min(entry.depth, 4) * 12 + alignOffset}px`,
                                }}
                                title={
                                  entry.expanded
                                    ? tr('收起多余的{0}（共 {1} 个）', entry.nodeType === 'pty' ? tr('终端') : tr('节点'), entry.totalCount)
                                    : tr('展开其余 {0} 个{1}', entry.hiddenCount, entry.nodeType === 'pty' ? tr('终端') : tr('节点'))
                                }
                                className="group flex w-full items-center justify-between gap-1.5 rounded-md pr-2 py-1 text-[11.5px] text-muted/80 hover:bg-elevated/50 hover:text-secondary transition-colors cursor-pointer"
                              >
                                <span className="inline-flex items-center gap-1.5 min-w-0">
                                  {entry.expanded ? (
                                    <ChevronUp className="h-3 w-3 shrink-0 opacity-60 group-hover:opacity-100 transition-opacity" />
                                  ) : (
                                    <ChevronDown className="h-3 w-3 shrink-0 opacity-60 group-hover:opacity-100 transition-opacity" />
                                  )}
                                  <span className="truncate">
                                    {entry.expanded
                                      ? tr('收起')
                                      : tr('展开其余 {0} 个{1}', entry.hiddenCount, entry.nodeType === 'pty' ? tr('终端') : tr('节点'))}
                                  </span>
                                </span>
                                {!entry.expanded && entry.working > 0 && (
                                  <span className="inline-flex shrink-0 items-center gap-1 font-mono-code text-[10.5px] text-amber-600/90 dark:text-amber-400/90">
                                    <WorkingSpinner className="h-2.5 w-2.5" />
                                    <span>{entry.working}</span>
                                  </span>
                                )}
                              </button>
                            );
                          }

                          const { node, depth, normalizedParent } = entry;
                          const activeNode =
                            isSelected && activeTab === 'topology' && activePane === node.id;
                          const isSplitNode =
                            isSelected &&
                            activeTab === 'topology' &&
                            !activeNode &&
                            (splitNodeId === node.id || Boolean(splitNodeIds?.has(node.id)));
                          const displayName = nodeDisplayName(node);
                          const idHint = displayName !== node.id ? ` (${node.id})` : '';
                          const nodeGit = gitSyncStatus?.byNode?.[`${mission.id}:${node.id}`];
                          const workspace = node.workspace.effectivePath || node.workspace.path;
                          const gitTitle = nodeGit && nodeGit.machine === node.hc.machine &&
                            (!workspace.startsWith('/') || workspace === nodeGit.workspacePath) &&
                            node.reconcileState !== 'machine_offline' &&
                            (nodeGit.behind > 0 || nodeGit.ahead > 0)
                            ? gitSyncTitle(nodeGit)
                            : null;
                          const isRemoteMachine = node.hc.machine !== 'local';
                          const hostDisplay = shortHost(node.hc.machine);
                          const isStaleHarness = Boolean(
                            node.hc.machine === 'local' &&
                              node.harnessVersionStale &&
                              node.harnessVersion &&
                              node.installedHarnessVersion,
                          );
                          const hasHoverActions = Boolean(
                            isSmart ||
                              (isSelected && (onEditNode || onArchiveNode || onDeleteNode)) ||
                              onOpenNodeInSplit,
                          );
                          const isPinned = isSmart && pinnedSet.has(nodeKey(mission.id, node.id));
                          const appHint = node.runningApp || node.agent?.client || 'terminal';
                          const nodeLastActive = formatCompactRelativeTime(node.lastActiveAt, nowMs);
                          const nodeLastActiveTitle = formatLastActiveTitle(node.lastActiveAt);
                          const dropMark = reorder.dropMark(mission.id, node.id);
                          const canDrag = Boolean(onReorderNodes) && !isOnboardingSample;
                          return (
                            <div
                              key={node.id}
                              data-mission-id={mission.id}
                              data-node-id={node.id}
                              data-parent-id={normalizedParent ?? undefined}
                              onPointerDown={canDrag ? event => reorder.start(event, displayName) : undefined}
                              onPointerMove={reorder.move}
                              onPointerUp={event => reorder.finish(event, mission)}
                              onLostPointerCapture={reorder.cancel}
                              onPointerCancel={reorder.cancel}
                              aria-current={activeNode || isSplitNode ? 'page' : undefined}
                              onClick={event => {
                                if (event.detail && reorder.suppressClick.current) return;
                                if (event.altKey && onOpenNodeInSplit) {
                                  event.preventDefault();
                                  onOpenNodeInSplit(node.id, mission.id);
                                  return;
                                }
                                onSelectNode(node.id, mission.id);
                              }}
                              style={{ paddingLeft: `${12 + Math.min(depth, 4) * 12}px` }}
                              title={`${mission.id} / ${displayName}${idHint} · ${appHint} · ${hostDisplay} (${node.status})${
                                nodeLastActiveTitle ? ` · ${nodeLastActiveTitle}` : ''
                              }${
                                isStaleHarness
                                  ? tr(' · 旧版 v{0} → 本机已更新至 v{1}（可刷新会话）', node.harnessVersion, node.installedHarnessVersion)
                                  : ''
                              }${
                                gitTitle ? `\n${gitTitle}` : ''
                              }`}
                              className={`group relative flex w-full items-center justify-between gap-1.5 rounded-lg pr-2 py-1.5 text-left transition-colors cursor-pointer ${
                                activeNode
                                  ? 'bg-surface text-primary font-medium shadow-[0_1px_2px_rgba(0,0,0,0.05)]'
                                  : isSplitNode
                                    ? 'bg-accent-soft/55 text-primary font-medium'
                                    : 'text-secondary hover:bg-elevated/60 hover:text-primary'
                              } ${
                                dropMark === 'invalid' ? 'bg-rose-500/10' : ''
                              }`}
                            >
                              {dropMark === 'before' && (
                                <span className="pointer-events-none absolute left-2 right-2 top-0 h-[2px] rounded-full bg-sky-500" />
                              )}
                              {dropMark === 'after' && (
                                <span className="pointer-events-none absolute bottom-0 left-2 right-2 h-[2px] rounded-full bg-sky-500" />
                              )}
                              <span className="flex flex-1 items-center gap-1.5 min-w-0">
                                {canDrag && (
                                  <span
                                    data-node-grip
                                    title={tr('拖动调整同级节点顺序')}
                                    className="flex h-6 w-5 shrink-0 -ml-2 -mr-1 touch-none cursor-grab items-center justify-center text-muted opacity-0 transition-opacity group-hover:opacity-100 pointer-coarse:opacity-100"
                                  >
                                    <GripVertical className="size-3.5" />
                                  </span>
                                )}
                                <StatusDot status={node.status} size="sm" />
                                <NodeAppIcon node={node} />
                                <span className="truncate text-[13.5px]">{displayName}</span>
                                {isSplitNode && (
                                  <span
                                    title={tr('正在右侧分屏显示')}
                                    className="inline-flex shrink-0 items-center rounded bg-[var(--accent)]/15 px-1 py-0.5 text-accent"
                                  >
                                    <Columns2 className="h-2.5 w-2.5" />
                                  </span>
                                )}
                              </span>
                              {(isStaleHarness || isRemoteMachine || nodeLastActive) && (
                                <span
                                  className={`flex items-center gap-1.5 shrink-0 ${
                                    hasHoverActions ? 'group-hover:hidden' : ''
                                  }`}
                                >
                                  {isStaleHarness && (
                                    <span
                                      title={tr('旧版 v{0} → 本机已安装 v{1}，点击进入可刷新会话并重启终端', node.harnessVersion, node.installedHarnessVersion)}
                                      className="inline-flex h-[18px] items-center gap-0.5 rounded-full bg-amber-500/15 px-1.5 text-[10px] font-medium text-amber-700 dark:text-amber-300"
                                    >
                                      <ArrowUpCircle className="h-2.5 w-2.5 shrink-0" />
                                      <span>{tr('旧版')}</span>
                                    </span>
                                  )}
                                  {isRemoteMachine && (
                                    <span
                                      title={hostDisplay}
                                      className={`truncate font-mono-code text-[11px] text-muted ${
                                        width >= 320 ? 'max-w-[110px]' : 'max-w-[72px]'
                                      }`}
                                    >
                                      {hostDisplay}
                                    </span>
                                  )}
                                  {nodeLastActive && (
                                    <span
                                      title={nodeLastActiveTitle}
                                      className="font-mono-code text-[11px] text-muted tabular-nums"
                                    >
                                      {nodeLastActive}
                                    </span>
                                  )}
                                </span>
                              )}
                              {hasHoverActions && (
                                <span className="hidden group-hover:flex items-center gap-0.5 shrink-0">
                                  {isSmart && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        togglePinNode(mission.id, node.id);
                                      }}
                                      title={isPinned ? tr('取消置顶') : tr('置顶到顶部焦点区')}
                                      aria-label={isPinned ? tr('取消置顶') : tr('置顶到顶部焦点区')}
                                      className={`flex h-5 w-5 items-center justify-center rounded-md transition-colors cursor-pointer ${
                                        isPinned
                                          ? 'text-accent bg-accent-soft/70 hover:bg-accent-soft'
                                          : 'text-muted hover:bg-elevated hover:text-primary'
                                      }`}
                                    >
                                      {isPinned ? (
                                        <PinOff className="h-3 w-3" />
                                      ) : (
                                        <Pin className="h-3 w-3" />
                                      )}
                                    </button>
                                  )}
                                  {onOpenNodeInSplit && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onOpenNodeInSplit(node.id, mission.id);
                                      }}
                                      title={
                                        isSplitNode
                                          ? tr('关闭右侧分屏')
                                          : tr('在右侧分屏打开 {0}', displayName)
                                      }
                                      className={`flex h-5 w-5 items-center justify-center rounded-md transition-colors cursor-pointer ${
                                        isSplitNode
                                          ? 'text-accent bg-accent-soft/70 hover:bg-accent-soft'
                                          : 'text-muted hover:bg-elevated hover:text-primary'
                                      }`}
                                    >
                                      <Columns2 className="h-3 w-3" />
                                    </button>
                                  )}
                                  {isSelected && onEditNode && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onEditNode(node.id);
                                      }}
                                      title={tr('编辑节点 {0}', displayName)}
                                      className="flex h-5 w-5 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                                    >
                                      <Pencil className="h-3 w-3" />
                                    </button>
                                  )}
                                  {isSelected && onArchiveNode && node.agent !== null && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onArchiveNode(node.id);
                                      }}
                                      title={tr('归档会话 {0}', displayName)}
                                      className="flex h-5 w-5 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                                    >
                                      <Archive className="h-3 w-3" />
                                    </button>
                                  )}
                                  {isSelected && onDeleteNode && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onDeleteNode(node.id);
                                      }}
                                      title={tr('删除节点 {0}', displayName)}
                                      className="flex h-5 w-5 items-center justify-center rounded-md text-muted hover:bg-rose-500/12 hover:text-rose-600 dark:hover:text-rose-400 transition-colors cursor-pointer"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  )}
                                </span>
                              )}
                              {gitTitle && nodeGit && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onRefreshGitSync?.(mission.id);
                                  }}
                                  data-git-sync
                                  title={gitTitle}
                                  aria-label={gitTitle}
                                  disabled={Boolean(gitSyncRefreshingMissionId)}
                                  className={`inline-flex h-[18px] shrink-0 items-center gap-1 rounded border bg-surface/80 px-1 font-mono-code text-[10.5px] font-medium hover:border-strong hover:text-primary cursor-pointer disabled:cursor-wait ${
                                    nodeGit.fetchFailed
                                      ? 'border-amber-500/30 text-amber-700 dark:text-amber-300'
                                      : 'border-hairline text-secondary'
                                  }`}
                                >
                                  {nodeGit.fetchFailed && <AlertTriangle className="size-3" />}
                                  {nodeGit.ahead > 0 && (
                                    <span className="inline-flex items-center gap-0.5">
                                      <ArrowUp
                                        className={`h-2.5 w-2.5 ${isRefreshingGit ? 'animate-pulse text-accent' : ''}`}
                                      />
                                      <span>{nodeGit.ahead}</span>
                                    </span>
                                  )}
                                  {nodeGit.behind > 0 && (
                                    <span className="inline-flex items-center gap-0.5">
                                      <ArrowDown
                                        className={`h-2.5 w-2.5 ${isRefreshingGit ? 'animate-pulse text-accent' : ''}`}
                                      />
                                      <span>{nodeGit.behind}</span>
                                    </span>
                                  )}
                                </button>
                              )}
                            </div>
                          );
                        })
                      )}
                      {isSmart && foldedColdNodes.length >= COLD_FOLD_MIN_HIDDEN && (
                        <button
                          type="button"
                          data-cold-fold-toggle
                          onClick={() => toggleColdExpanded(mission.id)}
                          title={
                            coldExpanded
                              ? tr('收起休眠节点')
                              : tr('展开 {0} 个超过 24 小时未活跃的节点', foldedColdNodes.length)
                          }
                          className="group flex w-full items-center justify-between gap-1.5 rounded-md pl-5 pr-2 py-1 text-[11.5px] text-muted/80 hover:bg-elevated/50 hover:text-secondary transition-colors cursor-pointer"
                        >
                          <span className="inline-flex items-center gap-1.5 min-w-0">
                            {coldExpanded ? (
                              <ChevronUp className="h-3 w-3 shrink-0 opacity-60 group-hover:opacity-100" />
                            ) : (
                              <ChevronDown className="h-3 w-3 shrink-0 opacity-60 group-hover:opacity-100" />
                            )}
                            <span className="truncate">
                              {coldExpanded
                                ? tr('收起休眠节点')
                                : tr('休眠 · {0} 个', foldedColdNodes.length)}
                            </span>
                          </span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            {isSmart && (onlyActiveFilter || normalizedFilter) && (
              (() => {
                const hasAnyMatch = missions.some((m) => {
                  const missionMatchesText =
                    Boolean(normalizedFilter) &&
                    !onlyActiveFilter &&
                    `${m.name ?? ''} ${m.id}`.toLowerCase().includes(normalizedFilter);
                  if (missionMatchesText) return true;
                  return m.nodes.some((n) => {
                    if (onlyActiveFilter) {
                      const keepActive =
                        isUrgentOrActiveNode(n) ||
                        (activeView === 'console' &&
                          activeMissionId === m.id &&
                          activeTab === 'topology' &&
                          activePane === n.id) ||
                        splitNodeId === n.id ||
                        Boolean(splitNodeIds?.has(n.id)) ||
                        pinnedSet.has(nodeKey(m.id, n.id));
                      if (!keepActive) return false;
                    }
                    if (normalizedFilter) {
                      const hay = `${nodeDisplayName(n)} ${n.id} ${n.hc.machine} ${n.agent?.role ?? ''} ${n.description} ${m.name ?? ''} ${m.id}`.toLowerCase();
                      if (!hay.includes(normalizedFilter)) return false;
                    }
                    return true;
                  });
                });
                if (hasAnyMatch) return null;
                return (
                  <div className="rounded-lg border border-dashed border-hairline px-3 py-4 text-center text-[12px] text-muted space-y-2">
                    <div>{onlyActiveFilter ? tr('暂无匹配的活跃节点') : tr('无匹配节点')}</div>
                    <button
                      type="button"
                      onClick={() => {
                        setOnlyActiveFilter(false);
                        setInlineFilterQuery('');
                      }}
                      className="rounded-md bg-elevated px-2.5 py-1 text-[11.5px] font-medium text-primary hover:bg-subtle cursor-pointer"
                    >
                      {tr('显示全部节点')}
                    </button>
                  </div>
                );
              })()
            )}
          </div>
        )}
      </div>

      {/* Hover Flyout for Collapsed Missions in Smart Mode */}
      {isSmart && flyoutMission && hoveredFlyoutMissionObj && (
        <div
          data-mission-flyout
          style={{ top: flyoutMission.top, left: flyoutMission.left }}
          onMouseEnter={cancelCloseFlyout}
          onMouseLeave={scheduleCloseFlyout}
          className="muho-popover mission-hover-flyout fixed z-[65] flex w-[272px] max-h-[min(420px,calc(100vh-24px))] flex-col overflow-hidden rounded-2xl border border-strong bg-surface/96 shadow-2xl backdrop-blur-xl"
        >
          <div className="flex items-center justify-between gap-2 border-b border-hairline px-3 py-2.5">
            <button
              type="button"
              onClick={() => {
                const targetId = hoveredFlyoutMissionObj.id;
                clearFlyoutTimers();
                setFlyoutMission(null);
                onSelectMission(targetId);
              }}
              title={tr('打开此 Mission')}
              className="flex min-w-0 flex-1 items-center gap-2 text-left hover:text-primary cursor-pointer"
            >
              <MissionMonogram id={hoveredFlyoutMissionObj.id} compact />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-semibold text-primary">
                  {hoveredFlyoutMissionObj.name?.trim() || hoveredFlyoutMissionObj.id}
                </span>
                <span className="block text-[11px] text-muted">
                  {tr('共 {0} 个节点', hoveredFlyoutMissionObj.nodes.length)}
                </span>
              </span>
              <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-muted" />
            </button>
            {onAddNode && (
              <button
                type="button"
                onClick={() => {
                  const targetId = hoveredFlyoutMissionObj.id;
                  clearFlyoutTimers();
                  setFlyoutMission(null);
                  onAddNode(targetId);
                }}
                title={tr('向 {0} 添加节点', hoveredFlyoutMissionObj.id)}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-primary cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {hoveredFlyoutMissionObj.nodes.length > 8 && (
            <div className="border-b border-hairline px-2.5 py-1.5">
              <div className="flex items-center gap-1.5 rounded-lg bg-elevated/60 px-2 py-1">
                <Search className="h-3 w-3 shrink-0 text-muted" />
                <input
                  value={flyoutQuery}
                  onChange={(e) => setFlyoutQuery(e.target.value)}
                  placeholder={tr('筛选节点…')}
                  className="min-w-0 flex-1 bg-transparent text-[11.5px] text-primary placeholder:text-muted focus:outline-none"
                />
              </div>
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-y-auto p-1.5 space-y-0.5">
            {(() => {
              const q = flyoutQuery.trim().toLowerCase();
              const entries = buildTreeEntries(
                hoveredFlyoutMissionObj.nodes,
                new Set([
                  `${hoveredFlyoutMissionObj.id}:root:agent`,
                  `${hoveredFlyoutMissionObj.id}:root:pty`,
                ]),
                null,
                hoveredFlyoutMissionObj.id,
              ).filter((e): e is Extract<TreeEntry, { kind: 'node' }> => {
                if (e.kind !== 'node') return false;
                if (!q) return true;
                const hay = `${nodeDisplayName(e.node)} ${e.node.id} ${e.node.hc.machine} ${e.node.agent?.role ?? ''}`.toLowerCase();
                return hay.includes(q);
              });

              if (entries.length === 0) {
                return (
                  <div className="py-6 text-center text-[11.5px] text-muted">{tr('无匹配节点')}</div>
                );
              }

              return entries.map(({ node, depth }) => {
                const displayName = nodeDisplayName(node);
                const isPinned = pinnedSet.has(nodeKey(hoveredFlyoutMissionObj.id, node.id));
                const nodeLastActive = formatCompactRelativeTime(node.lastActiveAt, nowMs);
                return (
                  <div
                    key={node.id}
                    data-focus-node-id={node.id}
                    role="button"
                    tabIndex={0}
                    onClick={(event) => {
                      const targetMissionId = hoveredFlyoutMissionObj.id;
                      clearFlyoutTimers();
                      setFlyoutMission(null);
                      if (event.altKey && onOpenNodeInSplit) {
                        event.preventDefault();
                        onOpenNodeInSplit(node.id, targetMissionId);
                        return;
                      }
                      onSelectNode(node.id, targetMissionId);
                    }}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        const targetMissionId = hoveredFlyoutMissionObj.id;
                        clearFlyoutTimers();
                        setFlyoutMission(null);
                        onSelectNode(node.id, targetMissionId);
                      }
                    }}
                    style={{ paddingLeft: `${8 + Math.min(depth, 3) * 10}px` }}
                    className="group flex items-center justify-between gap-1.5 rounded-lg pr-2 py-1.5 text-left text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-1.5">
                      <StatusDot status={node.status} size="sm" />
                      <NodeAppIcon node={node} />
                      <span className="truncate text-[12.5px]">{displayName}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      {nodeLastActive && (
                        <span className="font-mono-code text-[10.5px] text-muted tabular-nums group-hover:hidden">
                          {nodeLastActive}
                        </span>
                      )}
                      <span className="hidden group-hover:flex items-center gap-0.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            togglePinNode(hoveredFlyoutMissionObj.id, node.id);
                          }}
                          title={isPinned ? tr('取消置顶') : tr('置顶到顶部焦点区')}
                          className={`flex h-5 w-5 items-center justify-center rounded-md cursor-pointer ${
                            isPinned ? 'text-accent' : 'text-muted hover:text-primary'
                          }`}
                        >
                          {isPinned ? <PinOff className="h-3 w-3" /> : <Pin className="h-3 w-3" />}
                        </button>
                        {onOpenNodeInSplit && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              const targetMissionId = hoveredFlyoutMissionObj.id;
                              clearFlyoutTimers();
                              setFlyoutMission(null);
                              onOpenNodeInSplit(node.id, targetMissionId);
                            }}
                            title={tr('在右侧分屏打开 {0}', displayName)}
                            className="flex h-5 w-5 items-center justify-center rounded-md text-muted hover:text-primary cursor-pointer"
                          >
                            <Columns2 className="h-3 w-3" />
                          </button>
                        )}
                      </span>
                    </span>
                  </div>
                );
              });
            })()}
          </div>
        </div>
      )}

      {/* Last 24 Hours Activity Rollup (Compact sparkline pill in Smart Mode; full widget in Classic Mode) */}
      <Activity24hWidget
        missions={missions}
        activeMissionId={activeMissionId}
        liveMode={liveMode}
        compact={isSmart}
      />

      <div className="rail-tools flex items-center justify-between border-t border-hairline px-3 py-2.5">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onOpenSettings}
            title={hasSystemUpdate ? tr('设置（有可用更新）') : tr('设置')}
            className={`relative flex h-7 w-7 items-center justify-center rounded-md transition-colors cursor-pointer ${
              activeView === 'settings'
                ? 'bg-elevated text-primary'
                : 'text-secondary hover:bg-elevated hover:text-primary'
            }`}
          >
            <Settings className="h-4 w-4" />
            {hasSystemUpdate && (
              <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-emerald-500 ring-2 ring-[var(--bg-rail)]" />
            )}
          </button>
          {helpButtons}
        </div>
        <div className="flex items-center gap-1.5">
          {themePicker}
          <LanguagePicker compact />
        </div>
      </div>
    </aside>
  );
};
