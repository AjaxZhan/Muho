import type { KanbanCard, MissionSchedulerConfig, NodeRole } from '@muho/shared';
import type { DeliveryEngine } from '../comm/delivery.ts';
import type { SubscriptionAndInboxService } from '../comm/subscriptions.ts';
import type { KanbanService } from '../shared/kanban.ts';
import type { MissionStore } from '../storage/mission-store.ts';
import type { ModelCatalogService } from '../storage/model-catalog.ts';

export class SchedulerQuotaError extends Error {
  readonly kind = 'quota_exceeded' as const;
  readonly activeCount: number;
  readonly maxConcurrent: number;

  constructor(missionId: string, activeCount: number, maxConcurrent: number) {
    super(`Mission "${missionId}" reached max_concurrent_nodes (${activeCount}/${maxConcurrent})`);
    this.name = 'SchedulerQuotaError';
    this.activeCount = activeCount;
    this.maxConcurrent = maxConcurrent;
  }
}

export interface MissionSchedulerStatus {
  missionId: string;
  config: MissionSchedulerConfig;
  dispatcherExists: boolean;
  dispatcherStatus: string | null;
  activeExecutionNodes: string[];
  activeCount: number;
  availableSlots: number;
  readyTodoCards: KanbanCard[];
  blockedByDepsCards: KanbanCard[];
}

export type EphemeralArchiveHandler = (input: {
  missionId: string;
  nodeId: string;
  card: KanbanCard;
}) => Promise<void>;

/**
 * Deterministic 0-token Mission Kanban Scheduler Gatekeeper (ADR-0007 D1/D3/D4).
 *
 * - Enforces Mission-scoped `max_concurrent_nodes` (strictly excluding `dispatcher_node`,
 *   Pure Terminal Nodes (`agent: null`), and independent `review` nodes).
 * - Wakes the resident `dispatcher_node` via State-Aware Delivery ONLY when slots and
 *   dependency-ready `todo` cards are available.
 * - Handles `ephemeral` handover vs cleanup/archive and `max_rework_rounds` escalation.
 */
export class KanbanSchedulerService {
  private readonly store: MissionStore;
  private readonly kanban: KanbanService;
  private readonly delivery: DeliveryEngine;
  private readonly subs: SubscriptionAndInboxService;
  private readonly models: ModelCatalogService;
  private readonly wakeupCooldownMs: number;
  private readonly lastWakeupByMission = new Map<string, number>();
  private readonly lastNotifiedSignatureByMission = new Map<string, string>();
  private readonly missionLocks = new Map<string, Promise<void>>();
  private readonly reservedSpawnsByMission = new Map<string, Set<string>>();
  private onEphemeralArchive?: EphemeralArchiveHandler;

  constructor(options: {
    store: MissionStore;
    kanban: KanbanService;
    delivery: DeliveryEngine;
    subs: SubscriptionAndInboxService;
    models: ModelCatalogService;
    wakeupCooldownMs?: number;
    onEphemeralArchive?: EphemeralArchiveHandler;
  }) {
    this.store = options.store;
    this.kanban = options.kanban;
    this.delivery = options.delivery;
    this.subs = options.subs;
    this.models = options.models;
    this.wakeupCooldownMs = options.wakeupCooldownMs ?? 5_000;
    this.onEphemeralArchive = options.onEphemeralArchive;

    // Re-validate every queued `system:scheduler` wakeup right before PTY delivery
    this.delivery.setBeforeDeliverGuard((msg) => {
      if (msg.fromNode !== 'system:scheduler') return true;
      return this.isSchedulerWakeupStillValid(msg.missionId);
    });
  }

  /** Returns true iff a pending `system:scheduler` wakeup is still actionable right now. */
  isSchedulerWakeupStillValid(missionId: string): boolean {
    const status = this.getStatus(missionId);
    return (
      status.config.enabled &&
      status.dispatcherExists &&
      status.availableSlots > 0 &&
      status.readyTodoCards.length > 0
    );
  }

