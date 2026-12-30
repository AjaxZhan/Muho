import type { MuhoNode, NodeStatus, ReconcileState } from '../types/muho';

export const AUTO_ACK_ENTER_DELAY_MS = 400;
export const AUTO_ACK_LIVE_FINISH_DELAY_MS = 1500;

let legacyLocalSeq = 0;

function nextLegacyCompletionId(): string {
  legacyLocalSeq += 1;
  return `local_done_${legacyLocalSeq}`;
}

export function optimisticSeenKey(
  serverId: string | null | undefined,
  missionId: string,
  nodeId: string,
  completionId: string,
): string {
  return `${serverId || 'local'}::${missionId}::${nodeId}::${completionId}`;
}

function isStaleVersion(
  prev: Pick<MuhoNode, 'daemonInstanceId' | 'statusVersion'> | undefined,
  incomingInstanceId: string | null | undefined,
  incomingVersion: number | undefined,
): boolean {
  if (!prev) return false;
  if (
    !prev.daemonInstanceId ||
    !incomingInstanceId ||
    prev.daemonInstanceId !== incomingInstanceId
  ) {
    return false;
  }
  const prevVer = prev.statusVersion ?? 0;
  const nextVer = incomingVersion ?? 0;
  return prevVer > 0 && nextVer > 0 && nextVer < prevVer;
}

/**
 * Merge a freshly mapped snapshot node against previous in-memory node state.
 * - Rejects stale full-state snapshots (same `daemonInstanceId` with lower `statusVersion`).
 * - Preserves acknowledged `seenCompletionId` for the exact same `completionId` (prevents flicker).
 * - Handles legacy Daemons (missing `completion_id` key) with page-local non-POSTed IDs.
 */
export function mergeSnapshotNodeRuntime(
  prev: MuhoNode | undefined,
  incoming: MuhoNode,
  optimisticSeenIds: ReadonlySet<string>,
  serverId: string | null | undefined,
  missionId: string,
): MuhoNode {
  // Legacy Server fallback: assign a session-local completion ID on `done` without POSTing to Server
  if (incoming.legacyCompletionMode) {
    let completionId: string | null = prev?.completionId ?? null;
    let seenCompletionId: string | null = prev?.seenCompletionId ?? null;
    if (incoming.status === 'working') {
      completionId = null;
      seenCompletionId = null;
    } else if (incoming.status === 'done') {
      if (!completionId) {
        completionId = nextLegacyCompletionId();
        seenCompletionId = null;
      } else if (
        seenCompletionId !== completionId &&
        optimisticSeenIds.has(optimisticSeenKey(serverId, missionId, incoming.id, completionId))
      ) {
        seenCompletionId = completionId;
      }
    }
    return {
      ...incoming,
      completionId,
      seenCompletionId,
      completionPending: false,
    };
  }

  // If snapshot came from the same Daemon process with a strictly older statusVersion,
  // keep the newer runtime status/completion fields while refreshing non-status metadata.
  if (isStaleVersion(prev, incoming.daemonInstanceId, incoming.statusVersion) && prev) {
    return {
      ...incoming,
      hc: {
        ...incoming.hc,
        paneId: prev.hc.paneId ?? incoming.hc.paneId,
      },
      status: prev.status,
      reconcileState: prev.reconcileState,
      statusReason: prev.statusReason,
      agentLost: prev.agentLost,
      idleReleasedAt: prev.idleReleasedAt,
      agentLostReason: prev.agentLostReason,
      lastTurn: prev.lastTurn,
      completionId: prev.completionId,
      seenCompletionId: prev.seenCompletionId,
      completionPending: prev.completionPending,
      statusVersion: prev.statusVersion,
      daemonInstanceId: prev.daemonInstanceId,
    };
  }

  let seenCompletionId = incoming.seenCompletionId ?? null;
  const cid = incoming.completionId ?? null;
  if (cid && seenCompletionId !== cid) {
    const alreadySeenInPrev =
      prev &&
      prev.completionId === cid &&
      prev.seenCompletionId === cid &&
      (!prev.daemonInstanceId ||
        !incoming.daemonInstanceId ||
        prev.daemonInstanceId === incoming.daemonInstanceId);
    const seenOptimistically = optimisticSeenIds.has(
      optimisticSeenKey(serverId, missionId, incoming.id, cid),
    );
    if (alreadySeenInPrev || seenOptimistically) {
      seenCompletionId = cid;
    }
  }

  return {
    ...incoming,
    seenCompletionId,
  };
}

