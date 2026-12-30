import { randomBytes } from 'node:crypto';
import type { HcClient, HcSendResult, HcTerminal } from '@muho/hc-client';
import {
  formatDeliveryPayload,
  type HarnessClient,
  HarnessClientSchema,
  type MessageKind,
  type MessageRelation,
  type MuhoMessageEnvelope,
} from '@muho/shared';
import { and, asc, desc, eq, gte, inArray, or, sql } from 'drizzle-orm';
import * as schema from '../db/schema.ts';
import { confirmAgyArtifactPrompt } from '../harnesses/agy-artifact.ts';
import { startupInputBlocked } from '../harnesses/workspace-trust.ts';
import { sessionDeliveryBlocked } from '../harnesses/session-binding.ts';
import { getHarnessAdapter } from '../harnesses/index.ts';
import { isAgentTerminalFallenBackToShell, isTerminalForegroundShell } from '../reconciler.ts';
import type { SharedSpaceService } from '../shared/shared-space.ts';
import { type MissionStore, sha256Hex } from '../storage/mission-store.ts';
import { confirmWindowsCodexSend } from './windows-codex.ts';

export class RateLimitedError extends Error {
  readonly kind = 'rate_limited' as const;
  readonly hint: string;

  constructor(message: string, hint = 'Consolidate updates or call `muho ask-human`') {
    super(message);
    this.name = 'RateLimitedError';
    this.hint = hint;
  }
}

export class InvalidTargetError extends Error {
  readonly kind = 'invalid_params' as const;
  readonly hint: string;

  constructor(
    message: string,
    hint = 'Use `muho terminal exec <node_id> "<shell_command>"` for Pure Terminal nodes.',
  ) {
    super(message);
    this.name = 'InvalidTargetError';
    this.hint = hint;
  }
}

export type DeliveryCheck =
  | { kind: 'review'; cardId: string; revision: string; request: string }
  | {
      kind: 'wake';
      cards: Array<{ id: string; revision: string }>;
      session: string;
      upstream?: string;
    }
  | { kind: 'dispatch' | 'resume'; cardId: string; claimId: string }
  | { kind: 'manual_resume'; session: string };

export interface SendMessageInput {
  check?: DeliveryCheck;
  missionId: string;
  fromNode: string;
  toNode: string;
  content: string;
  kind?: MessageKind;
  relation?: MessageRelation;
  urgent?: boolean;
  expectsReply?: boolean;
}

export interface SendMessageReceipt {
  message_id: string;
  status: 'queued' | 'delivering';
  delivery_mode: 'queued' | 'steer';
  spilled_path?: string;
}

export interface DeliveryEngineOptions {
  isChangingSession?: (missionId: string, nodeId: string) => boolean;
  platform?: NodeJS.Platform;
  isRouterPaused?: () => boolean;
  store: MissionStore;
  sharedSpace: SharedSpaceService;
  hc: HcClient;
  /** Sweep interval in ms (default 15_000 per 03-comm-mcp-and-tunnel.md §3). */
  sweepIntervalMs?: number;
  /** Edge rate limit per 5 minutes (default 6). */
  edgeLimitPer5Min?: number;
  /** Consecutive alternating mutual turns without human intervention (default 4). */
  maxPingPongTurns?: number;
  /** Spillover threshold in bytes (default 2048). */
  spilloverBytes?: number;
  /** Optional hook invoked after a message state changes (for WS broadcast in Daemon). */
  onDeliveryUpdate?: (event: {
    missionId: string;
    toNode: string;
    messageIds: string[];
    status: string;
  }) => void;
  /** Optional lookup of recent node launch timestamp (ms) to suppress shell-fallback false positives during boot. */
  getRecentLaunchAt?: (missionId: string, nodeId: string) => number | undefined;
  /** Optional hook invoked when an Agent Node is missing, finished, or fallen back to bare shell during delivery. */
  onEnsureAgentAlive?: (missionId: string, nodeId: string) => Promise<void>;
  /** Optional hook to auto-confirm a startup workspace-trust prompt (`Trust this folder?`) before deferring delivery. */
  onAutoConfirmTrust?: (missionId: string, nodeId: string, term: HcTerminal) => Promise<boolean>;
  /** Startup settle window (ms) for non-OSC-7501 harnesses (`pi`/`opencode`/`kimi`) before first paste (default 3_000). */
  nonOscStartupGraceMs?: number;
  /** Retry delay (ms) when deferring delivery for an OSC-7501 harness whose initial status is still null (default 1_500). */
  bootRetryMs?: number;
}

interface StoredMessagePayload {
  check?: DeliveryCheck;
  kind: MessageKind;
  relation: MessageRelation;
  body: string;
  reply: string;
}

export interface DeliveryValidation {
  check?: DeliveryCheck;
  id: string;
  missionId: string;
  fromNode: string;
  toNode: string;
  readOnly?: boolean;
}

function isHuman(actor: string): boolean {
  return actor.startsWith('user:') || actor.startsWith('operator:');
}

function isHumanOrSystem(actor: string): boolean {
  return isHuman(actor) || actor.startsWith('system:');
}

/**
 * Infers sender->recipient relation from the mission node tree when not explicitly provided.
 */
export function inferMessageRelation(
  store: MissionStore,
  missionId: string,
  fromNode: string,
  toNode: string,
): MessageRelation {
  if (fromNode.startsWith('user:')) return 'user';
  if (fromNode.startsWith('operator:')) return 'operator';
  if (fromNode.startsWith('system:')) return 'system';

  const fromRow = store.getNodeRow(missionId, fromNode);
  const toRow = store.getNodeRow(missionId, toNode);
  if (toRow?.parentId === fromNode) return 'parent';
  if (fromRow?.parentId === toNode) return 'child';
  return 'peer';
}

export function inferMessageKind(relation: MessageRelation, urgent?: boolean): MessageKind {
  if (urgent) return 'steer';
  if (relation === 'parent' || relation === 'user' || relation === 'operator') return 'task';
  if (relation === 'child') return 'report';
  if (relation === 'system') return 'notice';
  return 'report';
}