  /** Cancels any undelivered `system:scheduler` wakeups and resets the dedup fingerprint. */
  cancelPendingWakeups(missionId: string): number {
    this.lastNotifiedSignatureByMission.delete(missionId);
    return this.delivery.cancelPendingFrom(missionId, 'system:scheduler');
  }

  /** Cancels queued `system:scheduler` wakeups if the Mission no longer has actionable ready cards. */
  reconcilePendingWakeups(missionId: string): number {
    if (this.isSchedulerWakeupStillValid(missionId)) return 0;
    return this.cancelPendingWakeups(missionId);
  }

  setEphemeralArchiveHandler(handler: EphemeralArchiveHandler): void {
    this.onEphemeralArchive = handler;
  }

  getSchedulerConfig(missionId: string): MissionSchedulerConfig {
    try {
      const mf = this.store.readMissionYaml(missionId);
      return {
        enabled: mf.scheduler?.enabled ?? false,
        dispatcher_node: mf.scheduler?.dispatcher_node ?? 'dispatcher',
        max_concurrent_nodes: mf.scheduler?.max_concurrent_nodes ?? 3,
        max_rework_rounds: mf.scheduler?.max_rework_rounds ?? 2,
      };
    } catch {
      return {
        enabled: false,
        dispatcher_node: 'dispatcher',
        max_concurrent_nodes: 3,
        max_rework_rounds: 2,
      };
    }
  }

  /**
   * Computes current Mission concurrency & readiness status.
   * Excludes `dispatcher_node`, Pure Terminal Nodes (`client === null`), and `review` nodes.
   */
  getStatus(missionId: string): MissionSchedulerStatus {
    const config = this.getSchedulerConfig(missionId);
    const nodeRows = this.store.listNodeRows(missionId);
    const allCards = this.kanban.listCards(missionId);

    const runningAssignees = new Set(
      allCards
        .filter((c) => c.status === 'running' && c.assignee_node)
        .map((c) => c.assignee_node as string),
    );

    const activeExecutionNodes: string[] = [];
    const activeSet = new Set<string>();
    let dispatcherExists = false;
    let dispatcherStatus: string | null = null;

    for (const n of nodeRows) {
      if (n.id === config.dispatcher_node || n.nodeRole === 'dispatcher') {
        if (n.id === config.dispatcher_node) {
          dispatcherExists = true;
          dispatcherStatus = n.hcStatus ?? null;
        }
        continue;
      }
      // Exclude Pure Terminal Nodes (`agent: null` -> `client === null`)
      if (!n.client) continue;
      // Exclude independent Review Agent nodes so acceptance never deadlocks concurrency
      if (n.nodeRole === 'review') continue;

      const isActiveStatus = n.hcStatus === 'working' || n.hcStatus === 'blocked';
      const isRunningCardAssignee =
        runningAssignees.has(n.id) &&
        n.reconcileState !== 'stopped' &&
        n.reconcileState !== 'missing';

      if (isActiveStatus || isRunningCardAssignee) {
        activeExecutionNodes.push(n.id);
        activeSet.add(n.id);
      }
    }

    // Include in-flight reserved execution nodes to eliminate concurrent delegate over-allocation races
    const reserved = this.reservedSpawnsByMission.get(missionId);
    if (reserved) {
      for (const id of reserved) {
        if (!activeSet.has(id)) {
          activeExecutionNodes.push(id);
          activeSet.add(id);
        }
      }
    }

    const readyTodoCards = this.kanban.listReadyTodoCards(missionId);
    const readyIds = new Set(readyTodoCards.map((c) => c.id));
    const blockedByDepsCards = allCards.filter((c) => c.status === 'todo' && !readyIds.has(c.id));

    const activeCount = activeExecutionNodes.length;
    const availableSlots = Math.max(0, config.max_concurrent_nodes - activeCount);

    return {
      missionId,
      config,
      dispatcherExists,
      dispatcherStatus,
      activeExecutionNodes,
      activeCount,
      availableSlots,
      readyTodoCards,
      blockedByDepsCards,
    };
  }