export interface WsNodeStatusPayload {
  hcAddress?: string | null;
  status: NodeStatus;
  reconcileState: ReconcileState;
  statusReason?: string;
  agentLost?: boolean;
  agentLostReason?: 'shell_fallback' | 'terminal_finished' | 'terminal_missing' | null;
  turn?: number;
  completionId?: string | null;
  seenCompletionId?: string | null;
  statusVersion?: number;
  daemonInstanceId?: string | null;
}

/**
 * Apply a `node.status` WebSocket event through the exact same version & instance rules
 * as snapshot merging.
 */
export function applyWsNodeStatus(
  node: MuhoNode,
  payload: WsNodeStatusPayload,
  optimisticSeenIds: ReadonlySet<string>,
  serverId: string | null | undefined,
  missionId: string,
): MuhoNode {
  if (isStaleVersion(node, payload.daemonInstanceId, payload.statusVersion)) {
    return node;
  }

  const nextPaneId =
    payload.hcAddress !== undefined ? payload.hcAddress : node.hc.paneId;

  // Legacy Server WS (no completionId field in payload)
  if (payload.completionId === undefined) {
    let completionId = node.completionId ?? null;
    let seenCompletionId = node.seenCompletionId ?? null;
    if (payload.status === 'working') {
      completionId = null;
      seenCompletionId = null;
    } else if (payload.status === 'done' && !completionId) {
      completionId = nextLegacyCompletionId();
      seenCompletionId = null;
    }
    return {
      ...node,
      hc: { ...node.hc, paneId: nextPaneId },
      status: payload.status,
      ...(node.idleReleasedAt && payload.reconcileState === 'synced' ? { idleReleasedAt: null } : {}),
      reconcileState: payload.reconcileState,
      ...(typeof payload.agentLost === 'boolean'
        ? { agentLost: payload.agentLost, agentLostReason: payload.agentLostReason ?? null }
        : payload.reconcileState === 'synced'
          ? { agentLost: false, agentLostReason: null }
          : {}),
      ...(payload.statusReason ? { statusReason: payload.statusReason } : {}),
      ...(typeof payload.turn === 'number' ? { lastTurn: payload.turn } : {}),
      completionId,
      seenCompletionId,
      completionPending: false,
      legacyCompletionMode: true,
    };
  }

  const nextCid = payload.completionId ?? null;
  let nextSeen = payload.seenCompletionId ?? null;
  if (nextCid && nextSeen !== nextCid) {
    const alreadySeenInNode =
      node.completionId === nextCid &&
      node.seenCompletionId === nextCid &&
      (!node.daemonInstanceId ||
        !payload.daemonInstanceId ||
        node.daemonInstanceId === payload.daemonInstanceId);
    const seenOptimistically = optimisticSeenIds.has(
      optimisticSeenKey(serverId, missionId, node.id, nextCid),
    );
    if (alreadySeenInNode || seenOptimistically) {
      nextSeen = nextCid;
    }
  }

  return {
    ...node,
    hc: { ...node.hc, paneId: nextPaneId },
    status: payload.status,
    ...(node.idleReleasedAt && payload.reconcileState === 'synced' ? { idleReleasedAt: null } : {}),
    reconcileState: payload.reconcileState,
    ...(typeof payload.agentLost === 'boolean'
      ? { agentLost: payload.agentLost, agentLostReason: payload.agentLostReason ?? null }
      : payload.reconcileState === 'synced'
        ? { agentLost: false, agentLostReason: null }
        : {}),
    ...(payload.statusReason ? { statusReason: payload.statusReason } : {}),
    ...(typeof payload.turn === 'number' ? { lastTurn: payload.turn } : {}),
    completionId: nextCid,
    seenCompletionId: nextSeen,
    completionPending: false,
    legacyCompletionMode: false,
    ...(typeof payload.statusVersion === 'number'
      ? { statusVersion: payload.statusVersion }
      : {}),
    ...(payload.daemonInstanceId ? { daemonInstanceId: payload.daemonInstanceId } : {}),
  };
}