/**
 * Asynchronous State-Aware Delivery Engine (docs/architecture/03-comm-mcp-and-tunnel.md §3-§4):
 * - Never blocks CLI calls on hc's 60s `draft_wait`.
 * - Delivers immediately when target is `idle` (with `if: 'idle'`) OR `done` (double-checked under
 *   per-target lock, WITHOUT `if: 'idle'`).
 * - Queues when target is `working` / `blocked` and coalesces into `<muho_inbox>` on next ready state.
 * - Enforces anti-ping-pong circuit breakers (6 msgs/5m per edge & 4 alternating turns).
 * - Spills long ordinary messages to `shared/.messages/<id>.md`.
 */
export class DeliveryEngine {
  private readonly platform: NodeJS.Platform;
  private readonly isRouterPaused?: () => boolean;
  private readonly store: MissionStore;
  private readonly sharedSpace: SharedSpaceService;
  private readonly hc: HcClient;
  private readonly sweepIntervalMs: number;
  private readonly edgeLimitPer5Min: number;
  private readonly maxPingPongTurns: number;
  private readonly spilloverBytes: number;
  private readonly onDeliveryUpdate?: DeliveryEngineOptions['onDeliveryUpdate'];
  private readonly getRecentLaunchAt?: DeliveryEngineOptions['getRecentLaunchAt'];
  private readonly isChangingSession?: DeliveryEngineOptions['isChangingSession'];
  private readonly onEnsureAgentAlive?: DeliveryEngineOptions['onEnsureAgentAlive'];
  private readonly onAutoConfirmTrust?: DeliveryEngineOptions['onAutoConfirmTrust'];
  private readonly nonOscStartupGraceMs: number;
  private readonly bootRetryMs: number;
  private beforeDeliverGuard?: (msg: DeliveryValidation) => boolean | 'defer';

  private readonly targetLocks = new Map<string, Promise<void>>();
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private lastCreatedAt = 0;

  constructor(options: DeliveryEngineOptions) {
    this.platform = options.platform ?? process.platform;
    this.isRouterPaused = options.isRouterPaused;
    this.store = options.store;
    this.sharedSpace = options.sharedSpace;
    this.hc = options.hc;
    this.sweepIntervalMs = options.sweepIntervalMs ?? 15_000;
    this.edgeLimitPer5Min = options.edgeLimitPer5Min ?? 6;
    this.maxPingPongTurns = options.maxPingPongTurns ?? 4;
    this.spilloverBytes = options.spilloverBytes ?? 2048;
    this.onDeliveryUpdate = options.onDeliveryUpdate;
    this.getRecentLaunchAt = options.getRecentLaunchAt;
    this.isChangingSession = options.isChangingSession;
    this.onEnsureAgentAlive = options.onEnsureAgentAlive;
    this.onAutoConfirmTrust = options.onAutoConfirmTrust;
    this.nonOscStartupGraceMs = options.nonOscStartupGraceMs ?? 3_000;
    this.bootRetryMs = options.bootRetryMs ?? 1_500;
  }

  /**
   * Registers a synchronous pre-delivery validator invoked inside `flushTarget`
   * immediately before writing to `hc`. Messages failing validation are marked
   * `cancelled` so stale system wakeups can never fire after cards or scheduler
   * state changed.
   */
  setBeforeDeliverGuard(guard: (msg: DeliveryValidation) => boolean | 'defer'): void {
    this.beforeDeliverGuard = guard;
  }

  /**
   * Cancels all undelivered (`pending` / `queued` / `delivering`) messages sent by `fromNode`
   * in a Mission (optionally scoped to `toNode`).
   */
  cancelPendingFrom(missionId: string, fromNode: string, toNode?: string): number {
    const conditions = [
      eq(schema.messages.missionId, missionId),
      eq(schema.messages.fromNode, fromNode),
      inArray(schema.messages.status, ['pending', 'queued', 'delivering']),
    ];
    if (toNode) {
      conditions.push(eq(schema.messages.toNode, toNode));
    }
    const matching = this.store.db
      .select({ id: schema.messages.id, toNode: schema.messages.toNode })
      .from(schema.messages)
      .where(and(...conditions))
      .all();
    if (matching.length === 0) return 0;
    this.store.db
      .update(schema.messages)
      .set({ status: 'cancelled' })
      .where(
        inArray(
          schema.messages.id,
          matching.map((m) => m.id),
        ),
      )
      .run();
    const byTarget = new Map<string, string[]>();
    for (const m of matching) {
      const list = byTarget.get(m.toNode) ?? [];
      list.push(m.id);
      byTarget.set(m.toNode, list);
    }
    for (const [target, ids] of byTarget) {
      this.onDeliveryUpdate?.({
        missionId,
        toNode: target,
        messageIds: ids,
        status: 'cancelled',
      });
    }
    return matching.length;
  }

  /**
   * Cancels all undelivered (`pending` / `queued` / `delivering`) messages addressed to `toNode`
   * in a Mission (called when a node is removed or archived so stale messages never leak to a
   * later restored/recreated node with the same ID).
   */
  cancelPendingTo(missionId: string, toNode: string): number {
    this.clearRetryTimer(`${missionId}:${toNode}`);
    const matching = this.store.db
      .select({ id: schema.messages.id })
      .from(schema.messages)
      .where(
        and(
          eq(schema.messages.missionId, missionId),
          eq(schema.messages.toNode, toNode),
          inArray(schema.messages.status, ['pending', 'queued', 'delivering']),
        ),
      )
      .all();
    if (matching.length === 0) return 0;
    const ids = matching.map((m) => m.id);
    this.store.db
      .update(schema.messages)
      .set({ status: 'cancelled' })
      .where(inArray(schema.messages.id, ids))
      .run();
    this.store.appendEvent({
      missionId,
      actorNode: 'system:delivery',
      targetNode: toNode,
      kind: 'message.cancelled',
      payload: {
        messageIds: ids,
      },
    });
    this.onDeliveryUpdate?.({
      missionId,
      toNode,
      messageIds: ids,
      status: 'cancelled',
    });
    return ids.length;
  }