  /**
   * Serializes per-mission concurrency check + spawn reservation to eliminate concurrent
   * `/api/agent/delegate` over-allocation races (ADR-0007 D3).
   */
  async withExecutionSlotReservation<T>(
    missionId: string,
    nodeId: string,
    nodeRole: NodeRole,
    fn: () => Promise<T>,
  ): Promise<T> {
    const prev = this.missionLocks.get(missionId) ?? Promise.resolve();
    let releaseLock!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const tail = prev.then(() => gate);
    this.missionLocks.set(missionId, tail);
    await prev;

    let reserved = false;
    try {
      this.assertCanSpawnExecutionNode(missionId, nodeRole);
      if (nodeRole === 'normal') {
        const set = this.reservedSpawnsByMission.get(missionId) ?? new Set<string>();
        set.add(nodeId);
        this.reservedSpawnsByMission.set(missionId, set);
        reserved = true;
      }
    } finally {
      releaseLock();
      if (this.missionLocks.get(missionId) === tail) {
        this.missionLocks.delete(missionId);
      }
    }

    try {
      return await fn();
    } finally {
      if (reserved) {
        const set = this.reservedSpawnsByMission.get(missionId);
        set?.delete(nodeId);
        if (set && set.size === 0) {
          this.reservedSpawnsByMission.delete(missionId);
        }
      }
    }
  }

  /**
   * Enforces hard concurrency quota at spawn/delegate time (ADR-0007 D1/D3).
   * Always exempts `dispatcher` and `review` roles.
   */
  assertCanSpawnExecutionNode(missionId: string, nodeRole: NodeRole = 'normal'): void {
    if (nodeRole === 'dispatcher' || nodeRole === 'review') return;
    const status = this.getStatus(missionId);
    if (!status.config.enabled) return;
    if (status.activeCount >= status.config.max_concurrent_nodes) {
      throw new SchedulerQuotaError(
        missionId,
        status.activeCount,
        status.config.max_concurrent_nodes,
      );
    }
  }