/**
 * P1-2 rule: partial `node.seen` / `mission.node_seen` / `POST /seen` receipts ONLY merge
 * `seenCompletionId` when the node's current `completionId` matches identically, and NEVER
 * advance full-state `statusVersion` (preventing a `seen` event from blocking a newer `working`
 * or slightly later `done` frame).
 */
export function applyPartialNodeSeen(
  node: MuhoNode,
  payload: {
    completionId: string;
    seenCompletionId: string;
    daemonInstanceId?: string | null;
  },
): { node: MuhoNode; matched: boolean } {
  if (
    payload.daemonInstanceId &&
    node.daemonInstanceId &&
    payload.daemonInstanceId !== node.daemonInstanceId
  ) {
    return { node, matched: false };
  }
  if (!node.completionId || node.completionId !== payload.completionId) {
    return { node, matched: false };
  }
  if (node.seenCompletionId === payload.seenCompletionId) {
    return { node, matched: true };
  }
  return {
    node: {
      ...node,
      seenCompletionId: payload.seenCompletionId,
    },
    matched: true,
  };
}

export interface AutoAckEligibilityInput {
  daemonConnected: boolean;
  isTourActive: boolean;
  onboardingIdle: boolean;
  inTopologyConsole: boolean;
  hasBlockingOverlay: boolean;
  windowVisible: boolean;
  documentFocused: boolean;
  /** Native Desktop window focus (`null` on web / unknown, `false` when blurred in Tauri). */
  nativeFocused: boolean | null;
  node: MuhoNode | null;
  paneVisible: boolean;
  paneFocused: boolean;
  ptyReady: boolean;
  ptyAtBottom: boolean;
  ptyAttachedTerminal: string | null;
  observedLiveTransitionToDone: boolean;
}

export interface AutoAckEligibilityResult {
  eligible: boolean;
  delayMs: number;
  completionId: string | null;
}

/**
 * Pure gate for auto-acknowledging a `done` completion (P0-A + P1-4):
 * requires live Daemon connection, no Tour/Demo/modal, foreground focused window,
 * visible+focused pane, PTY attached to the EXACT bound terminal address and rendered,
 * scrolled near the latest output, and a concrete non-pending unread `completionId`.
 */
export function evaluateAutoAckEligibility(
  input: AutoAckEligibilityInput,
): AutoAckEligibilityResult {
  const denied: AutoAckEligibilityResult = {
    eligible: false,
    delayMs: AUTO_ACK_ENTER_DELAY_MS,
    completionId: null,
  };
  if (
    !input.daemonConnected ||
    input.isTourActive ||
    !input.onboardingIdle ||
    !input.inTopologyConsole ||
    input.hasBlockingOverlay
  ) {
    return denied;
  }
  if (!input.windowVisible || !input.documentFocused || input.nativeFocused === false) {
    return denied;
  }
  const node = input.node;
  if (!node || node.agentLost || node.status !== 'done' || node.completionPending) {
    return denied;
  }
  if (!node.completionId || node.seenCompletionId === node.completionId) {
    return denied;
  }
  if (!input.paneVisible || !input.paneFocused || !input.ptyReady || !input.ptyAtBottom) {
    return denied;
  }
  // P0-A exact terminal binding match: never let an old PTY screen ack a newly bound terminal's completion
  if (!node.hc.paneId || input.ptyAttachedTerminal !== node.hc.paneId) {
    return denied;
  }
  return {
    eligible: true,
    delayMs: input.observedLiveTransitionToDone
      ? AUTO_ACK_LIVE_FINISH_DELAY_MS
      : AUTO_ACK_ENTER_DELAY_MS,
    completionId: node.completionId,
  };
}