  /**
   * Cancels a single pending/queued message before it is written to the target PTY (ADR-0011 D3/D4).
   * Messages already in `delivering` or `delivered` state are not modified.
   */
  cancelMessage(
    messageId: string,
    options?: { missionId?: string; actorNode?: string },
  ): {
    cancelled: boolean;
    messageId: string;
    missionId?: string;
    toNode?: string;
    currentStatus?: string;
  } {
    const conditions = [eq(schema.messages.id, messageId)];
    if (options?.missionId) {
      conditions.push(eq(schema.messages.missionId, options.missionId));
    }
    const existing = this.store.db
      .select()
      .from(schema.messages)
      .where(and(...conditions))
      .get();
    if (!existing) {
      return { cancelled: false, messageId };
    }
    if (existing.status !== 'pending' && existing.status !== 'queued') {
      return {
        cancelled: false,
        messageId: existing.id,
        missionId: existing.missionId,
        toNode: existing.toNode,
        currentStatus: existing.status,
      };
    }

    const updatedRows = this.store.db
      .update(schema.messages)
      .set({ status: 'cancelled' })
      .where(
        and(
          eq(schema.messages.id, existing.id),
          inArray(schema.messages.status, ['pending', 'queued']),
        ),
      )
      .returning({ id: schema.messages.id })
      .all();
    if (updatedRows.length === 0) {
      const fresh = this.store.db
        .select({ status: schema.messages.status })
        .from(schema.messages)
        .where(eq(schema.messages.id, existing.id))
        .get();
      return {
        cancelled: false,
        messageId: existing.id,
        missionId: existing.missionId,
        toNode: existing.toNode,
        currentStatus: fresh?.status ?? existing.status,
      };
    }

    this.store.appendEvent({
      missionId: existing.missionId,
      actorNode: options?.actorNode ?? 'user:web',
      targetNode: existing.toNode,
      kind: 'message.cancelled',
      payload: {
        messageId: existing.id,
        fromNode: existing.fromNode,
      },
    });
    this.onDeliveryUpdate?.({
      missionId: existing.missionId,
      toNode: existing.toNode,
      messageIds: [existing.id],
      status: 'cancelled',
    });
    return {
      cancelled: true,
      messageId: existing.id,
      missionId: existing.missionId,
      toNode: existing.toNode,
      currentStatus: 'cancelled',
    };
  }

  /**
   * Cancels any undelivered `system:watchdog` alerts referencing `childNodeId` (ADR-0011 D5)
   * when that node self-heals from a transient `blocked` or `error` state.
   */
  cancelPendingWatchdogAlertsForNode(missionId: string, childNodeId: string): number {
    const pendingWatchdog = this.store.db
      .select()
      .from(schema.messages)
      .where(
        and(
          eq(schema.messages.missionId, missionId),
          eq(schema.messages.fromNode, 'system:watchdog'),
          inArray(schema.messages.status, ['pending', 'queued']),
        ),
      )
      .all();
    const needle = `Node "${childNodeId}"`;
    const matching = pendingWatchdog.filter((m) => {
      if (m.toNode === childNodeId) return true;
      try {
        const parsed = JSON.parse(m.content) as { body?: string } | null;
        if (parsed && typeof parsed.body === 'string') {
          return parsed.body.includes(needle);
        }
      } catch {
        // Fallback to raw substring check
      }
      return m.content.includes(needle);
    });
    if (matching.length === 0) return 0;

    this.store.db
      .update(schema.messages)
      .set({ status: 'cancelled' })
      .where(
        inArray(
          schema.messages.id,
          matching.map((m) => m.id),
        ),
      )
      .run();

    const byTarget = new Map<string, string[]>();
    for (const m of matching) {
      const list = byTarget.get(m.toNode) ?? [];
      list.push(m.id);
      byTarget.set(m.toNode, list);
    }
    for (const [target, ids] of byTarget) {
      this.onDeliveryUpdate?.({
        missionId,
        toNode: target,
        messageIds: ids,
        status: 'cancelled',
      });
    }
    return matching.length;
  }

  private sweepInFlight = false;

  /** An edit may still roll back the claim cancellation in its outer transaction. */
  publishClaimCancellation(messageId: string): void {
    if (!this.onDeliveryUpdate) return;
    queueMicrotask(() => {
      if (this.stopped) return;
      const row = this.store.db
        .select({ missionId: schema.messages.missionId, toNode: schema.messages.toNode })
        .from(schema.messages)
        .where(and(eq(schema.messages.id, messageId), eq(schema.messages.status, 'cancelled')))
        .get();
      if (row) this.onDeliveryUpdate?.({ ...row, messageIds: [messageId], status: 'cancelled' });
    });
  }

  /** A Router write may have reached the PTY before the previous Server lost its receipt. */
  recoverRouterDeliveries(): void {
    const interrupted = this.store.db.update(schema.messages).set({ status: 'unconfirmed' })
      .where(and(eq(schema.messages.fromNode, 'operator:superagent'), eq(schema.messages.status, 'delivering')))
      .returning().all();
    for (const row of interrupted) {
      this.onDeliveryUpdate?.({
        missionId: row.missionId, toNode: row.toNode, messageIds: [row.id], status: 'unconfirmed',
      });
    }
  }

