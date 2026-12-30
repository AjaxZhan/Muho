import { tr, useLanguage } from './i18n';
import { HARNESS_UI_META } from './config/harnesses';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, X, CheckCircle2, Info } from 'lucide-react';
import {
  ArchivedSessionItem,
  AuditEvent,
  CompanionFilesSnapshot,
  ConsoleTab,
  DiffComment,
  GitSyncStatusMap,
  GlobalLiveAttentionItem,
  GlossaryDefaults,
  GlossaryItem,
  HarnessClient,
  InboxItem,
  KanbanCard,
  KanbanField,
  Mission,
  MissionFileJumpTarget,
  MuhoNode,
  NodeResumeOptions,
  nodeDisplayName,
  QueuedMessage,
  ReconcileState,
  SuperAgentConfig,
  BotTask,
  SuperAgentEntry,
  SuperAgentMention,
  SuperAgentRuntimeState,
  TerminalTermCapture,
  ThemeId,
  isThemeId,
  isFrostTheme,
  ToastNotice,
} from './types/muho';
import {
  closeLeaf,
  collectLeaves,
  createInitialLayout,
  cycleLeaf,
  equalizeSplits,
  findAdjacentLeaf,
  findLeafByContent,
  findLeafById,
  findLeafByNodeId,
  getVisibleNodeIds,
  MAX_NODE_TABS,
  nextNodeTabs,
  PaneContent,
  PaneLayoutNode,
  pruneInvalidNodeLeaves,
  setLeafContent,
  splitLeaf,
  SplitSide,
  swapTwoLeaves,
  updateSplitRatio,
} from './utils/paneLayout';
import { isMacPlatform } from './utils/terminalLinks';
import { isDarkTheme } from './components/ThemePicker';
import { getXtermDisplayFacts } from './components/XtermCanvas';
import { SEED_MISSIONS } from './data/seedMissions';
import { computeMissionReconcileIssues, nowTimeStr } from './utils/missionYaml';
import { resolveTerminalPathToMissionFile } from './utils/fileSandbox';
import {
  applyPartialNodeSeen,
  applyWsNodeStatus,
  evaluateAutoAckEligibility,
  mergeSnapshotNodeRuntime,
  optimisticSeenKey,
  type WsNodeStatusPayload,
} from './utils/doneSeen';
import type { PtyPresentationState } from './components/XtermCanvas';
import { LeftRail } from './components/LeftRail';
import {
  RecentNodeSwitcher,
  resolveRecentNodes,
  type RecentNodeRef,
} from './components/RecentNodeSwitcher';
import {
  DesktopBridgeInfo,
  fetchDesktopBridgeInfo,
  getCachedDesktopBridge,
  isRemoteServerContext,
  isTauriDesktop,
  syncDesktopLocale,
  setRuntimeServerDisplayName,
} from './utils/desktopBridge';
import { StatusBar } from './components/StatusBar';
import { MissionOverview } from './components/MissionOverview';
import { CreateMissionWizard } from './components/CreateMissionWizard';
import { ConsoleHeader, DriftScenario } from './components/ConsoleHeader';
import { TopologyConsoleTab } from './components/TopologyConsoleTab';
import { KanbanTab } from './components/KanbanTab';
import { AuditTab } from './components/AuditTab';

import { lazyWithChunkReload } from './utils/chunkReload';

const loadFilesTab = () => import('./components/files/FilesTab');
const LazyFilesTab = lazyWithChunkReload(loadFilesTab);
import { MissionTreeDrawer } from './components/MissionTreeDrawer';
import { PriorityInboxDrawer } from './components/PriorityInboxDrawer';
import { SpawnNodeModal } from './components/SpawnNodeModal';
import { EditNodeModal, NodeUpdatePayload } from './components/EditNodeModal';
import { SessionMirrorDrawer } from './components/SessionMirrorDrawer';
import { ReconcileModal } from './components/ReconcileModal';
import { WorkbenchTips } from './components/WorkbenchTips';
import { AttachmentPickerContext, type AttachmentPicker, hasSeenHint, rememberHint, type TipId } from './utils/workbenchTips';
import { CommandPaletteModal } from './components/CommandPaletteModal';
import {
  hasCompletedOnboarding,
  markOnboardingCompleted,
  ONBOARDING_STEPS,
  OnboardingPhase,
  OnboardingSpotlightOverlay,
  OnboardingWelcomeModal,
} from './components/OnboardingTour';
import { ONBOARDING_MISSION, ONBOARDING_MISSION_ID } from './data/onboardingMission';
import { SettingsView, SettingsSectionId } from './components/SettingsView';
import { EditMissionModal, EditMissionPayload } from './components/EditMissionModal';
import { DeleteMissionModal, DeleteMissionOptions } from './components/DeleteMissionModal';
import { MissionArchiveDialog, type MissionArchiveTarget } from './components/MissionArchiveDialog';
import { ArchiveNodeModal, ArchiveNodePayload } from './components/ArchiveNodeModal';
import { RestoreArchiveModal, RestoreArchivePayload } from './components/RestoreArchiveModal';
import { SuperAgentPanel } from './components/superagent/SuperAgentPanel';
import { GlossaryDrawer, GlossaryDrawerTab } from './components/GlossaryDrawer';
import { MachinesTabId, MachinesView } from './components/MachinesView';
import {
  ComponentAvailableNotice,
  ComponentUpdateProgress,
  ComponentUpdateSummary,
  DISMISSED_UPDATE_NOTICE_SESSION_KEY,
  IGNORED_COMPONENT_UPDATE_STORAGE_KEY,
  resolveUpdateNotice,
  UpdateNoticeCard,
} from './components/UpdateNoticeCard';
import {
  DaemonConnectionState,
  dispatchDaemonReconnectedEvent,
  isAuthRejectionError,
  nextReconnectDelayMs,
  resolveConnectionFailureState,
} from './utils/daemonConnection';
import {
  AdoptTerminalInput,
  buildWebSocketUrl,
  daemonApi,
  HarnessUpdateCheckResult,
  HcUpdateCheckResult,
  mapDaemonSnapshotToMission,
  type MissionSync,
  mapHcStatusToNodeStatus,
  DaemonHealthResult,
  mergeSuperAgentEntries,
  MuhoUpdateStatus,
  normalizeSuperAgentEntry,
  normalizeSuperAgentState,
} from './api/daemonClient';

export interface AppProps {
  initialMissions?: Mission[];
  initialView?: 'overview' | 'console' | 'operator' | 'machines' | 'settings';
}

const LEFT_RAIL_WIDTH_STORAGE_KEY = 'muho_left_rail_width_v1';
const LEFT_RAIL_DEFAULT_WIDTH = 264;
const LEFT_RAIL_MIN_WIDTH = 220;
const LEFT_RAIL_MAX_WIDTH = 420;

function readSavedRailWidth(): number {
  try {
    if (typeof window !== 'undefined') {
      const raw = window.localStorage.getItem(LEFT_RAIL_WIDTH_STORAGE_KEY);
      if (raw) {
        const parsed = Number.parseInt(raw, 10);
        if (Number.isFinite(parsed)) {
          return Math.min(LEFT_RAIL_MAX_WIDTH, Math.max(LEFT_RAIL_MIN_WIDTH, parsed));
        }
      }
    }
  } catch {
    // Ignore storage errors
  }
  return LEFT_RAIL_DEFAULT_WIDTH;
}

function readSavedTheme(): ThemeId {
  try {
    if (typeof window !== 'undefined') {
      const raw = window.localStorage.getItem('muho_theme_v1');
      if (isThemeId(raw)) return raw;
    }
  } catch {
    // Ignore storage errors
  }
  return 'frost-light';
}

function withoutNode(nodes: MuhoNode[], nodeId: string): MuhoNode[] {
  const parent = nodes.find((node) => node.id === nodeId)?.parent ?? null;
  return nodes
    .filter((node) => node.id !== nodeId)
    .map((node) => node.parent === nodeId ? { ...node, parent } : node);
}

function childPromotionNotice(nodes: MuhoNode[], target: MuhoNode) {
  const children = nodes.filter((node) => node.parent === target.id);
  if (!children.length) return null;
  const names = children.map((child) => child.name || child.id).join(', ');
  return target.parent
    ? tr('直接子节点（{0}）将提升一级，挂到 {1} 下。', names, target.parent)
    : tr('直接子节点（{0}）将提升为根节点。', names);
}

// Keep fresh node state and append any nodes created while a save was in flight.
function orderNodes(nodes: MuhoNode[], ids: string[]): MuhoNode[] {
  const remaining = new Map(nodes.map(node => [node.id, node]));
  const ordered: MuhoNode[] = [];
  for (const id of ids) {
    const node = remaining.get(id);
    if (node) {
      ordered.push(node);
      remaining.delete(id);
    }
  }
  return ordered.concat(Array.from(remaining.values()));
}

function areValuesStructurallyEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!areValuesStructurallyEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA);
  const keysB = Object.keys(objB);
  let definedA = 0;
  for (const key of keysA) {
    const valA = objA[key];
    if (valA === undefined) continue;
    definedA += 1;
    if (!areValuesStructurallyEqual(valA, objB[key])) return false;
  }
  let definedB = 0;
  for (const key of keysB) {
    if (objB[key] !== undefined) definedB += 1;
  }
  return definedA === definedB;
}

/**
 * Preserves the previous `MuhoNode` object reference when every field (including
 * `status`, `reconcileState`, `agentLost`, `agentLostReason`, `statusReason`,
 * `statusVersion`, `completionId`, `seenCompletionId`, `completionPending`,
 * `daemonInstanceId`, `lastTurn`, `hc.paneId`, etc.) is structurally unchanged.
 */
export function reconcileStableNode(prev: MuhoNode | undefined, next: MuhoNode): MuhoNode {
  if (!prev) return next;
  if (prev === next) return prev;
  if (areValuesStructurallyEqual(prev, next)) return prev;
  const hc = areValuesStructurallyEqual(prev.hc, next.hc) ? prev.hc : next.hc;
  const workspace = areValuesStructurallyEqual(prev.workspace, next.workspace)
    ? prev.workspace
    : next.workspace;
  const agent = areValuesStructurallyEqual(prev.agent, next.agent) ? prev.agent : next.agent;
  const queuedMessages = areValuesStructurallyEqual(prev.queuedMessages, next.queuedMessages)
    ? prev.queuedMessages
    : next.queuedMessages;
  if (
    hc === next.hc &&
    workspace === next.workspace &&
    agent === next.agent &&
    queuedMessages === next.queuedMessages
  ) {
    return next;
  }
  return {
    ...next,
    hc,
    workspace,
    agent,
    queuedMessages,
  };
}

function reconcileStableNodes(prevNodes: MuhoNode[], nextNodes: MuhoNode[]): MuhoNode[] {
  const prevById = new Map(prevNodes.map((n) => [n.id, n]));
  let changed = prevNodes.length !== nextNodes.length;
  const resolved = nextNodes.map((n, idx) => {
    const stable = reconcileStableNode(prevById.get(n.id), n);
    if (!changed && prevNodes[idx] !== stable) {
      changed = true;
    }
    return stable;
  });
  return changed ? resolved : prevNodes;
}

export function reconcileStableMission(prev: Mission | undefined, next: Mission): Mission {
  if (!prev) return next;
  if (prev === next) return prev;
  const stableNodes = reconcileStableNodes(prev.nodes, next.nodes);
  const candidate: Mission = stableNodes === next.nodes ? next : { ...next, nodes: stableNodes };
  if (areValuesStructurallyEqual(prev, candidate)) {
    return prev;
  }
  return {
    ...candidate,
    nodes: stableNodes,
    knowledge: areValuesStructurallyEqual(prev.knowledge, candidate.knowledge)
      ? prev.knowledge
      : candidate.knowledge,
    kanbanFields: areValuesStructurallyEqual(prev.kanbanFields, candidate.kanbanFields)
      ? prev.kanbanFields
      : candidate.kanbanFields,
    kanbanCards: areValuesStructurallyEqual(prev.kanbanCards, candidate.kanbanCards)
      ? prev.kanbanCards
      : candidate.kanbanCards,
    auditEvents: areValuesStructurallyEqual(prev.auditEvents, candidate.auditEvents)
      ? prev.auditEvents
      : candidate.auditEvents,
    inboxItems: areValuesStructurallyEqual(prev.inboxItems, candidate.inboxItems)
      ? prev.inboxItems
      : candidate.inboxItems,
    scheduler: areValuesStructurallyEqual(prev.scheduler, candidate.scheduler)
      ? prev.scheduler
      : candidate.scheduler,
    recovery: areValuesStructurallyEqual(prev.recovery, candidate.recovery)
      ? prev.recovery
      : candidate.recovery,
    schedulerStatus: areValuesStructurallyEqual(prev.schedulerStatus, candidate.schedulerStatus)
      ? prev.schedulerStatus
      : candidate.schedulerStatus,
  };
}

export function mergePolledMissions(
  prev: Mission[],
  latest: Mission[],
  opts: {
    activeMissionId: string;
    savingOrder: ReadonlySet<string>;
    optimisticSeenIds: ReadonlySet<string>;
    serverId: string | null;
  },
): Mission[] {
  const prevById = new Map(prev.map((m) => [m.id, m]));
  let listChanged = prev.length !== latest.length;
  const nextMissions = latest.map((fresh, idx) => {
    const existing = prevById.get(fresh.id);
    const oldNodes = existing ? new Map(existing.nodes.map((n) => [n.id, n])) : null;
    let resolved: Mission;
    // Keep active Mission driven by real-time WS; merge runningApp + version-guarded completion fields
    if (existing && fresh.id === opts.activeMissionId && oldNodes) {
      const freshById = new Map(fresh.nodes.map((n) => [n.id, n]));
      let nodesChanged = false;
      const nextNodes = existing.nodes.map((n) => {
        const incoming = freshById.get(n.id);
        if (!incoming) return n;
        const merged = mergeSnapshotNodeRuntime(
          n,
          {
            ...n,
            runningApp: incoming.runningApp ?? null,
            completionId: incoming.completionId,
            seenCompletionId: incoming.seenCompletionId,
            completionPending: incoming.completionPending,
            statusVersion: incoming.statusVersion,
            daemonInstanceId: incoming.daemonInstanceId,
            legacyCompletionMode: incoming.legacyCompletionMode,
          },
          opts.optimisticSeenIds,
          opts.serverId,
          fresh.id,
        );
        const stable = reconcileStableNode(n, merged);
        if (stable !== n) {
          nodesChanged = true;
        }
        return stable;
      });
      const metaChanged =
        existing.name !== fresh.name ||
        (existing.template ?? 'general') !== (fresh.template ?? 'general') ||
        existing.background !== fresh.background ||
        !areValuesStructurallyEqual(existing.knowledge, fresh.knowledge);
      resolved =
        nodesChanged || metaChanged
          ? {
              ...existing,
              name: fresh.name,
              template: fresh.template,
              background: fresh.background,
              knowledge: areValuesStructurallyEqual(existing.knowledge, fresh.knowledge)
                ? existing.knowledge
                : fresh.knowledge,
              nodes: nodesChanged ? nextNodes : existing.nodes,
            }
          : existing;
    } else {
      const baseNodes =
        existing && opts.savingOrder.has(fresh.id)
          ? orderNodes(fresh.nodes, existing.nodes.map((n) => n.id))
          : fresh.nodes;
      const mergedNodes = baseNodes.map((n) =>
        mergeSnapshotNodeRuntime(
          oldNodes?.get(n.id),
          n,
          opts.optimisticSeenIds,
          opts.serverId,
          fresh.id,
        ),
      );
      resolved = reconcileStableMission(existing, {
        ...fresh,
        nodes: mergedNodes,
      });
    }
    if (!listChanged && prev[idx] !== resolved) {
      listChanged = true;
    }
    return resolved;
  });
  return listChanged ? nextMissions : prev;
}

interface MissionEvent {
  type?: string;
  nodeId?: string;
  hcAddress?: string | null;
  hcStatus?: string | null;
  hcStatusDetail?: { state?: string; kind?: string | null; msg?: string } | null;
  turn?: number;
  completionId?: string | null;
  seenCompletionId?: string | null;
  statusVersion?: number;
  daemonInstanceId?: string | null;
  state?: string;
  agentLost?: boolean;
  agentLostReason?: 'shell_fallback' | 'terminal_finished' | 'terminal_missing' | null;
}

export function applyWsNodeStatusToMissions(
  prev: Mission[],
  missionId: string,
  nodeId: string,
  payload: WsNodeStatusPayload,
  optimisticSeenIds: ReadonlySet<string>,
  serverId: string | null,
): Mission[] {
  const missionIdx = prev.findIndex((m) => m.id === missionId);
  if (missionIdx === -1) return prev;
  const mission = prev[missionIdx];
  if (!mission) return prev;
  const nodeIdx = mission.nodes.findIndex((n) => n.id === nodeId);
  if (nodeIdx === -1) return prev;
  const prevNode = mission.nodes[nodeIdx];
  if (!prevNode) return prev;

  const updated = applyWsNodeStatus(prevNode, payload, optimisticSeenIds, serverId, missionId);
  const stableNode = reconcileStableNode(prevNode, updated);
  if (stableNode === prevNode) {
    return prev;
  }

  const nextNodes = mission.nodes.slice();
  nextNodes[nodeIdx] = stableNode;
  const nextMissions = prev.slice();
  nextMissions[missionIdx] = { ...mission, nodes: nextNodes };
  return nextMissions;
}

export function applyPartialNodeSeenToMissions(
  prev: Mission[],
  missionId: string,
  nodeId: string,
  payload: {
    completionId: string;
    seenCompletionId: string;
    daemonInstanceId?: string | null;
  },
): { missions: Mission[]; matched: boolean } {
  const missionIdx = prev.findIndex((m) => m.id === missionId);
  if (missionIdx === -1) return { missions: prev, matched: false };
  const mission = prev[missionIdx];
  if (!mission) return { missions: prev, matched: false };
  const nodeIdx = mission.nodes.findIndex((n) => n.id === nodeId);
  if (nodeIdx === -1) return { missions: prev, matched: false };
  const prevNode = mission.nodes[nodeIdx];
  if (!prevNode) return { missions: prev, matched: false };

  const res = applyPartialNodeSeen(prevNode, payload);
  if (res.node === prevNode) {
    return { missions: prev, matched: res.matched };
  }
  const nextNodes = mission.nodes.slice();
  nextNodes[nodeIdx] = res.node;
  const nextMissions = prev.slice();
  nextMissions[missionIdx] = { ...mission, nodes: nextNodes };
  return { missions: nextMissions, matched: res.matched };
}

