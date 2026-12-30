import type { KanbanCard, MissionFile, MissionSchedulerConfig, NodeRole } from '@muho/shared';
import type { DeliveryEngine } from '../comm/delivery.ts';
import type { SubscriptionAndInboxService } from '../comm/subscriptions.ts';
import type { KanbanService } from '../shared/kanban.ts';
import { GateError, managedAgent, type Requirement, sessionKey } from '../shared/requirements.ts';
import type { MissionStore } from '../storage/mission-store.ts';
import type { ModelCatalogService } from '../storage/model-catalog.ts';
import { type DispatchInput, DispatchService } from './dispatch.ts';
import { RequirementReview } from './requirement-review.ts';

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

export interface SchedulerStatusContext {
  missionFile?: MissionFile | null;
  config?: MissionSchedulerConfig;
  isMissionActive?: boolean;
  nodeRows?: Array<ReturnType<MissionStore['listNodeRows']>[number]>;
  cards?: KanbanCard[];
  requirementsByCardId?: Map<string, Requirement>;
  messageStatusById?: Map<string, string | undefined>;
  approvedByCardId?: Map<string, boolean>;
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
  readonly review: RequirementReview;
  readonly dispatch: DispatchService;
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

    this.review = new RequirementReview(this.store, this.kanban, this.delivery, this.subs);
    this.dispatch = new DispatchService(this.store, this.kanban, this.delivery, this.review, (id) =>
      this.getStatus(id),
    );
    this.delivery.setBeforeDeliverGuard((msg) => this.dispatch.validate(msg));
    this.kanban.requirements.onPendingCancelled = (messageId) =>
      this.delivery.publishClaimCancellation(messageId);
  }

  claimDirect(
    input: DispatchInput & { entryId: string; spawn?: { machine: string; workspace: string } },
  ) {
    if (!input.entryId?.trim()) throw new GateError('缺少用户输入', 403);
    return this.dispatch.claim(input, 'operator:superagent', {
      entryId: input.entryId,
      spawn: input.spawn,
    });
  }

  deliverClaim(missionId: string, cardId: string, claimId: string, content?: string) {
    return this.dispatch.deliver(missionId, cardId, claimId, content);
  }

  cancelClaim(missionId: string, cardId: string, claimId: string, reason: string) {
    this.dispatch.cancel(missionId, cardId, claimId, reason);
  }

  pause(missionId: string) {
    this.cancelPendingWakeups(missionId);
    this.delivery.cancelPendingFrom(missionId, 'system:recovery');
    for (const card of this.kanban.listCards(missionId)) {
      const claim = this.kanban.requirements.get(missionId, card.id).claim;
      if (claim && !claim.entryId && this.kanban.requirements.cancelPending(claim)) {
        this.cancelClaim(missionId, card.id, claim.id, '自动调度已暂停，请重新送审');
      }
    }
  }

  private wakeCheck(missionId: string, dispatcher: string, cards: KanbanCard[], upstream?: string) {
    return {
      kind: 'wake' as const,
      session: sessionKey(managedAgent(this.store, missionId, dispatcher)),
      upstream,
      cards: cards.map((c) => ({
        id: c.id,
        revision: this.kanban.requirements.get(missionId, c.id).revision,
      })),
    };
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

  getSchedulerConfig(missionId: string, missionFile?: MissionFile | null): MissionSchedulerConfig {
    if (missionFile !== undefined) {
      return {
        enabled: missionFile?.scheduler?.enabled ?? false,
        dispatcher_node: missionFile?.scheduler?.dispatcher_node ?? 'dispatcher',
        max_concurrent_nodes: missionFile?.scheduler?.max_concurrent_nodes ?? 3,
        max_rework_rounds: missionFile?.scheduler?.max_rework_rounds ?? 2,
      };
    }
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
  getStatus(missionId: string, context?: SchedulerStatusContext): MissionSchedulerStatus {
    const config = context?.config ?? this.getSchedulerConfig(missionId, context?.missionFile);
    const nodeRows = context?.nodeRows ?? this.store.listNodeRows(missionId);
    const allCards = context?.cards ?? this.kanban.listCards(missionId);

    const runningAssignees = new Set(
      allCards
        .filter((c) => c.status === 'running' && c.assignee_node)
        .map((c) => c.assignee_node as string),
    );

    const activeExecutionNodes: string[] = [];
    const activeSet = new Set<string>();
    let dispatcherExists = false;
    let dispatcherStatus: string | null = null;
    let missionActive: boolean | undefined = context?.isMissionActive;

    for (const n of nodeRows) {
      if (n.id === config.dispatcher_node || n.nodeRole === 'dispatcher') {
        if (n.id === config.dispatcher_node) {
          const basicDispatcherReady =
            !!n.client &&
            n.ownership === 'managed' &&
            !!n.hcAddress &&
            n.reconcileState === 'synced' &&
            n.hcStatus !== 'error' &&
            n.hcStatus !== 'stopped';
          if (basicDispatcherReady && missionActive === undefined) {
            missionActive = this.store.isMissionActive(missionId);
          }
          dispatcherExists = basicDispatcherReady && Boolean(missionActive);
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

    const done = new Set(allCards.filter((c) => c.status === 'done').map((c) => c.id));
    for (const card of allCards) {
      const req =
        context?.requirementsByCardId?.get(card.id) ??
        this.kanban.requirements.get(missionId, card.id);
      const claim = req.claim;
      if (!claim || activeSet.has(claim.targetNode) || done.has(card.id)) continue;
      const status =
        claim.messageId && context?.messageStatusById?.has(claim.messageId)
          ? context.messageStatusById.get(claim.messageId)
          : this.kanban.requirements.messageStatus(claim);
      if (status === 'cancelled' || (card.status === 'review' && status === 'delivered')) continue;
      activeSet.add(claim.targetNode);
      activeExecutionNodes.push(claim.targetNode);
    }
    const activeCount = activeExecutionNodes.length;
    const availableSlots = Math.max(0, config.max_concurrent_nodes - activeCount);
    let readyTodoCards: KanbanCard[] = [];
    if (config.enabled && dispatcherExists && availableSlots > 0) {
      if (context?.cards && context.requirementsByCardId && context.approvedByCardId) {
        const priorityRank: Record<string, number> = { P0: 0, P1: 1, P2: 2 };
        readyTodoCards = allCards
          .filter((c) => {
            if (c.status !== 'todo') return false;
            if (!c.depends_on.every((depId) => done.has(depId))) return false;
            const req = context.requirementsByCardId?.get(c.id);
            const approved = context.approvedByCardId?.get(c.id);
            if (req !== undefined && approved !== undefined) {
              return !req.claim && approved;
            }
            return this.kanban.requirements.eligible(missionId, c);
          })
          .sort((a, b) => {
            const pa = priorityRank[a.priority] ?? 1;
            const pb = priorityRank[b.priority] ?? 1;
            if (pa !== pb) return pa - pb;
            return a.id.localeCompare(b.id);
          });
      } else {
        readyTodoCards = this.kanban.listReadyTodoCards(missionId);
      }
    }
    const blockedByDepsCards = allCards.filter(
      (c) => c.status === 'todo' && c.depends_on.some((id) => !done.has(id)),
    );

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
   * Event-driven entrypoint for high-frequency node `idle`/`done` transitions.
   * When automatic scheduling is disabled, cancels any pending wakeups and clears dedup state
   * without scanning nodes, cards, or per-card requirements via `getStatus()`.
   */
  evaluateAndWakeDispatcherIfEnabled(
    missionId: string,
    reason: string,
    options?: { force?: boolean; actorNode?: string },
  ): { woke: boolean; skippedReason?: string; messageId?: string; status?: MissionSchedulerStatus } {
    const config = this.getSchedulerConfig(missionId);
    if (!config.enabled) {
      this.cancelPendingWakeups(missionId);
      return { woke: false, skippedReason: 'scheduler_disabled' };
    }
    return this.evaluateAndWakeDispatcher(missionId, reason, options, { config });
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
    context?: SchedulerStatusContext,
  ): { woke: boolean; skippedReason?: string; messageId?: string; status: MissionSchedulerStatus } {
    const status = this.getStatus(missionId, context);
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
      .map((c) => `${c.id}:${this.kanban.requirements.get(missionId, c.id).revision}`)
      .sort()
      .join(',');
    if (!options?.force && this.lastNotifiedSignatureByMission.get(missionId) === readySignature) {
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
          `- ${c.id} [${c.priority}] "${c.title}" (complexity=${c.complexity ?? 'unset'}, machine=${c.t_machine ?? 'auto'}, workspace=${c.t_workspace ?? 'auto'}, acceptance=${c.acceptance_type}, lifecycle=${c.lifecycle}, revision=${this.kanban.requirements.get(missionId, c.id).revision})`,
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
      '\nAction: assess any unset complexity, use `muho kanban dispatch ID --revision REV --to NODE` for reuse or `muho delegate ... --card ID --revision REV` to spawn. Server claims and sends the approved scope.',
    ]
      .filter(Boolean)
      .join('\n');

    const receipt = this.delivery.enqueueMessage({
      missionId,
      fromNode: 'system:scheduler',
      toNode: status.config.dispatcher_node,
      check: this.wakeCheck(missionId, status.config.dispatcher_node, status.readyTodoCards),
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
    if (this.store.getMissionRow(missionId)?.archivedAt != null) return { action: 'none' };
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
        !nodeRow.deliveryHold &&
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
        const status = this.getStatus(missionId);
        if (downstream.length && status.dispatcherExists && status.availableSlots > 0) {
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
              check: this.wakeCheck(missionId, config.dispatcher_node, downstream, card.id),
              relation: 'system',
              kind: 'notice',
              expectsReply: false,
              content: `[Dependency Handover] Card ${card.id} completed on ephemeral node "${assignedNodeId}". Compatible downstream card(s) unlocked: ${downstream.map((d) => d.id + ' revision=' + this.kanban.requirements.get(missionId, d.id).revision).join(', ')}. Reuse "${assignedNodeId}" via \`muho kanban dispatch ID --revision REV --to NODE\` to save node cold-start unless complexity requires a higher model tier.`,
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
        } else if (!downstream.length && this.onEphemeralArchive) {
          await this.onEphemeralArchive({
            missionId,
            nodeId: assignedNodeId,
            card,
          });
          result = { action: 'archived', nodeId: assignedNodeId };
        }
      }
    }

    // A generic wake would immediately cancel the specific handover notice.
    if (result.action !== 'handover') {
      this.evaluateAndWakeDispatcher(missionId, `card_done:${card.id}`, { force: true });
    }
    return result;
  }

  /**
   * Handles acceptance rejection with `max_rework_rounds` circuit breaker (ADR-0007 D4).
   */
  async handleAcceptanceRejected(input: {
    missionId: string;
    cardId: string;
    feedback: string;
    revision?: string;
    claimId?: string;
    actorNode?: string;
  }): Promise<{ escalated: boolean; reworkCount: number; card: KanbanCard }> {
    const card = this.kanban.getCard(input.missionId, input.cardId);
    if (!card) {
      throw new Error(`Kanban card "${input.cardId}" not found in mission "${input.missionId}"`);
    }
    const config = this.getSchedulerConfig(input.missionId);
    const nextRework = card.rework_count + 1;

    const requirements = this.kanban.requirements;
    const state = requirements.get(input.missionId, card.id);
    if (
      !card.assignee_node ||
      !['running', 'review'].includes(card.status) ||
      (input.revision !== undefined && input.revision !== state.revision) ||
      (input.claimId !== undefined && input.claimId !== state.claim?.id) ||
      !config.enabled ||
      !requirements.approved(input.missionId, card, state) ||
      !input.feedback.trim() ||
      !this.getStatus(input.missionId).dispatcherExists ||
      !state.claim ||
      state.claim.entryId ||
      state.claim.targetNode !== card.assignee_node ||
      state.claim.session !==
        sessionKey(managedAgent(this.store, input.missionId, card.assignee_node)) ||
      requirements.messageStatus(state.claim) !== 'delivered'
    ) {
      throw new GateError('返工需要已核准的当前需求和可核实的执行节点');
    }
    if (nextRework > config.max_rework_rounds) {
      const updated = await this.kanban.upsertCard(input.missionId, {
        id: card.id,
        status: 'review',
        expectedVersion: card.version,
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

    const targetNode = card.assignee_node;
    const previous = state.claim;
    const updated = await this.kanban.upsertCard(
      input.missionId,
      {
        id: card.id,
        expectedVersion: card.version,
        status: 'running',
        rework_count: nextRework,
        actorNode: input.actorNode ?? 'system:scheduler',
      },
      () => {
        const current = requirements.current(input.missionId, card, state.revision);
        if (
          current.claim?.id !== previous.id ||
          current.paused ||
          previous.session !== sessionKey(managedAgent(this.store, input.missionId, targetNode))
        ) {
          throw new GateError('委派已变化');
        }
        delete current.claim;
        requirements.save(
          input.missionId,
          card.id,
          current,
          input.actorNode ?? 'system:scheduler',
          'rework',
          nextRework,
        );
        const claim = this.dispatch.claim(
          { missionId: input.missionId, cardId: card.id, revision: state.revision, targetNode },
          config.dispatcher_node,
          { feedback: input.feedback },
        );
        this.deliverClaim(input.missionId, card.id, claim.id);
      },
    );

    return { escalated: false, reworkCount: nextRework, card: updated };
  }
}