  start(): void {
    this.stopped = false;
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => {
      if (this.sweepInFlight || this.stopped) return;
      this.sweepInFlight = true;
      void this.sweepAllPending().finally(() => {
        this.sweepInFlight = false;
      });
    }, this.sweepIntervalMs);
    this.sweepTimer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    for (const timer of this.retryTimers.values()) {
      clearTimeout(timer);
    }
    this.retryTimers.clear();
  }

  private clearRetryTimer(key: string): void {
    const existing = this.retryTimers.get(key);
    if (existing) {
      clearTimeout(existing);
      this.retryTimers.delete(key);
    }
  }

  private scheduleBootRetry(missionId: string, toNode: string, delayMs: number): void {
    if (this.stopped || delayMs <= 0) return;
    const key = `${missionId}:${toNode}`;
    if (this.retryTimers.has(key)) return;
    const timer = setTimeout(() => {
      this.retryTimers.delete(key);
      if (!this.stopped) {
        void this.flushTarget(missionId, toNode);
      }
    }, delayMs);
    timer.unref?.();
    this.retryTimers.set(key, timer);
  }

  private async withTargetLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.targetLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => next);
    this.targetLocks.set(key, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.targetLocks.get(key) === tail) {
        this.targetLocks.delete(key);
      }
    }
  }

  private checkAntiPingPong(missionId: string, fromNode: string, toNode: string): void {
    if (isHumanOrSystem(fromNode)) return;

    const fiveMinAgo = Date.now() - 5 * 60 * 1000;
    const recentEdge = this.store.db
      .select()
      .from(schema.messages)
      .where(
        and(
          eq(schema.messages.missionId, missionId),
          eq(schema.messages.fromNode, fromNode),
          eq(schema.messages.toNode, toNode),
          gte(schema.messages.createdAt, fiveMinAgo),
        ),
      )
      .all();

    if (recentEdge.length >= this.edgeLimitPer5Min) {
      throw new RateLimitedError(
        `Edge ${fromNode}->${toNode} exceeded ${this.edgeLimitPer5Min} messages in 5 minutes`,
      );
    }

    // Count uninterrupted alternating turns between fromNode <-> toNode since last human message
    const recentPair = this.store.db
      .select()
      .from(schema.messages)
      .where(
        and(
          eq(schema.messages.missionId, missionId),
          or(
            and(eq(schema.messages.fromNode, fromNode), eq(schema.messages.toNode, toNode)),
            and(eq(schema.messages.fromNode, toNode), eq(schema.messages.toNode, fromNode)),
            eq(schema.messages.toNode, fromNode),
            eq(schema.messages.toNode, toNode),
          ),
        ),
      )
      .orderBy(desc(schema.messages.createdAt), desc(sql`rowid`))
      .limit(20)
      .all();

    let alternatingTurns = 0;
    let expectedSender = toNode;
    for (const msg of recentPair) {
      if (isHuman(msg.fromNode)) {
        break;
      }
      if (msg.fromNode.startsWith('system:')) {
        continue;
      }
      if (
        (msg.fromNode === fromNode && msg.toNode === toNode) ||
        (msg.fromNode === toNode && msg.toNode === fromNode)
      ) {
        if (msg.fromNode === expectedSender) {
          alternatingTurns += 1;
          expectedSender = expectedSender === fromNode ? toNode : fromNode;
        }
      }
    }

    if (alternatingTurns >= this.maxPingPongTurns) {
      throw new RateLimitedError(
        `Ping-pong circuit breaker triggered between ${fromNode} and ${toNode} (${alternatingTurns} consecutive alternating turns without human intervention)`,
      );
    }
  }

  /** Explicit task takeover is independent of opening an interactive terminal tab. */
  async setDeliveryHold(missionId: string, nodeId: string, releaseId: string | null) {
    const result = await this.withTargetLock(`${missionId}:${nodeId}`, async () => {
      const node = this.store.getNodeRow(missionId, nodeId);
      if (!node?.client) throw new InvalidTargetError('请选择 Agent Node');
      const identity = sha256Hex(JSON.stringify([
        node.hcMachine, node.hcAddress, node.client, node.sessionId,
        node.workspacePath, node.effectiveWorkspacePath,
      ]));
      if (releaseId === null && node.deliveryHold) return node.deliveryHold;
      if (releaseId !== null && node.deliveryHold !== releaseId) {
        throw new InvalidTargetError('接管状态已变化，请刷新后重试');
      }
      if (releaseId !== null && !releaseId.endsWith(':' + identity)) {
        const pending = this.store.db.select({ id: schema.messages.id }).from(schema.messages)
          .where(and(
            eq(schema.messages.missionId, missionId), eq(schema.messages.toNode, nodeId),
            inArray(schema.messages.status, ['pending', 'queued', 'delivering']),
          )).get();
        if (pending) throw new InvalidTargetError('会话或工作区已变化，请先核对并撤回待发消息');
      }
      const hold = releaseId === null ? randomBytes(12).toString('hex') + ':' + identity : null;
      this.store.db.update(schema.nodes).set({ deliveryHold: hold })
        .where(and(eq(schema.nodes.missionId, missionId), eq(schema.nodes.id, nodeId))).run();
      this.store.appendEvent({
        missionId, targetNode: nodeId, actorNode: 'user:web',
        kind: hold ? 'node.delivery_held' : 'node.delivery_resumed',
        payload: { sessionId: node.sessionId, turn: node.lastTurn },
      });
      return hold;
    });
    if (result === null) void this.flushTarget(missionId, nodeId);
    return result;
  }

  private isWindowsCodex(node: { hcMachine: string; client: string | null }): boolean {
    return this.platform === 'win32' && node.hcMachine === 'local' && node.client === 'codex';
  }

  notifyParentChange(
    missionId: string,
    toNode: string,
    previous: string,
    parent: string | null,
    reason: 'deleted' | 'archived',
  ): void {
    const action = reason === 'archived' ? '归档' : '删除';
    const identity = parent ? `你的新父节点是 ${parent}` : '你已成为根节点';
    // Only the most recent change is useful when a busy child moves up several levels.
    this.cancelPendingFrom(missionId, 'system:topology', toNode);
    this.enqueueMessage({
      missionId,
      fromNode: 'system:topology',
      toNode,
      kind: 'notice',
      expectsReply: false,
      content: `父节点 ${previous} 已${action}，${identity}。无需操作或回复。`,
    });
  }

  /**
   * Audits and enqueues a message immediately (non-blocking), kicking off an async flush
   * worker for the target node.
   */
  enqueueMessage(input: SendMessageInput): SendMessageReceipt {
    const targetRow = this.store.getNodeRow(input.missionId, input.toNode);
    if (!targetRow) {
      throw new Error(`Target node "${input.toNode}" not found in mission "${input.missionId}"`);
    }
    if (targetRow.client === null) {
      throw new InvalidTargetError(
        `Target node "${input.toNode}" is a Pure Terminal node (agent: null) and cannot receive agent messages via \`muho send\``,
        `Use \`muho terminal exec ${input.toNode} "<shell_command>"\` to run a command in a Pure Terminal, or \`muho terminal read ${input.toNode}\` to inspect its output.`,
      );
    }

    this.checkAntiPingPong(input.missionId, input.fromNode, input.toNode);
    if (targetRow.deliveryHold && input.urgent) {
      throw new InvalidTargetError('节点由用户接管，请交回后再发送紧急指令');
    }

    const id = `M-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
    const relation =
      input.relation ??
      inferMessageRelation(this.store, input.missionId, input.fromNode, input.toNode);
    const kind = input.kind ?? inferMessageKind(relation, input.urgent);
    const expectsReply = Boolean(input.expectsReply);
    const reply = expectsReply
      ? isHuman(input.fromNode)
        ? 'muho ask-human --title "Reply" --question "<reply>"'
        : `muho send ${input.fromNode} "<reply>"`
      : 'none';

    let body = input.content;
    let spilledPath: string | undefined;
    if (!input.check && Buffer.byteLength(body, 'utf8') > this.spilloverBytes) {
      spilledPath = `.messages/${id}.md`;
      this.sharedSpace.write(input.missionId, spilledPath, body, {
        mode: 'overwrite',
        actorNode: input.fromNode,
      });
      const preview = body.slice(0, 500).trimEnd();
      body = `${preview}\n\n[Full message (${Buffer.byteLength(input.content, 'utf8')} bytes) saved to shared/${spilledPath}]`;
    }

    const storedPayload: StoredMessagePayload = { kind, relation, body, reply, check: input.check };
    const deliveryMode = input.urgent ? 'steer' : 'queued';
    // Reserve delivering for the actual PTY write on tracked messages, including Steer.
    const initialStatus = input.urgent && input.fromNode !== 'operator:superagent' ? 'delivering' : 'queued';

    const now = Math.max(Date.now(), this.lastCreatedAt + 1);
    this.lastCreatedAt = now;

    this.store.db
      .insert(schema.messages)
      .values({
        id,
        missionId: input.missionId,
        fromNode: input.fromNode,
        toNode: input.toNode,
        content: JSON.stringify(storedPayload),
        deliveryMode,
        expectsReply,
        status: initialStatus,
        createdAt: now,
      })
      .run();

    const preview = makeAuditPreview(input.content);
    this.store.appendEvent({
      missionId: input.missionId,
      actorNode: input.fromNode,
      targetNode: input.toNode,
      kind: input.urgent ? 'message.steer' : 'message.queued',
      payload: {
        messageId: id,
        relation,
        msgKind: kind,
        expectsReply,
        spilledPath,
        preview,
      },
    });

    // Fire-and-forget async flush so callers never block on hc's draft_wait
    void this.flushTarget(input.missionId, input.toNode);

    return {
      message_id: id,
      status: initialStatus,
      delivery_mode: deliveryMode,
      spilled_path: spilledPath,
    };
  }

  /**
   * Per-target serial FIFO worker. Coalesces all queued/delivering messages into a single
   * `<muho_msg>` or `<muho_inbox>` payload and delivers when target is `idle` or `done`
   * (or immediately for `steer` messages).
   */
  async flushTarget(
    missionId: string,
    toNode: string,
  ): Promise<{ delivered: number; status: 'delivered' | 'unconfirmed' | 'deferred' | 'empty' }> {
    return this.withTargetLock(`${missionId}:${toNode}`, async () => {
      if (this.stopped) {
        return { delivered: 0, status: 'deferred' };
      }
      const readPending = () => {
        const rows = this.store.db
          .select()
          .from(schema.messages)
          .where(
            and(
              eq(schema.messages.missionId, missionId),
              eq(schema.messages.toNode, toNode),
              inArray(schema.messages.status, ['pending', 'queued', 'delivering']),
            ),
          )
          .orderBy(asc(schema.messages.createdAt))
          .all();
        return rows.length && this.isRouterPaused?.()
          ? rows.filter((row) => row.fromNode !== 'operator:superagent')
          : rows;
      };

      const pendingRows = readPending();
      if (pendingRows.length === 0) {
        this.clearRetryTimer(`${missionId}:${toNode}`);
        return { delivered: 0, status: 'empty' };
      }

      const nodeRow = this.store.getNodeRow(missionId, toNode);
      if (!nodeRow) {
        this.cancelPendingTo(missionId, toNode);
        return { delivered: 0, status: 'empty' };
      }
      if (nodeRow.client === null) {
        const legacyIds = pendingRows.map((r) => r.id);
        this.store.db
          .update(schema.messages)
          .set({ status: 'cancelled' })
          .where(inArray(schema.messages.id, legacyIds))
          .run();
        return { delivered: 0, status: 'empty' };
      }
      if (nodeRow.deliveryHold || this.isChangingSession?.(missionId, toNode) || sessionDeliveryBlocked(nodeRow.sessionBindingState)) {
        return { delivered: 0, status: 'deferred' };
      }
      // A parent change alone should neither restart a stopped Agent nor answer a trust prompt.
      const noticeOnly = pendingRows.every((row) => row.fromNode === 'system:topology');
      const ensureForPendingWork = () => {
        if (!noticeOnly) void this.onEnsureAgentAlive?.(missionId, toNode)?.catch(() => {});
      };
      if (nodeRow.idleReleasedAt || !nodeRow.hcAddress) {
        if (nodeRow.reconcileState !== 'machine_offline') {
          ensureForPendingWork();
        }
        return { delivered: 0, status: 'deferred' };
      }
      if (nodeRow.reconcileState === 'machine_offline') {
        return { delivered: 0, status: 'deferred' };
      }

      let liveTerm: HcTerminal;
      try {
        liveTerm = await this.hc.terminalGet(nodeRow.hcAddress);
      } catch {
        ensureForPendingWork();
        return { delivered: 0, status: 'deferred' };
      }

      if (liveTerm.state !== 'live') {
        ensureForPendingWork();
        return { delivered: 0, status: 'deferred' };
      }

      const recentLaunchAtMs = this.getRecentLaunchAt?.(missionId, toNode);
      if (isAgentTerminalFallenBackToShell(liveTerm, { recentLaunchAtMs })) {
        // Never inject `<muho_msg>` into a bare shell prompt; trigger auto-recovery and keep queued.
        ensureForPendingWork();
        return { delivered: 0, status: 'deferred' };
      }

      if (isTerminalForegroundShell(liveTerm)) {
        // Still booting inside login-shell wrapper (`.zshrc` before `exec <agent>`); wait for agent process.
        this.scheduleBootRetry(missionId, toNode, this.bootRetryMs);
        return { delivered: 0, status: 'deferred' };
      }

      const liveState = liveTerm.status?.state ?? null;
      if (liveTerm.turn === 0 && nodeRow.client &&
          await startupInputBlocked(this.hc, liveTerm, nodeRow.client)) {
        if (!noticeOnly && liveState !== 'working' && nodeRow.ownership === 'managed') {
          await this.onAutoConfirmTrust?.(missionId, toNode, liveTerm).catch(() => false);
        }
        this.scheduleBootRetry(missionId, toNode, this.bootRetryMs);
        return { delivered: 0, status: 'deferred' };
      }
      const parsedClient = nodeRow.client ? HarnessClientSchema.safeParse(nodeRow.client) : null;
      const emitsOsc7501 = parsedClient?.success
        ? getHarnessAdapter(parsedClient.data as HarnessClient).capabilities.emitsOsc7501
        : false;

      if (liveState === null) {
        if (emitsOsc7501) {
          // OSC-7501-capable harnesses (`codex`, `claude`, `agy`) report `status === null` while their
          // TUI is still cold-starting; injecting raw text before the first `idle|done` corrupts or
          // truncates the initial prompt inside the PTY.
          this.scheduleBootRetry(missionId, toNode, this.bootRetryMs);
          return { delivered: 0, status: 'deferred' };
        }
        const launchAtMs =
          typeof recentLaunchAtMs === 'number'
            ? recentLaunchAtMs
            : typeof liveTerm.created_ms === 'number'
              ? liveTerm.created_ms
              : null;
        if (launchAtMs !== null && this.nonOscStartupGraceMs > 0) {
          const elapsed = Date.now() - launchAtMs;
          if (elapsed >= 0 && elapsed < this.nonOscStartupGraceMs) {
            this.scheduleBootRetry(
              missionId,
              toNode,
              Math.max(50, this.nonOscStartupGraceMs - elapsed + 50),
            );
            return { delivered: 0, status: 'deferred' };
          }
        }
      }

      const artifactReady =
        nodeRow.client === 'agy' &&
        liveState === 'blocked' &&
        (await confirmAgyArtifactPrompt(this.hc, liveTerm));
      const isReadyForNormal =
        artifactReady ||
        liveState === 'idle' ||
        liveState === 'done' ||
        liveState === 'error' ||
        liveState === null;
      let sendState = liveState;
      if (liveState === 'done' || liveState === 'error') {
        // hc only supports if=idle. Recheck other sendable states under the target lock.
        const rechecked = await this.hc.terminalGet(liveTerm.address).catch(() => null);
        sendState = rechecked?.status?.state ?? null;
        if (
          rechecked?.state !== 'live' ||
          rechecked.address !== liveTerm.address ||
          rechecked.turn !== liveTerm.turn ||
          rechecked.created_ms !== liveTerm.created_ms ||
          rechecked.foreground?.pid !== liveTerm.foreground?.pid ||
          (sendState !== 'done' && sendState !== 'idle' && sendState !== 'error')
        ) {
          return { delivered: 0, status: 'deferred' };
        }
        if (nodeRow.client && await startupInputBlocked(this.hc, rechecked, nodeRow.client)) {
          this.scheduleBootRetry(missionId, toNode, this.bootRetryMs);
          return { delivered: 0, status: 'deferred' };
        }
      }

      // Screen/status RPCs may overlap a cancellation, restart or archive.
      const currentTarget = this.store.getNodeRow(missionId, toNode);
      if (
        this.stopped || this.isChangingSession?.(missionId, toNode) || currentTarget?.hcAddress !== liveTerm.address ||
        currentTarget.deliveryHold || currentTarget.sessionLaunchId !== nodeRow.sessionLaunchId ||
        currentTarget.bindingVersion !== nodeRow.bindingVersion ||
        sessionDeliveryBlocked(currentTarget.sessionBindingState)
      ) {
        return { delivered: 0, status: 'deferred' };
      }
      if (!isReadyForNormal && !pendingRows.some((row) => row.deliveryMode === 'steer')) {
        return { delivered: 0, status: 'deferred' };
      }
      const candidateBatch = readPending().filter(
        (row) => isReadyForNormal || row.deliveryMode === 'steer',
      );

      // Re-validate queued messages right before delivery (drops stale scheduler wakeups)
      const cancelledIds: string[] = [];
      const batchToDeliver = candidateBatch.filter((row) => {
        const { check, kind, body } = this.parseStoredPayload(row.content);
        // A restart during a send leaves its outcome unknown. Never replay that execution.
        if (
          row.status === 'delivering' &&
          (check?.kind === 'dispatch' || check?.kind === 'resume')
        ) {
          this.store.db
            .update(schema.messages)
            .set({ status: 'unconfirmed' })
            .where(eq(schema.messages.id, row.id))
            .run();
          this.store.appendEvent({
            missionId,
            actorNode: 'system:delivery',
            targetNode: toNode,
            kind: 'message.unconfirmed',
            payload: { messageIds: [row.id], reason: 'interrupted_send' },
          });
          this.onDeliveryUpdate?.({
            missionId,
            toNode,
            messageIds: [row.id],
            status: 'unconfirmed',
          });
          return false;
        }
        if (!check && kind === 'review' && body.startsWith('[Acceptance Rework ')) {
          cancelledIds.push(row.id);
          return false;
        }
        if (!this.beforeDeliverGuard && !check) return true;
        const ok =
          this.beforeDeliverGuard?.({
            check,
            id: row.id,
            missionId,
            fromNode: row.fromNode,
            toNode,
          }) ?? false;
        if (ok === 'defer') return false;
        if (!ok) cancelledIds.push(row.id);
        return ok;
      });

      if (cancelledIds.length > 0) {
        const cancelled = this.store.db
          .update(schema.messages)
          .set({ status: 'cancelled' })
          .where(and(
            inArray(schema.messages.id, cancelledIds),
            inArray(schema.messages.status, ['pending', 'queued', 'delivering']),
          ))
          .returning({ id: schema.messages.id })
          .all();
        if (cancelled.length) {
          this.onDeliveryUpdate?.({
            missionId, toNode, messageIds: cancelled.map((row) => row.id), status: 'cancelled',
          });
        }
        this.store.appendEvent({
          missionId,
          actorNode: 'system:delivery',
          targetNode: toNode,
          kind: 'message.cancelled',
          payload: {
            messageIds: cancelledIds,
            reason: 'pre_delivery_check_failed',
          },
        });
      }
      if (batchToDeliver.length === 0) {
        return { delivered: 0, status: 'empty' };
      }

      const hasSteer = batchToDeliver.some((r) => r.deliveryMode === 'steer');
      const windowsCodex = this.isWindowsCodex(nodeRow);
      const cli = nodeRow.ownership === 'adopted' ? `muho --as ${missionId}/${toNode}` : 'muho';
      const previews: string[] = [];
      const envelopes: MuhoMessageEnvelope[] = batchToDeliver.map((row) => {
        const parsed = this.parseStoredPayload(row.content);
        let body = parsed.body;
        previews.push(body);
        // Compact only on the wire, including messages queued before the upgrade.
        if (windowsCodex) {
          const path = `.messages/${row.id}.md`;
          const spilled = !parsed.check && body.endsWith(` saved to shared/${path}]`);
          if (spilled || Buffer.byteLength(body) > 512) {
            const read = spilled ? `shared read ${path}` : `context --delivery ${row.id}`;
            body = `Read the full message with \`${cli} ${read}\` before acting.`;
          }
        }
        return {
          id: row.id,
          mission: missionId,
          from: row.fromNode,
          relation: parsed.relation,
          kind: parsed.kind,
          reply: parsed.reply,
          body,
        };
      });

      const formatted = formatDeliveryPayload(missionId, envelopes);
      const formattedText =
        windowsCodex && envelopes.length === 1 && !/[\r\n]/.test(envelopes[0].body)
          ? formatted.replaceAll('\n', ' ')
          : formatted;
      const batchIds = batchToDeliver.map((r) => r.id);

      // Once the send starts, a user must not receive a successful withdrawal receipt.
      const queuedIds = batchToDeliver
        .filter((row) => row.deliveryMode === 'queued' || row.fromNode === 'operator:superagent')
        .map((row) => row.id);
      const markQueuedBatch = (status: 'delivering' | 'queued') => {
        if (!queuedIds.length) return;
        const updated = this.store.db
          .update(schema.messages)
          .set({ status })
          .where(
            and(
              inArray(schema.messages.id, queuedIds),
              inArray(schema.messages.status, ['pending', 'queued', 'delivering']),
            ),
          )
          .returning({ id: schema.messages.id })
          .all();
        if (updated.length) {
          this.onDeliveryUpdate?.({
            missionId,
            toNode,
            messageIds: updated.map((row) => row.id),
            status,
          });
        }
      };
      markQueuedBatch('delivering');
      try {
        let sendResult: HcSendResult = await this.hc.terminalSend({
          terminal: liveTerm.address,
          text: formattedText,
          ...(artifactReady || (hasSteer && sendState === 'blocked') ? { force: true } : {}),
          ...(!hasSteer && sendState === 'idle' ? { if: 'idle' as const } : {}),
        });
        if (windowsCodex && !hasSteer && sendResult.started === false) {
          sendResult = await confirmWindowsCodexSend(this.hc, liveTerm, formattedText, sendResult, () => {
            if (this.stopped) return false;
            const current = this.store.getNodeRow(missionId, toNode);
            if (
              current?.hcAddress !== liveTerm.address || current.deliveryHold ||
              current.bindingVersion !== nodeRow.bindingVersion || current.sessionId !== nodeRow.sessionId || !this.isWindowsCodex(current)
            ) return false;
            const sending = new Set(
              readPending().filter((r) => r.status === 'delivering').map((r) => r.id),
            );
            return batchToDeliver.every((row) => {
              if (!sending.has(row.id)) return false;
              const { check } = this.parseStoredPayload(row.content);
              if (!this.beforeDeliverGuard) return !check;
              return this.beforeDeliverGuard({
                check, id: row.id, missionId, fromNode: row.fromNode, toNode, readOnly: true,
              }) === true;
            });
          });
        }
        if (this.stopped) return { delivered: 0, status: 'deferred' };
        const now = Date.now();
        const finalStatus =
          sendResult.started === false ||
          (artifactReady && sendResult.started == null && sendResult.status === 'blocked') ||
          (emitsOsc7501 && !hasSteer && sendResult.started == null && sendResult.status == null)
            ? 'unconfirmed'
            : 'delivered';
        this.clearRetryTimer(`${missionId}:${toNode}`);

        const updated = this.store.db
          .update(schema.messages)
          .set({
            status: finalStatus,
            targetTurn: sendResult.turn,
            deliveredAt: now,
          })
          .where(
            and(inArray(schema.messages.id, batchIds), eq(schema.messages.status, 'delivering')),
          )
          .returning({ id: schema.messages.id })
          .all();

        let screenTail: string | undefined;
        if (finalStatus === 'unconfirmed') {
          try {
            const screen = await this.hc.terminalRead(liveTerm.address, 20);
            screenTail = screen.split('\n').slice(-20).join('\n');
          } catch {
            // Ignore read failure
          }
        }

        const fromNodes = Array.from(new Set(batchToDeliver.map((r) => r.fromNode)));
        const batchPreview = makeAuditPreview(previews.join(' · '));

        this.store.appendEvent({
          missionId,
          actorNode: 'system:delivery',
          targetNode: toNode,
          kind: finalStatus === 'delivered' ? 'message.delivered' : 'message.unconfirmed',
          payload: {
            messageIds: batchIds,
            fromNodes,
            preview: batchPreview,
            targetTurn: sendResult.turn,
            started: sendResult.started ?? null,
            hcStatus: sendResult.status ?? null,
            ...(screenTail ? { screenTail } : {}),
          },
        });

        this.onDeliveryUpdate?.({
          missionId,
          toNode,
          messageIds: updated.map((row) => row.id),
          status: finalStatus,
        });

        return { delivered: batchIds.length, status: finalStatus };
      } catch (err) {
        if (this.stopped) return { delivered: 0, status: 'deferred' };
        const errorKind = (err as { kind?: string })?.kind;
        const rejected = errorKind === 'status_mismatch' || errorKind === 'blocked' || errorKind === 'finished';
        const tracked = batchToDeliver.some((row) => {
          const check = this.parseStoredPayload(row.content).check;
          return row.fromNode === 'operator:superagent' || check?.kind === 'dispatch' || check?.kind === 'resume';
        });
        if (!rejected && tracked) {
          // The entire inbox was a single write. Retrying any part could execute it twice.
          const uncertain = this.store.db.update(schema.messages).set({ status: 'unconfirmed' })
            .where(and(inArray(schema.messages.id, batchIds), eq(schema.messages.status, 'delivering')))
            .returning({ id: schema.messages.id }).all();
          const messageIds = uncertain.map((row) => row.id);
          if (messageIds.length) {
            this.onDeliveryUpdate?.({ missionId, toNode, messageIds, status: 'unconfirmed' });
            this.store.appendEvent({
              missionId, actorNode: 'system:delivery', targetNode: toNode, kind: 'message.unconfirmed',
              payload: { messageIds, error: errorKind ?? 'unknown' },
            });
          }
          return { delivered: 0, status: 'unconfirmed' };
        }
        // Keep queued on transient status_mismatch / blocked / unavailable so next event or 15s sweep retries
        const kind = (err as { kind?: string })?.kind;
        if (kind === 'status_mismatch' || kind === 'blocked' || kind === 'unavailable') {
          markQueuedBatch('queued');
          return { delivered: 0, status: 'deferred' };
        }
        markQueuedBatch('queued');
        this.store.appendEvent({
          missionId,
          actorNode: 'system:delivery',
          targetNode: toNode,
          kind: 'message.delivery_error',
          payload: {
            messageIds: batchIds,
            error: err instanceof Error ? err.message : String(err),
          },
        });
        return { delivered: 0, status: 'deferred' };
      }
    });
  }

  async sweepAllPending(): Promise<void> {
    const pending = this.store.db
      .select({
        missionId: schema.messages.missionId,
        toNode: schema.messages.toNode,
      })
      .from(schema.messages)
      .where(inArray(schema.messages.status, ['pending', 'queued', 'delivering']))
      .all();

    const uniqueTargets = new Set(pending.map((p) => `${p.missionId}\0${p.toNode}`));
    for (const pair of uniqueTargets) {
      const [missionId, toNode] = pair.split('\0');
      await this.flushTarget(missionId, toNode);
    }
  }

  listMessages(missionId: string, limit = 100) {
    return this.store.db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.missionId, missionId))
      .orderBy(desc(schema.messages.createdAt))
      .limit(limit)
      .all()
      .map((row) => {
        const parsed = this.parseStoredPayload(row.content);
        return {
          ...row,
          body: parsed.body,
          kind: parsed.kind,
          relation: parsed.relation,
          reply: parsed.reply,
        };
      });
  }

  readDelivery(missionId: string, toNode: string, id: string) {
    const messages = schema.messages;
    const row = this.store.db
      .select()
      .from(messages)
      .where(and(
        eq(messages.id, id),
        eq(messages.missionId, missionId),
        eq(messages.toNode, toNode),
        inArray(messages.status, ['delivering', 'delivered', 'unconfirmed']),
      ))
      .get();
    if (!row) return null;
    const { check, body, kind, relation, reply } = this.parseStoredPayload(row.content);
    const fromNode = row.fromNode;
    if (check) {
      const valid = this.beforeDeliverGuard?.({ check, id, missionId, fromNode, toNode, readOnly: true });
      if (valid !== true) return null;
    }
    return { id, from: fromNode, relation, kind, reply, body };
  }

  getMessageBody(messageId: string): string | undefined {
    const row = this.store.db
      .select({ content: schema.messages.content })
      .from(schema.messages)
      .where(eq(schema.messages.id, messageId))
      .get();
    return row ? this.parseStoredPayload(row.content).body : undefined;
  }

  private parseStoredPayload(raw: string): StoredMessagePayload {
    try {
      const parsed = JSON.parse(raw) as Partial<StoredMessagePayload>;
      if (typeof parsed.body === 'string') {
        return {
          check: parsed.check,
          kind: parsed.kind ?? 'report',
          relation: parsed.relation ?? 'peer',
          body: parsed.body,
          reply: parsed.reply ?? 'none',
        };
      }
    } catch {
      // Plain text fallback
    }
    return { kind: 'report', relation: 'peer', body: raw, reply: 'none' };
  }
}

function makeAuditPreview(text: string, maxLen = 140): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen - 1).trimEnd()}…`;
}
