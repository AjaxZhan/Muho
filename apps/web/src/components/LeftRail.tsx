import { MissionMonogram } from './MissionMonogram';
import { tr, getLocale } from '../i18n';
import React, { useEffect, useState } from 'react';
import {
  Layers,
  Compass,
  Search,
  Plus,
  PanelLeftClose,
  PanelLeftOpen,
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
  GripVertical,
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
import { MissionNavigation } from './MissionNavigation';
import { ThemePicker } from './ThemePicker';
import { LanguagePicker } from './LanguagePicker';
import type { DesktopBridgeInfo } from '../utils/desktopBridge';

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
  operatorCount?: number;
  machineStats?: { online: number; total: number };
  width?: number;
  collapsed: boolean;
  theme?: ThemeId;
  onChangeTheme?: (theme: ThemeId) => void;
  onChangeTab?: (tab: ConsoleTab) => void;
  onToggleCollapse: () => void;
  onSelectOverview: () => void;
  onSelectOperator: () => void;
  onSelectMachines: () => void;
  onSelectMission: (missionId: string) => void;
  onSelectNode: (nodeId: string, missionId?: string) => void;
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
  | { kind: 'node'; node: MuhoNode; depth: number; normalizedParent: string | null; nodeType: 'agent' | 'pty' }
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
    const nodeType: 'agent' | 'pty' = node.agent === null ? 'pty' : 'agent';
    result.push({
      kind: 'node',
      node,
      depth,
      normalizedParent: normalizedParentMap.get(node.id) ?? null,
      nodeType,
    });
    walk(node.id, depth + 1);
  };

  const emitLeafGroup = (
    parentId: string | null,
    depth: number,
    nodeType: 'agent' | 'pty',
    group: MuhoNode[],
  ) => {
    if (group.length === 0) return;
    if (group.length < AUTO_COLLAPSE_LEAF_THRESHOLD) {
      for (const leaf of group) emitNode(leaf, depth);
      return;
    }
    const groupKey = `${missionId}:${parentId ?? 'root'}:${nodeType}`;
    const isExpanded = expandedGroupKeys.has(groupKey);
    if (isExpanded) {
      for (const leaf of group) emitNode(leaf, depth);
      result.push({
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
    if (hidden.length < AUTO_COLLAPSE_MIN_HIDDEN) {
      for (const leaf of group) emitNode(leaf, depth);
      return;
    }

    for (const leaf of group) {
      if (visibleSet.has(leaf.id)) emitNode(leaf, depth);
    }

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
    result.push({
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

    const branches: MuhoNode[] = [];
    const agentLeaves: MuhoNode[] = [];
    const ptyLeaves: MuhoNode[] = [];
    for (const k of kids) {
      const hasKids = (byParent.get(k.id) ?? []).length > 0;
      if (hasKids) branches.push(k);
      else if (k.agent === null) ptyLeaves.push(k);
      else agentLeaves.push(k);
    }

    // Preserve natural order when neither leaf group needs collapsing
    if (
      agentLeaves.length < AUTO_COLLAPSE_LEAF_THRESHOLD &&
      ptyLeaves.length < AUTO_COLLAPSE_LEAF_THRESHOLD
    ) {
      for (const k of kids) emitNode(k, depth);
      return;
    }

    for (const b of branches) emitNode(b, depth);
    emitLeafGroup(parentId, depth, 'agent', agentLeaves);
    emitLeafGroup(parentId, depth, 'pty', ptyLeaves);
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
  operatorCount = 0,
  machineStats,
  width = 264,
  collapsed,
  theme,
  onChangeTheme,
  onChangeTab,
  onToggleCollapse,
  onSelectOverview,
  onSelectOperator,
  onSelectMachines,
  onSelectMission,
  onSelectNode,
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
  const [dragState, setDragState] = useState<{
    missionId: string;
    nodeId: string;
    normalizedParent: string | null;
    nodeType: 'agent' | 'pty';
  } | null>(null);
  const [dropIndicator, setDropIndicator] = useState<{
    targetNodeId: string;
    placement: 'before' | 'after' | 'invalid';
  } | null>(null);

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

  const expandedSet = new Set(expandedMissionIds);

  const toggleMissionExpanded = (missionId: string) => {
    setExpandedMissionIds((prev) =>
      prev.includes(missionId)
        ? prev.filter((id) => id !== missionId)
        : [...prev, missionId],
    );
  };

  const allExpanded =
    missions.length > 0 && missions.every((m) => expandedSet.has(m.id));

  const toggleExpandAllMissions = () => {
    if (allExpanded) {
      setExpandedMissionIds([]);
    } else {
      setExpandedMissionIds(missions.map((m) => m.id));
    }
  };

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
  const helpButton = (onOpenTips || onOpenOnboarding) && (
    <button
      type="button"
      onClick={onOpenTips ?? onOpenOnboarding}
      title={onOpenTips ? tr('技巧与新手引导') : tr('新手引导')}
      className={`relative inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg text-xs text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer ${
        collapsed ? 'size-9' : 'h-7 px-1.5'
      }`}
    >
      <Compass className={collapsed ? 'size-[18px]' : 'size-4'} />
      {!collapsed && onOpenTips && width >= 224 && <span>{tr('使用技巧')}</span>}
      {hasNewTips && (
        <span aria-label={tr('新功能')} className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-sky-500" />
      )}
    </button>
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
            className="flex h-9 w-9 items-center justify-center rounded-lg text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
          >
            <PanelLeftOpen className="h-[18px] w-[18px]" />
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
          {themePicker}
          <LanguagePicker compact />
          {helpButton}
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
      style={{ width }}
      className={`muho-panel flex h-full shrink-0 flex-col border-r border-hairline bg-rail select-none ${frost ? 'frost-navigation' : ''}`}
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

      {/* Generous Search Bar */}
      <div className="px-3 pb-3">
        <button
          type="button"
          data-rail-search
          onClick={onOpenCommandPalette}
          className="flex h-9 w-full items-center justify-between rounded-lg bg-elevated/90 px-3 text-[13.5px] text-muted hover:bg-elevated hover:text-secondary transition-colors cursor-pointer"
        >
          <span className="inline-flex items-center gap-2">
            <Search className="h-4 w-4" />
            <span>{tr('搜索…')}</span>
          </span>
          <span className="font-mono-code text-[11.5px] text-muted">⌘K</span>
        </button>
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
          onChangeTab={onChangeTab}
          onSelectMission={onSelectMission}
          onSelectOverview={onSelectOverview}
          onOpenWizard={onOpenWizard}
        />
      )}

      <div className="mx-3 my-1.5 h-px bg-[var(--border-hairline)]" />

      {/* Missions & Node Tree */}
      <div data-tour="mission-list" className="flex-1 overflow-y-auto px-2.5 py-1.5">
        <div className="flex items-center justify-between px-2.5 pb-1.5">
          {frost ? (
            <button
              type="button"
              title={tr('Mission列表')}
              aria-current={activeView === 'overview' ? 'page' : undefined}
              onClick={onSelectOverview}
              className="mission-list-link flex cursor-pointer items-center gap-1 text-[13px] font-medium"
            >
              Missions
              <ChevronRight size={13} />
            </button>
          ) : (
            <span className="text-[12.5px] font-medium text-muted">Missions</span>
          )}
          <div className="flex items-center gap-0.5">
            {missions.length > 1 && (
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
              const isExpanded =
                expandedSet.has(mission.id) || mission.id === forceExpandedMissionId;
              const isOnboardingSample = mission.id === onboardingMissionId;
              const treeEntries = isExpanded
                ? buildTreeEntries(
                    mission.nodes,
                    expandedGroupKeys,
                    isSelected && activeTab === 'topology' ? activePane : null,
                    mission.id,
                  )
                : [];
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
                    onClick={() => onSelectMission(mission.id)}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectMission(mission.id);
                      }
                    }}
                    title={`${missionTitle} · ${statusTooltipParts.join(' · ')}`}
                    className={`group flex w-full items-center justify-between gap-1.5 rounded-lg px-1.5 py-1.5 text-left transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-elevated text-primary font-medium'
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

                          const { node, depth, normalizedParent, nodeType } = entry;
                          const activeNode =
                            isSelected && activeTab === 'topology' && activePane === node.id;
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
                            isSelected && (onEditNode || onArchiveNode || onDeleteNode),
                          );
                          const appHint = node.runningApp || node.agent?.client || 'terminal';
                          const nodeLastActive = formatCompactRelativeTime(node.lastActiveAt, nowMs);
                          const nodeLastActiveTitle = formatLastActiveTitle(node.lastActiveAt);
                          const isDraggingSelf =
                            dragState?.missionId === mission.id && dragState.nodeId === node.id;
                          const dropMark =
                            dropIndicator?.targetNodeId === node.id ? dropIndicator.placement : null;
                          const canDrag = Boolean(onReorderNodes);
                          return (
                            <div
                              key={node.id}
                              draggable={canDrag}
                              onDragStart={(e) => {
                                if (!canDrag) return;
                                setDragState({
                                  missionId: mission.id,
                                  nodeId: node.id,
                                  normalizedParent,
                                  nodeType,
                                });
                                e.dataTransfer.effectAllowed = 'move';
                                e.dataTransfer.setData('text/plain', node.id);
                              }}
                              onDragEnd={() => {
                                setDragState(null);
                                setDropIndicator(null);
                              }}
                              onDragOver={(e) => {
                                if (!dragState || !onReorderNodes) return;
                                if (dragState.missionId !== mission.id || dragState.nodeId === node.id) {
                                  return;
                                }
                                e.preventDefault();
                                const allowed =
                                  dragState.normalizedParent === normalizedParent &&
                                  dragState.nodeType === nodeType;
                                if (!allowed) {
                                  setDropIndicator({ targetNodeId: node.id, placement: 'invalid' });
                                  return;
                                }
                                const rect = e.currentTarget.getBoundingClientRect();
                                const placement =
                                  e.clientY - rect.top < rect.height / 2 ? 'before' : 'after';
                                setDropIndicator({ targetNodeId: node.id, placement });
                              }}
                              onDragLeave={() => {
                                setDropIndicator((cur) =>
                                  cur?.targetNodeId === node.id ? null : cur,
                                );
                              }}
                              onDrop={(e) => {
                                if (!dragState || !onReorderNodes) return;
                                e.preventDefault();
                                const currentDrop = dropIndicator;
                                setDropIndicator(null);
                                if (
                                  dragState.missionId !== mission.id ||
                                  dragState.nodeId === node.id
                                ) {
                                  setDragState(null);
                                  return;
                                }
                                const allowed =
                                  dragState.normalizedParent === normalizedParent &&
                                  dragState.nodeType === nodeType;
                                if (!allowed) {
                                  setDragState(null);
                                  return;
                                }
                                const rect = e.currentTarget.getBoundingClientRect();
                                const before =
                                  currentDrop?.targetNodeId === node.id
                                    ? currentDrop.placement === 'before'
                                    : e.clientY - rect.top < rect.height / 2;
                                const ids = mission.nodes.map((n) => n.id);
                                const srcIdx = ids.indexOf(dragState.nodeId);
                                if (srcIdx >= 0) {
                                  ids.splice(srcIdx, 1);
                                  let tgtIdx = ids.indexOf(node.id);
                                  if (tgtIdx >= 0) {
                                    if (!before) tgtIdx += 1;
                                    ids.splice(tgtIdx, 0, dragState.nodeId);
                                    onReorderNodes(mission.id, ids);
                                  }
                                }
                                setDragState(null);
                              }}
                              aria-current={activeNode ? 'page' : undefined}
                              onClick={() => onSelectNode(node.id, mission.id)}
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
                                  : 'text-secondary hover:bg-elevated/60 hover:text-primary'
                              } ${isDraggingSelf ? 'opacity-40' : ''} ${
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
                                  <GripVertical className="h-3 w-3 shrink-0 -ml-1 text-muted/60 opacity-0 group-hover:opacity-100 cursor-grab transition-opacity" />
                                )}
                                <StatusDot status={node.status} size="sm" />
                                <NodeAppIcon node={node} />
                                <span className="truncate text-[13.5px]">{displayName}</span>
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
                                  {onEditNode && (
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
                                  {onArchiveNode && node.agent !== null && (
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
                                  {onDeleteNode && (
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
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Last 24 Hours Activity Rollup (Scheme C: persistent bottom-left widget) */}
      <Activity24hWidget
        missions={missions}
        activeMissionId={activeMissionId}
        liveMode={liveMode}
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
          {helpButton}
        </div>
        <div className="flex items-center gap-1.5">
          {themePicker}
          <LanguagePicker compact />
        </div>
      </div>
    </aside>
  );
};