  /**
   * Evaluates readiness and wakes `dispatcher_node` via State-Aware Delivery if and only if:
   * - `scheduler.enabled === true`
   * - `dispatcher_node` exists in the Mission
   * - `availableSlots > 0`
   * - `readyTodoCards.length > 0`
   */
  evaluateAndWakeDispatcher(
    missionId: string,
    reason: string,
    options?: { force?: boolean; actorNode?: string },
  ): { woke: boolean; skippedReason?: string; messageId?: string; status: MissionSchedulerStatus } {
    const status = this.getStatus(missionId);
    if (!status.config.enabled) {
      this.cancelPendingWakeups(missionId);
      return { woke: false, skippedReason: 'scheduler_disabled', status };
    }
    if (!status.dispatcherExists) {
      this.cancelPendingWakeups(missionId);
      return { woke: false, skippedReason: 'dispatcher_node_missing', status };
    }
    if (status.availableSlots <= 0) {
      this.delivery.cancelPendingFrom(missionId, 'system:scheduler');
      return { woke: false, skippedReason: 'quota_full', status };
    }
    if (status.readyTodoCards.length === 0) {
      this.cancelPendingWakeups(missionId);
      return { woke: false, skippedReason: 'no_ready_todo_cards', status };
    }

    // Never self-wake: if the dispatcher itself just edited a card or transitioned to idle
    // (including after a manual user interrupt), do not ping-pong wake it again.
    if (
      !options?.force &&
      options?.actorNode &&
      options.actorNode === status.config.dispatcher_node
    ) {
      return { woke: false, skippedReason: 'self_actor', status };
    }

    // Deduplicate identical ready-card sets so unchanged todo cards never cause an infinite
    // wakeup loop that burns API tokens while the dispatcher is paused or waiting for human input.
    const readySignature = status.readyTodoCards
      .map((c) => `${c.id}:${c.version}`)
      .sort()
      .join(',');
    if (
      !options?.force &&
      this.lastNotifiedSignatureByMission.get(missionId) === readySignature
    ) {
      return { woke: false, skippedReason: 'already_notified', status };
    }

    const now = Date.now();
    const prevWake = this.lastWakeupByMission.get(missionId) ?? 0;
    if (!options?.force && now - prevWake < this.wakeupCooldownMs) {
      return { woke: false, skippedReason: 'cooldown', status };
    }

    // Keep at most 1 undelivered scheduler wakeup queued per Mission (replace stale ones)
    this.delivery.cancelPendingFrom(missionId, 'system:scheduler', status.config.dispatcher_node);

    const models = this.models.listModels();
    const cardSummary = status.readyTodoCards
      .slice(0, Math.max(status.availableSlots * 2, 5))
      .map(
        (c) =>
          `- ${c.id} [${c.priority}] "${c.title}" (complexity=${c.complexity ?? 'unset'}, machine=${c.t_machine ?? 'auto'}, workspace=${c.t_workspace ?? 'auto'}, acceptance=${c.acceptance_type}, lifecycle=${c.lifecycle}, version=${c.version})`,
      )
      .join('\n');

    const modelSummary = models
      .map(
        (m) =>
          `- ${m.id}: ${m.client}/${m.model_name}${m.effort ? ` (effort=${m.effort})` : ''} — ${m.description}`,
      )
      .join('\n');

    const content = [
      `[Scheduler Wakeup: ${reason}]`,
      `Available execution slots: ${status.availableSlots}/${status.config.max_concurrent_nodes} (active: ${status.activeExecutionNodes.join(', ') || 'none'}).`,
      `Ready todo cards (${status.readyTodoCards.length}):`,
      cardSummary,
      models.length > 0 ? `\nGlobal model catalog:\n${modelSummary}` : '',
      '\nAction: assess any unset complexity, claim up to available slots with optimistic `--version`, select matching model profile, reuse compatible upstream nodes or call `muho delegate`.',
    ]
      .filter(Boolean)
      .join('\n');

    const receipt = this.delivery.enqueueMessage({
      missionId,
      fromNode: 'system:scheduler',
      toNode: status.config.dispatcher_node,
      relation: 'system',
      kind: 'notice',
      expectsReply: false,
      content,
    });

    this.lastWakeupByMission.set(missionId, now);
    this.lastNotifiedSignatureByMission.set(missionId, readySignature);
    this.store.appendEvent({
      missionId,
      actorNode: 'system:scheduler',
      targetNode: status.config.dispatcher_node,
      kind: 'scheduler.dispatcher_woken',
      payload: {
        reason,
        availableSlots: status.availableSlots,
        readyCardIds: status.readyTodoCards.map((c) => c.id),
        messageId: receipt.message_id,
      },
    });

    return { woke: true, messageId: receipt.message_id, status };
  }