export const App: React.FC<AppProps> = ({
  initialMissions,
  initialView = 'console',
}) => {
  const { locale } = useLanguage();
  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = tr('Muho — 跨机多智能体任务控制面');
    void syncDesktopLocale(locale);
  }, [locale]);
  const resolvedInitialMissions = initialMissions ?? SEED_MISSIONS;
  const [missions, setMissions] = useState<Mission[]>(resolvedInitialMissions);
  const [initialConnecting, setInitialConnecting] = useState<boolean>(
    () => typeof window !== 'undefined' && initialMissions === undefined && isTauriDesktop(),
  );
  const [activeView, setActiveView] = useState<'overview' | 'console' | 'operator' | 'machines' | 'settings'>(initialView);
  const [prevNonSettingsView, setPrevNonSettingsView] = useState<'overview' | 'console' | 'operator' | 'machines'>('console');
  const [prevNonOperatorView, setPrevNonOperatorView] = useState<'overview' | 'console' | 'machines'>('console');
  const [machinesTab, setMachinesTab] = useState<MachinesTabId>('overview');
  const [machineStats, setMachineStats] = useState<{ online: number; total: number } | undefined>(undefined);
  const [memoryMissionId, setMemoryMissionId] = useState<string>();
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>('models');
  const [activeMissionId, setActiveMissionId] = useState<string>(resolvedInitialMissions[0]?.id ?? '');
  const [activeTab, setActiveTab] = useState<ConsoleTab>('topology');
  const [paneTree, setPaneTree] = useState<PaneLayoutNode>(() =>
    createInitialLayout({ kind: 'topology' }),
  );
  const [focusedLeafId, setFocusedLeafId] = useState<string>('leaf-root');
  const [zoomedLeafId, setZoomedLeafId] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ leafId: string; nonce: number }>({
    leafId: 'leaf-root',
    nonce: 0,
  });
  const [openNodeTabs, setOpenNodeTabs] = useState<string[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string>(resolvedInitialMissions[0]?.nodes[0]?.id ?? '');
  const [filesJumpTarget, setFilesJumpTarget] = useState<MissionFileJumpTarget | null>(null);
  const [filesTabMounted, setFilesTabMounted] = useState(false);
  const [splitFilesJumpTarget, setSplitFilesJumpTarget] = useState<MissionFileJumpTarget | null>(null);
  const [splitFilesMounted, setSplitFilesMounted] = useState(false);
  const companionFilesSnapshotRef = useRef<CompanionFilesSnapshot | null>(null);
  const filesJumpNonceRef = useRef(0);
  const paneTreeRef = useRef(paneTree);
  paneTreeRef.current = paneTree;
  const focusedLeafIdRef = useRef(focusedLeafId);
  focusedLeafIdRef.current = focusedLeafId;

  const focusedLeaf = useMemo(
    () => findLeafById(paneTree, focusedLeafId) ?? collectLeaves(paneTree)[0] ?? null,
    [paneTree, focusedLeafId],
  );
  const activePane: 'topology' | string =
    focusedLeaf?.content.kind === 'node' ? focusedLeaf.content.nodeId : 'topology';
  const visibleNodeIds = useMemo(() => getVisibleNodeIds(paneTree), [paneTree]);
  const splitNodeIds = useMemo(() => {
    const others = new Set<string>();
    for (const id of visibleNodeIds) {
      if (id !== activePane) others.add(id);
    }
    return others;
  }, [visibleNodeIds, activePane]);
  const hasFilesSplit = useMemo(
    () => Boolean(findLeafByContent(paneTree, (c) => c.kind === 'files')),
    [paneTree],
  );

  const resetPaneTree = useCallback((content: PaneContent = { kind: 'topology' }) => {
    const root = createInitialLayout(content);
    setPaneTree(root);
    setFocusedLeafId(root.id);
    setZoomedLeafId(null);
    setFocusRequest((prev) => ({ leafId: root.id, nonce: prev.nonce + 1 }));
  }, []);

  const focusLeafWithTerminal = useCallback((leafId: string) => {
    setFocusedLeafId(leafId);
    setFocusRequest((prev) => ({ leafId, nonce: prev.nonce + 1 }));
  }, []);
  const [theme, setTheme] = useState<ThemeId>(() => readSavedTheme());
  const frost = isFrostTheme(theme);
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [recentNodes, setRecentNodes] = useState<RecentNodeRef[]>([]);
  const [recentSwitcher, setRecentSwitcher] = useState<{
    holdModifier: 'ctrl' | 'alt' | null;
    index: number;
  } | null>(null);
  const recentSwitchLogRef = useRef<Array<{ missionId: string; nodeId: string; ts: number }>>([]);
  const [railWidth, setRailWidth] = useState<number>(() => readSavedRailWidth());
  const railDragOffset = useRef<number | null>(null);
  const [compactWindow, setCompactWindow] = useState(false);
  const [railOverlayOpen, setRailOverlayOpen] = useState(false);
  useEffect(() => {
    if (!frost) return;
    const media = window.matchMedia('(max-width: 900px)');
    const update = () => {
      setCompactWindow(media.matches);
      setRailOverlayOpen(false);
    };
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [frost]);
  const railWidthRef = useRef(railWidth);
  railWidthRef.current = railWidth;

  // Global SuperAgent Console & Persistent Right-Side Sidebar (ADR-0011)
  const [superAgentState, setSuperAgentState] = useState<SuperAgentRuntimeState>({
    client: 'codex',
    model: null,
    effort: null,
    cwd: '~/.muho/superagent',
    hc_space: '_muho-superagent',
    hc_tag: 'superagent',
    hc_address: null,
    hc_status: 'stopped',
    session_id: null,
    epoch_turns: 0,
    auto_rotate_turns: 40,
    proactive_callbacks: true,
    active_tracks: 0,
    agent_lost: false,
    agent_lost_reason: null,
  });
  const [superAgentEntries, setSuperAgentEntries] = useState<SuperAgentEntry[]>([]);
  const [botTasks, setBotTasks] = useState<BotTask[]>([]);
  const [botCard, setBotCard] = useState<BotTask | null>(null);
  const [botReplyId, setBotReplyId] = useState<string | null>(null);
  const botSendAttempt = useRef<{ payload: string; key: string } | null>(null);
  const superAgentFetchSeqRef = useRef(0);
  const [liveGlobalAttention, setLiveGlobalAttention] = useState<GlobalLiveAttentionItem[]>([]);
  const [superAgentSending, setSuperAgentSending] = useState(false);
  const [cancellingMessageId, setCancellingMessageId] = useState<string | null>(null);
  const [superAgentBackendMissing, setSuperAgentBackendMissing] = useState(false);
  const [operatorDrawerOpen, setOperatorDrawerOpen] = useState(false);
  const [operatorDrawerWidth, setOperatorDrawerWidth] = useState(460);
  const [togglingScheduler, setTogglingScheduler] = useState(false);
  const operatorDrawerDraggingRef = useRef(false);

  // Muho Glossary Basket & Knowledge Base right-side drawer (opt-in feature, off by default)
  const [glossaryDefaults, setGlossaryDefaults] = useState<GlossaryDefaults>({
    enabled: false,
    client: 'codex',
    trigger_modifier: 'meta',
    context_lines: 8,
    default_scope: 'mission',
  });
  const [glossaryItems, setGlossaryItems] = useState<GlossaryItem[]>([]);
  const [glossaryDrawerOpen, setGlossaryDrawerOpen] = useState(false);
  const [glossaryDrawerTab, setGlossaryDrawerTab] = useState<GlossaryDrawerTab>('basket');
  const [glossaryDrawerWidth, setGlossaryDrawerWidth] = useState(430);
  const [glossaryExplaining, setGlossaryExplaining] = useState(false);
  const glossaryDrawerDraggingRef = useRef(false);

  // Modals & Drawers
  const [showWizard, setShowWizard] = useState(false);
  const [onboardingPhase, setOnboardingPhase] = useState<OnboardingPhase>('idle');
  const [onboardingStepIndex, setOnboardingStepIndex] = useState(0);
  const autoOnboardingCheckedRef = useRef(false);
  const preTourRailCollapsedRef = useRef<boolean | null>(null);
  const [showMissionTree, setShowMissionTree] = useState(false);
  const [showInbox, setShowInbox] = useState(false);
  const [showReconcileModal, setShowReconcileModal] = useState(false);
  const [currentTip, setCurrentTip] = useState<TipId | null>(null);
  const [attachmentPicker, setAttachmentPicker] = useState<AttachmentPicker | null>(null);
  const [hasNewTips, setHasNewTips] = useState(() => !hasSeenHint('new-ssh-attachments'));
  const [showCommandPalette, setShowCommandPalette] = useState(false);
  const [spawnParentId, setSpawnParentId] = useState<string | null | undefined>(undefined);
  const [editTargetNodeId, setEditTargetNodeId] = useState<string | null>(null);
  const [editMissionId, setEditMissionId] = useState<string | null>(null);
  const [deleteMissionId, setDeleteMissionId] = useState<string | null>(null);
  const [missionArchive, setMissionArchive] = useState<MissionArchiveTarget | null>(null);
  const [archiveTargetNodeId, setArchiveTargetNodeId] = useState<string | null>(null);
  const [restoreTargetArchive, setRestoreTargetArchive] = useState<ArchivedSessionItem | null>(
    null,
  );
  const [deleteTargetNodeId, setDeleteTargetNodeId] = useState<string | null>(null);
  const [deleteKillTerminal, setDeleteKillTerminal] = useState(true);
  const [deletingNode, setDeletingNode] = useState(false);
  const [mirrorNodeId, setMirrorNodeId] = useState<string | null>(null);

  // Live Daemon connection state (falls back to Demo only if never connected outside Desktop;
  // transient drops from a live Server enter 'reconnecting' and auto-recover without wiping terminals)
  const [daemonState, setDaemonState] = useState<DaemonConnectionState>('demo');
  const daemonConnected = daemonState === 'connected';
  const isLiveSession = daemonState !== 'demo';
  const [restartingDaemon, setRestartingDaemon] = useState(false);
  const [muhoUpdateStatus, setMuhoUpdateStatus] = useState<MuhoUpdateStatus | null>(null);
  const [hcUpdateCheck, setHcUpdateCheck] = useState<HcUpdateCheckResult | null>(null);
  const [harnessUpdateCheck, setHarnessUpdateCheck] = useState<HarnessUpdateCheckResult | null>(null);
  const [startingMuhoUpdate, setStartingMuhoUpdate] = useState(false);
  const [componentUpdateProgress, setComponentUpdateProgress] =
    useState<ComponentUpdateProgress | null>(null);
  const [componentUpdateSummary, setComponentUpdateSummary] =
    useState<ComponentUpdateSummary | null>(null);
  const [refreshingIdleSessions, setRefreshingIdleSessions] = useState(false);
  const [dismissedUpdateKeys, setDismissedUpdateKeys] = useState<Set<string>>(() => {
    try {
      if (typeof window === 'undefined') return new Set<string>();
      const raw = window.sessionStorage.getItem(DISMISSED_UPDATE_NOTICE_SESSION_KEY);
      if (!raw) return new Set<string>();
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return new Set<string>();
      return new Set(parsed.filter((item): item is string => typeof item === 'string'));
    } catch {
      return new Set<string>();
    }
  });
  const [ignoredComponentUpdate, setIgnoredComponentUpdate] = useState<string | null>(() => {
    try {
      if (typeof window === 'undefined') return null;
      return window.localStorage.getItem(IGNORED_COMPONENT_UPDATE_STORAGE_KEY);
    } catch {
      return null;
    }
  });
  const hasSystemUpdate = useMemo(() => {
    const muhoHas = Boolean(
      muhoUpdateStatus &&
        (muhoUpdateStatus.updateAvailable || muhoUpdateStatus.phase === 'ready_to_restart'),
    );
    const hcHas = Boolean(hcUpdateCheck && hcUpdateCheck.updateAvailable);
    const harnessHas = Boolean(
      harnessUpdateCheck &&
        (harnessUpdateCheck.updateAvailableCount > 0 || harnessUpdateCheck.staleNodeCount > 0),
    );
    return muhoHas || hcHas || harnessHas;
  }, [muhoUpdateStatus, hcUpdateCheck, harnessUpdateCheck]);
  const [daemonHealth, setDaemonHealth] = useState<DaemonHealthResult | null>(null);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [sessionRefreshTick, setSessionRefreshTick] = useState(0);
  const missionsRef = useRef<Mission[]>(missions);
  missionsRef.current = missions;
  const daemonStateRef = useRef<DaemonConnectionState>(daemonState);
  daemonStateRef.current = daemonState;
  const everConnectedRef = useRef<boolean>(false);
  const restartingDaemonRef = useRef<boolean>(restartingDaemon);
  restartingDaemonRef.current = restartingDaemon;
  const daemonConnectedRef = useRef<boolean>(daemonConnected);
  daemonConnectedRef.current = daemonConnected;
  const pendingRefreshes = useRef(new Map<string, symbol>());
  const missionListVersion = useRef(0);
  const missionSync = useRef<MissionSync | undefined>(undefined);
  const requestMissionSync = useRef<(id?: string) => void>(() => {});
  const archiveRequests = useRef(new Map<string, symbol>());
  const nodeOrderSaves = useRef(new Map<string, Promise<string[]>>());
  const nodeParentSaves = useRef(new Map<string, Promise<void>>());
  const daemonInstanceIdRef = useRef<string | null>(null);
  const optimisticSeenRef = useRef<Set<string>>(new Set());
  const ptyStateByNodeRef = useRef<Map<string, PtyPresentationState>>(new Map());
  const [ptyStateTick, setPtyStateTick] = useState(0);
  const focusedWorkingNodesRef = useRef<Set<string>>(new Set());
  const eligibleBeforeSwitchRef = useRef<{
    missionId: string;
    nodeId: string;
    completionId: string;
    legacyMode: boolean;
  } | null>(null);
  const autoAckTimerRef = useRef<{
    key: string;
    timerId: number;
  } | null>(null);
  const [windowFocusState, setWindowFocusState] = useState<{
    windowVisible: boolean;
    documentFocused: boolean;
    nativeFocused: boolean | null;
  }>(() => ({
    windowVisible: typeof document === 'undefined' ? true : document.visibilityState === 'visible',
    documentFocused: typeof document === 'undefined' ? true : document.hasFocus(),
    nativeFocused: null,
  }));

  // Diff comments & toasts
  const [diffComments, setDiffComments] = useState<DiffComment[]>([]);
  const [toasts, setToasts] = useState<ToastNotice[]>([]);
  const [gitSyncStatus, setGitSyncStatus] = useState<GitSyncStatusMap>({
    byNode: {},
    byMission: {},
  });
  const [gitSyncRefreshingMissionId, setGitSyncRefreshingMissionId] = useState<string | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', theme);
    if (isDarkTheme(theme)) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      window.localStorage.setItem('muho_theme_v1', theme);
    } catch {
      // Ignore storage errors
    }
    if (daemonConnected) {
      void daemonApi.setDisplayFacts(getXtermDisplayFacts(theme)).catch(() => {});
    }
  }, [theme, daemonConnected]);

  const activeMission: Mission | undefined =
    (missions.find((m) => m.id === activeMissionId) ?? missions[0]) as Mission | undefined;

  useEffect(() => {
    if (activeView !== 'console' || activeTab !== 'topology' || activePane === 'topology') return;
    if (!activeMission) return;
    if (!activeMission.nodes.some((n) => n.id === activePane)) return;
    const mid = activeMission.id;
    const nid = activePane;
    setRecentNodes((prev) => {
      if (prev[0]?.missionId === mid && prev[0]?.nodeId === nid) return prev;
      const filtered = prev.filter((item) => !(item.missionId === mid && item.nodeId === nid));
      return [{ missionId: mid, nodeId: nid }, ...filtered].slice(0, 12);
    });
  }, [activeView, activeTab, activePane, activeMission]);

  const closeAllOverlays = useCallback(() => {
    setRailOverlayOpen(false);
    setShowWizard(false);
    setShowMissionTree(false);
    setShowInbox(false);
    setShowReconcileModal(false);
    setShowCommandPalette(false);
    setRecentSwitcher(null);
    setCurrentTip(null);
    setSpawnParentId(undefined);
    setEditTargetNodeId(null);
    setEditMissionId(null);
    setDeleteMissionId(null);
    setMissionArchive(null);
    setArchiveTargetNodeId(null);
    setRestoreTargetArchive(null);
    setMirrorNodeId(null);
  }, []);

  // A Mission can disappear from the working list on another client, too.
  useEffect(() => {
    if (!daemonConnected || activeMissionId === (activeMission?.id ?? '')) return;
    setActiveMissionId(activeMission?.id ?? '');
    setOpenNodeTabs([]);
    setSelectedNodeId(activeMission?.nodes[0]?.id ?? '');
    setFilesJumpTarget(null);
    setSplitFilesJumpTarget(null);
    resetPaneTree();
    if (activeMissionId) {
      closeAllOverlays();
      setActiveView(view => view === 'console' ? 'overview' : view);
    }
  }, [daemonConnected, activeMissionId, activeMission, resetPaneTree, closeAllOverlays]);

  const openTips = useCallback((id: TipId) => {
    closeAllOverlays();
    setCurrentTip(id);
    rememberHint('new-ssh-attachments');
    setHasNewTips(false);
  }, [closeAllOverlays]);

  const handleOpenOnboardingWelcome = useCallback(() => {
    closeAllOverlays();
    setOnboardingStepIndex(0);
    setOnboardingPhase('welcome');
  }, [closeAllOverlays]);

  const handleStartOnboardingTour = useCallback(() => {
    closeAllOverlays();
    setOperatorDrawerOpen(false);
    setGlossaryDrawerOpen(false);
    if (preTourRailCollapsedRef.current === null) {
      preTourRailCollapsedRef.current = railCollapsed;
    }
    setRailCollapsed(false);
    setOnboardingStepIndex(0);
    setOnboardingPhase('tour');
  }, [closeAllOverlays, railCollapsed]);

  const handleSkipOrFinishOnboarding = useCallback(
    (options?: { openOperator?: boolean }) => {
      markOnboardingCompleted();
      setOnboardingPhase('idle');
      setOnboardingStepIndex(0);
      if (preTourRailCollapsedRef.current !== null) {
        setRailCollapsed(preTourRailCollapsedRef.current);
        preTourRailCollapsedRef.current = null;
      }
      if (options?.openOperator) {
        setOperatorDrawerOpen(false);
        setActiveView('operator');
      }
    },
    [],
  );

  // Auto-show animated Welcome Card once for brand-new users (0 Missions connected to live Server)
  useEffect(() => {
    if (autoOnboardingCheckedRef.current) return;
    if (initialConnecting || !daemonConnected) return;
    autoOnboardingCheckedRef.current = true;
    if (missions.length === 0 && !hasCompletedOnboarding()) {
      setOnboardingPhase('welcome');
    }
  }, [initialConnecting, daemonConnected, missions.length]);

  const pushToast = useCallback((toast: Omit<ToastNotice, 'id'>) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev, { ...toast, id }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4800);
  }, []);

  const updateMissionById = useCallback(
    (missionId: string, updater: (m: Mission) => Mission) => {
      setMissions((prev) => prev.map((m) => (m.id === missionId ? updater(m) : m)));
    },
    []
  );

  // Refresh a single Mission snapshot from the real Central Daemon (sequenced to prevent out-of-order overwrites)
  const refreshActiveMissionFromDaemon = useCallback(async (missionId: string) => {
    const request = Symbol();
    pendingRefreshes.current.set(missionId, request);
    const savingOrder = nodeOrderSaves.current.has(missionId);
    try {
      const { mission: latest, machines } = await daemonApi.getMission(missionId);
      if (pendingRefreshes.current.get(missionId) !== request) return;
      if (latest.daemonInstanceId && daemonInstanceIdRef.current !== latest.daemonInstanceId) {
        if (daemonInstanceIdRef.current !== null) {
          optimisticSeenRef.current.clear();
          focusedWorkingNodesRef.current.clear();
        }
        daemonInstanceIdRef.current = latest.daemonInstanceId;
      }
      const preserveOrder = savingOrder || nodeOrderSaves.current.has(missionId);
      const serverId = daemonHealth?.serverIdentity?.server_id ?? null;
      if (machines.length > 0) {
        setDaemonHealth((prev) => (prev ? { ...prev, machines } : prev));
      }
      setMissions((prev) => {
        const missionIdx = prev.findIndex((m) => m.id === missionId);
        if (missionIdx === -1) return [latest, ...prev];
        const m = prev[missionIdx];
        if (!m) return prev;
        // Retain local mirror data only for the binding that produced it.
        const oldNodes = new Map(m.nodes.map((n) => [n.id, n]));
        const nodes = preserveOrder ? orderNodes(latest.nodes, [...oldNodes.keys()]) : latest.nodes;
        const mergedMission: Mission = {
          ...latest,
          nodes: nodes.map((n) => {
            const old = oldNodes.get(n.id);
            const merged = mergeSnapshotNodeRuntime(
              old,
              n,
              optimisticSeenRef.current,
              serverId,
              missionId,
            );
            return {
              ...merged,
              diffs: merged.diffs ?? old?.diffs,
              sessionMirror: old && old.agent?.sessionId === merged.agent?.sessionId &&
                old.bindingVersion === merged.bindingVersion ? old.sessionMirror : merged.sessionMirror,
              terminalLines:
                merged.terminalLines.length > 0 ? merged.terminalLines : (old?.terminalLines ?? []),
            };
          }),
        };
        const stableMission = reconcileStableMission(m, mergedMission);
        if (stableMission === m) return prev;
        const next = prev.slice();
        next[missionIdx] = stableMission;
        return next;
      });
    } catch {
      // Ignore transient refresh failure
    } finally {
      if (pendingRefreshes.current.get(missionId) === request) pendingRefreshes.current.delete(missionId);
    }
  }, [daemonHealth?.serverIdentity?.server_id]);

  const syncMissionArchive = useCallback((id: string, archived: boolean) => {
    archiveRequests.current.delete(id);
    missionListVersion.current++;
    if (archived) {
      pendingRefreshes.current.delete(id);
      setMissions(prev => prev.filter(m => m.id !== id));
    } else {
      void refreshActiveMissionFromDaemon(id);
    }
  }, [refreshActiveMissionFromDaemon]);

  const ackNodeCompletion = useCallback(
    (missionId: string, nodeId: string, completionId: string, legacyMode = false) => {
      const serverId = daemonHealth?.serverIdentity?.server_id ?? null;
      const optKey = optimisticSeenKey(serverId, missionId, nodeId, completionId);
      if (optimisticSeenRef.current.has(optKey)) return;
      optimisticSeenRef.current.add(optKey);

      const expectedInstance = daemonInstanceIdRef.current;
      setMissions((prev) =>
        applyPartialNodeSeenToMissions(prev, missionId, nodeId, {
          completionId,
          seenCompletionId: completionId,
          daemonInstanceId: expectedInstance,
        }).missions,
      );

      if (legacyMode) return;

      void daemonApi
        .markNodeSeen(missionId, nodeId, completionId)
        .then((res) => {
          if (res.stale) {
            optimisticSeenRef.current.delete(optKey);
            void refreshActiveMissionFromDaemon(missionId);
          } else if (res.ok && res.seenCompletionId === completionId) {
            setMissions((prev) =>
              applyPartialNodeSeenToMissions(prev, missionId, nodeId, {
                completionId,
                seenCompletionId: completionId,
                daemonInstanceId: res.daemonInstanceId ?? expectedInstance,
              }).missions,
            );
          }
        })
        .catch(() => {
          optimisticSeenRef.current.delete(optKey);
          setMissions((prev) =>
            prev.map((m) => {
              if (m.id !== missionId) return m;
              return {
                ...m,
                nodes: m.nodes.map((n) =>
                  n.id === nodeId &&
                  n.completionId === completionId &&
                  n.seenCompletionId === completionId
                    ? { ...n, seenCompletionId: null }
                    : n,
                ),
              };
            }),
          );
        });
    },
    [daemonHealth?.serverIdentity?.server_id, refreshActiveMissionFromDaemon],
  );

  // Connect / reconnect to local Central Daemon (auto-exchanges ?bootstrap=<code> for HttpOnly cookie)
  const connectToDaemon = useCallback(
    async (silent = false, manualBootstrapCode?: string) => {
      let urlBootstrapFailed = false;
      try {
        const params = new URLSearchParams(window.location.search);
        const urlBootCode = params.get('bootstrap');
        const bootCode = manualBootstrapCode ?? urlBootCode;
        if (bootCode) {
          const ok = await daemonApi.exchangeBootstrap(bootCode);
          if (!ok) {
            if (manualBootstrapCode) {
              throw new Error(tr('一次性登录码无效或已过期，请从 `muho serve` 输出重新复制'));
            }
            urlBootstrapFailed = true;
          }
          if (params.has('bootstrap')) {
            params.delete('bootstrap');
            const cleanUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}${window.location.hash}`;
            window.history.replaceState({}, '', cleanUrl);
          }
        }

        const health = await daemonApi.checkHealth();
        if (!health.ok) throw new Error('Daemon unhealthy');
        const wasReconnecting = daemonStateRef.current === 'reconnecting';
        setRuntimeServerDisplayName(health.serverIdentity?.display_name ?? null);
        const initial = await daemonApi.syncMissions();
        missionListVersion.current++;
        missionSync.current = initial;
        const previous = daemonConnectedRef.current || everConnectedRef.current ? missionsRef.current : [];
        const liveMissions = initial.snapshots.map((snap) =>
          mapDaemonSnapshotToMission(snap, previous.find((m) => m.id === snap.mission.id)),
        );
        everConnectedRef.current = true;
        daemonStateRef.current = 'connected';
        daemonConnectedRef.current = true;
        setDaemonHealth(health);
        setDaemonState('connected');
        const firstMission = liveMissions[0];
        if (firstMission) {
          setMissions(liveMissions);
          setActiveMissionId((prevId) =>
            liveMissions.some((m) => m.id === prevId) ? prevId : firstMission.id
          );
          setSelectedNodeId((prevNode) => {
            const m = liveMissions.find((x) => x.id === activeMissionId) ?? firstMission;
            return m.nodes.some((n) => n.id === prevNode) ? prevNode : (m.nodes[0]?.id ?? '');
          });
        } else {
          setMissions([]);
          setActiveMissionId('');
          setSelectedNodeId('');
          setFilesJumpTarget(null);
          setSplitFilesJumpTarget(null);
          setOpenNodeTabs([]);
          resetPaneTree({ kind: 'topology' });
          setActiveView('overview');
        }
        if (wasReconnecting) {
          dispatchDaemonReconnectedEvent();
        }
        if (!silent || (wasReconnecting && !restartingDaemonRef.current)) {
          const remoteSrvName =
            getCachedDesktopBridge()?.activeServerName ?? health.serverIdentity?.display_name;
          pushToast({
            tone: 'success',
            title: wasReconnecting
              ? isRemoteServerContext()
                ? tr('已重新连接远端 Muho Server{0}', remoteSrvName ? ` (${remoteSrvName})` : '')
                : tr('已重新连接本机 Muho Server')
              : isRemoteServerContext()
                ? tr('已连接远端 Muho Server{0}', remoteSrvName ? ` (${remoteSrvName})` : '')
                : tr('已连接本机 Muho Server'),
            description: tr('hc-core {0} · 共加载 {1} 个 Mission', health.hc?.version ?? 'online', liveMissions.length),
          });
        }
      } catch (err) {
        const nextState = resolveConnectionFailureState({
          everConnected: everConnectedRef.current,
          isDesktop: isTauriDesktop(),
          isAuthRejected: isAuthRejectionError(err),
        });
        daemonStateRef.current = nextState;
        daemonConnectedRef.current = false;
        setDaemonState(nextState);
        if (nextState !== 'reconnecting') {
          setDaemonHealth(null);
          setRuntimeServerDisplayName(null);
        }
        if (urlBootstrapFailed) {
          pushToast({
            tone: 'warning',
            title: tr('一次性登录链接已过期或无效'),
            description: tr('请重新从终端 `muho serve` 输出复制最新链接，或点击左下角粘贴登录码'),
          });
        } else if (!silent) {
          if (nextState === 'reconnecting') {
            pushToast({
              tone: 'info',
              title: tr('暂时无法连接 Muho Server，正在后台自动重连…'),
              description:
                err instanceof Error ? err.message : tr('服务端恢复后将自动重连并恢复终端'),
            });
          } else if (nextState === 'revoked') {
            pushToast({
              tone: 'warning',
              title: tr('客户端认证已失效'),
              description:
                manualBootstrapCode && err instanceof Error
                  ? err.message
                  : tr('请重新配对或粘贴新的一次性登录码'),
            });
          } else {
            pushToast({
              tone: 'info',
              title: manualBootstrapCode
                ? tr('连接 Muho Server 失败')
                : tr('未检测到本机 Muho Server，保持 Demo 模式'),
              description:
                manualBootstrapCode && err instanceof Error
                  ? err.message
                  : tr('在终端运行 `muho serve` 并通过打印的一键登录链接访问即可接入真实环境'),
            });
          }
        }
      } finally {
        setInitialConnecting(false);
      }
    },
    [activeMissionId, pushToast]
  );

  const handleRestartDaemon = useCallback(async () => {
    if (restartingDaemon) return;
    setRestartingDaemon(true);
    pushToast({
      tone: 'info',
      title: tr('正在重启 Muho Server…'),
      description: tr('运行中的 hc 终端与 Agent 会话不会中断，重启完成后将自动重连'),
    });
    try {
      const prevInfo = await daemonApi.getSystemInfo().catch(() => null);
      const res = await daemonApi.restartDaemon('ui_requested');
      const deadline = Date.now() + 20_000;
      let reconnected = false;
      while (Date.now() < deadline) {
        await new Promise((r) => window.setTimeout(r, 400));
        try {
          const health = await daemonApi.checkHealth();
          if (
            health.ok &&
            (!health.daemon ||
              health.daemon.pid !== res.oldPid ||
              health.daemon.startedAt !== res.oldStartedAt)
          ) {
            reconnected = true;
            break;
          }
        } catch {
          // Daemon still restarting
        }
      }
      if (reconnected) {
        const nextInfo = await daemonApi.getSystemInfo().catch(() => null);
        const versionChanged = Boolean(
          prevInfo &&
            nextInfo &&
            (prevInfo.version !== nextInfo.version ||
              prevInfo.commitSha !== nextInfo.commitSha ||
              prevInfo.buildTime !== nextInfo.buildTime),
        );
        if (versionChanged && typeof window !== 'undefined') {
          window.location.reload();
          return;
        }
        await connectToDaemon(true);
        pushToast({
          tone: 'success',
          title: tr('Muho Server 已重启并重新连接'),
        });
      } else {
        pushToast({
          tone: 'warning',
          title: tr('等待 Muho Server 重启超时'),
          description: tr('请检查后台服务状态后点击左下角刷新重连'),
        });
      }
    } catch (err) {
      pushToast({
        tone: 'warning',
        title: tr('重启 Muho Server 失败'),
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRestartingDaemon(false);
    }
  }, [restartingDaemon, connectToDaemon, pushToast]);

  // Auto-detect Central Daemon on startup
  useEffect(() => {
    void connectToDaemon(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Background auto-reconnect when a live Server connection drops transiently (e.g. daemon restart / SSH blip)
  useEffect(() => {
    if (daemonState !== 'reconnecting') return;
    let cancelled = false;
    let timer: number | null = null;
    let inFlight = false;
    let attempt = 0;

    const clearTimer = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };

    const scheduleNext = () => {
      if (cancelled) return;
      clearTimer();
      const delayMs = nextReconnectDelayMs(attempt);
      timer = window.setTimeout(() => {
        timer = null;
        void probe();
      }, delayMs);
    };

    const probe = async () => {
      if (cancelled || inFlight) return;
      if (document.visibilityState === 'hidden') {
        scheduleNext();
        return;
      }
      inFlight = true;
      try {
        const health = await daemonApi.checkHealth();
        if (cancelled) return;
        if (health.ok) {
          await connectToDaemon(true);
          if (!cancelled && daemonStateRef.current === 'reconnecting') {
            attempt += 1;
            scheduleNext();
          }
          return;
        }
        attempt += 1;
        scheduleNext();
      } catch (err) {
        if (cancelled) return;
        if (isAuthRejectionError(err)) {
          daemonStateRef.current = 'revoked';
          daemonConnectedRef.current = false;
          setDaemonState('revoked');
          setDaemonHealth(null);
          pushToast({
            tone: 'warning',
            title: tr('客户端认证已失效'),
            description: tr('当前令牌已被远端 Server 拒绝或吊销，请重新配对或输入新登录码'),
          });
          return;
        }
        attempt += 1;
        scheduleNext();
      } finally {
        inFlight = false;
      }
    };

    const triggerImmediate = () => {
      if (cancelled || document.visibilityState === 'hidden') return;
      clearTimer();
      void probe();
    };

    scheduleNext();
    window.addEventListener('online', triggerImmediate);
    document.addEventListener('visibilitychange', triggerImmediate);

    return () => {
      cancelled = true;
      clearTimer();
      window.removeEventListener('online', triggerImmediate);
      document.removeEventListener('visibilitychange', triggerImmediate);
    };
  }, [daemonState, connectToDaemon, pushToast]);

  // Quietly probe cached update status to drive Settings badge and lightweight corner notice
  const isMuhoUpdateActivePhase = (phase: MuhoUpdateStatus['phase'] | undefined) =>
    phase === 'checking' ||
    phase === 'downloading' ||
    phase === 'verifying' ||
    phase === 'installing' ||
    phase === 'ready_to_restart';

  const refreshCachedUpdateStatus = useCallback(async (allowAutoCheck: boolean) => {
    try {
      const [muhoUpd, hcUpd, harnessUpd] = await Promise.all([
        daemonApi.getMuhoUpdateStatus().catch(() => null),
        daemonApi.checkHcUpdates(false).catch(() => null),
        daemonApi.checkHarnessUpdates(false).catch(() => null),
      ]);
      if (muhoUpd) setMuhoUpdateStatus(muhoUpd);
      if (hcUpd) setHcUpdateCheck(hcUpd);
      if (harnessUpd) setHarnessUpdateCheck(harnessUpd);
      if (
        allowAutoCheck &&
        muhoUpd?.config?.autoCheck &&
        !isMuhoUpdateActivePhase(muhoUpd.phase)
      ) {
        const checked = await daemonApi.checkMuhoUpdate(false).catch(() => null);
        if (checked) setMuhoUpdateStatus(checked);
      }
    } catch {
      // Ignore background probe failures
    }
  }, []);

  useEffect(() => {
    if (!daemonConnected) {
      setMuhoUpdateStatus(null);
      setHcUpdateCheck(null);
      setHarnessUpdateCheck(null);
      setComponentUpdateProgress(null);
      setComponentUpdateSummary(null);
      return;
    }
    let cancelled = false;
    let lastVisibleCheckAt = Date.now();
    const runProbe = async () => {
      try {
        const [muhoUpd, hcUpd, harnessUpd] = await Promise.all([
          daemonApi.getMuhoUpdateStatus().catch(() => null),
          daemonApi.checkHcUpdates(false).catch(() => null),
          daemonApi.checkHarnessUpdates(false).catch(() => null),
        ]);
        if (cancelled) return;
        if (muhoUpd) setMuhoUpdateStatus(muhoUpd);
        if (hcUpd) setHcUpdateCheck(hcUpd);
        if (harnessUpd) setHarnessUpdateCheck(harnessUpd);
        if (
          muhoUpd?.config?.autoCheck &&
          !isMuhoUpdateActivePhase(muhoUpd.phase)
        ) {
          const checked = await daemonApi.checkMuhoUpdate(false).catch(() => null);
          if (!cancelled && checked) setMuhoUpdateStatus(checked);
        }
      } catch {
        // Ignore background probe failures
      }
    };
    void runProbe();

    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastVisibleCheckAt < 5 * 60 * 1000) return;
      lastVisibleCheckAt = now;
      void runProbe();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [daemonConnected]);

  const prevMuhoUpdatePhaseRef = useRef<MuhoUpdateStatus['phase'] | null>(null);
  useEffect(() => {
    const prev = prevMuhoUpdatePhaseRef.current;
    const curr = muhoUpdateStatus?.phase ?? null;
    prevMuhoUpdatePhaseRef.current = curr;
    const wasInstalling =
      prev === 'downloading' || prev === 'verifying' || prev === 'installing';
    if (
      wasInstalling &&
      curr === 'error' &&
      !(activeView === 'settings' && settingsSection === 'system')
    ) {
      pushToast({
        tone: 'warning',
        title: tr('Muho 更新失败'),
        description: muhoUpdateStatus?.error ?? undefined,
        actionLabel: tr('查看详情'),
        onAction: () => {
          if (activeView !== 'settings') {
            setPrevNonSettingsView(activeView);
          }
          setSettingsSection('system');
          setActiveView('settings');
        },
      });
    }
  }, [muhoUpdateStatus?.phase, muhoUpdateStatus?.error, activeView, settingsSection, pushToast]);

  const prevActiveViewForUpdatesRef = useRef(activeView);
  useEffect(() => {
    const prev = prevActiveViewForUpdatesRef.current;
    prevActiveViewForUpdatesRef.current = activeView;
    if (daemonConnected && prev === 'settings' && activeView !== 'settings') {
      void refreshCachedUpdateStatus(false);
    }
  }, [activeView, daemonConnected, refreshCachedUpdateStatus]);

  const handleDismissUpdateNotice = useCallback((key: string) => {
    setDismissedUpdateKeys((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      try {
        window.sessionStorage.setItem(
          DISMISSED_UPDATE_NOTICE_SESSION_KEY,
          JSON.stringify(Array.from(next)),
        );
      } catch {
        // Ignore storage errors in private browsing
      }
      return next;
    });
  }, []);

  const handleIgnoreComponentUpdates = useCallback((fingerprint: string) => {
    setIgnoredComponentUpdate(fingerprint);
    try {
      window.localStorage.setItem(IGNORED_COMPONENT_UPDATE_STORAGE_KEY, fingerprint);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const handleStartMuhoUpdateFromNotice = useCallback(
    async (version: string) => {
      if (!daemonConnected || startingMuhoUpdate) return;
      setStartingMuhoUpdate(true);
      try {
        const next = await daemonApi.applyMuhoUpdate(version);
        setMuhoUpdateStatus(next);
      } catch (err) {
        pushToast({
          tone: 'warning',
          title: tr('启动 Muho 更新失败'),
          description: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setStartingMuhoUpdate(false);
      }
    },
    [daemonConnected, startingMuhoUpdate, pushToast],
  );

  const handleSkipMuhoVersionFromNotice = useCallback(
    async (version: string) => {
      if (!daemonConnected) return;
      handleDismissUpdateNotice(`muho:${version}`);
      try {
        const next = await daemonApi.updateMuhoUpdateConfig({ skippedVersion: version });
        setMuhoUpdateStatus(next);
        pushToast({
          tone: 'info',
          title: tr('已跳过 Muho v{0}', version),
          description: tr('后续发现更新版本时将再次提醒'),
        });
      } catch {
        // Already dismissed for current session
      }
    },
    [daemonConnected, handleDismissUpdateNotice, pushToast],
  );

  const handleStartComponentUpdatesFromNotice = useCallback(
    async (notice: ComponentAvailableNotice) => {
      if (!daemonConnected || componentUpdateProgress?.active) return;
      type UpdateTask =
        | { kind: 'hc'; label: string }
        | { kind: 'harness'; client: HarnessClient; label: string };
      const tasks: UpdateTask[] = [];
      if (notice.hc) {
        tasks.push({ kind: 'hc', label: 'hc-core' });
      }
      for (const h of notice.harnesses) {
        if (h.canAutoUpdate) {
          tasks.push({ kind: 'harness', client: h.client, label: h.displayName });
        }
      }
      if (tasks.length === 0) return;

      setComponentUpdateSummary(null);
      // Clear any previous dismissal of the updating key so progress shows cleanly
      setDismissedUpdateKeys((prev) => {
        const updatingKey = `components-updating:${tasks.length}`;
        if (!prev.has(updatingKey)) return prev;
        const next = new Set(prev);
        next.delete(updatingKey);
        return next;
      });

      const updatedLabels: string[] = [];
      const failedLabels: string[] = [];
      const updatedHarnessClients = new Set<HarnessClient>();
      let completed = 0;

      for (const task of tasks) {
        setComponentUpdateProgress({
          active: true,
          total: tasks.length,
          completed,
          currentLabel: task.label,
        });
        try {
          if (task.kind === 'hc') {
            const res = await daemonApi.updateHcLocal({ syncRemotes: false });
            updatedLabels.push(
              res.currentVersion ? `hc-core ${res.currentVersion}` : 'hc-core',
            );
          } else {
            const res = await daemonApi.updateLocalHarness(task.client);
            if (res.ok) {
              updatedHarnessClients.add(task.client);
              updatedLabels.push(
                res.currentVersion ? `${task.label} v${res.currentVersion}` : task.label,
              );
            } else {
              failedLabels.push(task.label);
            }
          }
        } catch {
          failedLabels.push(task.label);
        }
        completed += 1;
      }

      setComponentUpdateProgress(null);

      // Refresh cached component statuses to collect exact post-update stale sessions
      const [freshHc, freshHarness] = await Promise.all([
        daemonApi.checkHcUpdates(false).catch(() => null),
        daemonApi.checkHarnessUpdates(false).catch(() => null),
      ]);
      if (freshHc) setHcUpdateCheck(freshHc);
      if (freshHarness) setHarnessUpdateCheck(freshHarness);

      const idleStaleClientSet = new Set<HarnessClient>();
      let idleStaleCount = 0;
      let workingStaleCount = 0;

      for (const entry of freshHarness?.harnesses ?? []) {
        if (!updatedHarnessClients.has(entry.client)) continue;
        for (const sn of entry.staleNodes ?? []) {
          if (sn.status === 'working') {
            workingStaleCount += 1;
          } else {
            idleStaleCount += 1;
            idleStaleClientSet.add(entry.client);
          }
        }
      }

      if (failedLabels.length > 0) {
        pushToast({
          tone: 'warning',
          title:
            updatedLabels.length > 0 ? tr('部分组件更新失败') : tr('组件更新失败'),
          description: failedLabels.join(' · '),
          actionLabel: tr('查看详情'),
          onAction: () => {
            if (activeView !== 'settings') {
              setPrevNonSettingsView(activeView);
            }
            setSettingsSection('system');
            setActiveView('settings');
          },
        });
      }

      if (idleStaleCount > 0 || workingStaleCount > 0) {
        setComponentUpdateSummary({
          id: `${Date.now()}`,
          updatedLabels,
          failedLabels,
          idleStaleClients: Array.from(idleStaleClientSet),
          idleStaleCount,
          workingStaleCount,
        });
      } else if (updatedLabels.length > 0) {
        pushToast({
          tone: 'success',
          title: tr('组件更新完成'),
          description: updatedLabels.join(' · '),
        });
      }
    },
    [daemonConnected, componentUpdateProgress?.active, activeView, pushToast],
  );

  const handleRestartIdleSessionsFromNotice = useCallback(
    async (summary: ComponentUpdateSummary) => {
      if (!daemonConnected || refreshingIdleSessions) return;
      setRefreshingIdleSessions(true);
      let totalRefreshed = 0;
      let totalFailed = 0;
      try {
        for (const client of summary.idleStaleClients) {
          try {
            const res = await daemonApi.refreshStaleHarnessNodes(client, {
              includeWorking: false,
            });
            totalRefreshed += res.refreshed;
            totalFailed += res.failed;
          } catch {
            totalFailed += 1;
          }
        }
        const freshHarness = await daemonApi.checkHarnessUpdates(false).catch(() => null);
        if (freshHarness) setHarnessUpdateCheck(freshHarness);
        setComponentUpdateSummary(null);

        if (totalFailed > 0) {
          pushToast({
            tone: 'warning',
            title: tr('部分旧会话重启失败'),
            description: tr('成功 {0} 个，失败 {1} 个', totalRefreshed, totalFailed),
          });
        } else if (totalRefreshed > 0) {
          pushToast({
            tone: 'success',
            title: tr('已重启 {0} 个空闲旧会话', totalRefreshed),
            description: tr('原会话上下文已无损恢复，新版本已生效'),
          });
        } else {
          pushToast({
            tone: 'info',
            title: tr('当前没有需要重启的空闲旧会话'),
          });
        }
      } finally {
        setRefreshingIdleSessions(false);
      }
    },
    [daemonConnected, refreshingIdleSessions, pushToast],
  );

  const activeUpdateNotice = useMemo(() => {
    if (!daemonConnected) return null;
    if (activeView === 'settings' && settingsSection === 'system') return null;
    if (onboardingPhase !== 'idle') return null;
    return resolveUpdateNotice({
      muhoUpdate: muhoUpdateStatus,
      hcUpdate: hcUpdateCheck,
      harnessUpdate: harnessUpdateCheck,
      componentUpdateProgress,
      componentUpdateSummary,
      dismissedKeys: dismissedUpdateKeys,
      ignoredComponentFingerprint: ignoredComponentUpdate,
    });
  }, [
    daemonConnected,
    activeView,
    settingsSection,
    onboardingPhase,
    muhoUpdateStatus,
    hcUpdateCheck,
    harnessUpdateCheck,
    componentUpdateProgress,
    componentUpdateSummary,
    dismissedUpdateKeys,
    ignoredComponentUpdate,
  ]);

  // The active Mission has its own socket. Batch other Missions' invalidations
  // and periodically repair missed events, including after sleep or reconnect.
  useEffect(() => {
    if (!daemonConnected) return;
    let cancelled = false;
    let inFlight = false;
    let dirty = false;
    let pending: number | undefined;
    const schedule = (id?: string) => {
      if (cancelled || id === activeMissionId || document.hidden) return;
      dirty = true;
      if (pending === undefined && !inFlight) pending = window.setTimeout(poll, 750);
    };
    const poll = async () => {
      window.clearTimeout(pending);
      pending = undefined;
      if (cancelled || inFlight || document.visibilityState === 'hidden') return;
      inFlight = true;
      dirty = false;
      try {
        const savingOrder = new Set(nodeOrderSaves.current.keys());
        const version = missionListVersion.current;
        const base = missionSync.current;
        const result = await daemonApi.syncMissions(base);
        if (cancelled || version !== missionListVersion.current) return;
        missionSync.current = result;
        if (result.cursor && result.cursor === base?.cursor &&
            result.snapshots.length === missionsRef.current.length &&
            result.snapshots.every((snap, i) => snap.mission.id === missionsRef.current[i]?.id)) return;
        const existing = new Map(missionsRef.current.map((m) => [m.id, m]));
        const latest = result.snapshots.map((snap, index) => {
          const current = existing.get(snap.mission.id);
          if (current && snap === base?.snapshots[index]) return current;
          return mapDaemonSnapshotToMission(snap, current);
        });
        for (const id of nodeOrderSaves.current.keys()) savingOrder.add(id);
        const serverId = daemonHealth?.serverIdentity?.server_id ?? null;
        setMissions((prev) =>
          mergePolledMissions(prev, latest, {
            activeMissionId,
            savingOrder,
            optimisticSeenIds: optimisticSeenRef.current,
            serverId,
          }),
        );
      } catch {
        // Ignore transient polling failures
      } finally {
        inFlight = false;
        if (dirty) schedule();
      }
    };
    requestMissionSync.current = schedule;
    const onVisible = () => { if (!document.hidden) schedule(); };
    document.addEventListener('visibilitychange', onVisible);
    const timer = window.setInterval(poll, missionSync.current?.cursor ? 30_000 : 5000);
    return () => {
      cancelled = true;
      window.clearTimeout(pending);
      document.removeEventListener('visibilitychange', onVisible);
      window.clearInterval(timer);
    };
  }, [daemonConnected, activeMissionId, daemonHealth?.serverIdentity?.server_id]);

  // Poll git behind-remote status across Mission workspaces for sidebar indicators
  const missionNodeFingerprint = JSON.stringify(missions.map((mission) => [
    mission.id,
    mission.nodes.map((node) => [node.id, node.hc.machine, node.workspace.effectivePath || node.workspace.path]),
  ]));

  useEffect(() => {
    if (!daemonConnected || gitSyncRefreshingMissionId) return;
    let cancelled = false;
    const pollGit = async () => {
      if (document.visibilityState === 'hidden') return;
      try {
        const res = await daemonApi.getGitSyncStatus();
        if (!cancelled && res) {
          setGitSyncStatus({
            byNode: res.byNode ?? {},
            byMission: res.byMission ?? {},
          });
        }
      } catch {
        // Ignore transient git polling failures
      }
    };
    void pollGit();
    const timer = window.setInterval(() => void pollGit(), 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [daemonConnected, missionNodeFingerprint, gitSyncRefreshingMissionId]);

  const handleRefreshGitSync = useCallback(async (missionId: string) => {
    if (!daemonConnected || gitSyncRefreshingMissionId) return;
    setGitSyncRefreshingMissionId(missionId);
    try {
      const res = await daemonApi.getGitSyncStatus({ missionId, fetch: true });
      setGitSyncStatus((prev) => {
        const nextByNode: GitSyncStatusMap['byNode'] = {};
        const prefix = `${missionId}:`;
        for (const [k, v] of Object.entries(prev?.byNode ?? {})) {
          if (!k.startsWith(prefix)) nextByNode[k] = v;
        }
        Object.assign(nextByNode, res?.byNode ?? {});
        const nextByMission = { ...(prev?.byMission ?? {}) };
        if (res?.byMission?.[missionId]) {
          nextByMission[missionId] = res.byMission[missionId];
        } else {
          delete nextByMission[missionId];
        }
        return { byNode: nextByNode, byMission: nextByMission };
      });
    } catch {
      pushToast({ tone: 'warning', title: tr('Git 状态刷新失败，仍显示上次结果') });
    } finally {
      setGitSyncRefreshingMissionId((cur) => (cur === missionId ? null : cur));
    }
  }, [daemonConnected, gitSyncRefreshingMissionId, pushToast]);

  const activeIdRef = useRef(activeMission?.id);
  activeIdRef.current = activeMission?.id;
  const receiveNodeStatus = useCallback((missionId: string, nodeId: string, event: MissionEvent) => {
    const reconcileState: ReconcileState = event.state === 'live' ? 'synced' : 'stopped';
    const payload: WsNodeStatusPayload = {
      hcAddress: event.hcAddress,
      status: mapHcStatusToNodeStatus(event.hcStatus ?? null, reconcileState),
      reconcileState,
      statusReason: event.hcStatusDetail?.msg,
      agentLost: event.agentLost,
      agentLostReason: event.agentLostReason,
      turn: event.turn,
      completionId: event.completionId,
      seenCompletionId: event.seenCompletionId,
      statusVersion: event.statusVersion,
      daemonInstanceId: event.daemonInstanceId,
    };
    const serverId = daemonHealth?.serverIdentity?.server_id ?? null;
    setMissions((prev) => applyWsNodeStatusToMissions(
      prev, missionId, nodeId, payload, optimisticSeenRef.current, serverId,
    ));
  }, [daemonHealth?.serverIdentity?.server_id]);

  // Subscribe to real-time `/ws/missions/:id/events` when connected to live Daemon (debounced + backoff)
  useEffect(() => {
    if (!daemonConnected || !activeMission?.id) return;
    let closed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let debounceTimer: number | null = null;
    let retryCount = 0;

    // Non-starving throttle: never reset an already-pending refresh timer under event bursts
    const scheduleRefresh = () => {
      if (debounceTimer !== null) return;
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        void refreshActiveMissionFromDaemon(activeMission.id);
      }, 120);
    };

    const openWs = () => {
      if (closed) return;
      ws = new WebSocket(
        buildWebSocketUrl(`/ws/missions/${encodeURIComponent(activeMission.id)}/events`)
      );
      ws.onopen = () => {
        const wasRetrying = retryCount > 0;
        retryCount = 0;
        if (wasRetrying) {
          void refreshActiveMissionFromDaemon(activeMission.id);
          dispatchDaemonReconnectedEvent();
        }
      };
      ws.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(String(ev.data)) as MissionEvent;
          if (parsed.type === 'connected') {
            if (parsed.daemonInstanceId && daemonInstanceIdRef.current !== parsed.daemonInstanceId) {
              const changed = daemonInstanceIdRef.current !== null;
              daemonInstanceIdRef.current = parsed.daemonInstanceId;
              if (changed) {
                optimisticSeenRef.current.clear();
                focusedWorkingNodesRef.current.clear();
                void refreshActiveMissionFromDaemon(activeMission.id);
              }
            }
            return;
          }
          if (parsed.type === 'node.seen' && parsed.nodeId && parsed.completionId && parsed.seenCompletionId) {
            const targetId = parsed.nodeId;
            const cid = parsed.completionId;
            const scid = parsed.seenCompletionId;
            let matchedAny = false;
            setMissions((prev) => {
              const res = applyPartialNodeSeenToMissions(prev, activeMission.id, targetId, {
                completionId: cid,
                seenCompletionId: scid,
                daemonInstanceId: parsed.daemonInstanceId ?? null,
              });
              matchedAny = res.matched;
              return res.missions;
            });
            if (!matchedAny) scheduleRefresh();
            return;
          }
          if (parsed.type === 'node.status' && parsed.nodeId) {
            receiveNodeStatus(activeMission.id, parsed.nodeId, parsed);
            return;
          }
        } catch {
          // Non-JSON event still triggers refresh
        }
        // Includes session.bound. Reload the ID, state and version together from the snapshot.
        scheduleRefresh();
      };
      ws.onclose = (ev) => {
        if (closed) return;
        if (ev.code === 4001) {
          closed = true;
          if (daemonConnectedRef.current || daemonStateRef.current === 'reconnecting') {
            daemonStateRef.current = 'revoked';
            daemonConnectedRef.current = false;
            setDaemonState('revoked');
            setDaemonHealth(null);
            pushToast({
              tone: 'warning',
              title: tr('客户端令牌已被远端 Server 吊销'),
              description: ev.reason || tr('连接已终止，请重新配对或切换至其他 Muho Server'),
            });
          }
          return;
        }
        retryCount += 1;
        if (retryCount >= 4) {
          void daemonApi.checkHealth().catch((err) => {
            if (closed) return;
            const nextState = resolveConnectionFailureState({
              everConnected: everConnectedRef.current,
              isDesktop: isTauriDesktop(),
              isAuthRejected: isAuthRejectionError(err),
            });
            daemonStateRef.current = nextState;
            daemonConnectedRef.current = false;
            setDaemonState(nextState);
            if (nextState !== 'reconnecting') {
              setDaemonHealth(null);
            }
          });
        }
        const delayMs = Math.min(8000, 1000 * 2 ** Math.min(retryCount - 1, 3));
        reconnectTimer = window.setTimeout(openWs, delayMs);
      };
    };
    openWs();

    return () => {
      closed = true;
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [daemonConnected, activeMission?.id, refreshActiveMissionFromDaemon, pushToast, receiveNodeStatus]);

  // Persistent `/ws/system/events` bridge for native Tauri Desktop notifications (click-to-jump to Mission/Node)
  const [desktopBridge, setDesktopBridge] = useState<DesktopBridgeInfo | null>(() =>
    getCachedDesktopBridge(),
  );
  const handleRelaunchAfterUpdateFromNotice = useCallback(async () => {
    const isRemote = desktopBridge ? Boolean(desktopBridge.isRemoteServer) : isRemoteServerContext();
    if (muhoUpdateStatus?.runtimeMode === 'desktop_sidecar' && !isRemote) {
      const tauriInvoke = (
        window as Window & {
          __TAURI_INTERNALS__?: {
            invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
          };
        }
      ).__TAURI_INTERNALS__?.invoke;
      if (tauriInvoke) {
        try {
          await tauriInvoke('relaunch_desktop_app');
          return;
        } catch (err) {
          pushToast({
            tone: 'warning',
            title: tr('重启桌面端失败'),
            description: err instanceof Error ? err.message : String(err),
          });
          return;
        }
      }
    }
    await handleRestartDaemon();
    await refreshCachedUpdateStatus(false);
  }, [desktopBridge, muhoUpdateStatus?.runtimeMode, handleRestartDaemon, refreshCachedUpdateStatus, pushToast]);
  const [bridgeResolved, setBridgeResolved] = useState<boolean>(
    () => !isTauriDesktop() || getCachedDesktopBridge() !== null,
  );
  useEffect(() => {
    let cancelled = false;
    void fetchDesktopBridgeInfo()
      .then((info) => {
        if (!cancelled && info) setDesktopBridge(info);
      })
      .finally(() => {
        if (!cancelled) setBridgeResolved(true);
      });
    const onBridgeReady = (ev: Event) => {
      const detail = (ev as CustomEvent<DesktopBridgeInfo>).detail;
      if (detail) {
        setDesktopBridge(detail);
        setBridgeResolved(true);
      }
    };
    window.addEventListener('muho:bridge-ready', onBridgeReady);
    return () => {
      cancelled = true;
      window.removeEventListener('muho:bridge-ready', onBridgeReady);
    };
  }, []);

  const rustOwnsNativeNotif = Boolean(
    desktopBridge?.capabilities?.includes('native_notifications_owned'),
  );
  const [desktopNativeNotifReady, setDesktopNativeNotifReady] = useState<boolean | null>(null);
  const [systemSocket, setSystemSocket] = useState<WebSocket | null>(null);
  useEffect(() => {
    // Gate notification probing on `bridgeResolved` so Tauri WebView never races ahead of Rust IPC
    // and opens a duplicate `?desktop_notify=1` socket (ADR-0010 P1-6).
    if (!bridgeResolved) return;
    let cancelled = false;
    if (rustOwnsNativeNotif) {
      // ADR-0010 P1-6: Tauri main process is the SOLE native notification watcher; avoid duplicate banners
      setDesktopNativeNotifReady(false);
      return;
    }
    const tauriInvoke = (
      window as Window & {
        __TAURI_INTERNALS__?: {
          invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
        };
      }
    ).__TAURI_INTERNALS__?.invoke;
    if (!tauriInvoke) {
      setDesktopNativeNotifReady(false);
      return;
    }
    void tauriInvoke<{ available?: boolean }>('desktop_notification_status')
      .then((res) => {
        if (!cancelled) setDesktopNativeNotifReady(Boolean(res?.available));
      })
      .catch(() => {
        if (!cancelled) setDesktopNativeNotifReady(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bridgeResolved, rustOwnsNativeNotif]);

  useEffect(() => {
    if (!daemonConnected || !bridgeResolved || desktopNativeNotifReady === null) return;
    let closed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let retryCount = 0;

    const openSystemWs = () => {
      if (closed) return;
      const query = desktopNativeNotifReady ? '?desktop_notify=1' : '';
      ws = new WebSocket(buildWebSocketUrl(`/ws/system/events${query}`));
      ws.onopen = () => {
        if (closed) return;
        setSystemSocket(ws);
        requestMissionSync.current();
        const wasRetrying = retryCount > 0;
        retryCount = 0;
        if (wasRetrying) {
          dispatchDaemonReconnectedEvent();
        }
      };
      ws.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(String(ev.data)) as MissionEvent & {
            status?: unknown;
            missionId?: string;
            notification?: {
              id?: string;
              type?: string;
              title: string;
              subtitle?: string;
              body: string;
              sound?: string;
              missionId?: string | null;
              nodeId?: string | null;
            };
          };
          if (parsed.type === 'connected') {
            if (parsed.daemonInstanceId && daemonInstanceIdRef.current !== parsed.daemonInstanceId) {
              const changed = daemonInstanceIdRef.current !== null;
              daemonInstanceIdRef.current = parsed.daemonInstanceId;
              if (changed) {
                optimisticSeenRef.current.clear();
                focusedWorkingNodesRef.current.clear();
              }
            }
            return;
          }
          if (parsed.type === 'mission.node_status' && parsed.missionId && parsed.nodeId) {
            if (parsed.missionId !== activeIdRef.current) {
              receiveNodeStatus(parsed.missionId, parsed.nodeId, parsed);
            }
            return;
          }
          if (parsed.type === 'mission.changed') {
            requestMissionSync.current(parsed.missionId);
            return;
          }
          if (
            parsed.type === 'mission.node_seen' &&
            parsed.missionId &&
            parsed.nodeId &&
            parsed.completionId &&
            parsed.seenCompletionId
          ) {
            const mid = parsed.missionId;
            const nid = parsed.nodeId;
            const cid = parsed.completionId;
            const scid = parsed.seenCompletionId;
            setMissions((prev) =>
              applyPartialNodeSeenToMissions(prev, mid, nid, {
                completionId: cid,
                seenCompletionId: scid,
                daemonInstanceId: parsed.daemonInstanceId ?? null,
              }).missions,
            );
            return;
          }
          if (parsed.type === 'system.notification' && parsed.notification && desktopNativeNotifReady) {
            const tauriInvoke = (
              window as Window & {
                __TAURI_INTERNALS__?: {
                  invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
                };
              }
            ).__TAURI_INTERNALS__?.invoke;
            if (tauriInvoke) {
              void tauriInvoke('send_desktop_notification', {
                payload: {
                  id: parsed.notification.id,
                  type: parsed.notification.type,
                  title: parsed.notification.title,
                  subtitle: parsed.notification.subtitle ?? '',
                  body: parsed.notification.body,
                  sound: parsed.notification.sound ?? '',
                  missionId: parsed.notification.missionId ?? null,
                  nodeId: parsed.notification.nodeId ?? null,
                },
              }).catch(() => {});
            }
          } else if (
            parsed.type === 'inbox.updated' ||
            parsed.type === 'node.status' ||
            parsed.type === 'mission.archived' ||
            parsed.type === 'mission.restored' ||
            parsed.type === 'mission.updated'
          ) {
            if (parsed.missionId && (parsed.type === 'mission.archived' || parsed.type === 'mission.restored')) {
              syncMissionArchive(parsed.missionId, parsed.type === 'mission.archived');
            }
            void daemonApi
              .listGlobalAttention()
              .then((items) => setLiveGlobalAttention(items))
              .catch(() => {});
          } else if (
            parsed.type === 'system.update_progress' &&
            parsed.status &&
            typeof parsed.status === 'object'
          ) {
            setMuhoUpdateStatus(parsed.status as MuhoUpdateStatus);
          } else if (
            parsed.type === 'system.hc_update_status' &&
            parsed.status &&
            typeof parsed.status === 'object'
          ) {
            setHcUpdateCheck(parsed.status as HcUpdateCheckResult);
          } else if (
            parsed.type === 'system.harness_update_status' &&
            parsed.status &&
            typeof parsed.status === 'object'
          ) {
            setHarnessUpdateCheck(parsed.status as HarnessUpdateCheckResult);
          } else if (parsed.type === 'system.harnesses_updated') {
            void daemonApi
              .checkHarnessUpdates(false)
              .then((res) => {
                setHarnessUpdateCheck(res);
              })
              .catch(() => {});
          }
        } catch {
          // Ignore malformed WS payload
        }
      };
      ws.onclose = (ev) => {
        if (closed) return;
        setSystemSocket(null);
        if (ev.code === 4001) {
          closed = true;
          if (daemonConnectedRef.current || daemonStateRef.current === 'reconnecting') {
            daemonStateRef.current = 'revoked';
            daemonConnectedRef.current = false;
            setDaemonState('revoked');
            setDaemonHealth(null);
            pushToast({
              tone: 'warning',
              title: tr('客户端令牌已被远端 Server 吊销'),
              description: ev.reason || tr('连接已终止，请重新配对或切换至其他 Muho Server'),
            });
          }
          return;
        }
        retryCount += 1;
        if (retryCount >= 4) {
          void daemonApi.checkHealth().catch((err) => {
            if (closed) return;
            const nextState = resolveConnectionFailureState({
              everConnected: everConnectedRef.current,
              isDesktop: isTauriDesktop(),
              isAuthRejected: isAuthRejectionError(err),
            });
            daemonStateRef.current = nextState;
            daemonConnectedRef.current = false;
            setDaemonState(nextState);
            if (nextState !== 'reconnecting') {
              setDaemonHealth(null);
            }
          });
        }
        const delayMs = Math.min(8000, 1000 * 2 ** Math.min(retryCount - 1, 3));
        reconnectTimer = window.setTimeout(openSystemWs, delayMs);
      };
    };
    openSystemWs();

    return () => {
      closed = true;
      setSystemSocket(null);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [daemonConnected, bridgeResolved, desktopNativeNotifReady, pushToast, syncMissionArchive, receiveNodeStatus]);

  const mirrorNode =
    mirrorNodeId && activeMission
      ? activeMission.nodes.find((n) => n.id === mirrorNodeId) ?? null
      : null;
  const mirrorSessionId = mirrorNode?.agent?.sessionId;
  const mirrorVersion = mirrorNode?.bindingVersion;
  // Refresh an open drawer when a binding changes, discarding late reads of its predecessor.
  useEffect(() => {
    if (!daemonConnected || !mirrorNodeId || !activeMission?.id) return;
    let cancelled = false;
    setSessionLoading(true);
    void (async () => {
      try {
        const turns = await daemonApi.fetchNodeSession(activeMission.id, mirrorNodeId, 40);
        if (cancelled) return;
        updateMissionById(activeMission.id, (m) => ({
          ...m,
          nodes: m.nodes.map((n) =>
            n.id === mirrorNodeId && n.bindingVersion === mirrorVersion && n.agent?.sessionId === mirrorSessionId
              ? { ...n, sessionMirror: turns } : n
          ),
        }));
      } catch {
        // Ignore session fetch errors
      } finally {
        if (!cancelled) setSessionLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [daemonConnected, mirrorNodeId, mirrorSessionId, mirrorVersion, activeMission?.id, sessionRefreshTick, updateMissionById]);

  const workspaceMenuActionRef = useRef<(action: string) => void>(() => {});

  // Listen to native Desktop top-menu bar split & layout actions (`muho:menu-action`)
  useEffect(() => {
    const onMenuAction = (ev: Event) => {
      const detail = (ev as CustomEvent<{ action?: string }>).detail;
      if (detail?.action) {
        workspaceMenuActionRef.current(detail.action);
      }
    };
    window.addEventListener('muho:menu-action', onMenuAction);
    return () => window.removeEventListener('muho:menu-action', onMenuAction);
  }, []);

  // Global keyboard shortcuts (Cmd+K, Herdr-style Split/Focus/Zoom, Esc, 1-4 tabs, I inbox, M .muho/)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (currentTip || missionArchive || e.isComposing) return;
      const targetEl = e.target as HTMLElement | null;
      const inXterm = Boolean(targetEl?.classList?.contains('xterm-helper-textarea'));
      const mac = isMacPlatform();
      if (
        e.key.toLowerCase() === 'k' &&
        (inXterm ? e.metaKey || (e.ctrlKey && e.shiftKey) : e.metaKey || e.ctrlKey)
      ) {
        e.preventDefault();
        setRailOverlayOpen(false);
        setRecentSwitcher(null);
        setShowCommandPalette((v) => !v);
        return;
      }

      // MRU Recent Node Switcher: Option/Alt+` (all platforms) or Ctrl+Tab (when delivered)
      const isAltBackquote =
        e.altKey && !e.metaKey && !e.ctrlKey && (e.code === 'Backquote' || e.key === '`');
      const isCtrlTab = e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'Tab';
      if ((isAltBackquote || isCtrlTab) && !recentSwitcher) {
        const list = resolveRecentNodes(
          missionsRef.current,
          recentNodes,
          activeMission?.id ?? '',
          activePane !== 'topology' ? activePane : null,
          10,
        );
        if (list.length > 0) {
          e.preventDefault();
          setRailOverlayOpen(false);
          setShowCommandPalette(false);
          const initialIndex =
            list.length > 1 ? (e.shiftKey ? list.length - 1 : 1) : 0;
          setRecentSwitcher({
            holdModifier: isCtrlTab ? 'ctrl' : 'alt',
            index: initialIndex,
          });
          return;
        }
      }

      if (
        e.key.toLowerCase() === 'j' &&
        (inXterm ? e.metaKey || (e.ctrlKey && e.shiftKey) : e.metaKey || e.ctrlKey)
      ) {
        e.preventDefault();
        if (activeView === 'operator') {
          setActiveView(prevNonOperatorView);
          setOperatorDrawerOpen(true);
        } else {
          setOperatorDrawerOpen((v) => !v);
        }
        return;
      }

      if (
        e.key.toLowerCase() === 'l' &&
        e.shiftKey &&
        (e.metaKey || e.ctrlKey)
      ) {
        if (!glossaryDefaults.enabled) return;
        e.preventDefault();
        setGlossaryDrawerOpen((v) => {
          const next = !v;
          if (next) setOperatorDrawerOpen(false);
          return next;
        });
        return;
      }

      // Herdr / Ghostty / iTerm2 split, directional focus, zoom, equalize & close shortcuts
      if (activeView === 'console' && activeTab === 'topology') {
        if (mac && e.metaKey && !e.ctrlKey) {
          if (!e.altKey && !e.shiftKey && (e.code === 'KeyD' || e.code === 'Backslash')) {
            e.preventDefault();
            workspaceMenuActionRef.current('split_right');
            return;
          }
          if (e.altKey && !e.shiftKey && e.code === 'KeyD') {
            e.preventDefault();
            workspaceMenuActionRef.current('split_down');
            return;
          }
          if (!e.altKey && e.shiftKey && e.code === 'Backslash') {
            e.preventDefault();
            workspaceMenuActionRef.current('split_down');
            return;
          }
          if (e.altKey && e.shiftKey) {
            if (e.key === 'ArrowRight') {
              e.preventDefault();
              workspaceMenuActionRef.current('split_right');
              return;
            }
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              workspaceMenuActionRef.current('split_left');
              return;
            }
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              workspaceMenuActionRef.current('split_down');
              return;
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              workspaceMenuActionRef.current('split_up');
              return;
            }
          }
          if (e.altKey && !e.shiftKey) {
            if (e.key === 'ArrowRight') {
              e.preventDefault();
              workspaceMenuActionRef.current('focus_right');
              return;
            }
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              workspaceMenuActionRef.current('focus_left');
              return;
            }
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              workspaceMenuActionRef.current('focus_down');
              return;
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              workspaceMenuActionRef.current('focus_up');
              return;
            }
            if (e.code === 'Equal' || e.key === '=') {
              e.preventDefault();
              workspaceMenuActionRef.current('equalize_splits');
              return;
            }
          }
          if (!e.altKey && !e.shiftKey && e.code === 'BracketLeft') {
            e.preventDefault();
            workspaceMenuActionRef.current('focus_prev');
            return;
          }
          if (!e.altKey && !e.shiftKey && e.code === 'BracketRight') {
            e.preventDefault();
            workspaceMenuActionRef.current('focus_next');
            return;
          }
          if (!e.altKey && e.shiftKey && e.code === 'KeyE') {
            e.preventDefault();
            workspaceMenuActionRef.current('toggle_files');
            return;
          }
          if (!e.altKey && e.shiftKey && e.key === 'Enter') {
            e.preventDefault();
            workspaceMenuActionRef.current('toggle_zoom');
            return;
          }
          if (!e.altKey && e.shiftKey && e.code === 'KeyW') {
            e.preventDefault();
            workspaceMenuActionRef.current('close_pane');
            return;
          }
        } else if (!mac && e.ctrlKey && !e.metaKey) {
          if (e.altKey && !e.shiftKey && e.code === 'Backslash') {
            e.preventDefault();
            workspaceMenuActionRef.current('split_right');
            return;
          }
          if (e.altKey && !e.shiftKey && e.code === 'Minus') {
            e.preventDefault();
            workspaceMenuActionRef.current('split_down');
            return;
          }
          if (e.altKey && e.shiftKey) {
            if (e.key === 'ArrowRight') {
              e.preventDefault();
              workspaceMenuActionRef.current('split_right');
              return;
            }
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              workspaceMenuActionRef.current('split_left');
              return;
            }
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              workspaceMenuActionRef.current('split_down');
              return;
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              workspaceMenuActionRef.current('split_up');
              return;
            }
          }
          if (e.altKey && !e.shiftKey) {
            if (e.key === 'ArrowRight') {
              e.preventDefault();
              workspaceMenuActionRef.current('focus_right');
              return;
            }
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              workspaceMenuActionRef.current('focus_left');
              return;
            }
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              workspaceMenuActionRef.current('focus_down');
              return;
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              workspaceMenuActionRef.current('focus_up');
              return;
            }
            if (e.code === 'Equal' || e.key === '=') {
              e.preventDefault();
              workspaceMenuActionRef.current('equalize_splits');
              return;
            }
            if (e.code === 'BracketLeft') {
              e.preventDefault();
              workspaceMenuActionRef.current('focus_prev');
              return;
            }
            if (e.code === 'BracketRight') {
              e.preventDefault();
              workspaceMenuActionRef.current('focus_next');
              return;
            }
          }
          if (!e.altKey && e.shiftKey && e.code === 'KeyE') {
            e.preventDefault();
            workspaceMenuActionRef.current('toggle_files');
            return;
          }
          if (!e.altKey && e.shiftKey && e.key === 'Enter') {
            e.preventDefault();
            workspaceMenuActionRef.current('toggle_zoom');
            return;
          }
          if (!e.altKey && e.shiftKey && e.code === 'KeyW') {
            e.preventDefault();
            workspaceMenuActionRef.current('close_pane');
            return;
          }
        }
      }

      if (
        e.key.toLowerCase() === 'n' &&
        (e.metaKey || e.ctrlKey) &&
        !inXterm
      ) {
        e.preventDefault();
        closeAllOverlays();
        setShowWizard(true);
        return;
      }

      if (e.key === 'Escape') {
        if (onboardingPhase !== 'idle') return;
        closeAllOverlays();
        return;
      }

      // Skip single-key shortcuts when typing in inputs or when an overlay is open
      const tag = (e.target as HTMLElement | null)?.tagName;
      const isTyping =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        (e.target as HTMLElement | null)?.isContentEditable;
      const anyModalOpen =
        onboardingPhase !== 'idle' ||
        showWizard ||
        showMissionTree ||
        showInbox ||
        showReconcileModal ||
        showCommandPalette ||
        recentSwitcher !== null ||
        spawnParentId !== undefined ||
        mirrorNodeId !== null;

      if (isTyping || anyModalOpen) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (activeView !== 'console') return;
      if (/^[1-4iImM]$/.test(e.key)) setRailOverlayOpen(false);

      if (e.key === '1') setActiveTab('topology');
      else if (e.key === '2') setActiveTab('kanban');
      else if (e.key === '3') setActiveTab('files');
      else if (e.key === '4') setActiveTab('audit');
      else if (e.key.toLowerCase() === 'i') setShowInbox(true);
      else if (e.key.toLowerCase() === 'm') setShowMissionTree(true);
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeView,
    activeTab,
    prevNonOperatorView,
    glossaryDefaults.enabled,
    closeAllOverlays,
    showWizard,
    onboardingPhase,
    showMissionTree,
    showInbox,
    showReconcileModal,
    showCommandPalette,
    recentSwitcher,
    recentNodes,
    activeMission,
    activePane,
    currentTip,
    missionArchive,
    spawnParentId,
    mirrorNodeId,
  ]);

  const handleSelectMission = useCallback(
    (missionId: string) => {
      const target = missions.find((m) => m.id === missionId);
      if (!target) return;
      const switchingMission = missionId !== activeMissionId;
      closeAllOverlays();
      setActiveMissionId(missionId);
      setActiveView('console');
      setActiveTab('topology');
      if (switchingMission) {
        setOpenNodeTabs([]);
        setSelectedNodeId(target.nodes[0]?.id ?? '');
        const keepFiles = Boolean(findLeafByContent(paneTreeRef.current, (c) => c.kind === 'files'));
        if (keepFiles) {
          const base = createInitialLayout({ kind: 'topology' });
          const next = splitLeaf(base, base.id, 'right', { kind: 'files' }, 0.55);
          if (next) {
            setPaneTree(next.root);
            setFocusedLeafId(base.id);
            setZoomedLeafId(null);
            return;
          }
        }
        resetPaneTree({ kind: 'topology' });
      } else {
        const topoLeaf = findLeafByContent(paneTreeRef.current, (c) => c.kind === 'topology');
        if (topoLeaf) {
          setFocusedLeafId(topoLeaf.id);
          setZoomedLeafId(null);
        } else {
          resetPaneTree({ kind: 'topology' });
        }
      }
    },
    [missions, activeMissionId, closeAllOverlays, resetPaneTree]
  );

  const handleCreateMission = async (newMission: Mission) => {
    if (daemonConnected) {
      let created: Mission | null = null;
      try {
        created = await daemonApi.createMission(newMission);
        missionListVersion.current++;
        missionSync.current = undefined;
        closeAllOverlays();
        if (newMission.nodes.length > 0) {
          await daemonApi.reconcileMission(created.id, { dryRun: false, respawnStopped: true });
        }
        const { mission: synced } = await daemonApi.getMission(created.id);
        setMissions((prev) => [synced, ...prev.filter((m) => m.id !== synced.id)]);
        setActiveMissionId(synced.id);
        setActiveView('console');
        setActiveTab('topology');
        resetPaneTree({ kind: 'topology' });
        setOpenNodeTabs([]);
        setSelectedNodeId(synced.nodes[0]?.id ?? '');
        pushToast({
          tone: 'success',
          title: tr('Mission {0} 已创建', synced.id),
          description:
            synced.nodes.length > 0
              ? tr('已启动 {0} 个受管节点', synced.nodes.length)
              : tr('可在拓扑画布中添加首个节点'),
        });
      } catch (err) {
        if (created) {
          await refreshActiveMissionFromDaemon(created.id);
          setActiveMissionId(created.id);
          setActiveView('console');
          pushToast({
            tone: 'warning',
            title: tr('Mission {0} 已创建，但 Reconcile 部分失败', created.id),
            description: err instanceof Error ? err.message : String(err),
          });
          return;
        }
        throw err;
      }
      return;
    }
    closeAllOverlays();
    setMissions((prev) => [newMission, ...prev]);
    setActiveMissionId(newMission.id);
    setActiveView('console');
    setActiveTab('topology');
    resetPaneTree({ kind: 'topology' });
    setOpenNodeTabs([]);
    setSelectedNodeId(newMission.nodes[0]?.id ?? '');
    pushToast({
      tone: 'success',
      title: tr('Mission {0} 已创建', newMission.id),
      description: tr('可在拓扑画布中添加首个节点'),
    });
  };

  const applyNodeLayout = useCallback(
    (tree: PaneLayoutNode, leafId: string, nodeId: string, adopted?: string[]) => {
      const visible = getVisibleNodeIds(tree);
      if (visible.size > MAX_NODE_TABS) {
        pushToast({ tone: 'warning', title: tr('最多同时显示 {0} 个节点，请先关闭一个分屏', MAX_NODE_TABS) });
        return;
      }
      const recent = recentNodes.filter(item => item.missionId === activeMissionId).map(item => item.nodeId);
      setOpenNodeTabs(prev => nextNodeTabs(prev, visible, recent, adopted));
      setSelectedNodeId(nodeId);
      setPaneTree(tree);
      focusLeafWithTerminal(leafId);
    },
    [activeMissionId, recentNodes, focusLeafWithTerminal, pushToast],
  );

  const handleOpenNodeTab = useCallback(
    (nodeId: string, adopted?: string[]) => {
      closeAllOverlays();
      setActiveView('console');
      setActiveTab('topology');
      const curTree = paneTreeRef.current;
      const existingLeaf = findLeafByNodeId(curTree, nodeId);
      if (existingLeaf) {
        if (zoomedLeafId && zoomedLeafId !== existingLeaf.id) {
          setZoomedLeafId(existingLeaf.id);
        }
        applyNodeLayout(curTree, existingLeaf.id, nodeId, adopted);
        return;
      }
      const leaves = collectLeaves(curTree);
      const curFocused = findLeafById(curTree, focusedLeafIdRef.current) ?? leaves[0];
      // At capacity, reuse a terminal pane even when focus is on the topology or picker.
      const atCapacity = getVisibleNodeIds(curTree).size >= MAX_NODE_TABS;
      const canReplace = (leaf: typeof curFocused) => leaf && (
        leaf.content.kind === 'node' ||
        (!atCapacity && (leaf.content.kind === 'topology' || leaf.content.kind === 'picker'))
      );
      const target = canReplace(curFocused) ? curFocused : leaves.find(canReplace) ?? curFocused;
      if (!target) return;
      if (zoomedLeafId && zoomedLeafId !== target.id) setZoomedLeafId(target.id);
      const next = setLeafContent(curTree, target.id, { kind: 'node', nodeId });
      applyNodeLayout(next, target.id, nodeId, adopted);
    },
    [closeAllOverlays, zoomedLeafId, applyNodeLayout]
  );

  const handleCloseNodeTab = useCallback((nodeId: string) => {
    setOpenNodeTabs((prev) => {
      const idx = prev.indexOf(nodeId);
      if (idx === -1) return prev;
      const next = prev.filter((id) => id !== nodeId);
      const curTree = paneTreeRef.current;
      const openLeaf = findLeafByNodeId(curTree, nodeId);
      if (openLeaf) {
        const visibleSet = getVisibleNodeIds(curTree);
        const replacementId = next.filter((id) => !visibleSet.has(id))[
          Math.min(idx, Math.max(0, next.filter((id) => !visibleSet.has(id)).length - 1))
        ];
        if (curTree.type === 'split') {
          if (replacementId) {
            setPaneTree(setLeafContent(curTree, openLeaf.id, { kind: 'node', nodeId: replacementId }));
            setSelectedNodeId(replacementId);
          } else {
            const closed = closeLeaf(curTree, openLeaf.id);
            if (closed) {
              setPaneTree(closed.root);
              if (zoomedLeafId === openLeaf.id) setZoomedLeafId(null);
              if (focusedLeafIdRef.current === openLeaf.id) {
                focusLeafWithTerminal(closed.nextFocusLeafId);
              }
            }
          }
        } else {
          const fallback = next[Math.min(idx, next.length - 1)];
          if (fallback) {
            setPaneTree(setLeafContent(curTree, openLeaf.id, { kind: 'node', nodeId: fallback }));
            setSelectedNodeId(fallback);
          } else {
            setPaneTree(setLeafContent(curTree, openLeaf.id, { kind: 'topology' }));
          }
        }
      }
      return next;
    });
  }, [zoomedLeafId, focusLeafWithTerminal]);

  const handleSplitPane = useCallback(
    (side: SplitSide, targetLeafId?: string, contentOverride?: PaneContent) => {
      closeAllOverlays();
      setActiveView('console');
      setActiveTab('topology');
      setZoomedLeafId(null);
      const curTree = paneTreeRef.current;
      const leaves = collectLeaves(curTree);
      const effectiveTargetId =
        (targetLeafId && findLeafById(curTree, targetLeafId)?.id) ??
        findLeafById(curTree, focusedLeafIdRef.current)?.id ??
        leaves[0]?.id;
      if (!effectiveTargetId) return;

      let nextContent: PaneContent;
      if (contentOverride) {
        nextContent = contentOverride;
      } else {
        const visibleSet = getVisibleNodeIds(curTree);
        const reversedTabs = [...openNodeTabs].reverse();
        const candidate =
          reversedTabs.find(
            (id) => !visibleSet.has(id) && activeMission?.nodes.some((n) => n.id === id),
          ) ?? activeMission?.nodes.find((n) => !visibleSet.has(n.id))?.id;
        nextContent = candidate ? { kind: 'node', nodeId: candidate } : { kind: 'picker' };
      }

      if (nextContent.kind === 'files') {
        setSplitFilesMounted(true);
        if (activeMission && !companionFilesSnapshotRef.current) {
          const targetNodeId =
            (activePane !== 'topology' && activeMission.nodes.some((n) => n.id === activePane)
              ? activePane
              : null) ??
            (activeMission.nodes.some((n) => n.id === selectedNodeId) ? selectedNodeId : null) ??
            activeMission.nodes[0]?.id;
          filesJumpNonceRef.current += 1;
          setSplitFilesJumpTarget({
            missionId: activeMission.id,
            scope: targetNodeId ? `node:${targetNodeId}` : 'shared',
            mode: 'browse',
            nonce: filesJumpNonceRef.current,
          });
        }
      }

      const ratio = nextContent.kind === 'activity' ? 0.72 : 0.5;
      const res = splitLeaf(curTree, effectiveTargetId, side, nextContent, ratio);
      if (!res) {
        // Already open in target leaf itself or hit max pane cap: just focus existing if present
        if (nextContent.kind === 'node') {
          const existing = findLeafByNodeId(curTree, nextContent.nodeId);
          if (existing) focusLeafWithTerminal(existing.id);
        }
        return;
      }
      if (nextContent.kind === 'node') {
        applyNodeLayout(res.root, res.newLeafId, nextContent.nodeId);
        return;
      }
      setPaneTree(res.root);
      focusLeafWithTerminal(res.newLeafId);
    },
    [
      closeAllOverlays,
      applyNodeLayout,
      openNodeTabs,
      activeMission,
      activePane,
      selectedNodeId,
      focusLeafWithTerminal,
    ]
  );

  const handleClosePaneLeaf = useCallback(
    (leafId: string) => {
      const curTree = paneTreeRef.current;
      const closed = closeLeaf(curTree, leafId);
      if (!closed) return;
      setPaneTree(closed.root);
      setZoomedLeafId((prev) => (prev === leafId || closed.root.type === 'leaf' ? null : prev));
      if (focusedLeafIdRef.current === leafId || !findLeafById(closed.root, focusedLeafIdRef.current)) {
        focusLeafWithTerminal(closed.nextFocusLeafId);
      }
    },
    [focusLeafWithTerminal]
  );

  const handleReplaceLeafContent = useCallback(
    (leafId: string, content: PaneContent) => {
      if (content.kind === 'files') setSplitFilesMounted(true);
      if (content.kind === 'node') {
        applyNodeLayout(setLeafContent(paneTreeRef.current, leafId, content), leafId, content.nodeId);
        return;
      }
      setPaneTree((prev) => setLeafContent(prev, leafId, content));
      focusLeafWithTerminal(leafId);
    },
    [applyNodeLayout, focusLeafWithTerminal]
  );

  const handleUpdateSplitRatio = useCallback((splitId: string, ratio: number) => {
    setPaneTree((prev) => updateSplitRatio(prev, splitId, ratio));
  }, []);

  const handleToggleZoomLeaf = useCallback((leafId?: string) => {
    const curTree = paneTreeRef.current;
    if (curTree.type === 'leaf') {
      setZoomedLeafId(null);
      return;
    }
    const target = leafId ?? focusedLeafIdRef.current;
    if (!findLeafById(curTree, target)) return;
    setZoomedLeafId((prev) => (prev === target ? null : target));
    focusLeafWithTerminal(target);
  }, [focusLeafWithTerminal]);

  const handleEqualizeSplits = useCallback(() => {
    setZoomedLeafId(null);
    setPaneTree((prev) => equalizeSplits(prev));
  }, []);

  const handleCloseAllSplits = useCallback(() => {
    const curTree = paneTreeRef.current;
    const curLeaf =
      findLeafById(curTree, focusedLeafIdRef.current) ??
      collectLeaves(curTree).find((l) => l.content.kind === 'node') ??
      collectLeaves(curTree)[0];
    const keepContent: PaneContent =
      curLeaf && (curLeaf.content.kind === 'node' || curLeaf.content.kind === 'topology')
        ? curLeaf.content
        : { kind: 'topology' };
    resetPaneTree(keepContent);
  }, [resetPaneTree]);

  const handleOpenNodeInSplit = useCallback(
    (nodeId: string, missionId?: string, side: SplitSide = 'right') => {
      if (missionId && missionId !== activeMissionId) {
        const target = missions.find((m) => m.id === missionId);
        if (!target) return;
        closeAllOverlays();
        setActiveMissionId(missionId);
        setActiveView('console');
        setActiveTab('topology');
        setOpenNodeTabs([nodeId]);
        setSelectedNodeId(nodeId);
        const base = createInitialLayout({ kind: 'topology' });
        const next = splitLeaf(base, base.id, side, { kind: 'node', nodeId }, 0.5);
        if (next) {
          setPaneTree(next.root);
          setZoomedLeafId(null);
          focusLeafWithTerminal(next.newLeafId);
        } else {
          resetPaneTree({ kind: 'node', nodeId });
        }
        if (daemonConnected) {
          void refreshActiveMissionFromDaemon(missionId);
        }
        return;
      }
      handleSplitPane(side, undefined, { kind: 'node', nodeId });
    },
    [
      activeMissionId,
      missions,
      closeAllOverlays,
      daemonConnected,
      refreshActiveMissionFromDaemon,
      handleSplitPane,
      focusLeafWithTerminal,
      resetPaneTree,
    ]
  );

  // Contextual one-time discoverability hint: when user bounces A -> B -> A within 25s
  // in single-pane mode, gently suggest side-by-side split with a one-click action.
  useEffect(() => {
    if (activeView !== 'console' || activeTab !== 'topology' || activePane === 'topology') return;
    if (!activeMission || paneTreeRef.current.type !== 'leaf') return;
    const currentNode = activeMission.nodes.find((n) => n.id === activePane);
    if (!currentNode) return;
    const now = Date.now();
    const log = recentSwitchLogRef.current;
    const last = log[log.length - 1];
    if (last && last.missionId === activeMission.id && last.nodeId === currentNode.id) return;
    log.push({ missionId: activeMission.id, nodeId: currentNode.id, ts: now });
    if (log.length > 6) log.splice(0, log.length - 6);

    if (log.length < 3 || hasSeenHint('split-switch')) return;
    const a1 = log[log.length - 3];
    const b1 = log[log.length - 2];
    const a2 = log[log.length - 1];
    if (
      !a1 ||
      !b1 ||
      !a2 ||
      a1.missionId !== activeMission.id ||
      b1.missionId !== activeMission.id ||
      a2.missionId !== activeMission.id ||
      a1.nodeId !== a2.nodeId ||
      a1.nodeId === b1.nodeId ||
      a2.ts - a1.ts > 25_000
    ) {
      return;
    }
    const otherNode = activeMission.nodes.find((n) => n.id === b1.nodeId);
    if (!otherNode) return;
    rememberHint('split-switch');
    const mac = isMacPlatform();
    const alt = mac ? '⌥' : 'Alt';
    const splitChord = mac ? '⌘D' : 'Ctrl+Alt+\\';
    const targetMissionId = activeMission.id;
    const otherNodeId = otherNode.id;
    pushToast({
      title: tr('多窗格分屏对比'),
      description: tr(
        '常在「{0}」与「{1}」间对照？按住 {2} 点击节点，或按 {3} 即可并排分屏',
        nodeDisplayName(currentNode),
        nodeDisplayName(otherNode),
        alt,
        splitChord,
      ),
      tone: 'info',
      actionLabel: tr('立即分屏'),
      onAction: () => handleOpenNodeInSplit(otherNodeId, targetMissionId, 'right'),
    });
  }, [activeView, activeTab, activePane, activeMission, pushToast, handleOpenNodeInSplit]);

  // Track browser/Desktop foreground visibility & focus for accurate done->seen auto-ack
  useEffect(() => {
    const syncFocus = () => {
      const visible = document.visibilityState === 'visible';
      const focused = document.hasFocus();
      if (!visible || !focused) {
        eligibleBeforeSwitchRef.current = null;
      }
      setWindowFocusState((prev) =>
        prev.windowVisible === visible && prev.documentFocused === focused
          ? prev
          : { ...prev, windowVisible: visible, documentFocused: focused },
      );
    };
    const onBlurOrHide = () => {
      eligibleBeforeSwitchRef.current = null;
      setWindowFocusState((prev) => ({
        ...prev,
        windowVisible: document.visibilityState === 'visible',
        documentFocused: false,
      }));
    };
    const onNativeFocus = (event: Event) => {
      const detail = (event as CustomEvent<{ focused?: boolean }>).detail;
      if (typeof detail?.focused !== 'boolean') return;
      if (!detail.focused) eligibleBeforeSwitchRef.current = null;
      setWindowFocusState((prev) =>
        prev.nativeFocused === detail.focused ? prev : { ...prev, nativeFocused: detail.focused! },
      );
    };
    document.addEventListener('visibilitychange', syncFocus);
    window.addEventListener('focus', syncFocus);
    window.addEventListener('blur', onBlurOrHide);
    window.addEventListener('pagehide', onBlurOrHide);
    window.addEventListener('muho:window-focus', onNativeFocus);
    return () => {
      document.removeEventListener('visibilitychange', syncFocus);
      window.removeEventListener('focus', syncFocus);
      window.removeEventListener('blur', onBlurOrHide);
      window.removeEventListener('pagehide', onBlurOrHide);
      window.removeEventListener('muho:window-focus', onNativeFocus);
    };
  }, []);

  // Determine the single actually-visible AND focused node pane (respects Zoom & multi-pane focus)
  const focusedVisibleNodeId = useMemo(() => {
    if (activeView !== 'console' || activeTab !== 'topology') return null;
    if (zoomedLeafId) {
      const zLeaf = findLeafById(paneTree, zoomedLeafId);
      return zLeaf?.content.kind === 'node' ? zLeaf.content.nodeId : null;
    }
    const fLeaf = findLeafById(paneTree, focusedLeafId);
    return fLeaf?.content.kind === 'node' ? fLeaf.content.nodeId : null;
  }, [activeView, activeTab, paneTree, focusedLeafId, zoomedLeafId]);

  const hasBlockingAckOverlay = Boolean(
    showWizard ||
      showMissionTree ||
      showInbox ||
      showReconcileModal ||
      showCommandPalette ||
      recentSwitcher !== null ||
      currentTip !== null ||
      spawnParentId !== undefined ||
      editTargetNodeId !== null ||
      editMissionId !== null ||
      deleteMissionId !== null ||
      missionArchive !== null ||
      archiveTargetNodeId !== null ||
      restoreTargetArchive !== null ||
      deleteTargetNodeId !== null ||
      mirrorNodeId !== null,
  );

  // Track nodes observed live in `working` while focused so `working -> done` uses 1500ms confirmation
  useEffect(() => {
    if (!activeMission || !focusedVisibleNodeId) return;
    const node = activeMission.nodes.find((n) => n.id === focusedVisibleNodeId);
    if (!node) return;
    const key = `${activeMission.id}:${node.id}`;
    if (
      node.status === 'working' &&
      windowFocusState.windowVisible &&
      windowFocusState.documentFocused &&
      windowFocusState.nativeFocused !== false
    ) {
      focusedWorkingNodesRef.current.add(key);
    } else if (node.status !== 'done') {
      focusedWorkingNodesRef.current.delete(key);
    }
  }, [activeMission, focusedVisibleNodeId, windowFocusState]);

  // Auto-ack timer + intentional switch-away immediate confirmation (P0-A + P1-4)
  useEffect(() => {
    const prevEligible = eligibleBeforeSwitchRef.current;
    const focusedNode =
      activeMission && focusedVisibleNodeId
        ? activeMission.nodes.find((n) => n.id === focusedVisibleNodeId) ?? null
        : null;

    // If user intentionally switched away from a rendered, eligible unread `done` node while foregrounded, ack it immediately.
    if (
      prevEligible &&
      windowFocusState.windowVisible &&
      windowFocusState.documentFocused &&
      windowFocusState.nativeFocused !== false &&
      !hasBlockingAckOverlay &&
      daemonConnected &&
      onboardingPhase === 'idle' &&
      (prevEligible.missionId !== (activeMission?.id ?? '') ||
        prevEligible.nodeId !== (focusedNode?.id ?? ''))
    ) {
      eligibleBeforeSwitchRef.current = null;
      ackNodeCompletion(
        prevEligible.missionId,
        prevEligible.nodeId,
        prevEligible.completionId,
        prevEligible.legacyMode,
      );
    }

    const ptyKey =
      activeMission && focusedNode ? `${activeMission.id}:${focusedNode.id}` : '';
    const ptyState = ptyKey ? ptyStateByNodeRef.current.get(ptyKey) : undefined;
    const observedLiveWorking = Boolean(
      ptyKey && focusedWorkingNodesRef.current.has(ptyKey),
    );

    const gate = evaluateAutoAckEligibility({
      daemonConnected,
      isTourActive: onboardingPhase !== 'idle',
      onboardingIdle: onboardingPhase === 'idle',
      inTopologyConsole: activeView === 'console' && activeTab === 'topology',
      hasBlockingOverlay: hasBlockingAckOverlay,
      windowVisible: windowFocusState.windowVisible,
      documentFocused: windowFocusState.documentFocused,
      nativeFocused: windowFocusState.nativeFocused,
      node: focusedNode,
      paneVisible: Boolean(focusedNode),
      paneFocused: Boolean(focusedNode),
      ptyReady: Boolean(ptyState?.ready),
      ptyAtBottom: Boolean(ptyState?.atBottom),
      ptyAttachedTerminal: ptyState?.attachedTerminal ?? null,
      observedLiveTransitionToDone: observedLiveWorking,
    });

    if (!gate.eligible || !gate.completionId || !activeMission || !focusedNode) {
      if (autoAckTimerRef.current) {
        window.clearTimeout(autoAckTimerRef.current.timerId);
        autoAckTimerRef.current = null;
      }
      if (!gate.eligible) {
        eligibleBeforeSwitchRef.current = null;
      }
      return;
    }

    const timerKey = `${activeMission.id}:${focusedNode.id}:${gate.completionId}`;
    const legacyMode = Boolean(focusedNode.legacyCompletionMode);
    eligibleBeforeSwitchRef.current = {
      missionId: activeMission.id,
      nodeId: focusedNode.id,
      completionId: gate.completionId,
      legacyMode,
    };

    // Never reset an already-running timer for the exact same completion identity
    if (autoAckTimerRef.current?.key === timerKey) {
      return;
    }
    if (autoAckTimerRef.current) {
      window.clearTimeout(autoAckTimerRef.current.timerId);
      autoAckTimerRef.current = null;
    }

    const targetMissionId = activeMission.id;
    const targetNodeId = focusedNode.id;
    const targetCompletionId = gate.completionId;
    const timerId = window.setTimeout(() => {
      if (autoAckTimerRef.current?.key === timerKey) {
        autoAckTimerRef.current = null;
      }
      if (document.visibilityState !== 'visible' || !document.hasFocus()) return;
      focusedWorkingNodesRef.current.delete(`${targetMissionId}:${targetNodeId}`);
      eligibleBeforeSwitchRef.current = null;
      ackNodeCompletion(targetMissionId, targetNodeId, targetCompletionId, legacyMode);
    }, gate.delayMs);
    autoAckTimerRef.current = { key: timerKey, timerId };
  }, [
    activeMission,
    focusedVisibleNodeId,
    activeView,
    activeTab,
    daemonConnected,
    onboardingPhase,
    hasBlockingAckOverlay,
    windowFocusState,
    ptyStateTick,
    ackNodeCompletion,
  ]);

  useEffect(() => {
    return () => {
      if (autoAckTimerRef.current) {
        window.clearTimeout(autoAckTimerRef.current.timerId);
        autoAckTimerRef.current = null;
      }
    };
  }, []);

  const handleNodePtyPresentationChange = useCallback(
    (nodeId: string, state: PtyPresentationState) => {
      const mid = activeMission?.id;
      if (!mid) return;
      const key = `${mid}:${nodeId}`;
      const prev = ptyStateByNodeRef.current.get(key);
      if (
        prev &&
        prev.ready === state.ready &&
        prev.attachedTerminal === state.attachedTerminal &&
        prev.atBottom === state.atBottom
      ) {
        return;
      }
      ptyStateByNodeRef.current.set(key, state);
      setPtyStateTick((v) => v + 1);
    },
    [activeMission?.id],
  );

  const handleNodeUserInteraction = useCallback(
    (nodeId: string) => {
      if (!activeMission || focusedVisibleNodeId !== nodeId) return;
      const node = activeMission.nodes.find((n) => n.id === nodeId) ?? null;
      const ptyState = ptyStateByNodeRef.current.get(`${activeMission.id}:${nodeId}`);
      const gate = evaluateAutoAckEligibility({
        daemonConnected,
        isTourActive: onboardingPhase !== 'idle',
        onboardingIdle: onboardingPhase === 'idle',
        inTopologyConsole: activeView === 'console' && activeTab === 'topology',
        hasBlockingOverlay: hasBlockingAckOverlay,
        windowVisible: windowFocusState.windowVisible,
        documentFocused: windowFocusState.documentFocused,
        nativeFocused: windowFocusState.nativeFocused,
        node,
        paneVisible: true,
        paneFocused: true,
        ptyReady: Boolean(ptyState?.ready),
        ptyAtBottom: Boolean(ptyState?.atBottom),
        ptyAttachedTerminal: ptyState?.attachedTerminal ?? null,
        observedLiveTransitionToDone: false,
      });
      if (gate.eligible && gate.completionId && node) {
        if (autoAckTimerRef.current) {
          window.clearTimeout(autoAckTimerRef.current.timerId);
          autoAckTimerRef.current = null;
        }
        focusedWorkingNodesRef.current.delete(`${activeMission.id}:${nodeId}`);
        eligibleBeforeSwitchRef.current = null;
        ackNodeCompletion(
          activeMission.id,
          nodeId,
          gate.completionId,
          Boolean(node.legacyCompletionMode),
        );
      }
    },
    [
      activeMission,
      focusedVisibleNodeId,
      daemonConnected,
      onboardingPhase,
      activeView,
      activeTab,
      hasBlockingAckOverlay,
      windowFocusState,
      ackNodeCompletion,
    ],
  );

  const handleSwapSplitPanes = useCallback(() => {
    const leaves = collectLeaves(paneTreeRef.current);
    if (leaves.length !== 2 || !leaves[0] || !leaves[1]) return;
    setPaneTree((prev) => swapTwoLeaves(prev, leaves[0]!.id, leaves[1]!.id));
  }, []);

  const handleToggleSplitFiles = useCallback(
    (side: SplitSide = 'right') => {
      const existing = findLeafByContent(paneTreeRef.current, (c) => c.kind === 'files');
      if (existing) {
        handleClosePaneLeaf(existing.id);
        return;
      }
      handleSplitPane(side, undefined, { kind: 'files' });
    },
    [handleClosePaneLeaf, handleSplitPane]
  );

  const handleToggleSplitActivity = useCallback(() => {
    const existing = findLeafByContent(paneTreeRef.current, (c) => c.kind === 'activity');
    if (existing) {
      handleClosePaneLeaf(existing.id);
      return;
    }
    handleSplitPane('right', undefined, { kind: 'activity' });
  }, [handleClosePaneLeaf, handleSplitPane]);

  const handleFocusAdjacentLeaf = useCallback(
    (side: SplitSide) => {
      const curTree = paneTreeRef.current;
      const nextId = findAdjacentLeaf(curTree, focusedLeafIdRef.current, side);
      if (!nextId) return;
      setZoomedLeafId(null);
      focusLeafWithTerminal(nextId);
      const nextLeaf = findLeafById(curTree, nextId);
      if (nextLeaf?.content.kind === 'node') {
        setSelectedNodeId(nextLeaf.content.nodeId);
      }
    },
    [focusLeafWithTerminal]
  );

  const handleCyclePaneLeaf = useCallback(
    (delta: 1 | -1) => {
      const curTree = paneTreeRef.current;
      const nextId = cycleLeaf(curTree, focusedLeafIdRef.current, delta);
      if (!nextId) return;
      setZoomedLeafId(null);
      focusLeafWithTerminal(nextId);
      const nextLeaf = findLeafById(curTree, nextId);
      if (nextLeaf?.content.kind === 'node') {
        setSelectedNodeId(nextLeaf.content.nodeId);
      }
    },
    [focusLeafWithTerminal]
  );

  const lastWorkspaceActionRef = useRef<{ action: string; ts: number } | null>(null);
  workspaceMenuActionRef.current = (action: string) => {
    const now = Date.now();
    const prev = lastWorkspaceActionRef.current;
    if (prev && prev.action === action && now - prev.ts < 60) {
      return;
    }
    lastWorkspaceActionRef.current = { action, ts: now };
    switch (action) {
      case 'split_right':
        handleSplitPane('right');
        break;
      case 'split_down':
        handleSplitPane('down');
        break;
      case 'split_left':
        handleSplitPane('left');
        break;
      case 'split_up':
        handleSplitPane('up');
        break;
      case 'toggle_files':
        handleToggleSplitFiles('right');
        break;
      case 'split_files_down':
        handleSplitPane('down', undefined, { kind: 'files' });
        break;
      case 'toggle_activity':
        handleToggleSplitActivity();
        break;
      case 'focus_left':
        handleFocusAdjacentLeaf('left');
        break;
      case 'focus_right':
        handleFocusAdjacentLeaf('right');
        break;
      case 'focus_up':
        handleFocusAdjacentLeaf('up');
        break;
      case 'focus_down':
        handleFocusAdjacentLeaf('down');
        break;
      case 'focus_prev':
        handleCyclePaneLeaf(-1);
        break;
      case 'focus_next':
        handleCyclePaneLeaf(1);
        break;
      case 'toggle_zoom':
        handleToggleZoomLeaf();
        break;
      case 'equalize_splits':
        handleEqualizeSplits();
        break;
      case 'close_pane':
        handleClosePaneLeaf(focusedLeafIdRef.current);
        break;
      case 'close_all_splits':
        handleCloseAllSplits();
        break;
      default:
        break;
    }
  };

  const handleOpenCompanionFiles = useCallback(
    (jump: Omit<MissionFileJumpTarget, 'nonce'>) => {
      closeAllOverlays();
      setActiveView('console');
      setActiveTab('topology');
      setSplitFilesMounted(true);
      filesJumpNonceRef.current += 1;
      setSplitFilesJumpTarget({
        ...jump,
        nonce: filesJumpNonceRef.current,
      });
      const existing = findLeafByContent(paneTreeRef.current, (c) => c.kind === 'files');
      if (existing) {
        if (zoomedLeafId && zoomedLeafId !== existing.id) setZoomedLeafId(null);
        setFocusedLeafId(existing.id);
        return;
      }
      handleSplitPane('right', undefined, { kind: 'files' });
    },
    [closeAllOverlays, zoomedLeafId, handleSplitPane]
  );

  const handlePromoteCompanionFiles = useCallback(() => {
    if (!activeMission) return;
    const snap = companionFilesSnapshotRef.current;
    if (snap) {
      filesJumpNonceRef.current += 1;
      setFilesJumpTarget({
        missionId: activeMission.id,
        scope: snap.scope,
        mode: snap.mode,
        ...(snap.externalPath ? { externalPath: snap.externalPath } : snap.path ? { path: snap.path } : {}),
        nonce: filesJumpNonceRef.current,
      });
    }
    setActiveView('console');
    setActiveTab('files');
  }, [activeMission]);

  const handleActivateTopology = useCallback(() => {
    setActiveView('console');
    setActiveTab('topology');
    const curTree = paneTreeRef.current;
    const existing = findLeafByContent(curTree, (c) => c.kind === 'topology');
    if (existing) {
      if (zoomedLeafId && zoomedLeafId !== existing.id) setZoomedLeafId(null);
      setFocusedLeafId(existing.id);
      return;
    }
    const targetId = focusedLeafIdRef.current;
    if (findLeafById(curTree, targetId)) {
      setPaneTree(setLeafContent(curTree, targetId, { kind: 'topology' }));
      setFocusedLeafId(targetId);
    } else {
      resetPaneTree({ kind: 'topology' });
    }
  }, [zoomedLeafId, resetPaneTree]);

  const handleJumpToNode = useCallback(
    (nodeId: string, missionId?: string) => {
      if (missionId && missionId !== activeMissionId) {
        const target = missions.find((m) => m.id === missionId);
        if (target) {
          closeAllOverlays();
          setActiveMissionId(missionId);
          setActiveView('console');
          setActiveTab('topology');
          setOpenNodeTabs([nodeId]);
          setSelectedNodeId(nodeId);
          resetPaneTree({ kind: 'node', nodeId });
          if (daemonConnected) {
            void refreshActiveMissionFromDaemon(missionId);
          }
          return;
        }
      }
      handleOpenNodeTab(nodeId);
    },
    [
      activeMissionId,
      missions,
      closeAllOverlays,
      daemonConnected,
      refreshActiveMissionFromDaemon,
      handleOpenNodeTab,
      resetPaneTree,
    ]
  );

  // Register global native desktop notification click handler (invoked by Tauri UNUserNotificationCenterDelegate)
  useEffect(() => {
    type NotificationTarget = {
      type?: string | null;
      missionId?: string | null;
      nodeId?: string | null;
    };
    const w = window as Window & {
      __muhoHandleNotificationClick?: (target: NotificationTarget) => void;
      __muhoPendingNotificationTarget?: NotificationTarget | null;
    };

    const handleNotificationTarget = (target: NotificationTarget | null | undefined) => {
      if (!target) return;
      w.__muhoPendingNotificationTarget = null;
      const missionId = target.missionId?.trim() || '';
      const nodeId = target.nodeId?.trim() || '';

      if (target.type === 'operator_completed' && !missionId) {
        closeAllOverlays();
        setActiveView('operator');
        return;
      }

      if (missionId) {
        const existsLocally = missions.some((m) => m.id === missionId);
        if (nodeId) {
          if (existsLocally) {
            handleJumpToNode(nodeId, missionId);
          } else {
            closeAllOverlays();
            setActiveMissionId(missionId);
            setActiveView('console');
            setActiveTab('topology');
            setOpenNodeTabs([nodeId]);
            setSelectedNodeId(nodeId);
            resetPaneTree({ kind: 'node', nodeId });
            if (daemonConnected) {
              void refreshActiveMissionFromDaemon(missionId);
            }
          }
          return;
        }
        handleSelectMission(missionId);
        if (target.type === 'inbox_created') {
          setShowInbox(true);
        }
      }
    };

    w.__muhoHandleNotificationClick = handleNotificationTarget;
    if (w.__muhoPendingNotificationTarget) {
      handleNotificationTarget(w.__muhoPendingNotificationTarget);
    }

    return () => {
      if (w.__muhoHandleNotificationClick === handleNotificationTarget) {
        delete w.__muhoHandleNotificationClick;
      }
    };
  }, [
    missions,
    daemonConnected,
    closeAllOverlays,
    handleJumpToNode,
    handleSelectMission,
    refreshActiveMissionFromDaemon,
  ]);

  const handleJumpToDiff = useCallback(
    (nodeId: string) => {
      if (!activeMission) return;
      if (activeView === 'console' && activeTab === 'topology') {
        handleOpenCompanionFiles({
          missionId: activeMission.id,
          scope: `node:${nodeId}`,
          mode: 'git',
        });
        return;
      }
      closeAllOverlays();
      setActiveView('console');
      filesJumpNonceRef.current += 1;
      setFilesJumpTarget({
        missionId: activeMission.id,
        scope: `node:${nodeId}`,
        mode: 'git',
        nonce: filesJumpNonceRef.current,
      });
      setActiveTab('files');
    },
    [activeMission, activeView, activeTab, handleOpenCompanionFiles, closeAllOverlays]
  );

  const handleOpenShared = useCallback(
    (relPath?: string) => {
      if (!activeMission) return;
      if (activeView === 'console' && activeTab === 'topology') {
        handleOpenCompanionFiles({
          missionId: activeMission.id,
          scope: 'shared',
          mode: 'browse',
          ...(relPath ? { path: relPath } : {}),
        });
        return;
      }
      closeAllOverlays();
      setActiveView('console');
      filesJumpNonceRef.current += 1;
      setFilesJumpTarget({
        missionId: activeMission.id,
        scope: 'shared',
        mode: 'browse',
        ...(relPath ? { path: relPath } : {}),
        nonce: filesJumpNonceRef.current,
      });
      setActiveTab('files');
    },
    [activeMission, activeView, activeTab, handleOpenCompanionFiles, closeAllOverlays]
  );

  const handleJumpToFiles = useCallback(
    (nodeId: string) => {
      if (!activeMission) return;
      if (activeView === 'console' && activeTab === 'topology') {
        handleOpenCompanionFiles({
          missionId: activeMission.id,
          scope: `node:${nodeId}`,
          mode: 'browse',
        });
        return;
      }
      closeAllOverlays();
      setActiveView('console');
      filesJumpNonceRef.current += 1;
      setFilesJumpTarget({
        missionId: activeMission.id,
        scope: `node:${nodeId}`,
        mode: 'browse',
        nonce: filesJumpNonceRef.current,
      });
      setActiveTab('files');
    },
    [activeMission, activeView, activeTab, handleOpenCompanionFiles, closeAllOverlays]
  );

  const handleOpenPathInFiles = useCallback(
    (nodeId: string, target: string, fallbackTarget?: string): boolean => {
      const missionObj = activeMission;
      if (!missionObj) return false;
      const nodeObj = missionObj.nodes.find((n) => n.id === nodeId);
      if (!nodeObj) return false;
      const matched =
        resolveTerminalPathToMissionFile({
          rawTarget: target,
          missionId: missionObj.id,
          node: nodeObj,
        }) ??
        (fallbackTarget
          ? resolveTerminalPathToMissionFile({
              rawTarget: fallbackTarget,
              missionId: missionObj.id,
              node: nodeObj,
            })
          : null);
      if (!matched) return false;
      const fallbackSharedPath =
        matched.kind === 'sandbox' &&
        matched.scope.startsWith('node:') &&
        matched.relPath.startsWith('shared/') &&
        matched.relPath.length > 'shared/'.length
          ? matched.relPath.slice('shared/'.length)
          : undefined;
      handleOpenCompanionFiles({
        missionId: missionObj.id,
        scope: matched.scope,
        mode: 'browse',
        ...(matched.kind === 'external'
          ? { externalPath: matched.externalPath }
          : { path: matched.relPath, ...(fallbackSharedPath ? { fallbackSharedPath } : {}) }),
        line: matched.line,
      });
      return true;
    },
    [activeMission, handleOpenCompanionFiles]
  );

  const handleConsumeFilesJumpTarget = useCallback((nonce: number) => {
    setFilesJumpTarget((prev) => (prev && prev.nonce === nonce ? null : prev));
  }, []);

  const handleConsumeSplitFilesJumpTarget = useCallback((nonce: number) => {
    setSplitFilesJumpTarget((prev) => (prev && prev.nonce === nonce ? null : prev));
  }, []);

  const handleCompanionFilesStateChange = useCallback((snapshot: CompanionFilesSnapshot) => {
    companionFilesSnapshotRef.current = snapshot;
  }, []);

  useEffect(() => {
    setFilesJumpTarget((prev) => (prev && prev.missionId !== activeMissionId ? null : prev));
    setSplitFilesJumpTarget((prev) => (prev && prev.missionId !== activeMissionId ? null : prev));
    companionFilesSnapshotRef.current = null;
  }, [activeMissionId]);

  useEffect(() => {
    if (activeTab === 'files') {
      setFilesTabMounted(true);
    }
  }, [activeTab]);

  useEffect(() => {
    if (hasFilesSplit) {
      setSplitFilesMounted(true);
    }
  }, [hasFilesSplit]);

  // Removed nodes must not occupy tab slots or be chosen as a fallback on close.
  useEffect(() => {
    if (!activeMission) return;
    const validIds = new Set(activeMission.nodes.map((n) => n.id));
    setOpenNodeTabs(prev => prev.every(id => validIds.has(id)) ? prev : prev.filter(id => validIds.has(id)));
    setPaneTree((prev) => pruneInvalidNodeLeaves(prev, validIds));
  }, [activeMission]);

  // Idle-prefetch the lazy FilesTab chunk once connected so first click / Cmd+Click opens instantaneously
  useEffect(() => {
    if (!daemonConnected || filesTabMounted) return;
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const trigger = () => {
      void loadFilesTab().catch(() => {});
    };
    if (typeof win.requestIdleCallback === 'function') {
      const id = win.requestIdleCallback(trigger, { timeout: 3000 });
      return () => {
        win.cancelIdleCallback?.(id);
      };
    }
    const timer = window.setTimeout(trigger, 1800);
    return () => window.clearTimeout(timer);
  }, [daemonConnected, filesTabMounted]);

  // Execute Reconcile (Live Daemon REST API when connected, Demo fallback otherwise)
  const executeReconcileForMission = useCallback(
    (missionId: string, options?: { respawnStopped?: boolean }) => {
      if (daemonConnected) {
        void (async () => {
          try {
            const res = await daemonApi.reconcileMission(missionId, {
              dryRun: false,
              respawnStopped: options?.respawnStopped ?? true,
            });
            await refreshActiveMissionFromDaemon(missionId);
            setShowReconcileModal(false);
            pushToast({
              tone: 'success',
              title: tr('Reconcile 已执行（对齐 {0} 个节点）', res.applied.length),
              description:
                res.applied.length > 0
                  ? res.applied.map((a) => `${a.nodeId}(${a.action})`).join(', ')
                  : tr('所有节点均已处于最新对齐状态'),
            });
          } catch (err) {
            pushToast({
              tone: 'warning',
              title: tr('Reconcile 执行失败'),
              description: err instanceof Error ? err.message : String(err),
            });
          }
        })();
        return;
      }
      const t = nowTimeStr();
      let recoveredSummary = '';

      setMissions((prev) =>
        prev.map((m) => {
          if (m.id !== missionId) return m;
          const issues = computeMissionReconcileIssues(m.nodes);
          if (issues.length === 0) return m;

          const offlineMachines = new Set(
            issues.filter((i) => i.state === 'machine_offline').map((i) => i.machine)
          );
          recoveredSummary = issues.map((i) => `${i.nodeId}(${i.state})`).join(', ');

          const reconcileEvent: AuditEvent = {
            id: `ev-rec-${Date.now()}`,
            timestamp: t,
            from: 'muho-reconciler',
            to: issues.map((i) => i.nodeId).join(', '),
            deliveryType: 'reconcile',
            summary: tr('Reconcile 完成（{0} 项对齐）：{1}', issues.length, recoveredSummary),
            payload: {
              mission_id: m.id,
              resolved_issues: issues.map((i) => ({
                node: i.nodeId,
                previous_state: i.state,
                action: i.plannedAction,
              })),
            },
            hcTrace: {
              machine:
                offlineMachines.size > 0
                  ? Array.from(offlineMachines).join(', ')
                  : (issues[0]?.machine ?? 'local'),
              pane: issues.map((i) => i.nodeId).join(', '),
              statusAtSend: 'reconciled',
              action:
                offlineMachines.size > 0
                  ? `hc machine login + ssh -R tunnel restore + reconcile`
                  : 'hc-core reconcile (resume / hot-label sync)',
            },
            relatedNodeId: issues[0]?.nodeId,
          };

          const nextNodes = m.nodes.map((n) => {
            if (n.reconcileState === 'synced') return n;
            const prevState = n.reconcileState;
            let recLine = '';
            if (prevState === 'stopped') {
              recLine = n.agent
                ? tr('[muho-reconcile] ✓ 原坐标重建 Pane {0} 并执行 {1} --resume {2}。', n.hc.paneId, n.agent.client, n.agent.sessionId)
                : tr('[muho-reconcile] ✓ 原坐标重建纯 Terminal Pane {0}。', n.hc.paneId);
            } else if (prevState === 'drifted') {
              recLine = tr('[muho-reconcile] ✓ 热更新 hc terminal.label({0})：muho.tag={1}, muho.parent={2}（零重启对齐）。', n.hc.paneId, n.hc.tag, n.parent ?? 'null');
            } else if (prevState === 'machine_offline') {
              recLine = tr('[muho-reconcile] ✓ hc machine login {0} 凭据已续签，SSH -R 反向隧道与会话镜像已自动恢复。', n.hc.machine);
            } else {
              recLine = tr('[muho-reconcile] ✓ 节点状态已重新对齐 (synced)。');
            }

            return {
              ...n,
              reconcileState: 'synced' as const,
              reconcileNote: undefined,
              status:
                n.status === 'disconnected' ? (n.agent ? 'done' : 'idle') : n.status,
              statusReason:
                prevState === 'stopped' && n.agent
                  ? tr('已通过 --resume {0} 恢复', n.agent.sessionId)
                  : n.statusReason,
              terminalLines: [
                ...n.terminalLines,
                {
                  id: `rec-${Date.now()}-${n.id}`,
                  time: t,
                  kind: 'success' as const,
                  text: recLine,
                },
              ],
            };
          });

          // Resolve any machine_offline inbox items for machines brought back online
          const nextInbox = m.inboxItems.map((item) =>
            item.kind === 'machine_offline' && !item.resolved
              ? {
                  ...item,
                  resolved: true,
                  resolvedNote: tr('已通过 Reconcile 完成 hc machine login 并恢复连接'),
                }
              : item
          );

          return {
            ...m,
            nodes: nextNodes,
            inboxItems: nextInbox,
            auditEvents: [reconcileEvent, ...m.auditEvents],
          };
        })
      );

      setShowReconcileModal(false);
      pushToast({
        tone: 'success',
        title: tr('hc-core 拓扑已完成 Reconcile 对齐'),
        description: recoveredSummary || tr('所有受管节点均已恢复 synced 状态'),
      });
    },
    [daemonConnected, pushToast, refreshActiveMissionFromDaemon]
  );

  // Multi-state drift simulation (stopped | drifted | machine_offline)
  const handleSimulateDrift = (scenario: DriftScenario) => {
    if (!activeMission) return;
    const missionId = activeMission.id;
    const t = nowTimeStr();

    if (scenario === 'stopped') {
      const target =
        activeMission.nodes.find((n) => n.id === 'exp_executor_r2') ??
        activeMission.nodes.find((n) => n.hc.machine !== 'local') ??
        activeMission.nodes[activeMission.nodes.length - 1];
      if (!target) return;

      updateMissionById(missionId, (m) => ({
        ...m,
        nodes: m.nodes.map((n) =>
          n.id === target.id
            ? {
                ...n,
                status: 'disconnected',
                reconcileState: 'stopped',
                reconcileNote: tr('Pane {0} 意外退出', n.hc.paneId),
                statusReason: tr('hc-core Pane 意外退出（reconcile_state=stopped）'),
                terminalLines: [
                  ...n.terminalLines,
                  {
                    id: `drift-${Date.now()}`,
                    time: t,
                    kind: 'stderr',
                    text: `[hc-core] WARN: pane ${n.hc.paneId} on ${n.hc.machine} exited unexpectedly (PTY drop). reconcile_state -> stopped.`,
                  },
                ],
              }
            : n
        ),
      }));

      pushToast({
        tone: 'warning',
        title: tr('模拟 Pane 退出 (stopped)：{0}', target.id),
        description: tr('可打开 Dry-Run Reconcile 预览原坐标 --resume 计划'),
        actionLabel: tr('查看 Dry-Run'),
        onAction: () => {
          closeAllOverlays();
          setShowReconcileModal(true);
        },
      });
    } else if (scenario === 'drifted') {
      const target =
        activeMission.nodes.find((n) => n.parent !== null) ?? activeMission.nodes[0];
      if (!target) return;

      updateMissionById(missionId, (m) => ({
        ...m,
        nodes: m.nodes.map((n) =>
          n.id === target.id
            ? {
                ...n,
                reconcileState: 'drifted',
                reconcileNote: `live hc label muho.tag="legacy-tmp" ≠ desired "${n.hc.tag}"`,
                terminalLines: [
                  ...n.terminalLines,
                  {
                    id: `hdrift-${Date.now()}`,
                    time: t,
                    kind: 'warning',
                    text: tr('[muho-reconciler] 检测到热漂移 (drifted)：hc terminal labels (muho.tag/muho.parent) 与 mission.yaml 不一致，可通过 terminal.label 零重启对齐。'),
                  },
                ],
              }
            : n
        ),
      }));

      pushToast({
        tone: 'warning',
        title: tr('模拟标签热漂移 (drifted)：{0}', target.id),
        description: tr('支持零重启热更新 hc terminal.label 对齐'),
        actionLabel: tr('打开 Dry-Run'),
        onAction: () => {
          closeAllOverlays();
          setShowReconcileModal(true);
        },
      });
    } else if (scenario === 'machine_offline') {
      const remoteMachine =
        activeMission.nodes.find((n) => n.hc.machine !== 'local')?.hc.machine ??
        'gpu1.tailnet';
      const affectedNodes = activeMission.nodes.filter(
        (n) => n.hc.machine === remoteMachine
      );
      if (affectedNodes.length === 0) return;

      const offlineInboxId = `inbox-offline-${remoteMachine}`;

      updateMissionById(missionId, (m) => {
        const alreadyHasOpen = m.inboxItems.some(
          (i) => i.id === offlineInboxId && !i.resolved
        );
        const newInboxItem: InboxItem = {
          id: offlineInboxId,
          nodeId: remoteMachine,
          kind: 'machine_offline',
          title: tr('远端机器 {0} SSH/2FA 凭据过期 (needs_login)', remoteMachine),
          summary: tr('影响 {0} 个受管节点（{1}）。已按 v1.0 设计标记为 machine_offline，绝不误标 stopped。', affectedNodes.length, affectedNodes
            .map((n) => n.id)
            .join(', ')),
          detail: tr('控制面已暂停向 {0} 的消息投递与 line_offset 会话镜像，防止 Reconciler 重复创建节点。请执行 hc machine login {1} 续签后自动恢复 SSH -R 反向隧道。', remoteMachine, remoteMachine),
          severity: 'urgent',
          timestamp: t.slice(0, 5),
          resolved: false,
          quickActions: [
            {
              id: `login-${remoteMachine}`,
              label: tr('执行 hc machine login {0}', remoteMachine),
              primary: true,
              replyText: tr('已完成 hc machine login {0}，恢复 SSH -R 反向隧道与所有节点连接。', remoteMachine),
              machineLoginTarget: remoteMachine,
            },
          ],
        };

        return {
          ...m,
          nodes: m.nodes.map((n) =>
            n.hc.machine === remoteMachine
              ? {
                  ...n,
                  reconcileState: 'machine_offline',
                  reconcileNote: tr('{0} needs_login（SSH/2FA 过期）', remoteMachine),
                  terminalLines: [
                    ...n.terminalLines,
                    {
                      id: `off-${Date.now()}-${n.id}`,
                      time: t,
                      kind: 'stderr',
                      text: `[hc machine.list] ${remoteMachine} -> needs_login. Node marked machine_offline (NOT stopped); paused delivery & mirror.`,
                    },
                  ],
                }
              : n
          ),
          inboxItems: alreadyHasOpen ? m.inboxItems : [newInboxItem, ...m.inboxItems],
        };
      });

      pushToast({
        tone: 'warning',
        title: tr('远端机器 {0} 进入 needs_login (machine_offline)', remoteMachine),
        description: tr('已向 Priority Inbox 推送 hc machine login 操作卡（未误标 stopped）'),
        actionLabel: tr('打开 Inbox'),
        onAction: () => {
          closeAllOverlays();
          setShowInbox(true);
        },
      });
    }
  };

  // Send message from Agent hc terminal input bar (with real Queued Mailbox!)
  const handleSendMessage = (nodeId: string, text: string, mode: 'aware' | 'steer') => {
    if (!activeMission) return;
    const missionId = activeMission.id;
    const targetNode = activeMission.nodes.find((n) => n.id === nodeId);
    if (!targetNode) return;
    if (daemonConnected) {
      void (async () => {
        try {
          const receipt = await daemonApi.sendMessage(missionId, nodeId, {
            content: text,
            urgent: mode === 'steer',
            expects_reply: false,
          });
          await refreshActiveMissionFromDaemon(missionId);
          pushToast({
            tone: receipt.delivery_mode === 'steer' ? 'warning' : 'success',
            title:
              receipt.delivery_mode === 'steer'
                ? tr('已通过紧急 Steer 注入 {0}', nodeId)
                : tr('消息已进入 {0} 状态感知投递通道', nodeId),
            description: `ID: ${receipt.message_id} · ${receipt.status}`,
          });
        } catch (err) {
          pushToast({
            tone: 'warning',
            title: tr('发送至 {0} 失败', nodeId),
            description: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return;
    }
    const t = nowTimeStr();
    const isBusy = targetNode.status === 'working' || targetNode.status === 'blocked';
    const isQueued = mode === 'aware' && isBusy;
    const deliveryType = mode === 'steer' ? 'steer' : isQueued ? 'queued' : 'delivered';

    const auditEv: AuditEvent = {
      id: `ev-msg-${Date.now()}`,
      timestamp: t,
      from: tr('human (Web 工作台)'),
      to: nodeId,
      deliveryType,
      summary:
        mode === 'steer'
          ? tr('紧急 Steer 直注：{0}', text)
          : isQueued
          ? tr('状态感知入队（目标 {0}，未打断）：{1}', targetNode.status, text)
          : tr('状态感知直达（目标 {0}）：{1}', targetNode.status, text),
      payload: {
        mode,
        expects_reply: true,
        text,
        target_status: targetNode.status,
      },
      hcTrace: {
        machine: targetNode.hc.machine,
        pane: `${targetNode.hc.space} / ${targetNode.hc.tag} / ${targetNode.hc.paneId}`,
        statusAtSend: targetNode.status,
        action:
          mode === 'steer'
            ? 'hc terminal.send --steer-immediate'
            : isQueued
            ? 'muho.mailbox.enqueue (auto-flush on idle|done)'
            : 'hc terminal.send (per-target FIFO lock)',
      },
      relatedNodeId: nodeId,
    };

    const queuedItem: QueuedMessage | null = isQueued
      ? {
          id: `qm-${Date.now()}`,
          from: 'human',
          text,
          timestamp: t,
          expectsReply: true,
          source: 'terminal',
        }
      : null;

    const newLines = isQueued
      ? [
          {
            id: `u-${Date.now()}-1`,
            time: t,
            kind: 'muho' as const,
            text: tr('[muho-mailbox] 检测到 {0} 当前处于 {1}，消息已安全入队（未打断执行）。点击上方“模拟完成回合 → done”即可查看 <muho_inbox> 自动合并投递。', nodeId, targetNode.status),
          },
        ]
      : [
          {
            id: `u-${Date.now()}-1`,
            time: t,
            kind: 'human' as const,
            text:
              mode === 'steer'
                ? tr('[人类 · 紧急 Steer] {0}', text)
                : tr('[人类 · 状态感知直达] {0}', text),
          },
          {
            id: `u-${Date.now()}-2`,
            time: t,
            kind: 'agent' as const,
            text: tr('收到指令，正在结合当前 Mission 上下文与 shared/ 状态执行更新，完成后同步回填看板与审计账本。'),
          },
        ];

    updateMissionById(missionId, (m) => ({
      ...m,
      nodes: m.nodes.map((n) =>
        n.id === nodeId
          ? {
              ...n,
              status:
                !isQueued && (n.status === 'need_human' || n.status === 'blocked')
                  ? 'working'
                  : n.status,
              queuedMessages: queuedItem
                ? [...n.queuedMessages, queuedItem]
                : n.queuedMessages,
              terminalLines: [...n.terminalLines, ...newLines],
            }
          : n
      ),
      auditEvents: [auditEv, ...m.auditEvents],
    }));

    pushToast({
      tone: mode === 'steer' ? 'warning' : 'info',
      title:
        mode === 'steer'
          ? tr('已向 {0} 发送紧急 Steer', nodeId)
          : isQueued
          ? tr('消息已安全入队（未打断 {0}）', nodeId)
          : tr('已直达投递至 {0} 的 hc 窗口', nodeId),
      description: isQueued
        ? tr('可点击“模拟完成回合 → done”验证自动合并投递')
        : tr('已同步落盘至通信记录 (Audit)'),
    });
  };

  // Complete turn -> done + auto-flush queued messages as coalesced <muho_inbox>
  const handleCompleteTurnFlush = (nodeId: string) => {
    if (!activeMission) return;
    const missionId = activeMission.id;
    const node = activeMission.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    const t = nowTimeStr();
    const queued = node.queuedMessages;

    const inboxBlockLines =
      queued.length > 0
        ? [
            {
              id: `fl-${Date.now()}-1`,
              time: t,
              kind: 'success' as const,
              text: `[hc-core status] ${nodeId} turn finished: working → done (status.state="done")`,
            },
            {
              id: `fl-${Date.now()}-2`,
              time: t,
              kind: 'muho' as const,
              text: tr('[muho-delivery] 自动合并刷新 {0} 条排队消息为单个 <muho_inbox> 块（无 done 死锁）：\n<muho_inbox count="{1}">\n{2}\n</muho_inbox>', queued.length, queued.length, queued
                .map(
                  (q, idx) =>
                    `  ${idx + 1}. [from=${q.from} expects_reply=${q.expectsReply}] ${q.text}`
                )
                .join('\n')),
            },
            {
              id: `fl-${Date.now()}-3`,
              time: t,
              kind: 'agent' as const,
              text: tr('已收到 <muho_inbox> 全部 {0} 条消息，立即按优先级逐项处理并更新 shared/kanban/。', queued.length),
            },
          ]
        : [
            {
              id: `fl-${Date.now()}-1`,
              time: t,
              kind: 'success' as const,
              text: tr('[hc-core status] {0} turn finished: working → done（当前无待投递队列）。', nodeId),
            },
          ];

    const flushEvent: AuditEvent | null =
      queued.length > 0
        ? {
            id: `ev-fl-${Date.now()}`,
            timestamp: t,
            from: 'muho-delivery',
            to: nodeId,
            deliveryType: 'delivered',
            summary: tr('回合完成自动投递：合并刷新 {0} 条排队消息为 <muho_inbox>', queued.length),
            payload: {
              coalesced_count: queued.length,
              messages: queued.map((q) => ({
                from: q.from,
                expects_reply: q.expectsReply,
                text: q.text,
              })),
            },
            hcTrace: {
              machine: node.hc.machine,
              pane: `${node.hc.space} / ${node.hc.tag} / ${node.hc.paneId}`,
              statusAtSend: 'done (auto-flush trigger)',
              action: 'hc terminal.send(<muho_inbox>, no if=idle)',
            },
            relatedNodeId: nodeId,
          }
        : null;

    updateMissionById(missionId, (m) => ({
      ...m,
      nodes: m.nodes.map((n) =>
        n.id === nodeId
          ? {
              ...n,
              status: 'done',
              statusReason:
                queued.length > 0
                  ? tr('回合完成，已自动投递 {0} 条排队消息', queued.length)
                  : tr('当前回合已完成 (done)'),
              queuedMessages: [],
              terminalLines: [...n.terminalLines, ...inboxBlockLines],
            }
          : n
      ),
      auditEvents: flushEvent ? [flushEvent, ...m.auditEvents] : m.auditEvents,
    }));

    pushToast({
      tone: 'success',
      title:
        queued.length > 0
          ? tr('{0} → done，已自动刷新 {1} 条排队消息', nodeId, queued.length)
          : tr('{0} 已切换至 done 状态', nodeId),
      description:
        queued.length > 0
          ? tr('已合并为 <muho_inbox> 块注入并记录 delivered 审计事件')
          : undefined,
    });
  };

  // Force Steer all queued messages immediately
  const handleFlushQueuedSteer = (nodeId: string) => {
    if (!activeMission) return;
    const missionId = activeMission.id;
    const node = activeMission.nodes.find((n) => n.id === nodeId);
    if (!node || node.queuedMessages.length === 0) return;
    const t = nowTimeStr();
    const queued = node.queuedMessages;

    const steerEvent: AuditEvent = {
      id: `ev-stq-${Date.now()}`,
      timestamp: t,
      from: tr('human (Web 工作台)'),
      to: nodeId,
      deliveryType: 'steer',
      summary: tr('紧急 Steer 强推全部 {0} 条排队消息', queued.length),
      payload: {
        forced_count: queued.length,
        messages: queued.map((q) => q.text),
      },
      hcTrace: {
        machine: node.hc.machine,
        pane: `${node.hc.space} / ${node.hc.tag} / ${node.hc.paneId}`,
        statusAtSend: node.status,
        action: 'hc terminal.send --steer-flush-queue',
      },
      relatedNodeId: nodeId,
    };

    updateMissionById(missionId, (m) => ({
      ...m,
      nodes: m.nodes.map((n) =>
        n.id === nodeId
          ? {
              ...n,
              queuedMessages: [],
              terminalLines: [
                ...n.terminalLines,
                {
                  id: `stq-${Date.now()}`,
                  time: t,
                  kind: 'human',
                  text: tr('[紧急 Steer 强推 {0} 条队列消息]\n{1}', queued.length, queued
                    .map((q, i) => `  ${i + 1}. [${q.from}] ${q.text}`)
                    .join('\n')),
                },
              ],
            }
          : n
      ),
      auditEvents: [steerEvent, ...m.auditEvents],
    }));

    pushToast({
      tone: 'warning',
      title: tr('已紧急 Steer 强推 {0} 条排队消息至 {1}', queued.length, nodeId),
    });
  };

  // Pure Terminal quick shell command & live tail
  const handleTerminalQuickCommand = (nodeId: string, cmd: string) => {
    if (!activeMission) return;
    const missionId = activeMission.id;
    const node = activeMission.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    const t = nowTimeStr();

    let output = `[pty@${node.hc.machine}] executed: ${cmd} (exit 0)`;
    if (cmd === 'nvidia-smi') {
      output =
        '| GPU 0: NVIDIA A100-SXM4-80GB | 61°C | 342W / 400W | 41280MiB / 81920MiB | 95% Util |\n| GPU 1: NVIDIA A100-SXM4-80GB | 59°C | 318W / 400W | 38910MiB / 81920MiB | 92% Util |';
    } else if (cmd.startsWith('tail')) {
      output =
        '[14:32:01] step=1410 loss=0.1402 val_top1=91.4%\n[14:32:19] step=1420 loss=0.1389 val_top1=91.5% (saved metrics.json)';
    } else if (cmd === 'Ctrl+C') {
      output = '^C\n[pty] sent SIGINT to foreground process group (observe: false)';
    }

    updateMissionById(missionId, (m) => ({
      ...m,
      nodes: m.nodes.map((n) =>
        n.id === nodeId
          ? {
              ...n,
              terminalLines: [
                ...n.terminalLines,
                {
                  id: `sh-${Date.now()}-1`,
                  time: t,
                  kind: 'cmd',
                  text: `$ ${cmd}`,
                },
                {
                  id: `sh-${Date.now()}-2`,
                  time: t,
                  kind: cmd === 'Ctrl+C' ? 'warning' : 'stdout',
                  text: output,
                },
              ],
            }
          : n
      ),
    }));
  };

  const handleAppendTerminalLine = useCallback(
    (nodeId: string, text: string) => {
      const t = nowTimeStr();
      setMissions((prev) =>
        prev.map((m) =>
          m.id !== activeMissionId
            ? m
            : {
                ...m,
                nodes: m.nodes.map((n) =>
                  n.id === nodeId
                    ? {
                        ...n,
                        terminalLines: [
                          ...n.terminalLines.slice(-80),
                          {
                            id: `tail-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                            time: t,
                            kind: 'stdout',
                            text,
                          },
                        ],
                      }
                    : n
                ),
              }
        )
      );
    },
    [activeMissionId]
  );

  // Save Mission AGENTS.md & push live sync notice to active Agent nodes
  const handleSaveAgentsMd = (newAgentsMd: string) => {
    if (!activeMission) return;
    const missionId = activeMission.id;
    if (daemonConnected) {
      void (async () => {
        try {
          await daemonApi.saveAgentsMd(missionId, newAgentsMd, true);
          await refreshActiveMissionFromDaemon(missionId);
          pushToast({
            tone: 'success',
            title: tr('Mission AGENTS.md 已保存并广播'),
            description: tr('已落盘至 .muho/missions/<id>/AGENTS.md 并推送通知至活跃节点'),
          });
        } catch (err) {
          pushToast({
            tone: 'warning',
            title: tr('保存 AGENTS.md 失败'),
            description: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return;
    }
    const t = nowTimeStr();
    const activeAgents = activeMission.nodes.filter(
      (n) => n.agent !== null && n.status !== 'disconnected' && n.reconcileState !== 'machine_offline'
    );

    const syncEv: AuditEvent = {
      id: `ev-ag-${Date.now()}`,
      timestamp: t,
      from: tr('human (.muho/ 编辑器)'),
      to: activeAgents.map((n) => n.id).join(', ') || 'all-agents',
      deliveryType: 'delivered',
      summary: tr('更新 Mission AGENTS.md 并向 {0} 个活跃节点推送规则更新通知', activeAgents.length),
      payload: {
        file: `.muho/missions/${missionId}/AGENTS.md`,
        notified_nodes: activeAgents.map((n) => n.id),
      },
      hcTrace: {
        machine: 'multi-host',
        pane: activeAgents.map((n) => `${n.hc.machine}:${n.hc.paneId}`).join(', '),
        statusAtSend: 'synced',
        action: 'PUT /api/missions/:id/agents-md + muho-sync notify',
      },
      relatedNodeId: activeAgents[0]?.id,
    };

    updateMissionById(missionId, (m) => ({
      ...m,
      agentsMd: newAgentsMd,
      nodes: m.nodes.map((n) =>
        n.agent !== null && n.status !== 'disconnected'
          ? {
              ...n,
              terminalLines: [
                ...n.terminalLines,
                {
                  id: `ag-sync-${Date.now()}-${n.id}`,
                  time: t,
                  kind: 'muho',
                  text: tr('[muho-sync] Mission AGENTS.md 已更新并推送至当前节点（新规则立即生效，将在后续执行中遵循）。'),
                },
              ],
            }
          : n
      ),
      auditEvents: [syncEv, ...m.auditEvents],
    }));

    pushToast({
      tone: 'success',
      title: tr('Mission AGENTS.md 已保存并推送'),
      description: tr('已向 {0} 个活跃智能体节点下发规则更新通知', activeAgents.length),
    });
  };

  const handleUpdateNode = async (nodeId: string, patch: NodeUpdatePayload) => {
    if (!activeMission) return;
    const missionId = activeMission.id;
    if (daemonConnected) {
      try {
        const res = await daemonApi.updateNode(missionId, nodeId, patch);
        setEditTargetNodeId(null);
        await refreshActiveMissionFromDaemon(missionId);
        pushToast({
          tone: 'success',
          title: res.restarted ? tr('已更新并重启节点 {0}', nodeId) : tr('已更新节点 {0}', nodeId),
          description: res.restarted
            ? res.clientChanged
              ? tr('已清空原会话并以新 Harness 启动')
              : tr('节点已按新配置启动')
            : res.needsRestart
              ? tr('配置已保存，重启节点后生效')
              : tr('已同步写入 mission.yaml'),
        });
      } catch (err) {
        pushToast({
          tone: 'warning',
          title: tr('更新节点 {0} 失败', nodeId),
          description: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    updateMissionById(missionId, (m) => ({
      ...m,
      nodes: m.nodes.map((n) =>
        n.id === nodeId
          ? {
              ...n,
              ...(patch.name !== undefined ? { name: patch.name?.trim() || undefined } : {}),
              description: patch.description,
              parent: patch.parent,
              hc: { ...n.hc, ...patch.hc },
              workspace: { ...n.workspace, ...patch.workspace },
              agent:
                n.agent && patch.agent
                  ? {
                      ...n.agent,
                      client: patch.agent.client,
                      role: patch.agent.role,
                      sessionId:
                        patch.agent.client !== n.agent.client ? '' : n.agent.sessionId,
                      config:
                        patch.agent.config?.model || patch.agent.config?.effort
                          ? {
                              ...(patch.agent.config.model
                                ? { model: patch.agent.config.model }
                                : {}),
                              ...(patch.agent.config.effort
                                ? { effort: patch.agent.config.effort }
                                : {}),
                            }
                          : undefined,
                    }
                  : n.agent,
            }
          : n
      ),
    }));
    setEditTargetNodeId(null);
    pushToast({ tone: 'success', title: tr('已更新节点 {0}', nodeId) });
  };

  const requestDeleteNode = (nodeId: string) => {
    const targetNode = activeMission?.nodes.find((n) => n.id === nodeId);
    // Adopted external terminals default to detach (preserve running process in Herdr)
    setDeleteKillTerminal(targetNode?.ownership !== 'adopted');
    setDeleteTargetNodeId(nodeId);
  };

  const handleConfirmDeleteNode = async () => {
    if (!activeMission || !deleteTargetNodeId || deletingNode) return;
    const missionId = activeMission.id;
    const nodeId = deleteTargetNodeId;

    if (daemonConnected) {
      setDeletingNode(true);
      try {
        await daemonApi.deleteNode(missionId, nodeId, deleteKillTerminal);
        await refreshActiveMissionFromDaemon(missionId);
        setOpenNodeTabs((prev) => prev.filter((id) => id !== nodeId));
        setPaneTree((prev) => {
          const validIds = new Set(
            (activeMission?.nodes ?? []).filter((n) => n.id !== nodeId).map((n) => n.id),
          );
          return pruneInvalidNodeLeaves(prev, validIds);
        });
        if (selectedNodeId === nodeId) setSelectedNodeId('');
        setDeleteTargetNodeId(null);
        pushToast({
          tone: 'success',
          title: tr('已删除节点 {0}', nodeId),
          description: deleteKillTerminal ? tr('已同步关闭 hc-core 终端进程') : tr('已从 mission.yaml 移除'),
        });
      } catch (err) {
        pushToast({
          tone: 'warning',
          title: tr('删除节点 {0} 失败', nodeId),
          description: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setDeletingNode(false);
      }
      return;
    }

    updateMissionById(missionId, (m) => ({
      ...m,
      nodes: withoutNode(m.nodes, nodeId),
    }));
    setOpenNodeTabs((prev) => prev.filter((id) => id !== nodeId));
    setPaneTree((prev) => {
      const validIds = new Set(
        (activeMission?.nodes ?? []).filter((n) => n.id !== nodeId).map((n) => n.id),
      );
      return pruneInvalidNodeLeaves(prev, validIds);
    });
    if (selectedNodeId === nodeId) setSelectedNodeId('');
    setDeleteTargetNodeId(null);
    pushToast({ tone: 'success', title: tr('已删除节点 {0}', nodeId) });
  };

  // Adopt one or more existing live hc terminals into the Mission without restarting them
  const handleAdoptNodes = async (items: AdoptTerminalInput[]) => {
    if (!activeMission) return;
    const missionId = activeMission.id;
    if (!daemonConnected || items.length === 0) return;
    try {
      const res = await daemonApi.adoptNodes(missionId, items);
      setSpawnParentId(undefined);
      await refreshActiveMissionFromDaemon(missionId);
      const adoptedIds = (res.adopted ?? []).map((n) => n.id).filter(Boolean);
      const firstId = adoptedIds[0];
      if (firstId) handleOpenNodeTab(firstId, adoptedIds);
      pushToast({
        tone: 'success',
        title: tr('已无损接入 {0} 个现有终端', adoptedIds.length || items.length),
        description: tr('原进程保持运行并保留原 Herdr 分组：{0}', adoptedIds.join(', ')),
      });
    } catch (err) {
      pushToast({
        tone: 'warning',
        title: tr('接入已有终端失败'),
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  // Spawn a child node dynamically
  const handleSpawnNode = async (newNode: MuhoNode, startupCommand?: string) => {
    if (!activeMission) return;
    const missionId = activeMission.id;
    if (daemonConnected) {
      try {
        const res = await daemonApi.addNode(missionId, newNode, true, startupCommand);
        setSpawnParentId(undefined);
        await refreshActiveMissionFromDaemon(missionId);
        handleOpenNodeTab(newNode.id);
        const offline = res.node?.reconcileState === 'machine_offline';
        pushToast({
          tone: offline ? 'warning' : 'success',
          title: offline ? tr('节点 {0} 已写入配置，但目标机器离线', newNode.id) : tr('已派生并拉起节点 {0}', newNode.id),
          description: offline
            ? tr('请先执行 hc machine login {0}，再点击 Reconcile 拉起', newNode.hc.machine)
            : tr('已写入 mission.yaml 并在 {0} 创建 hc 窗口', newNode.hc.machine),
        });
      } catch (err) {
        pushToast({
          tone: 'warning',
          title: tr('派生节点 {0} 失败', newNode.id),
          description: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }
    const t = nowTimeStr();
    const ev: AuditEvent = {
      id: `ev-sp-${Date.now()}`,
      timestamp: t,
      from: newNode.parent ?? tr('human (Web 工作台)'),
      to: newNode.id,
      deliveryType: 'delegate',
      summary: tr('派生新{0}节点 {1} ({2}) 并同步更新 mission.yaml', newNode.agent ? tr('智能体') : tr('纯 Terminal '), newNode.id, newNode.hc.machine),
      payload: {
        node_id: newNode.id,
        parent: newNode.parent,
        machine: newNode.hc.machine,
        effective_workspace_path: newNode.workspace.effectivePath,
        inherit_from: newNode.workspace.inheritFrom ?? null,
        agent: newNode.agent?.client ?? null,
      },
      hcTrace: {
        machine: newNode.hc.machine,
        pane: `${newNode.hc.space} / ${newNode.hc.tag} / ${newNode.hc.paneId}`,
        statusAtSend: 'spawned',
        action: newNode.agent
          ? 'muho_delegate (hc terminal.run + auto-subscribe)'
          : 'muho_spawn_terminal (keep=true, inherit_from)',
      },
      relatedNodeId: newNode.id,
    };

    updateMissionById(missionId, (m) => ({
      ...m,
      nodes: [...m.nodes, newNode],
      auditEvents: [ev, ...m.auditEvents],
    }));

    setSpawnParentId(undefined);
    handleOpenNodeTab(newNode.id);
    pushToast({
      tone: 'success',
      title: tr('已派生节点 {0}', newNode.id),
      description: tr('已实时写入 mission.yaml 并对齐 hc-core 窗口 {0}', newNode.hc.paneId),
    });
  };

  const [restartingNodeIds, setRestartingNodeIds] = useState<Set<string>>(() => new Set());

  // Quick Harness switch from NodeTerminalPanel top-right dropdown
  const handleSwitchNodeHarness = (nodeId: string, nextClient: HarnessClient) => {
    if (!activeMission) return;
    const missionId = activeMission.id;
    const node = activeMission.nodes.find((n) => n.id === nodeId);
    if (!node || !node.agent || node.agent.client === nextClient) return;
    const nextLabel = HARNESS_UI_META[nextClient]?.shortLabel ?? nextClient;
    if (!daemonConnected) {
      updateMissionById(missionId, (m) => ({
        ...m,
        nodes: m.nodes.map((n) =>
          n.id === nodeId && n.agent
            ? {
                ...n,
                agent: {
                  ...n.agent,
                  client: nextClient,
                  sessionId: '',
                  config: undefined,
                },
              }
            : n,
        ),
      }));
      pushToast({
        tone: 'success',
        title: tr('已切换节点 {0} 至 {1}', nodeId, nextLabel),
      });
      return;
    }

    setRestartingNodeIds((prev) => {
      const next = new Set(prev);
      next.add(nodeId);
      return next;
    });
    const shouldRestart = node.reconcileState !== 'machine_offline';
    void (async () => {
      try {
        const res = await daemonApi.updateNode(missionId, nodeId, {
          agent: {
            client: nextClient,
            config: { model: '', effort: '' },
          },
          restart: shouldRestart,
        });
        await refreshActiveMissionFromDaemon(missionId);
        pushToast({
          tone: 'success',
          title: tr('已切换节点 {0} 至 {1}', nodeId, nextLabel),
          description: res.restarted
            ? tr('已清空原会话并以新 Harness 启动')
            : tr('已写入 mission.yaml；机器上线或重启后生效'),
        });
      } catch (err) {
        pushToast({
          tone: 'warning',
          title: tr('切换节点 {0} Harness 失败', nodeId),
          description: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setRestartingNodeIds((prev) => {
          const next = new Set(prev);
          next.delete(nodeId);
          return next;
        });
      }
    })();
  };

  // Restart / Resume managed node (live or disconnected)
  const handleRestartNode = (nodeId: string, options?: NodeResumeOptions) => {
    if (!activeMission) return;
    const missionId = activeMission.id;
    const node = activeMission.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    if (!daemonConnected) {
      handleToggleWindowClose(nodeId);
      return;
    }
    setRestartingNodeIds((prev) => {
      const next = new Set(prev);
      next.add(nodeId);
      return next;
    });
    void (async () => {
      try {
        const res = await daemonApi.resumeNode(missionId, nodeId, options);
        await refreshActiveMissionFromDaemon(missionId);
        const resumed = res.action === 'resume' && Boolean(res.session_id);
        pushToast({
          tone: 'success',
          title: node.agent
            ? options?.fresh
              ? tr('节点 {0} 已全新重启', nodeId)
              : resumed
                ? tr('节点 {0} 已重启并恢复会话', nodeId)
                : tr('节点 {0} 已重启', nodeId)
            : tr('终端 {0} 已重启', nodeId),
          description: resumed
            ? tr('会话: {0} · 新 hc 地址: {1}', res.session_id, res.address)
            : tr('新 hc 地址: {0}', res.address),
        });
      } catch (err) {
        if (options?.sessionId) void refreshActiveMissionFromDaemon(missionId);
        pushToast({
          tone: 'warning',
          title: tr('重启节点 {0} 失败', nodeId),
          description: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setRestartingNodeIds((prev) => {
          const next = new Set(prev);
          next.delete(nodeId);
          return next;
        });
      }
    })();
  };

  const activeMissionIdSafe = activeMission?.id;
  const handleEnsureNodeAlive = useCallback(
    async (nodeId: string) => {
      const missionId = activeMissionIdSafe;
      if (!missionId) {
        return { ok: false, status: 'failed', error: tr('当前未选择 Mission') };
      }
      if (!daemonConnected) {
        return { ok: true, status: 'alive' };
      }
      const res = await daemonApi.ensureNodeAlive(missionId, nodeId);
      if (res.status === 'recovered') {
        await refreshActiveMissionFromDaemon(missionId);
        const resumed = res.action === 'resume' && Boolean(res.session_id);
        pushToast({
          tone: 'success',
          title: resumed ? tr('已自动恢复节点 {0} 会话', nodeId) : tr('已自动拉起节点 {0}', nodeId),
          description: resumed
            ? tr('会话: {0} · 新 hc 地址: {1}', res.session_id, res.address ?? '')
            : tr('新 hc 地址: {0}', res.address ?? ''),
        });
      } else if (res.status === 'circuit_open' || res.status === 'failed') {
        await refreshActiveMissionFromDaemon(missionId);
        pushToast({
          tone: 'warning',
          title: tr('节点 {0} 自动恢复未成功', nodeId),
          description: res.error ?? tr('请手动重试或全新启动会话'),
        });
      }
      return res;
    },
    [activeMissionIdSafe, daemonConnected, pushToast, refreshActiveMissionFromDaemon],
  );

  // Close window or --resume (per-node reconcileState!)
  const handleToggleWindowClose = (nodeId: string) => {
    if (!activeMission) return;
    const missionId = activeMission.id;
    const node = activeMission.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    if (daemonConnected) {
      handleRestartNode(nodeId, { fresh: false });
      return;
    }
    const t = nowTimeStr();

    if (node.status === 'disconnected' || node.reconcileState === 'stopped') {
      const ev: AuditEvent = {
        id: `ev-res-${Date.now()}`,
        timestamp: t,
        from: 'muho-control',
        to: node.id,
        deliveryType: 'reconcile',
        summary: node.agent
          ? tr('原坐标重建 {0} 并执行 {1} --resume {2}', node.id, node.agent.client, node.agent.sessionId)
          : tr('原坐标重建纯 Terminal 节点 {0}', node.id),
        payload: {
          node_id: node.id,
          coordinate: node.hc,
          session_id: node.agent?.sessionId ?? null,
        },
        hcTrace: {
          machine: node.hc.machine,
          pane: `${node.hc.space} / ${node.hc.tag} / ${node.hc.paneId}`,
          statusAtSend: 'recovered',
          action: node.agent
            ? `${node.agent.client} --resume ${node.agent.sessionId}`
            : 'hc terminal.run --keep',
        },
        relatedNodeId: node.id,
      };

      updateMissionById(missionId, (m) => ({
        ...m,
        nodes: m.nodes.map((n) =>
          n.id === nodeId
            ? {
                ...n,
                status: n.agent ? 'done' : 'idle',
                reconcileState: 'synced',
                reconcileNote: undefined,
                statusReason: n.agent
                  ? tr('已通过 --resume {0} 恢复原会话', n.agent.sessionId)
                  : tr('纯 Terminal 已重建'),
                terminalLines: [
                  ...n.terminalLines,
                  {
                    id: `res-${Date.now()}`,
                    time: t,
                    kind: 'success',
                    text: n.agent
                      ? tr('[muho-resume] ✓ 已在 ({0}, {1}, {2}) 重建窗口 {3}，并原生恢复 {4} session {5}（历史上下文零丢失）。', n.hc.machine, n.hc.space, n.hc.tag, n.hc.paneId, n.agent.client, n.agent.sessionId)
                      : tr('[muho-resume] ✓ 已在原坐标重建纯 Terminal 窗口 {0}。', n.hc.paneId),
                  },
                ],
              }
            : n
        ),
        auditEvents: [ev, ...m.auditEvents],
      }));

      pushToast({
        tone: 'success',
        title: node.agent ? tr('{0} 会话已一键恢复 (--resume)', node.id) : tr('{0} 窗口已重建', node.id),
        description: node.agent ? tr('Session {0} 上下文完整衔接', node.agent.sessionId) : undefined,
      });
    } else {
      updateMissionById(missionId, (m) => ({
        ...m,
        nodes: m.nodes.map((n) =>
          n.id === nodeId
            ? {
                ...n,
                status: 'disconnected',
                reconcileState: 'stopped',
                reconcileNote: tr('{0} 窗口已关闭', nodeId),
                statusReason: tr('hc 窗口已关闭（reconcile_state=stopped）'),
                terminalLines: [
                  ...n.terminalLines,
                  {
                    id: `cls-${Date.now()}`,
                    time: t,
                    kind: 'stderr',
                    text: `[hc-core] pane ${n.hc.paneId} on ${n.hc.machine} closed (SIGTERM). Session mirror safely flushed (line_offset synced).`,
                  },
                ],
              }
            : n
        ),
      }));

      pushToast({
        tone: 'warning',
        title: tr('已模拟关闭 {0} 的 hc 窗口', nodeId),
        description: tr('可点击“一键恢复会话 (--resume)”或通过顶部 Dry-Run Reconcile 恢复'),
      });
    }
  };

  // Kanban actions
  const handleUpdateCard = (cardId: string, patch: Partial<KanbanCard>) => {
    if (!activeMission) return;
    const missionId = activeMission.id;
    const existing = activeMission.kanbanCards.find((c) => c.id === cardId);
    if (daemonConnected) {
      void (async () => {
        try {
          const nextFields: Record<string, unknown> | undefined =
            patch.customValues !== undefined || patch.summary !== undefined
              ? {
                  ...(existing?.customValues ?? {}),
                  ...(patch.customValues ?? {}),
                  ...(patch.summary !== undefined
                    ? { summary: patch.summary }
                    : existing?.summary
                      ? { summary: existing.summary }
                      : {}),
                }
              : undefined;
          await daemonApi.upsertKanbanCard(missionId, {
            id: cardId,
            title: patch.title,
            status: patch.status,
            priority: patch.priority,
            assignee_node: patch.assigneeNodeId,
            complexity: patch.complexity,
            t_machine: patch.tMachine,
            t_workspace: patch.tWorkspace,
            depends_on: patch.dependsOn,
            acceptance_type: patch.acceptanceType,
            acceptance_criteria: patch.acceptanceCriteria,
            lifecycle: patch.lifecycle,
            fields: nextFields,
            version: existing?.version,
          });
          await refreshActiveMissionFromDaemon(missionId);
        } catch (err) {
          await refreshActiveMissionFromDaemon(missionId);
          pushToast({
            tone: 'warning',
            title: tr('更新看板卡片 {0} 冲突/失败', cardId),
            description: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return;
    }
    const t = nowTimeStr();
    const shouldAudit =
      (patch.status && patch.status !== existing?.status) ||
      (patch.assigneeNodeId !== undefined && patch.assigneeNodeId !== existing?.assigneeNodeId);

    const ev: AuditEvent | null =
      shouldAudit && existing
        ? {
            id: `ev-kb-${Date.now()}`,
            timestamp: t,
            from: tr('human (Web 看板)'),
            to: 'shared/kanban/',
            deliveryType: 'kanban',
            summary: tr('更新看板 {0}「{1}」：{2}{3}', cardId, existing.title, patch.status ? tr('状态 → {0}', patch.status) : '', patch.assigneeNodeId !== undefined
                ? tr(' 认领节点 → {0}', patch.assigneeNodeId || tr('未指派'))
                : ''),
            payload: { card_id: cardId, version: patch.version ?? existing.version + 1, patch },
            hcTrace: {
              machine: 'local',
              pane: 'control-plane',
              statusAtSend: 'synced',
              action: `muho_kanban_upsert (cards/${cardId}.yaml)`,
            },
            relatedNodeId: patch.assigneeNodeId ?? existing.assigneeNodeId ?? undefined,
          }
        : null;

    updateMissionById(missionId, (m) => ({
      ...m,
      kanbanCards: m.kanbanCards.map((c) => (c.id === cardId ? { ...c, ...patch } : c)),
      auditEvents: ev ? [ev, ...m.auditEvents] : m.auditEvents,
    }));
  };

  const handleCreateCard = (card: KanbanCard) => {
    if (!activeMission) return;
    const missionId = activeMission.id;
    if (daemonConnected) {
      void (async () => {
        try {
          await daemonApi.upsertKanbanCard(missionId, {
            id: card.id || undefined,
            title: card.title,
            status: card.status,
            priority: card.priority,
            assignee_node: card.assigneeNodeId,
            complexity: card.complexity,
            t_machine: card.tMachine,
            t_workspace: card.tWorkspace,
            depends_on: card.dependsOn,
            acceptance_type: card.acceptanceType,
            acceptance_criteria: card.acceptanceCriteria,
            lifecycle: card.lifecycle,
            fields: {
              ...card.customValues,
              ...(card.summary ? { summary: card.summary } : {}),
            },
          });
          await refreshActiveMissionFromDaemon(missionId);
          pushToast({
            tone: 'success',
            title: tr('已新增看板任务「{0}」', card.title),
            description: tr('已写入 shared/kanban/cards/*.yaml 并同步 SQLite'),
          });
        } catch (err) {
          pushToast({
            tone: 'warning',
            title: tr('新建看板任务失败'),
            description: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return;
    }
    const t = nowTimeStr();
    const ev: AuditEvent = {
      id: `ev-kbc-${Date.now()}`,
      timestamp: t,
      from: tr('human (Web 看板)'),
      to: 'shared/kanban/',
      deliveryType: 'kanban',
      summary: tr('新建看板任务 {0}「{1}」（指派给 {2}）', card.id, card.title, card.assigneeNodeId ?? tr('待认领')),
      payload: { card },
      hcTrace: {
        machine: 'local',
        pane: 'control-plane',
        statusAtSend: 'synced',
        action: `muho_kanban_upsert (cards/${card.id}.yaml v1)`,
      },
      relatedNodeId: card.assigneeNodeId ?? undefined,
    };

    updateMissionById(missionId, (m) => ({
      ...m,
      kanbanCards: [card, ...m.kanbanCards],
      auditEvents: [ev, ...m.auditEvents],
    }));

    pushToast({
      tone: 'success',
      title: tr('已新增看板任务 {0}', card.id),
      description: tr('已写入 shared/kanban/cards/{0}.yaml', card.id),
    });
  };

  const handleDeleteCard = (cardId: string) => {
    if (!activeMission) return;
    const missionId = activeMission.id;
    if (daemonConnected) {
      void (async () => {
        try {
          await daemonApi.deleteKanbanCard(missionId, cardId);
          await refreshActiveMissionFromDaemon(missionId);
          pushToast({
            tone: 'info',
            title: tr('已删除看板卡片 {0}', cardId),
          });
        } catch (err) {
          pushToast({
            tone: 'warning',
            title: tr('删除看板卡片 {0} 失败', cardId),
            description: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return;
    }
    updateMissionById(missionId, (m) => ({
      ...m,
      kanbanCards: m.kanbanCards.filter((c) => c.id !== cardId),
    }));
  };

  const handleAddField = (field: KanbanField) => {
    if (!activeMission) return;
    const missionId = activeMission.id;
    if (daemonConnected) {
      void (async () => {
        try {
          await daemonApi.addKanbanField(missionId, {
            name: field.key,
            type: field.options && field.options.length > 0 ? 'enum' : 'text',
            values: field.options,
          });
          await refreshActiveMissionFromDaemon(missionId);
          pushToast({
            tone: 'success',
            title: tr('已扩展自定义字段「{0}」', field.label),
            description: tr('已原子更新 shared/kanban/_schema.yaml'),
          });
        } catch (err) {
          pushToast({
            tone: 'warning',
            title: tr('扩展字段失败'),
            description: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return;
    }
    updateMissionById(missionId, (m) => ({
      ...m,
      kanbanFields: [...m.kanbanFields, field],
    }));
    pushToast({
      tone: 'success',
      title: tr('已扩展自定义字段「{0}」', field.label),
      description: tr('已同步更新 shared/kanban/_schema.yaml'),
    });
  };

  // Diff inline comment -> State-Aware Delivery + scoped by (missionId, side, lineNumber)
  const handleAddDiffComment = (
    nodeId: string,
    filePath: string,
    side: 'old' | 'new',
    lineNumber: number,
    content: string,
    forceSteer: boolean
  ) => {
    if (!activeMission) return;
    const missionId = activeMission.id;
    const targetNode = activeMission.nodes.find((n) => n.id === nodeId);
    if (!targetNode) return;
    if (daemonConnected) {
      void (async () => {
        try {
          const receipt = await daemonApi.postDiffComment(missionId, nodeId, {
            file: filePath,
            line: lineNumber,
            comment: content,
            urgent: forceSteer,
          });
          setDiffComments((prev) => [
            {
              id: receipt.message_id,
              missionId,
              nodeId,
              filePath,
              side,
              lineNumber,
              content,
              timestamp: nowTimeStr(),
              deliveryStatus: forceSteer ? 'steer' : receipt.status === 'queued' ? 'queued' : 'delivered',
            },
            ...prev,
          ]);
          await refreshActiveMissionFromDaemon(missionId);
          pushToast({
            tone: 'success',
            title: tr('Diff 批注已投递至 {0}', nodeId),
            description: tr('{0}:L{1} · 已落盘审计', filePath, lineNumber),
            actionLabel: tr('打开节点终端'),
            onAction: () => handleJumpToNode(nodeId),
          });
        } catch (err) {
          pushToast({
            tone: 'warning',
            title: tr('发送 Diff 批注失败'),
            description: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return;
    }
    const t = nowTimeStr();

    const targetIsBusy =
      targetNode.status === 'working' || targetNode.status === 'blocked';
    const isQueued = targetIsBusy && !forceSteer;
    const deliveryStatus: DiffComment['deliveryStatus'] = forceSteer
      ? 'steer'
      : isQueued
      ? 'queued'
      : 'delivered';

    const newComment: DiffComment = {
      id: `dc-${Date.now()}`,
      missionId,
      nodeId,
      filePath,
      side,
      lineNumber,
      content,
      timestamp: t,
      deliveryStatus,
    };
    setDiffComments((prev) => [...prev, newComment]);

    const formattedText = `[Diff Review] ${filePath}:${side === 'old' ? 'old-' : ''}L${lineNumber} — ${content}`;

    const ev: AuditEvent = {
      id: `ev-diff-${Date.now()}`,
      timestamp: t,
      from: tr('human (Diff 审查)'),
      to: nodeId,
      deliveryType: deliveryStatus,
      summary: tr('行级批注 ({0}:L{1}, {2})：{3}', filePath, lineNumber, deliveryStatus, content),
      payload: {
        file: filePath,
        side,
        line: lineNumber,
        comment: content,
        delivery_mode: deliveryStatus,
      },
      hcTrace: {
        machine: targetNode.hc.machine,
        pane: `${targetNode.hc.space} / ${targetNode.hc.tag} / ${targetNode.hc.paneId}`,
        statusAtSend: targetNode.status,
        action: isQueued
          ? 'muho.mailbox.enqueue (diff_comment)'
          : forceSteer
          ? 'hc terminal.send --steer --diff-comment'
          : 'hc terminal.send --diff-comment',
      },
      relatedNodeId: nodeId,
    };

    const queuedEntry: QueuedMessage | null = isQueued
      ? {
          id: `qm-diff-${Date.now()}`,
          from: 'human (Diff)',
          text: formattedText,
          timestamp: t,
          expectsReply: true,
          source: 'diff_comment',
        }
      : null;

    updateMissionById(missionId, (m) => ({
      ...m,
      nodes: m.nodes.map((n) =>
        n.id === nodeId
          ? {
              ...n,
              queuedMessages: queuedEntry
                ? [...n.queuedMessages, queuedEntry]
                : n.queuedMessages,
              terminalLines: [
                ...n.terminalLines,
                ...(isQueued
                  ? [
                      {
                        id: `dc-q-${Date.now()}`,
                        time: t,
                        kind: 'muho' as const,
                        text: tr('[muho-mailbox] 收到行级 Diff 批注 ({0}:L{1})，因 {2} 正处于 {3} 已安全排队待空闲投递。', filePath, lineNumber, nodeId, n.status),
                      },
                    ]
                  : [
                      {
                        id: `dc-line-${Date.now()}-1`,
                        time: t,
                        kind: 'human' as const,
                        text: formattedText,
                      },
                      {
                        id: `dc-line-${Date.now()}-2`,
                        time: t,
                        kind: 'agent' as const,
                        text: tr('已收到 {0}:L{1} 行级审查意见，正在按批注定向修订对应代码段...', filePath, lineNumber),
                      },
                    ]),
              ],
            }
          : n
      ),
      auditEvents: [ev, ...m.auditEvents],
    }));

    pushToast({
      tone: isQueued ? 'info' : 'success',
      title: isQueued
        ? tr('Diff 批注已安全入队（未打断 {0}）', nodeId)
        : tr('批注已回注至 {0} 的 hc 窗口', nodeId),
      description: tr('{0}:L{1} · 已写入通信记录', filePath, lineNumber),
      actionLabel: tr('查看 hc 窗口'),
      onAction: () => handleJumpToNode(nodeId),
    });
  };

  // Resolve Priority Inbox item (dynamic replyText + machine_offline recovery)
  const handleResolveInboxItem = (
    item: InboxItem,
    replyText: string,
    appendAgentsMd?: string,
    machineLoginTarget?: string
  ) => {
    if (!activeMission) return;
    const missionId = activeMission.id;
    const currentAgentsMd = activeMission.agentsMd;
    if (machineLoginTarget) {
      executeReconcileForMission(missionId);
      return;
    }
    if (daemonConnected) {
      void (async () => {
        try {
          if (appendAgentsMd) {
            await daemonApi.saveAgentsMd(missionId, `${currentAgentsMd}${appendAgentsMd}`, true);
          }
          await daemonApi.resolveInboxItem(missionId, item.id, replyText);
          await refreshActiveMissionFromDaemon(missionId);
          pushToast({
            tone: 'success',
            title: tr('已处理 {0} 的待拍板事项', item.nodeId),
            description: appendAgentsMd
              ? tr('回复已投递并同步更新项目 AGENTS.md')
              : tr('回复已通过状态感知通道投递至对应节点'),
          });
        } catch (err) {
          pushToast({
            tone: 'warning',
            title: tr('处理 Inbox 事项失败'),
            description: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return;
    }
    const t = nowTimeStr();

    const targetNode = activeMission.nodes.find((n) => n.id === item.nodeId);

    const ev: AuditEvent = {
      id: `ev-inb-${Date.now()}`,
      timestamp: t,
      from: 'human (Priority Inbox)',
      to: item.escalatedFrom ? `${item.nodeId} → ${item.escalatedFrom}` : item.nodeId,
      deliveryType: 'steer',
      summary: tr('Priority Inbox 决策回注：{0}', replyText),
      payload: {
        inbox_id: item.id,
        decision: replyText,
        updated_agents_md: Boolean(appendAgentsMd),
      },
      hcTrace: {
        machine: targetNode?.hc.machine ?? 'local',
        pane: targetNode
          ? `${targetNode.hc.space} / ${targetNode.hc.tag} / ${targetNode.hc.paneId}`
          : 'control-plane',
        statusAtSend: 'need_human',
        action: 'POST /api/missions/:id/inbox/:itemId/resolve',
      },
      relatedNodeId: item.nodeId,
    };

    updateMissionById(missionId, (m) => ({
      ...m,
      agentsMd: appendAgentsMd ? `${m.agentsMd}${appendAgentsMd}` : m.agentsMd,
      inboxItems: m.inboxItems.map((i) =>
        i.id === item.id ? { ...i, resolved: true, resolvedNote: replyText } : i
      ),
      nodes: m.nodes.map((n) => {
        if (n.id === item.nodeId) {
          return {
            ...n,
            status: 'working',
            statusReason: tr('已获用户确认，正在继续执行'),
            terminalLines: [
              ...n.terminalLines,
              {
                id: `inb-l-${Date.now()}-1`,
                time: t,
                kind: 'human',
                text: tr('[Priority Inbox 回复] {0}', replyText),
              },
              {
                id: `inb-l-${Date.now()}-2`,
                time: t,
                kind: 'success',
                text: appendAgentsMd
                  ? tr('[muho-sync] 已将新约束写入 missions/{0}/AGENTS.md 并同步给所有节点；正在按决策恢复执行...', m.id)
                  : tr('收到确认！立即按您的指示继续推进并实时同步 shared/kanban/。'),
              },
            ],
          };
        }
        if (item.escalatedFrom && n.id === item.escalatedFrom) {
          return {
            ...n,
            status: 'working',
            statusReason: tr('已收到父节点转发的人类决策，恢复执行中'),
            terminalLines: [
              ...n.terminalLines,
              {
                id: `esc-l-${Date.now()}-1`,
                time: t,
                kind: 'muho',
                text: tr('[muho_send_message] 收到父节点 {0} 转发的人类决策：「{1}」', item.nodeId, replyText),
              },
              {
                id: `esc-l-${Date.now()}-2`,
                time: t,
                kind: 'agent',
                text: tr('已按最新决策解除阻塞并重新执行当前实验任务，完成后将及时向 {0} 回报。', item.nodeId),
              },
            ],
          };
        }
        return n;
      }),
      auditEvents: [ev, ...m.auditEvents],
    }));

    pushToast({
      tone: 'success',
      title: tr('已处理 {0} 的 need_human 事项', item.nodeId),
      description: appendAgentsMd
        ? tr('节点已恢复 working，且新规则已写入 Mission AGENTS.md')
        : tr('回复已经 hc-core 回注对应窗口，节点已切回 working'),
    });
  };

  // Silently mark a single Priority Inbox item as read (without injecting text into terminal)
  const handleDismissInboxItem = async (item: InboxItem) => {
    if (!activeMission) return;
    const missionId = activeMission.id;
    if (daemonConnected) {
      try {
        await daemonApi.dismissInboxItem(missionId, item.id, '已读');
        await refreshActiveMissionFromDaemon(missionId);
      } catch (err) {
        pushToast({
          tone: 'warning',
          title: tr('标为已读失败'),
          description: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }
    updateMissionById(missionId, (m) => ({
      ...m,
      inboxItems: m.inboxItems.map((i) =>
        i.id === item.id ? { ...i, resolved: true, resolvedNote: '已读' } : i
      ),
    }));
  };

  // One-click mark all open Priority Inbox items as read silently
  const handleMarkAllInboxRead = async () => {
    if (!activeMission) return;
    const missionId = activeMission.id;
    const openCount = activeMission.inboxItems.filter((i) => !i.resolved).length;
    if (openCount === 0) return;
    if (daemonConnected) {
      try {
        const res = await daemonApi.markAllInboxRead(missionId);
        await refreshActiveMissionFromDaemon(missionId);
        pushToast({
          tone: 'success',
          title: tr('已将 {0} 条事项全部标为已读', res.updatedCount),
          description: tr('未向任何终端发送额外消息'),
        });
      } catch (err) {
        pushToast({
          tone: 'warning',
          title: tr('全部已读失败'),
          description: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }
    updateMissionById(missionId, (m) => ({
      ...m,
      inboxItems: m.inboxItems.map((i) =>
        i.resolved || i.kind === 'need_human' ? i : { ...i, resolved: true, resolvedNote: '已一键标为已读' }
      ),
    }));
    pushToast({
      tone: 'success',
      title: tr('已将 {0} 条事项全部标为已读', openCount),
      description: tr('未向任何终端发送额外消息'),
    });
  };

  // Permanently delete a single Priority Inbox item
  const handleDeleteInboxItem = async (item: InboxItem) => {
    if (!activeMission) return;
    const missionId = activeMission.id;
    if (daemonConnected) {
      try {
        await daemonApi.deleteInboxItem(missionId, item.id);
        await refreshActiveMissionFromDaemon(missionId);
      } catch (err) {
        pushToast({
          tone: 'warning',
          title: tr('删除事项失败'),
          description: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }
    updateMissionById(missionId, (m) => ({
      ...m,
      inboxItems: m.inboxItems.filter((i) => i.id !== item.id),
    }));
  };

  // Clear resolved or all Priority Inbox items
  const handleClearInbox = async (scope: 'resolved' | 'all') => {
    if (!activeMission) return;
    const missionId = activeMission.id;
    if (daemonConnected) {
      try {
        const res = await daemonApi.clearInbox(missionId, scope);
        await refreshActiveMissionFromDaemon(missionId);
        if (res.deletedCount > 0) {
          pushToast({
            tone: 'success',
            title:
              scope === 'all'
                ? tr('已清空全部 {0} 条 Inbox 记录', res.deletedCount)
                : tr('已清空 {0} 条已处理记录', res.deletedCount),
          });
        }
      } catch (err) {
        pushToast({
          tone: 'warning',
          title: tr('清空 Inbox 失败'),
          description: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }
    const deletedCount =
      scope === 'all'
        ? activeMission.inboxItems.length
        : activeMission.inboxItems.filter((i) => i.resolved).length;
    updateMissionById(missionId, (m) => ({
      ...m,
      inboxItems: scope === 'all' ? [] : m.inboxItems.filter((i) => !i.resolved),
    }));
    if (deletedCount > 0) {
      pushToast({
        tone: 'success',
        title:
          scope === 'all'
            ? tr('已清空全部 {0} 条 Inbox 记录', deletedCount)
            : tr('已清空 {0} 条已处理记录', deletedCount),
      });
    }
  };

  const openSettings = useCallback(
    (section: SettingsSectionId = 'models', missionId?: string) => {
      setMemoryMissionId(missionId);
      closeAllOverlays();
      if (activeView !== 'settings') {
        setPrevNonSettingsView(activeView);
      }
      setSettingsSection(section);
      setActiveView('settings');
    },
    [activeView, closeAllOverlays],
  );

  // ---- Global SuperAgent Console & Persistent Right Sidebar (ADR-0011) ----

  const refreshSuperAgentData = useCallback(async () => {
    if (!daemonConnected) return;
    const seq = ++superAgentFetchSeqRef.current;
    try {
      const saRes = await daemonApi.getSuperAgentState();
      if (seq !== superAgentFetchSeqRef.current) return;
      setSuperAgentBackendMissing(false);
      setSuperAgentState(saRes.state);
      const [entriesRes, attRes] = await Promise.all([
        daemonApi.listSuperAgentEntries({ limit: 140 }).catch(() => null),
        daemonApi.listGlobalAttention().catch(() => null),
      ]);
      if (seq !== superAgentFetchSeqRef.current) return;
      if (entriesRes !== null) {
        // Merge instead of overwriting so messages sent/streamed mid-fetch are never dropped
        setSuperAgentEntries((prev) => mergeSuperAgentEntries(prev, entriesRes));
      }
      if (attRes !== null) {
        setLiveGlobalAttention(attRes);
      }
    } catch (err) {
      if ((err as { status?: number } | null)?.status === 404) {
        setSuperAgentBackendMissing(true);
      }
    }
  }, [daemonConnected]);

  useEffect(() => {
    if (!daemonConnected) {
      setSuperAgentBackendMissing(false);
      return;
    }
    void refreshSuperAgentData();
  }, [daemonConnected, refreshSuperAgentData]);

  // Persistent `/ws/superagent/stream` WebSocket for real-time Chat Thread & delivery_track updates
  useEffect(() => {
    if (!daemonConnected || superAgentBackendMissing) return;
    let closed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let retryCount = 0;

    const openSaWs = () => {
      if (closed) return;
      ws = new WebSocket(buildWebSocketUrl('/ws/superagent/stream'));
      ws.onopen = () => {
        // The stream only sends new events. Catch up on replies and delivery
        // updates that arrived while this socket was disconnected.
        if (!closed && retryCount > 0) void refreshSuperAgentData();
        retryCount = 0;
      };
      ws.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(String(ev.data)) as {
            type?: string;
            state?: unknown;
            entry?: unknown;
          };
          if (parsed.type === 'superagent.state' && parsed.state) {
            setSuperAgentState(normalizeSuperAgentState(parsed.state));
          } else if (
            (parsed.type === 'superagent.entry' || parsed.type === 'superagent.entry_updated') &&
            parsed.entry
          ) {
            const norm = normalizeSuperAgentEntry(parsed.entry);
            if (norm) {
              setSuperAgentEntries((prev) => mergeSuperAgentEntries(prev, [norm]));
            }
          }
        } catch {
          // Ignore malformed WS message
        }
      };
      ws.onclose = (ev) => {
        if (closed) return;
        if (ev.code === 4001) {
          closed = true;
          return;
        }
        retryCount += 1;
        const delayMs = Math.min(8000, 1000 * 2 ** Math.min(retryCount - 1, 3));
        reconnectTimer = window.setTimeout(openSaWs, delayMs);
      };
    };
    openSaWs();

    return () => {
      closed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [daemonConnected, superAgentBackendMissing, refreshSuperAgentData]);

  const refreshGlossary = useCallback(async () => {
    if (!daemonConnected) return;
    try {
      const missionScope = activeView === 'console' ? activeMissionId : undefined;
      const res = await daemonApi.listGlossary({
        missionId: missionScope,
        scope: 'all',
        status: 'all',
      });
      setGlossaryItems(res.items ?? []);
      if (res.defaults) setGlossaryDefaults(res.defaults);
    } catch {
      // ignore transient errors
    }
  }, [daemonConnected, activeMissionId, activeView]);

  useEffect(() => {
    if (!daemonConnected) return;
    void refreshGlossary();
  }, [daemonConnected, refreshGlossary]);

  const operatorVisible = activeView === 'operator' || operatorDrawerOpen;

  useEffect(() => {
    if (!daemonConnected || !operatorVisible) return;
    let cancelled = false;
    let inFlight = false;
    const pollSuperAgent = async () => {
      if (cancelled || inFlight || document.visibilityState === 'hidden') return;
      inFlight = true;
      try {
        const saRes = await daemonApi.getSuperAgentState();
        const tasks = await daemonApi.listBotTasks().catch(() => []);
        if (!cancelled) setBotTasks(tasks);
        const attRes = await daemonApi
          .listGlobalAttention()
          .catch(() => [] as GlobalLiveAttentionItem[]);
        if (!cancelled) {
          setSuperAgentBackendMissing(false);
          setSuperAgentState(saRes.state);
          setLiveGlobalAttention(attRes);
        }
      } catch (err) {
        if (!cancelled && (err as { status?: number } | null)?.status === 404) {
          setSuperAgentBackendMissing(true);
        }
      } finally {
        inFlight = false;
      }
    };
    void pollSuperAgent();
    const timer = window.setInterval(() => {
      void pollSuperAgent();
    }, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [daemonConnected, operatorVisible]);

  const effectiveAttentionItems = useMemo<GlobalLiveAttentionItem[]>(() => {
    if (daemonConnected) {
      return liveGlobalAttention;
    }
    const demoItems: GlobalLiveAttentionItem[] = [];
    for (const m of missions) {
      for (const it of m.inboxItems) {
        if (it.resolved || it.autoResolved) continue;
        const matchedNode = m.nodes.find((n) => n.id === it.nodeId);
        demoItems.push({
          id: it.id,
          missionId: m.id,
          missionName: m.name,
          nodeId: it.nodeId || null,
          nodeName: matchedNode?.name ?? null,
          kind: it.kind ?? 'need_human',
          title: it.title,
          summary: it.summary,
          question: it.detail,
          options: it.quickActions
            .filter((qa) => qa.replyText && !qa.openDiffNodeId)
            .map((qa) => qa.label),
          status: 'open',
          autoResolved: false,
          resolutionText: null,
          createdAt: Date.now(),
          resolvedAt: null,
        });
      }
    }
    return demoItems;
  }, [daemonConnected, liveGlobalAttention, missions]);

  const focusNodeForSuperAgent = useMemo<MuhoNode | null>(() => {
    if (!activeMission) return null;
    if (activeView === 'console' && activeTab === 'topology' && activePane !== 'topology') {
      const fromPane = activeMission.nodes.find((n) => n.id === activePane);
      if (fromPane) return fromPane;
    }
    return activeMission.nodes.find((n) => n.id === selectedNodeId) ?? null;
  }, [activeMission, activeView, activeTab, activePane, selectedNodeId]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (railDragOffset.current !== null) {
        const maxRail = Math.min(
          LEFT_RAIL_MAX_WIDTH,
          Math.max(LEFT_RAIL_MIN_WIDTH, Math.floor(window.innerWidth * 0.42)),
        );
        const next = Math.min(maxRail, Math.max(LEFT_RAIL_MIN_WIDTH, Math.round(e.clientX - railDragOffset.current)));
        setRailWidth(next);
      } else if (operatorDrawerDraggingRef.current) {
        const maxDrawer = Math.min(860, Math.max(360, Math.floor(window.innerWidth * 0.52)));
        const next = Math.min(maxDrawer, Math.max(320, window.innerWidth - e.clientX));
        setOperatorDrawerWidth(next);
      } else if (glossaryDrawerDraggingRef.current) {
        const maxDrawer = Math.min(720, Math.max(320, Math.floor(window.innerWidth * 0.48)));
        const next = Math.min(maxDrawer, Math.max(300, window.innerWidth - e.clientX));
        setGlossaryDrawerWidth(next);
      }
    };
    const onUp = () => {
      if (railDragOffset.current !== null) {
        railDragOffset.current = null;
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        try {
          window.localStorage.setItem(
            LEFT_RAIL_WIDTH_STORAGE_KEY,
            String(railWidthRef.current),
          );
        } catch {
          // Ignore storage errors
        }
      }
      if (operatorDrawerDraggingRef.current) {
        operatorDrawerDraggingRef.current = false;
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      }
      if (glossaryDrawerDraggingRef.current) {
        glossaryDrawerDraggingRef.current = false;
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

  const startRailResize = (event: React.MouseEvent) => {
    // Preserve the pointer offset within the resize handle.
    railDragOffset.current = event.clientX - railWidth;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  const resetRailWidth = () => {
    setRailWidth(LEFT_RAIL_DEFAULT_WIDTH);
    try {
      window.localStorage.setItem(
        LEFT_RAIL_WIDTH_STORAGE_KEY,
        String(LEFT_RAIL_DEFAULT_WIDTH),
      );
    } catch {
      // Ignore storage errors
    }
  };

  const startOperatorDrawerResize = () => {
    operatorDrawerDraggingRef.current = true;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  const startGlossaryDrawerResize = () => {
    glossaryDrawerDraggingRef.current = true;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  const handleExplainGlossaryBatch = useCallback(
    async (itemIds?: string[]) => {
      if (glossaryExplaining) return;
      setGlossaryExplaining(true);
      try {
        if (!daemonConnected) {
          const now = Date.now();
          setGlossaryItems((prev) =>
            prev.map((item) => {
              const targeted =
                itemIds && itemIds.length > 0
                  ? itemIds.includes(item.id)
                  : item.status === 'queued' || item.status === 'error';
              if (!targeted) return item;
              return {
                ...item,
                status: 'done',
                summary: tr('{0} 的演示释义：连接 Muho Server 后将调用 {1} 单轮只读模型结合终端上下文生成真实解释。', item.term, glossaryDefaults.client),
                context_meaning: item.context_snippet
                  ? tr('已携带你划选位置的终端上下文切片。')
                  : tr('当前未附带终端上下文切片。'),
                example: tr('例如在当前工程中遇到 {0} 时，可对照这里快速理解其职责。', item.term),
                explained_by_client: glossaryDefaults.client,
                explained_by_model: glossaryDefaults.model ?? null,
                error_message: null,
                explained_at: now,
                updated_at: now,
              };
            }),
          );
          setGlossaryDrawerTab('library');
          pushToast({
            tone: 'success',
            title: tr('已完成批量解释（演示模式）'),
          });
          return;
        }

        const res = await daemonApi.explainGlossaryBatch({
          ...(itemIds && itemIds.length > 0 ? { item_ids: itemIds } : {}),
          mission_id: activeView === 'console' ? (activeMission?.id ?? null) : null,
        });
        await refreshGlossary();
        if (res.explained.length > 0) {
          setGlossaryDrawerTab('library');
        }
        if (res.failed.length > 0) {
          pushToast({
            tone: 'warning',
            title: tr('完成 {0} 条，失败 {1} 条', res.explained.length, res.failed.length),
            description: res.failed[0]?.error_message ?? tr('可在待解释清单中查看错误并重试'),
          });
        } else if (res.explained.length > 0) {
          pushToast({
            tone: 'success',
            title: tr('已批量解释 {0} 个术语', res.explained.length),
            description: tr('由 {0}{1} 只读生成（{2}s），已同步至词库', res.client, res.model ? `/${res.model}` : '', (res.durationMs / 1000).toFixed(1)),
          });
        }
      } catch (err) {
        pushToast({
          tone: 'warning',
          title: tr('批量解释请求失败'),
          description: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setGlossaryExplaining(false);
      }
    },
    [
      glossaryExplaining,
      daemonConnected,
      glossaryDefaults.client,
      glossaryDefaults.model,
      activeView,
      activeMissionId,
      refreshGlossary,
      pushToast,
    ],
  );

  const handleCaptureGlossaryTerm = useCallback(
    async (capture: TerminalTermCapture) => {
      const term = capture.term.trim();
      if (!term) return;
      const targetMissionId =
        glossaryDefaults.default_scope === 'mission' && activeMission?.id
          ? activeMission.id
          : null;

      if (!daemonConnected) {
        const now = Date.now();
        const demoItem: GlossaryItem = {
          id: `gl-demo-${now.toString(36)}`,
          mission_id: targetMissionId,
          term,
          normalized_term: term.toLowerCase(),
          status: 'queued',
          context_snippet: capture.contextSnippet,
          source_node_id: capture.sourceNodeId ?? null,
          source_client: capture.sourceClient ?? null,
          source_workspace: capture.sourceWorkspace ?? null,
          user_note: '',
          summary: '',
          context_meaning: '',
          example: '',
          tags: [],
          aliases: [],
          explained_by_client: null,
          explained_by_model: null,
          error_message: null,
          user_edited: false,
          created_at: now,
          updated_at: now,
          explained_at: null,
        };
        setGlossaryItems((prev) => [demoItem, ...prev]);
        if (capture.explainImmediately) {
          setOperatorDrawerOpen(false);
          setGlossaryDrawerOpen(true);
          setGlossaryDrawerTab('basket');
          void handleExplainGlossaryBatch([demoItem.id]);
        }
        return;
      }

      try {
        const res = await daemonApi.createGlossaryItem({
          term,
          mission_id: targetMissionId,
          context_snippet: capture.contextSnippet,
          source_node_id: capture.sourceNodeId ?? null,
          source_client: capture.sourceClient ?? null,
          source_workspace: capture.sourceWorkspace ?? null,
        });
        setGlossaryItems((prev) => [res.item, ...prev.filter((i) => i.id !== res.item.id)]);
        if (capture.explainImmediately) {
          setOperatorDrawerOpen(false);
          setGlossaryDrawerOpen(true);
          setGlossaryDrawerTab('basket');
          await handleExplainGlossaryBatch([res.item.id]);
        } else if (res.existingMatch) {
          pushToast({
            tone: 'info',
            title: tr('「{0}」已入篮（词库已有旧释义）', term),
            description: res.existingMatch.summary.slice(0, 80),
          });
        }
      } catch (err) {
        pushToast({
          tone: 'warning',
          title: tr('加入术语清单失败'),
          description: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [
      glossaryDefaults.default_scope,
      activeMissionId,
      daemonConnected,
      handleExplainGlossaryBatch,
      pushToast,
    ],
  );

  const handleAddManualGlossaryTerm = useCallback(
    async (payload: {
      term: string;
      missionId: string | null;
      userNote?: string;
      status: 'queued' | 'done';
      summary?: string;
      contextMeaning?: string;
      example?: string;
      tags?: string[];
    }) => {
      if (!daemonConnected) {
        const now = Date.now();
        const demoItem: GlossaryItem = {
          id: `gl-demo-${now.toString(36)}`,
          mission_id: payload.missionId,
          term: payload.term,
          normalized_term: payload.term.toLowerCase(),
          status: payload.status,
          context_snippet: '',
          source_node_id: null,
          source_client: null,
          source_workspace: null,
          user_note: payload.userNote ?? '',
          summary: payload.summary ?? '',
          context_meaning: payload.contextMeaning ?? '',
          example: payload.example ?? '',
          tags: payload.tags ?? [],
          aliases: [],
          explained_by_client: payload.status === 'done' ? 'manual' : null,
          explained_by_model: null,
          error_message: null,
          user_edited: payload.status === 'done',
          created_at: now,
          updated_at: now,
          explained_at: payload.status === 'done' ? now : null,
        };
        setGlossaryItems((prev) => [demoItem, ...prev]);
        return;
      }
      const res = await daemonApi.createGlossaryItem({
        term: payload.term,
        mission_id: payload.missionId,
        user_note: payload.userNote,
        status: payload.status,
        summary: payload.summary,
        context_meaning: payload.contextMeaning,
        example: payload.example,
        tags: payload.tags,
      });
      setGlossaryItems((prev) => [res.item, ...prev.filter((i) => i.id !== res.item.id)]);
    },
    [daemonConnected],
  );

  const handleUpdateGlossaryItem = useCallback(
    async (
      itemId: string,
      patch: {
        term?: string;
        mission_id?: string | null;
        user_note?: string;
        summary?: string;
        context_meaning?: string;
        example?: string;
        tags?: string[];
        aliases?: string[];
        status?: 'queued' | 'explaining' | 'done' | 'error';
        user_edited?: boolean;
      },
    ) => {
      if (!daemonConnected) {
        setGlossaryItems((prev) =>
          prev.map((item) =>
            item.id === itemId
              ? {
                  ...item,
                  ...patch,
                  normalized_term: (patch.term ?? item.term).toLowerCase(),
                  updated_at: Date.now(),
                }
              : item,
          ),
        );
        return;
      }
      const res = await daemonApi.updateGlossaryItem(itemId, patch);
      setGlossaryItems((prev) => prev.map((item) => (item.id === itemId ? res.item : item)));
    },
    [daemonConnected],
  );

  const handleDeleteGlossaryItem = useCallback(
    async (itemId: string) => {
      if (!daemonConnected) {
        setGlossaryItems((prev) => prev.filter((item) => item.id !== itemId));
        return;
      }
      await daemonApi.deleteGlossaryItem(itemId);
      setGlossaryItems((prev) => prev.filter((item) => item.id !== itemId));
    },
    [daemonConnected],
  );

  const handleClearGlossaryBasket = useCallback(async () => {
    if (!daemonConnected) {
      setGlossaryItems((prev) => prev.filter((item) => item.status === 'done'));
      return;
    }
    await daemonApi.clearGlossaryBasket(activeView === 'console' ? activeMissionId : null);
    await refreshGlossary();
  }, [daemonConnected, activeView, activeMissionId, refreshGlossary]);

  const handleSendSuperAgentMessage = useCallback(
    async (params: {
      text: string;
      mentions: SuperAgentMention[];
      focusMissionId: string | null;
      focusNodeId: string | null;
      replyToId?: string | null;
    }): Promise<boolean> => {
      setSuperAgentSending(true);
      try {
        if (daemonConnected) {
          // A failed HTTP response can follow a successful enqueue. Only an unchanged
          // retry uses the previous key. A new send after success is a new request.
          const payload = JSON.stringify(params);
          if (botSendAttempt.current?.payload !== payload) {
            const key = crypto.getRandomValues(new Uint32Array(4)).join('-');
            botSendAttempt.current = { payload, key };
          }
          const res = await daemonApi.sendSuperAgentMessage({
            ...params,
            idempotencyKey: botSendAttempt.current.key,
          });
          if (!res.ok) throw new Error(tr('未收到发送回执，请重试'));
          botSendAttempt.current = null;
          setBotReplyId(null);
          setSuperAgentBackendMissing(false);
          const created = res.entry;
          if (created) {
            setSuperAgentEntries((prev) => mergeSuperAgentEntries(prev, [created]));
          }
          void daemonApi
            .getSuperAgentState()
            .then((s) => setSuperAgentState(s.state))
            .catch(() => {});
          return true;
        }

        // Demo mode response simulation
        const now = Date.now();
        const userEntry: SuperAgentEntry = {
          id: `sae-demo-u-${now.toString(36)}`,
          reply_to_id: params.replyToId ?? null,
          epoch_session_id: 'demo-epoch',
          role: 'user',
          kind: 'chat',
          visibility: 'visible',
          content: params.text,
          focus_mission_id: params.focusMissionId,
          focus_node_id: params.focusNodeId,
          linked_message_id: null,
          meta: { mentions: params.mentions },
          created_at: now,
        };
        const demoAdditions: SuperAgentEntry[] = [userEntry];
        if (params.mentions.length > 0) {
          const firstMention = params.mentions[0];
          if (firstMention && firstMention.node_id) {
            const msgId = `msg-demo-${now.toString(36)}`;
            demoAdditions.push({
              id: `sae-demo-t-${now.toString(36)}`,
              reply_to_id: userEntry.id,
              epoch_session_id: 'demo-epoch',
              role: 'action',
              kind: 'delivery_track',
              visibility: 'visible',
              content: tr('已将指令加入 @{0}/{1} 状态感知队列', firstMention.mission_id, firstMention.node_id),
              focus_mission_id: firstMention.mission_id,
              focus_node_id: firstMention.node_id,
              linked_message_id: msgId,
              meta: {
                mission_id: firstMention.mission_id,
                to_node: firstMention.node_id,
                status: 'queued',
                preview: params.text,
              },
              created_at: now + 10,
            });
          }
        }
        demoAdditions.push({
          id: `sae-demo-a-${now.toString(36)}`,
          reply_to_id: userEntry.id,
          epoch_session_id: 'demo-epoch',
          role: 'assistant',
          kind: 'chat',
          visibility: 'visible',
          content:
            params.mentions.length > 0
              ? tr('演示模式：已先静默读取提及节点上下文并生成协同投递卡片（可在送达前一键点击 **撤回**）。连接本地 Muho Server 后将由底层 **{0}** 进程实时执行。', superAgentState.client)
              : tr('演示模式：已收到指令。连接本地 Muho Server 后，SuperAgent 将复用你本机的 **{0}** CLI 进行轻量直答与跨 Mission 异步委派。', superAgentState.client),
          focus_mission_id: params.focusMissionId,
          focus_node_id: params.focusNodeId,
          linked_message_id: null,
          meta: {},
          created_at: now + 20,
        });
        setSuperAgentEntries((prev) => [...prev, ...demoAdditions]);
        setBotReplyId(null);
        return true;
      } catch (err) {
        const status = (err as { status?: number } | null)?.status;
        if (status === 404) {
          setSuperAgentBackendMissing(true);
          pushToast({
            tone: 'warning',
            title: tr('后台 Muho Server 尚未重启加载 SuperAgent 接口 (404)'),
            description: tr('输入框内容已为你保留，请点击侧栏上方「一键重启 Server 启用」后再按回车发送'),
          });
        } else {
          pushToast({
            tone: 'warning',
            title: tr('发送给 SuperAgent 失败（输入框内容已保留）'),
            description: err instanceof Error ? err.message : String(err),
          });
        }
        return false;
      } finally {
        setSuperAgentSending(false);
      }
    },
    [daemonConnected, superAgentState.client, pushToast],
  );

  const handleCancelMessage = useCallback(
    async (messageId: string, missionId?: string) => {
      setCancellingMessageId(messageId);
      try {
        if (daemonConnected) {
          const res = await daemonApi.cancelMessage(messageId, missionId);
          if (res.cancelled) {
            setSuperAgentEntries((prev) =>
              prev.map((e) =>
                e.linked_message_id === messageId
                  ? { ...e, meta: { ...e.meta, status: 'cancelled' } }
                  : e,
              ),
            );
            if (missionId && missionId === activeMissionId) {
              await refreshActiveMissionFromDaemon(missionId);
            }
            pushToast({
              tone: 'success',
              title: tr('消息已撤回'),
            });
          } else {
            pushToast({
              tone: 'info',
              title: tr('消息状态已变化，无法撤回'),
              description: res.currentStatus ? tr('当前状态：{0}', res.currentStatus) : undefined,
            });
          }
          return;
        }
        setSuperAgentEntries((prev) =>
          prev.map((e) =>
            e.linked_message_id === messageId
              ? { ...e, meta: { ...e.meta, status: 'cancelled' } }
              : e,
          ),
        );
        pushToast({ tone: 'success', title: tr('已撤回协同指令（演示模式）') });
      } catch (err) {
        if ((err as { status?: number })?.status === 409) {
          if (missionId && missionId === activeMissionId) {
            await refreshActiveMissionFromDaemon(missionId);
          }
          void refreshSuperAgentData();
          pushToast({ tone: 'info', title: tr('消息状态已变化，无法撤回') });
          return;
        }
        pushToast({
          tone: 'warning',
          title: tr('撤回消息失败'),
          description: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setCancellingMessageId(null);
      }
    },
    [daemonConnected, activeMissionId, refreshActiveMissionFromDaemon, refreshSuperAgentData, pushToast],
  );

  const handleUpdateSuperAgentConfig = useCallback(
    async (patch: Partial<SuperAgentConfig> & { restart?: boolean }) => {
      if (daemonConnected) {
        try {
          const res = await daemonApi.updateSuperAgentConfig(patch);
          setSuperAgentState(res.state);
          pushToast({
            tone: 'success',
            title: tr('已更新 SuperAgent 路由配置'),
            description: `${res.config.client}${res.config.model ? ` · ${res.config.model}` : ''}`,
          });
        } catch (err) {
          pushToast({
            tone: 'warning',
            title: tr('更新 SuperAgent 配置失败'),
            description: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }
      setSuperAgentState((prev) => ({
        ...prev,
        client: patch.client ?? prev.client,
        model: patch.model !== undefined ? (patch.model || null) : prev.model,
        effort: patch.effort !== undefined ? (patch.effort || null) : prev.effort,
        auto_rotate_turns: patch.auto_rotate_turns ?? prev.auto_rotate_turns,
        proactive_callbacks: patch.proactive_callbacks ?? prev.proactive_callbacks,
      }));
    },
    [daemonConnected, pushToast],
  );

  const handleRotateSuperAgent = useCallback(async () => {
    if (!daemonConnected) {
      const now = Date.now();
      setSuperAgentEntries((prev) => [
        ...prev,
        {
          id: `sae-rot-${now.toString(36)}`,
          reply_to_id: null,
          epoch_session_id: 'demo-epoch-2',
          role: 'event',
          kind: 'system',
          visibility: 'visible',
          content: tr('已新开会话（演示模式）'),
          focus_mission_id: null,
          focus_node_id: null,
          linked_message_id: null,
          meta: {},
          created_at: now,
        },
      ]);
      setSuperAgentState((prev) => ({ ...prev, epoch_turns: 0 }));
      return;
    }
    try {
      const res = await daemonApi.rotateSuperAgent();
      setSuperAgentState(res.state);
      const entries = await daemonApi.listSuperAgentEntries({ limit: 140 });
      setSuperAgentEntries((prev) => mergeSuperAgentEntries(prev, entries));
      pushToast({
        tone: 'success',
        title: tr('Muho Bot 已新开会话'),
        description: tr('对话历史和任务已保留'),
      });
    } catch (err) {
      pushToast({
        tone: 'warning',
        title: tr('新开会话失败'),
        description: err instanceof Error ? err.message : String(err),
      });
    }
  }, [daemonConnected, pushToast]);

  const handleBotControl = async (action: 'stop' | 'resume') => {
    if (!daemonConnected) return;
    try {
      setSuperAgentState(await daemonApi.controlSuperAgent(action, superAgentState));
    } catch (error) {
      pushToast({
        tone: 'warning',
        title: action === 'stop' ? tr('未能确认 Bot 已停止') : tr('恢复 Bot 失败'),
        description: error instanceof Error ? error.message : String(error),
      });
      const latest = await daemonApi.getSuperAgentState().catch(() => null);
      if (latest) setSuperAgentState(latest.state);
    }
  };

  const handleRestartSuperAgent = useCallback(
    async (options?: { fresh?: boolean }) => {
      if (!daemonConnected) return;
      try {
        const res = await daemonApi.restartSuperAgent({
          fresh: Boolean(options?.fresh),
          missionId: activeMission?.id,
        });
        setSuperAgentState(res.state);
        pushToast({
          tone: 'success',
          title: options?.fresh ? tr('已全新启动 Muho Bot 进程') : tr('已重启 Muho Bot 进程'),
        });
      } catch (err) {
        pushToast({
          tone: 'warning',
          title: tr('重启 Muho Bot 失败'),
          description: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [daemonConnected, activeMission?.id, pushToast],
  );

  const handleEnsureSuperAgentAlive = useCallback(async () => {
    if (!daemonConnected) return { ok: true, status: 'alive' };
    const res = await daemonApi.ensureSuperAgentAlive(activeMission?.id);
    setSuperAgentState(res.state);
    return { ok: res.ok, status: res.status, error: res.error };
  }, [daemonConnected, activeMission?.id]);

  const handleResolveGlobalAttention = useCallback(
    async (item: GlobalLiveAttentionItem, replyText: string, deliver: boolean) => {
      if (daemonConnected) {
        try {
          if (deliver) {
            await daemonApi.resolveInboxItem(item.missionId, item.id, replyText);
          } else {
            await daemonApi.dismissInboxItem(item.missionId, item.id, replyText);
          }
          const [nextAtt] = await Promise.all([
            daemonApi.listGlobalAttention(),
            item.missionId === activeMissionId
              ? refreshActiveMissionFromDaemon(item.missionId)
              : Promise.resolve(),
          ]);
          setLiveGlobalAttention(nextAtt);
        } catch (err) {
          if ((err as { status?: number })?.status === 409) {
            void daemonApi.listGlobalAttention().then(setLiveGlobalAttention).catch(() => {});
          }
          pushToast({
            tone: 'warning',
            title: tr('处理待关注事项失败'),
            description: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }
      updateMissionById(item.missionId, (m) => ({
        ...m,
        inboxItems: m.inboxItems.map((i) =>
          i.id === item.id ? { ...i, resolved: true, resolvedNote: replyText } : i,
        ),
      }));
    },
    [daemonConnected, activeMissionId, refreshActiveMissionFromDaemon, pushToast, updateMissionById],
  );

  const handleMarkAllGlobalAttentionRead = useCallback(
    async (items: GlobalLiveAttentionItem[]) => {
      const missionIds = Array.from(new Set(items.map((it) => it.missionId)));
      if (missionIds.length === 0) return;
      if (daemonConnected) {
        try {
          await Promise.all(missionIds.map((mid) => daemonApi.markAllInboxRead(mid)));
          const nextAtt = await daemonApi.listGlobalAttention();
          setLiveGlobalAttention(nextAtt);
          if (activeMissionId && missionIds.includes(activeMissionId)) {
            void refreshActiveMissionFromDaemon(activeMissionId);
          }
        } catch (err) {
          pushToast({
            tone: 'warning',
            title: tr('全部标为已读失败'),
            description: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }
      for (const mid of missionIds) {
        updateMissionById(mid, (m) => ({
          ...m,
          inboxItems: m.inboxItems.map((i) =>
            i.resolved || i.kind === 'need_human' ? i : { ...i, resolved: true, resolvedNote: '已读' },
          ),
        }));
      }
    },
    [daemonConnected, activeMissionId, refreshActiveMissionFromDaemon, pushToast, updateMissionById],
  );

  const handleSuperAgentJumpToNode = useCallback(
    (missionId: string, nodeId: string | null) => {
      // If user was in full-screen SuperAgent view, dock SuperAgent to the right sidebar
      // so the target Mission/Node opens in the center workspace while keeping SuperAgent visible!
      if (activeView === 'operator') {
        setOperatorDrawerOpen(true);
      }
      if (nodeId) {
        handleJumpToNode(nodeId, missionId);
      } else {
        handleSelectMission(missionId);
      }
    },
    [activeView, handleJumpToNode, handleSelectMission],
  );

  const handleReparentNode = (missionId: string, nodeId: string, parent: string | null) => {
    const applyParent = () => updateMissionById(missionId, mission => ({
      ...mission,
      nodes: mission.nodes.map(node => node.id === nodeId ? { ...node, parent } : node),
    }));
    if (!isLiveSession) {
      applyParent();
      return;
    }

    // Apply confirmed moves in drop order, even when dragging in a background Mission.
    const saves = nodeParentSaves.current;
    const prior = saves.get(missionId) ?? Promise.resolve();
    const save = prior.then(async () => {
      try {
        await daemonApi.updateNode(missionId, nodeId, { parent });
        applyParent();
      } catch (err) {
        pushToast({
          tone: 'warning',
          title: tr('更新节点 {0} 失败', nodeId),
          description: err instanceof Error ? err.message : String(err),
        });
      }
    });
    saves.set(missionId, save);
    void save.then(() => {
      if (saves.get(missionId) !== save) return;
      saves.delete(missionId);
      void refreshActiveMissionFromDaemon(missionId);
    });
  };

  const handleReorderNodes = useCallback(
    (missionId: string, orderedIds: string[]) => {
      const mission = missions.find(m => m.id === missionId);
      if (!mission) return;
      const applyOrder = (ids: string[]) => {
        updateMissionById(missionId, current => ({
          ...current,
          nodes: orderNodes(current.nodes, ids),
        }));
      };
      applyOrder(orderedIds);
      if (!daemonConnected) return;

      // Serialize quick consecutive drops for this Mission. Only the last save
      // may reconcile the UI, using the last confirmed order on failure.
      const saves = nodeOrderSaves.current;
      const prior = saves.get(missionId) ?? Promise.resolve(mission.nodes.map(node => node.id));
      const save = prior.then(async confirmed => {
        try {
          const result = await daemonApi.reorderNodes(missionId, orderedIds);
          return result.ordered_ids;
        } catch (err) {
          if (saves.get(missionId) === save) {
            pushToast({
              tone: 'warning',
              title: tr('节点排序保存失败'),
              description: err instanceof Error ? err.message : String(err),
            });
          }
          return confirmed;
        }
      });
      saves.set(missionId, save);
      void save.then(confirmed => {
        if (saves.get(missionId) !== save) return;
        saves.delete(missionId);
        applyOrder(confirmed);
      });
    },
    [missions, daemonConnected, updateMissionById, pushToast],
  );

  const handleToggleScheduler = useCallback(async () => {
    if (!activeMission) return;
    const nextEnabled = !activeMission.scheduler?.enabled;
    setTogglingScheduler(true);
    try {
      if (daemonConnected) {
        const updated = await daemonApi.updateMission(
          activeMission.id,
          { scheduler: { enabled: nextEnabled } },
          activeMission,
        );
        setMissions((prev) => prev.map((m) => (m.id === activeMission.id ? updated : m)));
      } else {
        updateMissionById(activeMission.id, (m) => ({
          ...m,
          scheduler: {
            enabled: nextEnabled,
            dispatcher_node: m.scheduler?.dispatcher_node ?? 'dispatcher',
            max_concurrent_nodes: m.scheduler?.max_concurrent_nodes ?? 3,
            max_rework_rounds: m.scheduler?.max_rework_rounds ?? 2,
          },
        }));
      }
      pushToast({
        tone: nextEnabled ? 'success' : 'info',
        title: nextEnabled ? tr('已恢复自动调度') : tr('已暂停自动调度'),
        description: nextEnabled
          ? tr('有已核准的 Todo 卡片且配额可用时将通知 Dispatcher')
          : tr('已撤销所有未投递的 system:scheduler 唤醒消息，不会再自动叫醒 Agent'),
      });
    } catch (err) {
      pushToast({
        tone: 'warning',
        title: tr('切换自动调度失败'),
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTogglingScheduler(false);
    }
  }, [activeMission, daemonConnected, pushToast, updateMissionById]);

  const handleOpenOperatorFull = useCallback(() => {
    closeAllOverlays();
    if (activeView === 'overview' || activeView === 'console' || activeView === 'machines') {
      setPrevNonOperatorView(activeView);
    }
    setActiveView('operator');
    setOperatorDrawerOpen(false);
  }, [activeView, closeAllOverlays]);

  const handleOpenOperatorDrawerAndEnsureSession = useCallback(() => {
    if (activeView === 'operator') {
      setActiveView(prevNonOperatorView);
    }
    setGlossaryDrawerOpen(false);
    setOperatorDrawerOpen(true);
  }, [activeView, prevNonOperatorView]);

  const handleSaveMissionEdit = async (missionId: string, payload: EditMissionPayload) => {
    const existing = missions.find((m) => m.id === missionId);
    if (daemonConnected) {
      try {
        const updated = await daemonApi.updateMission(missionId, payload, existing);
        missionListVersion.current++;
        missionSync.current = undefined;
        setMissions((prev) => prev.map((m) => (m.id === missionId ? updated : m)));
        const dispatcherId = payload.scheduler.dispatcher_node || 'dispatcher';
        const dispatcherNewlyCreated =
          payload.scheduler.enabled &&
          !existing?.nodes.some((n) => n.id === dispatcherId) &&
          updated.nodes.some((n) => n.id === dispatcherId);
        pushToast({
          tone: 'success',
          title: dispatcherNewlyCreated
            ? tr('已开启自动调度并创建节点「{0}」', dispatcherId)
            : tr('已更新 Mission「{0}」', missionId),
          description: dispatcherNewlyCreated
            ? tr('已自动启动常驻 dispatcher 节点并写入 mission.yaml')
            : tr('已保留注释写回 mission.yaml 并同步 SQLite'),
        });
      } catch (err) {
        pushToast({
          tone: 'warning',
          title: tr('更新 Mission 失败'),
          description: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }
    updateMissionById(missionId, (m) => ({
      ...m,
      name: payload.name,
      template: payload.template,
      background: payload.background,
      knowledge: payload.knowledge,
      scheduler: payload.scheduler,
      recovery: payload.recovery,
    }));
    pushToast({ tone: 'success', title: tr('已更新 Mission「{0}」', missionId) });
  };

  const handleMissionArchive = async (id: string, archived: boolean) => {
    const request = Symbol();
    archiveRequests.current.set(id, request);
    try {
      await daemonApi.setMissionArchived(id, archived);
      // The system event usually arrives before the response. Also handle a disconnected socket.
      if (archiveRequests.current.get(id) === request) syncMissionArchive(id, archived);
    } finally {
      if (archiveRequests.current.get(id) === request) archiveRequests.current.delete(id);
    }
    if (archived) {
      pushToast({
        tone: 'success',
        title: tr('已归档 Mission「{0}」', id),
        actionLabel: tr('查看归档'),
        onAction: () => setMissionArchive('list'),
      });
    } else {
      pushToast({ tone: 'success', title: tr('已恢复 Mission「{0}」', id) });
    }
  };

  const handleConfirmDeleteMission = async (missionId: string, options: DeleteMissionOptions) => {
    if (daemonConnected) {
      try {
        await daemonApi.deleteMission(missionId, options);
      } catch (err) {
        pushToast({
          tone: 'warning',
          title: tr('删除 Mission 失败'),
          description: err instanceof Error ? err.message : String(err),
        });
        return;
      }
    }
    setMissions((prev) => {
      const next = prev.filter((m) => m.id !== missionId);
      if (activeMissionId === missionId) {
        setActiveMissionId(next[0]?.id ?? '');
        setActiveView('overview');
      }
      return next;
    });
    pushToast({
      tone: 'info',
      title: tr('已删除 Mission「{0}」', missionId),
      description: options.purgeFiles
        ? tr('已清除控制目录（未触碰业务工作区）')
        : tr('控制目录已安全移入 .muho/.trash/'),
    });
  };

  const handleTickScheduler = async (missionId: string) => {
    if (!daemonConnected) {
      pushToast({ tone: 'info', title: tr('演示模式'), description: tr('连接 Muho Server 后可触发真实调度巡检') });
      return;
    }
    try {
      const res = await daemonApi.tickScheduler(missionId);
      await refreshActiveMissionFromDaemon(missionId);
      pushToast({
        tone: res.woke || res.dispatcherProvisioned ? 'success' : 'info',
        title: res.woke
          ? tr('已唤醒 dispatcher_node')
          : res.dispatcherProvisioned
            ? tr('已自动创建并启动 dispatcher_node')
            : tr('暂无可调度任务'),
        description: res.woke
          ? tr('已通过状态感知投递队列发送待办清单')
          : res.dispatcherProvisioned
            ? tr('常驻调度节点已就绪，已核准的 Todo 卡片可自动派发')
            : res.skippedReason,
      });
    } catch (err) {
      pushToast({
        tone: 'warning',
        title: tr('调度巡检失败'),
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleConfirmArchiveNode = async (
    missionId: string,
    nodeId: string,
    payload: ArchiveNodePayload,
  ) => {
    if (daemonConnected) {
      try {
        const res = await daemonApi.archiveNode(missionId, nodeId, payload);
        setOpenNodeTabs((prev) => prev.filter((id) => id !== nodeId));
        setPaneTree((prev) => {
          const validIds = new Set(
            (activeMission?.nodes ?? []).filter((n) => n.id !== nodeId).map((n) => n.id),
          );
          return pruneInvalidNodeLeaves(prev, validIds);
        });
        await refreshActiveMissionFromDaemon(missionId);
        pushToast({
          tone: 'success',
          title: tr('已归档会话「{0}」', res.archive.title),
          description: tr('归档号 {0}（已释放活跃节点，可在设置中一键恢复）', res.archive.archive_id),
          actionLabel: tr('查看归档'),
          onAction: () => openSettings('archives'),
        });
      } catch (err) {
        pushToast({
          tone: 'warning',
          title: tr('归档节点 {0} 失败', nodeId),
          description: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }
    updateMissionById(missionId, (m) => ({
      ...m,
      nodes: withoutNode(m.nodes, nodeId),
    }));
    pushToast({ tone: 'success', title: tr('已归档会话 {0}', nodeId) });
  };

  const handleConfirmRestoreArchive = async (
    archiveId: string,
    payload: RestoreArchivePayload,
  ) => {
    if (!daemonConnected) {
      pushToast({ tone: 'info', title: tr('演示模式'), description: tr('连接 Muho Server 后可真实重建并 Resume 节点') });
      return;
    }
    try {
      const res = await daemonApi.restoreArchive(archiveId, payload);
      await refreshActiveMissionFromDaemon(payload.mission_id);
      setActiveMissionId(payload.mission_id);
      setActiveView('console');
      setActiveTab('topology');
      handleJumpToNode(res.node.id);
      pushToast({
        tone: 'success',
        title: tr('已恢复节点 {0}', res.node.id),
        description:
          res.restoreMode === 'native'
            ? tr('已按 {0} 原生 CLI 语法恢复同一会话', payload.client)
            : tr('已采用 Context-Bootstrap 降级恢复（{0}）', res.fallbackReason ?? 'fallback'),
      });
    } catch (err) {
      pushToast({
        tone: 'warning',
        title: tr('恢复归档会话失败'),
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const effectiveView =
    activeView === 'settings'
      ? 'settings'
      : activeView === 'operator'
        ? 'operator'
        : activeView === 'machines'
          ? 'machines'
          : !activeMission
            ? 'overview'
            : activeView;

  const isTourActive = onboardingPhase === 'tour';
  const overlayRail = frost && compactWindow && !isTourActive;
  const hidePanel = overlayRail ? !railOverlayOpen : railCollapsed;
  const currentTourStep = isTourActive
    ? (ONBOARDING_STEPS[Math.max(0, Math.min(onboardingStepIndex, ONBOARDING_STEPS.length - 1))] ??
        ONBOARDING_STEPS[0]!)
    : null;
  const displayMissions = isTourActive
    ? [ONBOARDING_MISSION, ...missions.filter((m) => m.id !== ONBOARDING_MISSION_ID)]
    : missions;
  const displayActiveMission = isTourActive ? ONBOARDING_MISSION : activeMission;
  const displayEffectiveView = isTourActive ? 'console' : effectiveView;
  const displayActiveTab = isTourActive && currentTourStep ? currentTourStep.tab : activeTab;
  const displayActivePane = isTourActive ? 'topology' : activePane;
  const displaySelectedNodeId = isTourActive ? 'lead' : selectedNodeId;
  const displayLiveMode = isTourActive ? false : isLiveSession;
  const editMissionTarget = editMissionId
    ? missions.find((m) => m.id === editMissionId) ?? null
    : null;
  const deleteMissionTarget = deleteMissionId
    ? missions.find((m) => m.id === deleteMissionId) ?? null
    : null;
  const archiveTargetNode =
    archiveTargetNodeId && activeMission
      ? activeMission.nodes.find((n) => n.id === archiveTargetNodeId) ?? null
      : null;

  const activeAgent = activeMission?.nodes.find(node =>
    node.agent && node.id === activePane && activeView === 'console' && activeTab === 'topology',
  );
  const attachAction = activeAgent && attachmentPicker &&
    attachmentPicker.missionId === activeMission?.id && attachmentPicker.nodeId === activeAgent.id
    ? { title: tr('在 {0} 中添加文件', nodeDisplayName(activeAgent)), run: attachmentPicker.choose }
    : undefined;

  if (initialConnecting) {
    const targetName =
      desktopBridge?.isRemoteServer && desktopBridge.activeServerName
        ? desktopBridge.activeServerName
        : 'Muho Server';
    return (
      <div className="flex h-screen w-screen flex-col items-center justify-center gap-4 bg-canvas text-primary select-none">
        <div data-tauri-drag-region className="fixed inset-x-0 top-0 h-9" />
        <img
          src="/muho-mark.svg"
          alt="Muho"
          className="h-[52px] w-[52px] rounded-[14px] shadow-md"
          draggable={false}
        />
        <div className="text-[20px] font-bold tracking-[0.08em] text-primary">MUHO</div>
        <div className="inline-flex items-center gap-2 text-[13px] text-muted">
          <span className="h-3.5 w-3.5 rounded-full border-2 border-strong border-t-primary animate-spin" />
          <span>{tr('正在同步')} {targetName} {tr('工作台…')}</span>
        </div>
      </div>
    );
  }

  const tabsInSidebar = frost && !hidePanel && !overlayRail;
  const mergePaneTabs = tabsInSidebar && displayActiveTab === 'topology';
  const renderConsoleHeader = (paneTabs?: React.ReactNode) =>
    displayActiveMission && (
      <ConsoleHeader
        tabsInSidebar={tabsInSidebar}
        paneTabs={paneTabs}
        mission={displayActiveMission}
        activeTab={displayActiveTab}
        liveMode={displayLiveMode}
        onOpenInbox={() => setShowInbox(true)}
        onEditMission={() => setEditMissionId(displayActiveMission.id)}
        superAgentSidebarOpen={operatorDrawerOpen}
        onToggleSuperAgentSidebar={() =>
          setOperatorDrawerOpen((v) => {
            const next = !v;
            if (next) setGlossaryDrawerOpen(false);
            return next;
          })
        }
        glossaryDrawerOpen={glossaryDrawerOpen}
        glossaryBasketCount={glossaryItems.filter((i) => i.status !== 'done').length}
        glossaryExplaining={glossaryExplaining}
        onToggleGlossaryDrawer={
          glossaryDefaults.enabled
            ? () =>
                setGlossaryDrawerOpen((v) => {
                  const next = !v;
                  if (next) setOperatorDrawerOpen(false);
                  return next;
                })
            : undefined
        }
        onToggleScheduler={() => void handleToggleScheduler()}
        togglingScheduler={togglingScheduler}
        onChangeTab={setActiveTab}
        onSimulateDrift={handleSimulateDrift}
        onOpenReconcileModal={() => setShowReconcileModal(true)}
      />
    );

  return (
    <div
      className="muho-shell flex h-screen w-screen flex-col overflow-hidden bg-canvas text-primary"
      onDragOver={(event) => {
        if (!event.defaultPrevented && event.dataTransfer.types.includes('Files')) {
          event.preventDefault();
          event.dataTransfer.dropEffect = 'none';
        }
      }}
      onDrop={(event) => {
        if (event.dataTransfer.types.includes('Files')) event.preventDefault();
      }}
    >
      <AttachmentPickerContext.Provider value={setAttachmentPicker}>
      <div className="muho-workbench flex flex-1 min-h-0 overflow-hidden" data-floating-rail={overlayRail || undefined}>
        {overlayRail && railOverlayOpen && (
          <button
            type="button"
            aria-label={tr('收起侧边栏')}
            className="absolute inset-0 z-30 bg-black/40"
            onClick={() => setRailOverlayOpen(false)}
          />
        )}
        <LeftRail
          missions={displayMissions}
          liveMode={daemonConnected}
          activeView={displayEffectiveView}
          activeTab={displayActiveTab}
          activeMissionId={displayActiveMission?.id ?? ''}
          activePane={displayActivePane}
          splitNodeIds={!isTourActive ? splitNodeIds : undefined}
          operatorCount={effectiveAttentionItems.length}
          machineStats={
            machineStats ??
            (daemonHealth?.machines
              ? {
                  online:
                    1 +
                    daemonHealth.machines.filter(
                      (m) => m.name !== 'local' && m.state === 'connected',
                    ).length,
                  total:
                    1 + daemonHealth.machines.filter((m) => m.name !== 'local').length,
                }
              : undefined)
          }
          width={railWidth}
          collapsed={hidePanel}
          theme={theme}
          onOpenRecentSwitcher={() => {
            setRailOverlayOpen(false);
            setShowCommandPalette(false);
            const list = resolveRecentNodes(
              displayMissions,
              recentNodes,
              displayActiveMission?.id ?? '',
              displayActivePane !== 'topology' ? displayActivePane : null,
              10,
            );
            setRecentSwitcher({
              holdModifier: null,
              index: list.length > 1 ? 1 : 0,
            });
          }}
          recentNodeCount={recentNodes.length}
          onChangeTheme={setTheme}
          onChangeTab={(tab) => {
            closeAllOverlays();
            setActiveView('console');
            setActiveTab(tab);
          }}
          onToggleCollapse={() => {
            if (overlayRail) setRailOverlayOpen(v => !v);
            else setRailCollapsed(v => !v);
          }}
          onSelectOverview={() => {
            closeAllOverlays();
            setActiveView('overview');
          }}
          onSelectOperator={handleOpenOperatorFull}
          onSelectMachines={() => {
            closeAllOverlays();
            setMachinesTab('overview');
            setActiveView('machines');
          }}
          onSelectMission={handleSelectMission}
          onSelectNode={(nodeId, missionId) => {
            setRailOverlayOpen(false);
            handleJumpToNode(nodeId, missionId);
          }}
          onOpenNodeInSplit={(nodeId, missionId) => {
            setRailOverlayOpen(false);
            if (!missionId || missionId === activeMissionId) {
              const existingLeaf = findLeafByNodeId(paneTreeRef.current, nodeId);
              if (existingLeaf && paneTreeRef.current.type === 'split') {
                handleClosePaneLeaf(existingLeaf.id);
                return;
              }
            }
            handleOpenNodeInSplit(nodeId, missionId, 'right');
          }}
          onAddNode={(mid) => {
            handleSelectMission(mid);
            setSpawnParentId(null);
          }}
          onEditMission={(mid) => setEditMissionId(mid)}
          onOpenMemory={daemonConnected && !isTourActive ? mid => openSettings('memory', mid) : undefined}
          onArchiveMission={daemonConnected && !isTourActive ? setMissionArchive : undefined}
          onDeleteMission={(mid) => setDeleteMissionId(mid)}
          onEditNode={(nid) => setEditTargetNodeId(nid)}
          onArchiveNode={(nid) => setArchiveTargetNodeId(nid)}
          onDeleteNode={requestDeleteNode}
          onReorderNodes={daemonConnected || !isLiveSession ? handleReorderNodes : undefined}
          onReparentNode={daemonConnected || !isLiveSession ? handleReparentNode : undefined}
          gitSyncStatus={gitSyncStatus}
          gitSyncRefreshingMissionId={gitSyncRefreshingMissionId}
          onRefreshGitSync={handleRefreshGitSync}
          onOpenSettings={() => openSettings(hasSystemUpdate ? 'system' : 'models')}
          hasSystemUpdate={hasSystemUpdate}
          onOpenWizard={() => {
            closeAllOverlays();
            setShowWizard(true);
          }}
          onOpenOnboarding={handleOpenOnboardingWelcome}
          onOpenTips={() => openTips('attach')}
          hasNewTips={hasNewTips}
          forceExpandedMissionId={isTourActive ? ONBOARDING_MISSION_ID : null}
          onboardingMissionId={isTourActive ? ONBOARDING_MISSION_ID : null}
          onOpenCommandPalette={() => {
            setRailOverlayOpen(false);
            setShowCommandPalette(true);
          }}
          desktopBridge={desktopBridge}
          systemSocket={systemSocket}
          serverDisplayName={daemonHealth?.serverIdentity?.display_name ?? null}
          restartingServer={restartingDaemon}
          onRestartServer={daemonConnected ? handleRestartDaemon : undefined}
          onNotify={(title, description, tone) =>
            pushToast({
              title,
              description,
              tone: tone === 'error' ? 'warning' : (tone ?? 'info'),
            })
          }
        />

        {/* Drag-to-resize handle for Left Sidebar */}
        {!hidePanel && !overlayRail && (
          <div
            onMouseDown={startRailResize}
            onDoubleClick={resetRailWidth}
            title={tr('拖拽调整侧边栏宽度（双击恢复默认）')}
            className="w-1 -ml-0.5 shrink-0 cursor-col-resize bg-transparent hover:bg-[var(--accent)]/35 transition-colors z-10"
          />
        )}

        {/* Main Content Area (hidden while Global Operator is in full-page mode) */}
        <main
          className={
            displayEffectiveView === 'operator'
              ? 'hidden'
              : 'flex flex-1 min-w-0 flex-col overflow-hidden'
          }
        >
          {displayEffectiveView === 'settings' ? (
            <SettingsView
              daemonConnected={daemonConnected}
              theme={theme}
              missions={missions}
              initialSection={settingsSection}
              memoryMissionId={memoryMissionId ?? activeMissionId}
              onChangeTheme={setTheme}
              onClose={() => setActiveView(prevNonSettingsView)}
              onEditMission={(mid) => setEditMissionId(mid)}
              onRestoreArchive={(arc) => setRestoreTargetArchive(arc)}
              onSuperAgentConfigSaved={(cfg, nextState) => {
                if (nextState) {
                  setSuperAgentState(nextState);
                } else {
                  setSuperAgentState((prev) => ({
                    ...prev,
                    client: cfg.client,
                    model: cfg.model ?? null,
                    effort: cfg.effort ?? null,
                    auto_rotate_turns: cfg.auto_rotate_turns,
                    proactive_callbacks: cfg.proactive_callbacks,
                  }));
                }
              }}
              glossaryDefaults={glossaryDefaults}
              onGlossaryDefaultsSaved={(next) => {
                setGlossaryDefaults(next);
                if (!next.enabled) setGlossaryDrawerOpen(false);
              }}
              onOpenMachinesSkills={() => {
                setMachinesTab('skills');
                setActiveView('machines');
              }}
              restartingDaemon={restartingDaemon}
              onRestartDaemon={handleRestartDaemon}
              onNotify={(title, description, tone = 'info') =>
                pushToast({ title, description, tone })
              }
            />
          ) : displayEffectiveView === 'machines' ? (
            <MachinesView
              daemonConnected={daemonConnected}
              initialTab={machinesTab}
              onMachinesLoaded={(next) =>
                setMachineStats((prev) =>
                  prev && prev.online === next.online && prev.total === next.total ? prev : next,
                )
              }
              onMachinesChanged={() => {
                void daemonApi
                  .checkHealth()
                  .then((health) => {
                    if (health.ok) setDaemonHealth(health);
                  })
                  .catch(() => {});
              }}
              onNotify={(title, description, tone = 'info') =>
                pushToast({ title, description, tone })
              }
            />
          ) : displayEffectiveView === 'overview' || !displayActiveMission ? (
            <MissionOverview
              missions={missions}
              onSelectMission={handleSelectMission}
              onEditMission={(mid) => setEditMissionId(mid)}
              onOpenMemory={daemonConnected ? mid => openSettings('memory', mid) : undefined}
              onArchiveMission={daemonConnected ? setMissionArchive : undefined}
              onDeleteMission={(mid) => setDeleteMissionId(mid)}
              onOpenWizard={() => setShowWizard(true)}
              onOpenOnboarding={handleOpenOnboardingWelcome}
              onOpenOperator={handleOpenOperatorFull}
            />
          ) : (
            <>
              {!mergePaneTabs && renderConsoleHeader()}

            {/* Active Console Tab */}
            <div
              data-tour="console-main-content"
              className="flex-1 min-h-0 overflow-hidden flex flex-col"
            >
              {displayActiveTab === 'topology' && (
                <TopologyConsoleTab
                  renderHeader={mergePaneTabs ? renderConsoleHeader : undefined}
                  mission={displayActiveMission}
                  theme={theme}
                  liveMode={displayLiveMode}
                  activePane={displayActivePane}
                  openNodeTabs={isTourActive ? [] : openNodeTabs}
                  selectedNodeId={displaySelectedNodeId}
                  paneTree={isTourActive ? createInitialLayout({ kind: 'topology' }) : paneTree}
                  focusedLeafId={focusedLeafId}
                  zoomedLeafId={isTourActive ? null : zoomedLeafId}
                  focusRequest={focusRequest}
                  onFocusLeaf={(leafId) => {
                    setFocusedLeafId(leafId);
                    const leaf = findLeafById(paneTreeRef.current, leafId);
                    if (leaf?.content.kind === 'node') {
                      setSelectedNodeId(leaf.content.nodeId);
                    }
                  }}
                  onSplitPane={handleSplitPane}
                  onClosePaneLeaf={handleClosePaneLeaf}
                  onReplaceLeafContent={handleReplaceLeafContent}
                  onUpdateSplitRatio={handleUpdateSplitRatio}
                  onToggleZoomLeaf={handleToggleZoomLeaf}
                  onEqualizeSplits={handleEqualizeSplits}
                  onCloseAllSplits={handleCloseAllSplits}
                  onOpenNodeInSplit={(nid, side) => handleOpenNodeInSplit(nid, undefined, side)}
                  onSwapSplitPanes={handleSwapSplitPanes}
                  onToggleSplitFiles={handleToggleSplitFiles}
                  onToggleSplitActivity={handleToggleSplitActivity}
                  renderCompanionFiles={
                    !isTourActive && (hasFilesSplit || splitFilesMounted)
                      ? () => (
                          <React.Suspense
                            fallback={
                              <div className="flex h-full items-center justify-center bg-canvas text-[13px] text-muted">
                                {tr('正在加载文件浏览器…')}
                              </div>
                            }
                          >
                            <LazyFilesTab
                              mission={displayActiveMission}
                              active={displayActiveTab === 'topology' && hasFilesSplit}
                              compact
                              selectedNodeId={displaySelectedNodeId}
                              followNode={
                                displayActivePane !== 'topology'
                                  ? displayActiveMission.nodes.find((n) => n.id === displayActivePane) ?? null
                                  : null
                              }
                              liveMode={displayLiveMode}
                              isRemoteServer={
                                desktopBridge ? Boolean(desktopBridge.isRemoteServer) : isRemoteServerContext()
                              }
                              jumpTarget={splitFilesJumpTarget}
                              onConsumeJumpTarget={handleConsumeSplitFilesJumpTarget}
                              onStateChange={handleCompanionFilesStateChange}
                              onPromoteToFullTab={handlePromoteCompanionFiles}
                              onCloseSplit={() => {
                                const leaf = findLeafByContent(paneTreeRef.current, (c) => c.kind === 'files');
                                if (leaf) handleClosePaneLeaf(leaf.id);
                              }}
                              onJumpToNode={handleJumpToNode}
                              diffComments={diffComments}
                              onAddDiffComment={handleAddDiffComment}
                            />
                          </React.Suspense>
                        )
                      : undefined
                  }
                  onActivateTopology={handleActivateTopology}
                  onOpenNodeTab={handleOpenNodeTab}
                  onCloseNodeTab={handleCloseNodeTab}
                  onSendMessage={handleSendMessage}
                  onCompleteTurnFlush={handleCompleteTurnFlush}
                  onFlushQueuedSteer={handleFlushQueuedSteer}
                  onCancelMessage={daemonConnected && !isTourActive ? handleCancelMessage : undefined}
                  cancellingMessageId={cancellingMessageId}
                  onOpenInbox={() => setShowInbox(true)}
                  onTerminalQuickCommand={handleTerminalQuickCommand}
                  onAppendTerminalLine={handleAppendTerminalLine}
                  onOpenSpawnModal={(pid) => setSpawnParentId(pid)}
                  onOpenOperatorDrawer={handleOpenOperatorDrawerAndEnsureSession}
                  onEditNode={(nid) => setEditTargetNodeId(nid)}
                  onDeleteNode={requestDeleteNode}
                  onToggleWindowClose={handleToggleWindowClose}
                  onRestartNode={handleRestartNode}
                  onSwitchNodeHarness={handleSwitchNodeHarness}
                  onEnsureNodeAlive={handleEnsureNodeAlive}
                  restartingNodeIds={restartingNodeIds}
                  onOpenSessionMirror={(nid) => setMirrorNodeId(nid)}
                  onJumpToDiff={handleJumpToDiff}
                  onJumpToFiles={handleJumpToFiles}
                  onOpenShared={handleOpenShared}
                  onOpenPathInFiles={handleOpenPathInFiles}
                  glossaryEnabled={glossaryDefaults.enabled}
                  glossaryTrigger={glossaryDefaults.trigger_modifier}
                  glossaryContextLines={glossaryDefaults.context_lines}
                  onCaptureGlossaryTerm={(capture) => void handleCaptureGlossaryTerm(capture)}
                  onOpenSystemUpdates={() => openSettings('system')}
                  forceLogPanelOpen={Boolean(currentTourStep?.requireLogPanel)}
                  onNodePtyPresentationChange={handleNodePtyPresentationChange}
                  onNodeUserInteraction={handleNodeUserInteraction}
                />
              )}

              {displayActiveTab === 'kanban' && (
                <KanbanTab
                  mission={displayActiveMission}
                  openTask={botCard?.missionId === displayActiveMission.id ? botCard : null}
                  onTaskOpened={setBotCard}
                  onUpdateRequirement={daemonConnected && !isTourActive ? async (cardId, input) => {
                    try {
                      await daemonApi.updateRequirement(displayActiveMission.id, cardId, input);
                    } finally {
                      await refreshActiveMissionFromDaemon(displayActiveMission.id);
                    }
                  } : undefined}
                  onUpdateCard={handleUpdateCard}
                  onCreateCard={handleCreateCard}
                  onDeleteCard={handleDeleteCard}
                  onAddField={handleAddField}
                  onJumpToNode={handleJumpToNode}
                  onEditMission={() => setEditMissionId(displayActiveMission.id)}
                  onTickScheduler={() => void handleTickScheduler(displayActiveMission.id)}
                />
              )}

              {(displayActiveTab === 'files' || filesTabMounted) && (
                <div
                  aria-hidden={displayActiveTab !== 'files'}
                  className={
                    displayActiveTab === 'files'
                      ? 'flex min-h-0 flex-1 flex-col overflow-hidden'
                      : 'hidden'
                  }
                >
                  <React.Suspense
                    fallback={
                      <div className="flex h-full items-center justify-center bg-canvas text-[13px] text-muted">
                        {tr('正在加载文件浏览器…')}
                      </div>
                    }
                  >
                    <LazyFilesTab
                      mission={displayActiveMission}
                      active={displayActiveTab === 'files'}
                      selectedNodeId={displaySelectedNodeId}
                      liveMode={displayLiveMode}
                      isRemoteServer={
                        desktopBridge ? Boolean(desktopBridge.isRemoteServer) : isRemoteServerContext()
                      }
                      jumpTarget={isTourActive ? null : filesJumpTarget}
                      onConsumeJumpTarget={handleConsumeFilesJumpTarget}
                      onJumpToNode={handleJumpToNode}
                      diffComments={diffComments}
                      onAddDiffComment={handleAddDiffComment}
                    />
                  </React.Suspense>
                </div>
              )}

              {displayActiveTab === 'audit' && (
                <AuditTab
                  mission={displayActiveMission}
                  onJumpToNode={handleJumpToNode}
                />
              )}
            </div>
            </>
          )}
        </main>

        {/* Resize Handle when SuperAgent is docked as persistent right-side sidebar */}
        {!isTourActive && displayEffectiveView !== 'operator' && operatorDrawerOpen && (
          <div
            onMouseDown={startOperatorDrawerResize}
            title={tr('拖拽调整 SuperAgent 侧边栏宽度')}
            className="w-1 shrink-0 cursor-col-resize bg-transparent hover:bg-[var(--accent)]/40 transition-colors"
          />
        )}

        {/* Global SuperAgent Router: Dual-mode (Full Console View OR Persistent Right-Side Sidebar) */}
        {(displayEffectiveView === 'operator' || (!isTourActive && operatorDrawerOpen)) && (
          <section
            style={
              !isTourActive && displayEffectiveView !== 'operator' && operatorDrawerOpen
                ? { width: operatorDrawerWidth }
                : undefined
            }
            className={
              displayEffectiveView === 'operator'
                ? 'flex flex-1 min-w-0 min-h-0 flex-col overflow-hidden'
                : 'flex shrink-0 max-w-[46vw] min-h-0 flex-col overflow-hidden border-l border-hairline bg-canvas'
            }
          >
            <SuperAgentPanel
              mode={displayEffectiveView === 'operator' ? 'full' : 'sidebar'}
              visible={!isTourActive && (displayEffectiveView === 'operator' || operatorDrawerOpen)}
              liveMode={isLiveSession}
              theme={theme}
              state={superAgentState}
              entries={superAgentEntries}
              tasks={isLiveSession ? botTasks : []}
              onOpenCard={task => {
                handleSelectMission(task.missionId);
                setActiveTab('kanban');
                setBotCard(task);
                void refreshActiveMissionFromDaemon(task.missionId);
              }}
              replyTo={superAgentEntries.find((entry) => entry.id === botReplyId) ??
                botTasks.filter(t => t.receipt && t.receipt === botReplyId).map(t =>
                  normalizeSuperAgentEntry({ id: t.receipt, role: 'action', content: t.goal,
                    focus_mission_id: t.missionId, focus_node_id: t.targetNode })
                )[0] ?? undefined}
              onReplyChange={setBotReplyId}
              attentionItems={effectiveAttentionItems}
              missions={missions}
              focusMission={activeMission ?? null}
              focusNode={focusNodeForSuperAgent}
              sending={superAgentSending}
              cancellingMessageId={cancellingMessageId}
              backendMissing={superAgentBackendMissing}
              restartingServer={restartingDaemon}
              onRestartServer={handleRestartDaemon}
              onSendMessage={handleSendSuperAgentMessage}
              onCancelMessage={handleCancelMessage}
              onUpdateConfig={handleUpdateSuperAgentConfig}
              onRotateMemory={handleRotateSuperAgent}
              onRestart={handleRestartSuperAgent}
              onControl={daemonConnected ? handleBotControl : undefined}
              onEnsureAlive={handleEnsureSuperAgentAlive}
              onResolveAttentionItem={handleResolveGlobalAttention}
              onMarkAllAttentionRead={handleMarkAllGlobalAttentionRead}
              onJumpToNode={handleSuperAgentJumpToNode}
              onOpenSettings={() => openSettings('operator')}
              onExpandToFull={handleOpenOperatorFull}
              onSwitchToSidebar={() => {
                setActiveView(prevNonOperatorView);
                setGlossaryDrawerOpen(false);
                setOperatorDrawerOpen(true);
              }}
              onCloseSidebar={() => setOperatorDrawerOpen(false)}
              glossaryEnabled={glossaryDefaults.enabled}
              glossaryTrigger={glossaryDefaults.trigger_modifier}
              glossaryContextLines={glossaryDefaults.context_lines}
              onCaptureGlossaryTerm={(capture) => void handleCaptureGlossaryTerm(capture)}
            />
          </section>
        )}

        {/* Resize Handle & Right-side Non-blocking Split Drawer for Muho Glossary */}
        {!isTourActive && glossaryDefaults.enabled && glossaryDrawerOpen && (
          <>
            <div
              onMouseDown={startGlossaryDrawerResize}
              title={tr('拖拽调整术语抽屉宽度')}
              className="w-1 shrink-0 cursor-col-resize bg-transparent hover:bg-amber-500/40 transition-colors"
            />
            <section
              style={{ width: glossaryDrawerWidth }}
              className="flex shrink-0 max-w-[42vw] min-h-0 flex-col overflow-hidden border-l border-hairline bg-surface"
            >
              <GlossaryDrawer
                visible={glossaryDrawerOpen}
                missionId={activeMission?.id ?? null}
                missionName={activeMission?.name}
                items={glossaryItems}
                defaults={glossaryDefaults}
                explaining={glossaryExplaining}
                activeTab={glossaryDrawerTab}
                onChangeTab={setGlossaryDrawerTab}
                onAddManualTerm={handleAddManualGlossaryTerm}
                onUpdateItem={handleUpdateGlossaryItem}
                onDeleteItem={handleDeleteGlossaryItem}
                onClearBasket={handleClearGlossaryBasket}
                onExplainBatch={handleExplainGlossaryBatch}
                onOpenSettings={() => openSettings('glossary')}
                onClose={() => setGlossaryDrawerOpen(false)}
              />
            </section>
          </>
        )}
      </div>

      </AttachmentPickerContext.Provider>

      <StatusBar
        mission={displayActiveMission}
        liveMode={daemonConnected}
        connectionState={daemonState}
        daemonHealth={daemonHealth}
        restartingDaemon={restartingDaemon}
        onReconnectDaemon={(code) => void connectToDaemon(false, code)}
        onRestartDaemon={() => void handleRestartDaemon()}
        onOpenReconcileModal={() => setShowReconcileModal(true)}
        onOpenInbox={() => setShowInbox(true)}
        onOpenMissionTree={() => setShowMissionTree(true)}
      />

      {/* Modals & Drawers */}
      {missionArchive && (
        <MissionArchiveDialog
          target={missionArchive}
          onChange={handleMissionArchive}
          onClose={() => setMissionArchive(null)}
        />
      )}

      {editMissionTarget && (
        <EditMissionModal
          mission={editMissionTarget}
          liveMode={daemonConnected}
          onSave={(payload) => handleSaveMissionEdit(editMissionTarget.id, payload)}
          onClose={() => setEditMissionId(null)}
        />
      )}

      {deleteMissionTarget && (
        <DeleteMissionModal
          mission={deleteMissionTarget}
          onConfirm={(options) => handleConfirmDeleteMission(deleteMissionTarget.id, options)}
          onClose={() => setDeleteMissionId(null)}
        />
      )}

      {archiveTargetNode && activeMission && (
        <ArchiveNodeModal
          missionId={activeMission.id}
          node={archiveTargetNode}
          childNotice={childPromotionNotice(activeMission.nodes, archiveTargetNode)}
          onConfirm={(payload) =>
            handleConfirmArchiveNode(activeMission.id, archiveTargetNode.id, payload)
          }
          onClose={() => setArchiveTargetNodeId(null)}
        />
      )}

      {restoreTargetArchive && (
        <RestoreArchiveModal
          archive={restoreTargetArchive}
          missions={missions}
          onConfirm={(payload) =>
            handleConfirmRestoreArchive(restoreTargetArchive.archive_id, payload)
          }
          onClose={() => setRestoreTargetArchive(null)}
        />
      )}

      {showWizard && (
        <CreateMissionWizard
          existingMissionIds={missions.map((m) => m.id)}
          onClose={() => setShowWizard(false)}
          onCreate={handleCreateMission}
          onOpenOperator={handleOpenOperatorFull}
        />
      )}

      {onboardingPhase === 'welcome' && (
        <OnboardingWelcomeModal
          onStartTour={handleStartOnboardingTour}
          onSkip={() => handleSkipOrFinishOnboarding()}
        />
      )}

      {onboardingPhase === 'tour' && (
        <OnboardingSpotlightOverlay
          stepIndex={onboardingStepIndex}
          onStepChange={setOnboardingStepIndex}
          onFinish={handleSkipOrFinishOnboarding}
        />
      )}

      {showMissionTree && activeMission && (
        <MissionTreeDrawer
          mission={activeMission}
          onClose={() => setShowMissionTree(false)}
          onSaveAgentsMd={handleSaveAgentsMd}
        />
      )}

      {showInbox && activeMission && (
        <PriorityInboxDrawer
          mission={activeMission}
          onClose={() => setShowInbox(false)}
          onResolveItem={handleResolveInboxItem}
          onDismissItem={handleDismissInboxItem}
          onMarkAllRead={handleMarkAllInboxRead}
          onDeleteItem={handleDeleteInboxItem}
          onClearInbox={handleClearInbox}
          onJumpToDiff={handleJumpToDiff}
          onJumpToNode={handleJumpToNode}
        />
      )}

      {showReconcileModal && activeMission && (
        <ReconcileModal
          mission={activeMission}
          liveMode={daemonConnected}
          onClose={() => setShowReconcileModal(false)}
          onExecuteReconcile={(opts) => executeReconcileForMission(activeMission.id, opts)}
          onRestartNode={(nid) => handleRestartNode(nid, { fresh: false })}
          onRemoveNode={(nid) => {
            setShowReconcileModal(false);
            requestDeleteNode(nid);
          }}
        />
      )}

      {currentTip && (
        <WorkbenchTips
          initialTip={currentTip}
          onClose={() => setCurrentTip(null)}
          onTour={handleOpenOnboardingWelcome}
          actions={{
            attach: attachAction,
            ssh: isTauriDesktop() ? {
              title: tr('查看 SSH 入口'),
              run: () => {
                handleStartOnboardingTour();
                setOnboardingStepIndex(ONBOARDING_STEPS.findIndex(step => step.id === 'server'));
              },
            } : undefined,
            download: activeAgent ? { title: tr('打开文件'), run: () => handleJumpToFiles(activeAgent.id) } : undefined,
            glossary: { title: tr('打开术语设置'), run: () => openSettings('glossary') },
            shortcuts: { title: tr('搜索工作台'), run: () => setShowCommandPalette(true) },
          }}
        />
      )}

      {recentSwitcher && (
        <RecentNodeSwitcher
          missions={displayMissions}
          recentNodes={recentNodes}
          activeMissionId={displayActiveMission?.id ?? ''}
          activeNodeId={displayActivePane !== 'topology' ? displayActivePane : null}
          holdModifier={recentSwitcher.holdModifier}
          selectedIndex={recentSwitcher.index}
          onChangeSelectedIndex={(index) =>
            setRecentSwitcher((prev) => (prev ? { ...prev, index } : null))
          }
          onSelect={(nodeId, missionId) => {
            setRailOverlayOpen(false);
            handleJumpToNode(nodeId, missionId);
          }}
          onClose={() => setRecentSwitcher(null)}
        />
      )}

      {showCommandPalette && (
        <CommandPaletteModal
          onOpenTips={openTips}
          attachAction={attachAction}
          missions={missions}
          activeMissionId={activeMission?.id ?? null}
          onClose={() => setShowCommandPalette(false)}
          onSelectMission={handleSelectMission}
          onJumpToNode={handleJumpToNode}
          onOpenShared={activeMission ? () => handleOpenShared() : undefined}
          onOpenGitChanges={
            activeMission && activeMission.nodes.length > 0
              ? () => {
                  const targetNid =
                    (activePane !== 'topology' &&
                      activeMission.nodes.some((n) => n.id === activePane)
                      ? activePane
                      : null) ??
                    (activeMission.nodes.some((n) => n.id === selectedNodeId)
                      ? selectedNodeId
                      : null) ??
                    activeMission.nodes[0]?.id;
                  if (targetNid) handleJumpToDiff(targetNid);
                }
              : undefined
          }
          splitCommands={
            activeMission
              ? [
                  {
                    id: 'right',
                    title: tr('向右分屏 (Split Right)'),
                    shortcut: isMacPlatform() ? '⌘D' : 'Ctrl+Alt+\\',
                    keywords: 'split right horizontal 向右 左右',
                    run: () => handleSplitPane('right'),
                  },
                  {
                    id: 'down',
                    title: tr('向下分屏 (Split Down)'),
                    shortcut: isMacPlatform() ? '⌘⌥D' : 'Ctrl+Alt+-',
                    keywords: 'split down vertical 向下 上下',
                    run: () => handleSplitPane('down'),
                  },
                  {
                    id: 'left',
                    title: tr('向左分屏 (Split Left)'),
                    shortcut: isMacPlatform() ? '⌘⌥⇧←' : 'Ctrl+Alt+⇧←',
                    keywords: 'split left horizontal 向左',
                    run: () => handleSplitPane('left'),
                  },
                  {
                    id: 'up',
                    title: tr('向上分屏 (Split Up)'),
                    shortcut: isMacPlatform() ? '⌘⌥⇧↑' : 'Ctrl+Alt+⇧↑',
                    keywords: 'split up vertical 向上',
                    run: () => handleSplitPane('up'),
                  },
                  {
                    id: 'files-right',
                    title: hasFilesSplit ? tr('关闭文件辅佐视图') : tr('在右侧打开文件辅佐视图'),
                    shortcut: isMacPlatform() ? '⌘⇧E' : 'Ctrl+⇧E',
                    keywords: 'files companion sidebar 文件 辅佐 右侧',
                    run: () => handleToggleSplitFiles('right'),
                  },
                  {
                    id: 'files-down',
                    title: tr('在下方打开文件辅佐视图'),
                    keywords: 'files companion bottom down 文件 辅佐 下方',
                    run: () => handleSplitPane('down', undefined, { kind: 'files' }),
                  },
                  ...(paneTree.type === 'split'
                    ? [
                        {
                          id: 'zoom',
                          title: zoomedLeafId ? tr('还原分屏布局') : tr('放大当前窗格 (Zoom Pane)'),
                          shortcut: isMacPlatform() ? '⌘⇧↵' : 'Ctrl+⇧↵',
                          keywords: 'zoom maximize restore 放大 还原 全屏',
                          run: () => handleToggleZoomLeaf(),
                        },
                        {
                          id: 'equalize',
                          title: tr('均分所有窗格尺寸 (Equalize Splits)'),
                          shortcut: isMacPlatform() ? '⌘⌥=' : 'Ctrl+Alt+=',
                          keywords: 'equalize balance size 均分 平衡 尺寸',
                          run: () => handleEqualizeSplits(),
                        },
                        {
                          id: 'close-pane',
                          title: tr('关闭当前分屏窗格'),
                          shortcut: isMacPlatform() ? '⌘⇧W' : 'Ctrl+⇧W',
                          keywords: 'close pane split 关闭 当前 窗格',
                          run: () => handleClosePaneLeaf(focusedLeafId),
                        },
                        {
                          id: 'close-all',
                          title: tr('关闭所有分屏（回到单窗格）'),
                          keywords: 'close all splits single reset 关闭 所有 单窗格',
                          run: () => handleCloseAllSplits(),
                        },
                      ]
                    : []),
                ]
              : undefined
          }
        />
      )}

      {spawnParentId !== undefined && activeMission && (
        <SpawnNodeModal
          missionId={activeMission.id}
          existingNodes={activeMission.nodes}
          defaultParentId={spawnParentId}
          liveMode={daemonConnected}
          availableMachines={daemonHealth?.machines ?? []}
          herdrSpaces={daemonHealth?.herdrSpaces ?? []}
          defaultCwd={daemonHealth?.cwd ?? daemonHealth?.homeDir}
          onClose={() => setSpawnParentId(undefined)}
          onSpawn={handleSpawnNode}
          onAdopt={handleAdoptNodes}
        />
      )}

      {editTargetNodeId && activeMission && (() => {
        const targetNode = activeMission.nodes.find((n) => n.id === editTargetNodeId);
        if (!targetNode) return null;
        return (
          <EditNodeModal
            missionId={activeMission.id}
            node={targetNode}
            existingNodes={activeMission.nodes}
            liveMode={daemonConnected}
            availableMachines={daemonHealth?.machines ?? []}
            herdrSpaces={daemonHealth?.herdrSpaces ?? []}
            onClose={() => setEditTargetNodeId(null)}
            onSave={handleUpdateNode}
          />
        );
      })()}

      {deleteTargetNodeId && activeMission && (() => {
        const targetNode = activeMission.nodes.find((n) => n.id === deleteTargetNodeId);
        if (!targetNode) return null;
        const childNotice = childPromotionNotice(activeMission.nodes, targetNode);
        return (
          <div
            onClick={(e) => {
              if (e.target === e.currentTarget && !deletingNode) setDeleteTargetNodeId(null);
            }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-xs p-4"
          >
            <div className="w-full max-w-md rounded-2xl border border-strong bg-surface shadow-2xl overflow-hidden">
              <div className="px-6 pt-5 pb-4 space-y-3">
                <h3 className="text-[16px] font-semibold text-primary">
                  {targetNode.ownership === 'adopted' ? tr('解绑接入终端') : tr('删除节点')}{' '}
                  <code className="font-mono-code">{targetNode.id}</code>
                </h3>
                <p className="text-[13.5px] text-secondary">
                  {targetNode.ownership === 'adopted' ? (
                    <>
                      {tr('将从')} <code className="font-mono-code">mission.yaml</code>{' '}
                      {tr('移除该节点并剥离 Muho 标签，默认保留原进程在 Herdr 中继续运行。')}
                    </>
                  ) : (
                    <>
                      {tr('将从')} <code className="font-mono-code">mission.yaml</code> {tr('中移除该节点。')}
                    </>
                  )}
                </p>
                {childNotice && (
                  <p className="wrap-anywhere rounded-lg border border-hairline bg-rail px-3 py-2 text-[13px] text-secondary">
                    {childNotice}
                  </p>
                )}
                {daemonConnected && targetNode.hc.paneId && (
                  <label className="flex items-center gap-2.5 rounded-lg border border-hairline bg-elevated/50 px-3 py-2.5 text-[13px] text-primary cursor-pointer">
                    <input
                      type="checkbox"
                      checked={deleteKillTerminal}
                      onChange={(e) => setDeleteKillTerminal(e.target.checked)}
                      className="accent-rose-600"
                    />
                    <span>
                      {tr('同时终止终端进程')}{' '}
                      <code className="font-mono-code text-muted">{targetNode.hc.paneId}</code>
                    </span>
                  </label>
                )}
              </div>
              <div className="flex items-center justify-end gap-2 border-t border-hairline bg-elevated/40 px-5 py-3">
                <button
                  type="button"
                  disabled={deletingNode}
                  onClick={() => setDeleteTargetNodeId(null)}
                  className="h-9 rounded-lg border border-hairline bg-surface px-4 text-[13.5px] text-secondary hover:text-primary cursor-pointer disabled:opacity-50"
                >
                  {tr('取消')}
                </button>
                <button
                  type="button"
                  disabled={deletingNode}
                  onClick={() => void handleConfirmDeleteNode()}
                  className="h-9 rounded-lg bg-rose-600 px-4 text-[13.5px] font-medium text-white hover:bg-rose-500 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {deletingNode
                    ? tr('处理中…')
                    : targetNode.ownership === 'adopted' && !deleteKillTerminal
                      ? tr('解绑节点')
                      : tr('删除节点')}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {mirrorNode && activeMission && (
        <SessionMirrorDrawer
          missionId={activeMission.id}
          node={mirrorNode}
          liveMode={daemonConnected}
          loading={sessionLoading}
          onRefresh={() => setSessionRefreshTick((v) => v + 1)}
          onClose={() => setMirrorNodeId(null)}
        />
      )}

      {/* Toast Notifications & Lightweight Corner Update Notice */}
      <div className="fixed bottom-10 right-4 z-[60] flex flex-col items-end gap-2 max-w-sm pointer-events-none">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className="pointer-events-auto flex items-start gap-2.5 rounded-xl border border-strong bg-surface/95 backdrop-blur-md p-3.5 shadow-xl text-[12px]"
          >
            {toast.tone === 'success' ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            ) : toast.tone === 'warning' ? (
              <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            ) : (
              <Info className="h-4 w-4 text-sky-600 dark:text-sky-400 shrink-0 mt-0.5" />
            )}
            <div className="flex-1 min-w-0">
              <div className="font-medium text-primary">{toast.title}</div>
              {toast.description && (
                <div className="text-[11px] text-secondary mt-0.5">{toast.description}</div>
              )}
              {toast.actionLabel && toast.onAction && (
                <button
                  onClick={() => {
                    toast.onAction?.();
                    setToasts((prev) => prev.filter((x) => x.id !== toast.id));
                  }}
                  className="mt-1.5 text-[11px] font-medium text-sky-700 dark:text-sky-400 hover:underline cursor-pointer"
                >
                  {toast.actionLabel} →
                </button>
              )}
            </div>
            <button
              onClick={() => setToasts((prev) => prev.filter((x) => x.id !== toast.id))}
              className="text-muted hover:text-primary cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
        {activeUpdateNotice && (
          <UpdateNoticeCard
            notice={activeUpdateNotice}
            isRemoteServer={
              desktopBridge ? Boolean(desktopBridge.isRemoteServer) : isRemoteServerContext()
            }
            startingUpdate={startingMuhoUpdate}
            restarting={restartingDaemon}
            refreshingIdleSessions={refreshingIdleSessions}
            onStartMuhoUpdate={(version) => void handleStartMuhoUpdateFromNotice(version)}
            onStartComponentUpdates={(notice) =>
              void handleStartComponentUpdatesFromNotice(notice)
            }
            onRestartIdleSessions={(summary) =>
              void handleRestartIdleSessionsFromNotice(summary)
            }
            onDismissComponentSummary={() => setComponentUpdateSummary(null)}
            onRestartToApply={() => void handleRelaunchAfterUpdateFromNotice()}
            onOpenUpdates={() => openSettings('system')}
            onSkipMuhoVersion={(version) => void handleSkipMuhoVersionFromNotice(version)}
            onIgnoreComponents={handleIgnoreComponentUpdates}
            onDismiss={handleDismissUpdateNotice}
          />
        )}
      </div>
    </div>
  );
};

export default App;