  /**
   * Called when a card transitions to `done`:
   * - If scheduler is enabled, `card.lifecycle === 'ephemeral'`, and the assigned node itself
   *   is a managed `ephemeral` execution node (never `normal` / `adopted` / self-completing /
   *   still owning other active cards):
   *   - Checks for reusable downstream `depends_on` cards first (Handover instead of deleting!).
   *   - Otherwise invokes `onEphemeralArchive` (ADR-0008 session archive + node release).
   * - Re-evaluates scheduler to dispatch newly unblocked downstream cards.
   */
  async handleCardCompleted(
    missionId: string,
    card: KanbanCard,
    options?: { actorNode?: string },
  ): Promise<{
    action: 'none' | 'handover' | 'archived';
    nodeId?: string;
    downstreamCardIds?: string[];
  }> {
    const config = this.getSchedulerConfig(missionId);
    const assignedNodeId = card.assignee_node;
    let result: {
      action: 'none' | 'handover' | 'archived';
      nodeId?: string;
      downstreamCardIds?: string[];
    } = { action: 'none' };

    if (
      config.enabled &&
      assignedNodeId &&
      assignedNodeId !== config.dispatcher_node &&
      options?.actorNode !== assignedNodeId &&
      card.lifecycle === 'ephemeral'
    ) {
      const nodeRow = this.store.getNodeRow(missionId, assignedNodeId);
      const hasOtherActiveAssignedCards = this.kanban
        .listCards(missionId)
        .some(
          (other) =>
            other.id !== card.id &&
            other.assignee_node === assignedNodeId &&
            other.status !== 'done',
        );
      if (
        nodeRow?.client &&
        nodeRow.nodeRole === 'normal' &&
        nodeRow.lifecycle === 'ephemeral' &&
        nodeRow.ownership !== 'adopted' &&
        !hasOtherActiveAssignedCards
      ) {
        const downstream = this.kanban.findReusableDownstreamCards(
          missionId,
          card.id,
          nodeRow.hcMachine,
          nodeRow.workspacePath,
        );
        if (downstream.length > 0) {
          result = {
            action: 'handover',
            nodeId: assignedNodeId,
            downstreamCardIds: downstream.map((d) => d.id),
          };
          if (config.enabled && this.store.getNodeRow(missionId, config.dispatcher_node)) {
            this.delivery.enqueueMessage({
              missionId,
              fromNode: 'system:scheduler',
              toNode: config.dispatcher_node,
              relation: 'system',
              kind: 'notice',
              expectsReply: false,
              content: `[Dependency Handover] Card ${card.id} completed on ephemeral node "${assignedNodeId}". Compatible downstream card(s) unlocked: ${downstream.map((d) => d.id).join(', ')}. Reuse "${assignedNodeId}" via \`muho send\` to save node cold-start unless complexity requires a higher model tier.`,
            });
          }
          this.store.appendEvent({
            missionId,
            actorNode: 'system:scheduler',
            targetNode: assignedNodeId,
            kind: 'scheduler.node_handover',
            payload: {
              completedCardId: card.id,
              downstreamCardIds: downstream.map((d) => d.id),
            },
          });
        } else if (this.onEphemeralArchive) {
          await this.onEphemeralArchive({
            missionId,
            nodeId: assignedNodeId,
            card,
          });
          result = { action: 'archived', nodeId: assignedNodeId };
        }
      }
    }

    this.evaluateAndWakeDispatcher(missionId, `card_done:${card.id}`, { force: true });
    return result;
  }

  /**
   * Handles acceptance rejection with `max_rework_rounds` circuit breaker (ADR-0007 D4).
   */
  async handleAcceptanceRejected(input: {
    missionId: string;
    cardId: string;
    feedback: string;
    actorNode?: string;
  }): Promise<{ escalated: boolean; reworkCount: number; card: KanbanCard }> {
    const card = this.kanban.getCard(input.missionId, input.cardId);
    if (!card) {
      throw new Error(`Kanban card "${input.cardId}" not found in mission "${input.missionId}"`);
    }
    const config = this.getSchedulerConfig(input.missionId);
    const nextRework = card.rework_count + 1;

    if (nextRework > config.max_rework_rounds) {
      const updated = await this.kanban.upsertCard(input.missionId, {
        id: card.id,
        status: 'review',
        rework_count: nextRework,
        actorNode: input.actorNode ?? 'system:scheduler',
      });
      this.subs.createInboxItem({
        missionId: input.missionId,
        nodeId: card.assignee_node,
        kind: 'need_human',
        title: `Card ${card.id} exceeded max_rework_rounds (${config.max_rework_rounds})`,
        summary: `Card "${card.title}" failed acceptance ${nextRework} times. Latest feedback: ${input.feedback}`,
        question:
          'Please review the diff/artifacts and decide whether to accept, guide rework, or reassign.',
        options: ['Accept & Mark Done', 'Send Manual Guidance', 'Reassign to Higher Model'],
      });
      return { escalated: true, reworkCount: nextRework, card: updated };
    }

    const updated = await this.kanban.upsertCard(input.missionId, {
      id: card.id,
      status: 'running',
      rework_count: nextRework,
      actorNode: input.actorNode ?? 'system:scheduler',
    });

    if (card.assignee_node && this.store.getNodeRow(input.missionId, card.assignee_node)) {
      this.delivery.enqueueMessage({
        missionId: input.missionId,
        fromNode: input.actorNode ?? config.dispatcher_node,
        toNode: card.assignee_node,
        relation: 'parent',
        kind: 'review',
        expectsReply: true,
        content: `[Acceptance Rework ${nextRework}/${config.max_rework_rounds} for ${card.id}]\n${input.feedback}`,
      });
    }

    return { escalated: false, reworkCount: nextRework, card: updated };
  }
}
