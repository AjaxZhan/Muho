import { randomBytes } from 'node:crypto';
import type { HcClient, HcTerminalStatus } from '@muho/hc-client';
import { and, desc, eq, inArray } from 'drizzle-orm';
import * as schema from '../db/schema.ts';
import type { MissionStore } from '../storage/mission-store.ts';
import type { DeliveryEngine } from './delivery.ts';

export type SubscriptionEventKind = 'finished' | 'blocked' | 'error';

/**
 * ADR-0011 D4: `idle_unreported` double-nagging watchdog is permanently removed.
 * Delegated parent subscriptions only cover genuine terminal lifecycle / exception boundaries.
 */
export const DEFAULT_DELEGATE_SUBSCRIPTION_EVENTS: SubscriptionEventKind[] = [
  'finished',
  'blocked',
  'error',
];

export const STATE_BOUND_INBOX_KINDS = [
  'blocked_dialog',
  'error',
  'machine_offline',
  'drift',
] as const;
export type StateBoundInboxKind = (typeof STATE_BOUND_INBOX_KINDS)[number];

export class InboxDecisionConflict extends Error {}

export interface AskHumanInput {
  requirementCardId?: string;
  missionId: string;
  nodeId?: string | null;
  kind?: 'need_human' | StateBoundInboxKind;
  title: string;
  summary?: string;
  question?: string;
  options?: string[];
  /** When true, reuse/update an existing open inbox item for the same (missionId, nodeId, kind). */
  dedupeOpen?: boolean;
  /** Authenticated, explicit ask-human request from a managed node. */
  fromAgent?: boolean;
}

export interface InboxItemRecord {
  id: string;
  missionId: string;
  nodeId: string | null;
  kind: string;
  title: string;
  summary: string;
  question: string;
  options: string[];
  status: 'open' | 'resolved';
  autoResolved: boolean;
  resolutionText: string | null;
  createdAt: number;
  resolvedAt: number | null;
}

export interface GlobalAttentionItem extends InboxItemRecord {
  missionName: string;
  nodeName: string | null;
}

/**
 * Live Attention + Quiet Parent Subscription Gate (ADR-0011 D4/D5):
 * - Eliminates `idle_unreported` nagging storms.
 * - Debounces transient `blocked` states (`blockedDebounceMs`, 2500ms in Daemon) so TUI flickers
 *   never pollute Live Attention or parent queues.
 * - Automatically resolves state-bound alerts (`blocked_dialog`, `error`, `machine_offline`, `drift`)
 *   and retracts pending `system:watchdog` notices the moment the target node recovers.
 */
export class SubscriptionAndInboxService {
  onTaskAnswer?: (missionId:string,nodeId:string,title:string,messageId:string)=>void;
  onRequirementAnswer?: (
    missionId: string,
    cardId: string,
    inboxId: string,
    answer: string,
  ) => string | undefined;
  private readonly store: MissionStore;
  private readonly delivery: DeliveryEngine;
  private readonly hc: HcClient;
  private readonly blockedDebounceMs: number;
  private readonly onInboxChange?: (missionId: string, item: InboxItemRecord) => void;
  private readonly onInboxStored?: (item: InboxItemRecord) => void;
  private readonly onBlockedConfirmed?: (event: {
    missionId: string;
    nodeId: string;
    status: HcTerminalStatus | null;
  }) => void;
  private readonly pendingBlockedTimers = new Map<
    string,
    {
      timer: ReturnType<typeof setTimeout>;
      status: HcTerminalStatus;
      recheck?: () => Promise<void>;
    }
  >();

  constructor(options: {
    store: MissionStore;
    delivery: DeliveryEngine;
    hc: HcClient;
    /** Inbound debounce window (ms) before escalating a `blocked` transition (0 = immediate). */
    blockedDebounceMs?: number;
    onInboxChange?: (missionId: string, item: InboxItemRecord) => void;
    onInboxStored?: (item: InboxItemRecord) => void;
    onBlockedConfirmed?: (event: {
      missionId: string;
      nodeId: string;
      status: HcTerminalStatus | null;
    }) => void;
  }) {
    this.store = options.store;
    this.delivery = options.delivery;
    this.hc = options.hc;
    this.blockedDebounceMs = Math.max(0, options.blockedDebounceMs ?? 0);
    this.onInboxChange = options.onInboxChange;
    this.onInboxStored = options.onInboxStored;
    this.onBlockedConfirmed = options.onBlockedConfirmed;
  }

  /** Clears all pending debounce timers on daemon shutdown. */
  dispose(): void {
    for (const { timer } of this.pendingBlockedTimers.values()) {
      clearTimeout(timer);
    }
    this.pendingBlockedTimers.clear();
  }

  private cancelBlockedTimer(missionId: string, nodeId: string): boolean {
    const key = `${missionId}:${nodeId}`;
    const pending = this.pendingBlockedTimers.get(key);
    if (!pending) return false;
    clearTimeout(pending.timer);
    this.pendingBlockedTimers.delete(key);
    return true;
  }

  private rowToInbox(row: typeof schema.inboxItems.$inferSelect): InboxItemRecord {
    let parsedOptions: string[] = [];
    if (row.optionsJson) {
      try {
        const raw = JSON.parse(row.optionsJson);
        if (Array.isArray(raw)) {
          parsedOptions = raw.filter((x): x is string => typeof x === 'string');
        }
      } catch {
        parsedOptions = [];
      }
    }
    return {
      id: row.id,
      missionId: row.missionId,
      nodeId: row.nodeId,
      kind: row.kind,
      title: row.title,
      summary: row.summary,
      question: row.question,
      options: parsedOptions,
      status: row.status === 'resolved' ? 'resolved' : 'open',
      autoResolved: Boolean(row.autoResolved),
      resolutionText: row.resolutionText,
      createdAt: row.createdAt,
      resolvedAt: row.resolvedAt,
    };
  }

  /** Creates a Live Attention / Priority Inbox item (`muho ask-human`, debounced blocked, etc.). */
  createInboxItem(input: AskHumanInput): InboxItemRecord {
    const kind = input.kind ?? 'need_human';
    if (input.dedupeOpen && input.nodeId) {
      const existing = this.store.db
        .select()
        .from(schema.inboxItems)
        .where(
          and(
            eq(schema.inboxItems.missionId, input.missionId),
            eq(schema.inboxItems.nodeId, input.nodeId),
            eq(schema.inboxItems.kind, kind),
            eq(schema.inboxItems.status, 'open'),
          ),
        )
        .orderBy(desc(schema.inboxItems.createdAt))
        .get();
      if (existing) {
        const nextSummary = input.summary ?? existing.summary;
        const nextTitle = input.title || existing.title;
        if (nextSummary !== existing.summary || nextTitle !== existing.title) {
          this.store.db
            .update(schema.inboxItems)
            .set({ title: nextTitle, summary: nextSummary })
            .where(eq(schema.inboxItems.id, existing.id))
            .run();
        }
        const record = this.rowToInbox({
          ...existing,
          title: nextTitle,
          summary: nextSummary,
        });
        this.onInboxChange?.(input.missionId, record);
        return record;
      }
    }

    const prefix = input.requirementCardId ? 'REQ.' + input.requirementCardId + '.' : '';
    const id = `${prefix}INB-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
    const now = Date.now();
    const row = {
      id,
      missionId: input.missionId,
      nodeId: input.nodeId ?? null,
      kind,
      title: input.title,
      summary: input.summary ?? '',
      question: input.question ?? '',
      optionsJson: input.options && input.options.length > 0 ? JSON.stringify(input.options) : null,
      status: 'open',
      autoResolved: false,
      resolutionText: null,
      createdAt: now,
      resolvedAt: null,
    };
    const record = this.rowToInbox(row);
    this.store.db.transaction(() => {
      this.store.db.insert(schema.inboxItems).values(row).run();
      if (input.fromAgent || kind === 'blocked_dialog') this.onInboxStored?.(record);
    });

    this.store.appendEvent({
      missionId: input.missionId,
      actorNode: input.nodeId ?? 'system:watchdog',
      kind: 'inbox.created',
      payload: {
        inboxId: id,
        inboxKind: kind,
        title: input.title,
      },
    });

    this.onInboxChange?.(input.missionId, record);
    return record;
  }

  listInbox(missionId: string, options?: { includeResolved?: boolean }): InboxItemRecord[] {
    const rows = options?.includeResolved
      ? this.store.db
          .select()
          .from(schema.inboxItems)
          .where(eq(schema.inboxItems.missionId, missionId))
          .orderBy(desc(schema.inboxItems.createdAt))
          .all()
      : this.store.db
          .select()
          .from(schema.inboxItems)
          .where(
            and(eq(schema.inboxItems.missionId, missionId), eq(schema.inboxItems.status, 'open')),
          )
          .orderBy(desc(schema.inboxItems.createdAt))
          .all();

    return rows.map((r) => this.rowToInbox(r));
  }

  /**
   * Lists Live Attention items across all Missions (or filtered by `missionId`),
   * enriched with Mission and Node display names for the Global SuperAgent attention bar.
   */
  listAllAttention(options?: {
    includeResolved?: boolean;
    missionId?: string;
    limit?: number;
  }): GlobalAttentionItem[] {
    const conditions = [];
    if (options?.missionId) {
      conditions.push(eq(schema.inboxItems.missionId, options.missionId));
    }
    if (!options?.includeResolved) {
      conditions.push(eq(schema.inboxItems.status, 'open'));
    }
    const query =
      conditions.length > 0
        ? this.store.db
            .select()
            .from(schema.inboxItems)
            .where(and(...conditions))
            .orderBy(desc(schema.inboxItems.createdAt))
        : this.store.db.select().from(schema.inboxItems).orderBy(desc(schema.inboxItems.createdAt));

    const rows = options?.limit ? query.limit(options.limit).all() : query.all();
    const missionNames = new Map<string, string>();
    for (const m of this.store.listMissions()) {
      missionNames.set(m.id, m.name);
    }
    return rows.map((r) => {
      const base = this.rowToInbox(r);
      const nodeRow = r.nodeId ? this.store.getNodeRow(r.missionId, r.nodeId) : null;
      return {
        ...base,
        missionName: missionNames.get(r.missionId) ?? r.missionId,
        nodeName: nodeRow?.name?.trim() || r.nodeId || null,
      };
    });
  }

  /**
   * Resolves a Live Attention / Priority Inbox item and optionally delivers the human's decision
   * back to the requesting node via the State-Aware Delivery Engine. Set `deliver: false` to
   * silently dismiss / mark as read without injecting a message into the node's terminal.
   */
  resolveInboxItem(options: {
    missionId: string;
    itemId: string;
    resolutionText: string;
    actorNode?: string;
    urgent?: boolean;
    deliver?: boolean;
    autoResolved?: boolean;
  }): { item: InboxItemRecord; deliveryMessageId?: string } {
    const existing = this.store.db
      .select()
      .from(schema.inboxItems)
      .where(
        and(
          eq(schema.inboxItems.missionId, options.missionId),
          eq(schema.inboxItems.id, options.itemId),
        ),
      )
      .get();

    if (!existing) {
      throw new Error(`Inbox item "${options.itemId}" not found in mission "${options.missionId}"`);
    }

    const isAuto = Boolean(options.autoResolved);
    const shouldDeliver = !isAuto && options.deliver !== false;
    if (shouldDeliver && existing.kind === 'blocked_dialog') {
      throw new InboxDecisionConflict('请打开节点终端处理登录或权限提示。');
    }
    // Claim the still-open question and persist its reply in one SQLite transaction.
    // DeliveryEngine starts the actual terminal write asynchronously after commit.
    const { record, deliveryMessageId } = this.store.db.transaction((tx) => {
      const claimed = tx
        .update(schema.inboxItems)
        .set({
          status: 'resolved',
          autoResolved: isAuto,
          resolutionText: options.resolutionText,
          resolvedAt: Date.now(),
        })
        .where(and(
          eq(schema.inboxItems.missionId, options.missionId),
          eq(schema.inboxItems.id, options.itemId),
          eq(schema.inboxItems.status, 'open'),
        ))
        .returning()
        .get();
      if (!claimed) throw new InboxDecisionConflict('这项请求已处理，请查看最新结果。');
      const record = this.rowToInbox(claimed);
      this.onInboxStored?.(record);
      if (!shouldDeliver || !record.nodeId) return { record, deliveryMessageId: undefined };
      const cardId = /^REQ\.([\w-]+)\./.exec(existing.id)?.[1];
      if (cardId) {
        const messageId = options.resolutionText.trim() && this.onRequirementAnswer?.(
          options.missionId, cardId, existing.id, options.resolutionText,
        );
        if (!messageId) throw new InboxDecisionConflict('审核问题已变化，请核对当前需求。');
        return { record, deliveryMessageId: messageId };
      }
      const receipt = this.delivery.enqueueMessage({
        missionId: options.missionId,
        fromNode: options.actorNode ?? 'user:web',
        toNode: record.nodeId,
        kind: 'task',
        relation: (options.actorNode ?? 'user:web').startsWith('operator:') ? 'operator' : 'user',
        urgent: options.urgent,
        expectsReply: false,
        content: `[Inbox Resolution ${record.id}: ${record.title}]\n${options.resolutionText}`,
      });
      this.onTaskAnswer?.(options.missionId,record.nodeId,record.title,receipt.message_id);
      return { record, deliveryMessageId: receipt.message_id };
    });

    this.store.appendEvent({
      missionId: options.missionId,
      actorNode: options.actorNode ?? (isAuto ? 'system:auto_heal' : 'user:web'),
      targetNode: record.nodeId,
      kind: isAuto ? 'inbox.auto_resolved' : 'inbox.resolved',
      payload: {
        inboxId: record.id,
        deliveryMessageId,
        autoResolved: isAuto,
        silent: !shouldDeliver,
        reply: options.resolutionText,
      },
    });

    this.onInboxChange?.(options.missionId, record);
    return { item: record, deliveryMessageId };
  }

  /**
   * ADR-0011 D5: Silently auto-resolves open state-bound Live Attention items for `(missionId, nodeId)`
   * and retracts any queued/pending `system:watchdog` alerts when the node recovers or is removed.
   * Never auto-resolves `need_human` items unless `includeNeedHuman` is explicitly true (node deleted/archived).
   */
  autoResolveNodeStateItems(options: {
    missionId: string;
    nodeId: string;
    reason: string;
    kinds?: readonly string[];
    includeNeedHuman?: boolean;
  }): { resolvedIds: string[]; cancelledWatchdogMessages: number } {
    this.cancelBlockedTimer(options.missionId, options.nodeId);
    const targetKinds = options.includeNeedHuman
      ? [...STATE_BOUND_INBOX_KINDS, 'need_human']
      : [...(options.kinds ?? ['blocked_dialog', 'error'])];

    const openRows =
      targetKinds.length > 0
        ? this.store.db
            .select()
            .from(schema.inboxItems)
            .where(
              and(
                eq(schema.inboxItems.missionId, options.missionId),
                eq(schema.inboxItems.nodeId, options.nodeId),
                eq(schema.inboxItems.status, 'open'),
                inArray(schema.inboxItems.kind, targetKinds),
              ),
            )
            .all()
        : [];

    const cancelledWatchdogMessages = this.delivery.cancelPendingWatchdogAlertsForNode(
      options.missionId,
      options.nodeId,
    );

    const resolvedIds: string[] = [];
    for (const row of openRows) {
      const res = this.resolveInboxItem({
        missionId: options.missionId,
        itemId: row.id,
        resolutionText: options.reason,
        actorNode: 'system:auto_heal',
        deliver: false,
        autoResolved: true,
      });
      resolvedIds.push(res.item.id);
    }

    return { resolvedIds, cancelledWatchdogMessages };
  }

  /**
   * Bulk acknowledgement only applies to passive alerts. Decisions require a response.
   */
  markAllInboxRead(options: { missionId: string; actorNode?: string; resolutionText?: string }): {
    updatedCount: number;
  } {
    const now = Date.now();
    const note = options.resolutionText ?? '已一键标为已读';
    const openRows = this.store.db
      .update(schema.inboxItems)
      .set({
        status: 'resolved',
        resolutionText: note,
        resolvedAt: now,
      })
      .where(
        and(
          eq(schema.inboxItems.missionId, options.missionId),
          eq(schema.inboxItems.status, 'open'),
          inArray(schema.inboxItems.kind, [...STATE_BOUND_INBOX_KINDS]),
        ),
      )
      .returning({ id: schema.inboxItems.id })
      .all();
    if (!openRows.length) return { updatedCount: 0 };

    this.store.appendEvent({
      missionId: options.missionId,
      actorNode: options.actorNode ?? 'user:web',
      kind: 'inbox.resolved_all',
      payload: { updatedCount: openRows.length },
    });

    return { updatedCount: openRows.length };
  }

  /** Permanently deletes a single Priority Inbox item from the mission. */
  deleteInboxItem(options: { missionId: string; itemId: string; actorNode?: string }): {
    deleted: boolean;
  } {
    const existing = this.store.db
      .select()
      .from(schema.inboxItems)
      .where(
        and(
          eq(schema.inboxItems.missionId, options.missionId),
          eq(schema.inboxItems.id, options.itemId),
        ),
      )
      .get();

    if (!existing) {
      return { deleted: false };
    }

    this.store.db
      .delete(schema.inboxItems)
      .where(
        and(
          eq(schema.inboxItems.missionId, options.missionId),
          eq(schema.inboxItems.id, options.itemId),
        ),
      )
      .run();

    this.store.appendEvent({
      missionId: options.missionId,
      actorNode: options.actorNode ?? 'user:web',
      targetNode: existing.nodeId,
      kind: 'inbox.deleted',
      payload: { inboxId: existing.id, title: existing.title },
    });

    return { deleted: true };
  }

  /** Permanently deletes resolved or all Priority Inbox items in a mission. */
  clearInbox(options: { missionId: string; scope?: 'resolved' | 'all'; actorNode?: string }): {
    deletedCount: number;
  } {
    const scope = options.scope ?? 'resolved';
    const condition =
      scope === 'all'
        ? eq(schema.inboxItems.missionId, options.missionId)
        : and(
            eq(schema.inboxItems.missionId, options.missionId),
            eq(schema.inboxItems.status, 'resolved'),
          );

    const existing = this.store.db
      .select({ id: schema.inboxItems.id })
      .from(schema.inboxItems)
      .where(condition)
      .all();

    if (existing.length === 0) {
      return { deletedCount: 0 };
    }

    this.store.db.delete(schema.inboxItems).where(condition).run();

    this.store.appendEvent({
      missionId: options.missionId,
      actorNode: options.actorNode ?? 'user:web',
      kind: 'inbox.cleared',
      payload: { scope, deletedCount: existing.length },
    });

    return { deletedCount: existing.length };
  }

  /** Registers an automatic parent subscription (called by `muho delegate`). */
  registerSubscription(options: {
    missionId: string;
    parentNode: string;
    childNode: string;
    events?: SubscriptionEventKind[];
  }): { id: string; parentNode: string; childNode: string; events: SubscriptionEventKind[] } {
    const id = `SUB-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
    const events = (options.events ?? DEFAULT_DELEGATE_SUBSCRIPTION_EVENTS).filter(
      (ev): ev is SubscriptionEventKind => ev === 'finished' || ev === 'blocked' || ev === 'error',
    );
    this.store.db
      .insert(schema.subscriptions)
      .values({
        id,
        missionId: options.missionId,
        parentNode: options.parentNode,
        childNode: options.childNode,
        eventsJson: JSON.stringify(events),
        active: true,
        createdAt: Date.now(),
      })
      .run();

    this.store.appendEvent({
      missionId: options.missionId,
      actorNode: options.parentNode,
      targetNode: options.childNode,
      kind: 'subscription.created',
      payload: { subscriptionId: id, events },
    });

    return { id, parentNode: options.parentNode, childNode: options.childNode, events };
  }

  listSubscriptions(missionId: string, childNode?: string) {
    const rows = childNode
      ? this.store.db
          .select()
          .from(schema.subscriptions)
          .where(
            and(
              eq(schema.subscriptions.missionId, missionId),
              eq(schema.subscriptions.childNode, childNode),
              eq(schema.subscriptions.active, true),
            ),
          )
          .all()
      : this.store.db
          .select()
          .from(schema.subscriptions)
          .where(
            and(
              eq(schema.subscriptions.missionId, missionId),
              eq(schema.subscriptions.active, true),
            ),
          )
          .all();

    return rows.map((r) => {
      let parsed: SubscriptionEventKind[] = [];
      try {
        const raw = JSON.parse(r.eventsJson);
        if (Array.isArray(raw)) {
          parsed = raw.filter(
            (ev): ev is SubscriptionEventKind =>
              ev === 'finished' || ev === 'blocked' || ev === 'error',
          );
        }
      } catch {
        parsed = [];
      }
      return {
        ...r,
        events: parsed,
      };
    });
  }

  private emitConfirmedNodeAlert(input: {
    missionId: string;
    nodeId: string;
    triggerKind: SubscriptionEventKind;
    status: HcTerminalStatus | null;
  }): { notifiedParents: string[]; createdInboxIds: string[] } {
    const subs = this.listSubscriptions(input.missionId, input.nodeId);
    const nodeRow = this.store.getNodeRow(input.missionId, input.nodeId);
    const notifiedParents: string[] = [];
    const createdInboxIds: string[] = [];

    const matchingSubs = subs.filter((s) => s.events.includes(input.triggerKind));
    const detail =
      input.triggerKind === 'blocked'
        ? `blocked (${input.status?.kind ?? 'dialog'}): ${input.status?.msg ?? 'waiting for interactive input'}`
        : input.triggerKind === 'error'
          ? `error: ${input.status?.msg ?? 'runtime error'}`
          : 'terminal finished';

    if (matchingSubs.length > 0) {
      for (const sub of matchingSubs) {
        if (this.store.getNodeRow(input.missionId, sub.parentNode)?.client !== null) {
          this.delivery.enqueueMessage({
            missionId: input.missionId,
            fromNode: 'system:watchdog',
            toNode: sub.parentNode,
            relation: 'system',
            kind: 'notice',
            expectsReply: false,
            content: `[Child Watchdog] Node "${input.nodeId}" entered ${detail}.`,
          });
          notifiedParents.push(sub.parentNode);
        }
      }
      if (input.triggerKind === 'blocked') {
        this.onBlockedConfirmed?.({
          missionId: input.missionId,
          nodeId: input.nodeId,
          status: input.status,
        });
      }
    } else if (
      nodeRow?.parentId &&
      this.store.getNodeRow(input.missionId, nodeRow.parentId)?.client !== null
    ) {
      this.delivery.enqueueMessage({
        missionId: input.missionId,
        fromNode: 'system:watchdog',
        toNode: nodeRow.parentId,
        relation: 'system',
        kind: 'notice',
        expectsReply: false,
        content: `[Child Watchdog] Node "${input.nodeId}" entered ${detail}.`,
      });
      notifiedParents.push(nodeRow.parentId);
      if (input.triggerKind === 'blocked') {
        this.onBlockedConfirmed?.({
          missionId: input.missionId,
          nodeId: input.nodeId,
          status: input.status,
        });
      }
    } else if (input.triggerKind !== 'finished') {
      // Terminal exit (`finished`) is already surfaced in the node list (`stopped`) and SuperAgent Tier-2 tracks;
      // never escalate a finished root/unparented terminal into a Priority Inbox ("待拍板") decision card.
      const inboxKind = input.triggerKind === 'blocked' ? 'blocked_dialog' : 'error';
      const hadOpen = Boolean(
        this.store.db
          .select({ id: schema.inboxItems.id })
          .from(schema.inboxItems)
          .where(
            and(
              eq(schema.inboxItems.missionId, input.missionId),
              eq(schema.inboxItems.nodeId, input.nodeId),
              eq(schema.inboxItems.kind, inboxKind),
              eq(schema.inboxItems.status, 'open'),
            ),
          )
          .get(),
      );
      const item = this.createInboxItem({
        missionId: input.missionId,
        nodeId: input.nodeId,
        kind: inboxKind,
        title:
          input.triggerKind === 'blocked'
            ? `Node "${input.nodeId}" blocked (${input.status?.kind ?? 'prompt'})`
            : `Node "${input.nodeId}" ${input.triggerKind}`,
        summary: input.status?.msg ?? `Node "${input.nodeId}" transitioned to ${input.triggerKind}`,
        question: 'Please inspect the terminal or provide guidance to unblock this node.',
        dedupeOpen: true,
      });
      if (!hadOpen) {
        createdInboxIds.push(item.id);
      }
    }
    return { notifiedParents, createdInboxIds };
  }

  /**
   * Handles a node runtime transition observed from `hc events.subscribe` (ADR-0011 D4/D5):
   * - Auto-heals open `blocked_dialog` / `error` items and retracts queued watchdog alerts
   *   immediately when a node returns to `working`, `idle`, or `done`.
   * - Debounces `blocked` transitions by `blockedDebounceMs` (2500ms in Daemon) to suppress
   *   transient TUI prompt flickers.
   * - Never nags children or parents on normal `idle` / `done` turn completion (`remindedChild: false`).
   */
  async handleNodeTransition(input: {
    missionId: string;
    nodeId: string;
    state: 'live' | 'finished';
    status: HcTerminalStatus | null;
    previousStatus?: string | null;
    previousState?: 'live' | 'finished' | null;
    previousTurn: number;
    currentTurn: number;
    turnStartedAtMs?: number;
    /** Re-read a screen-dependent prompt via the normal serialized terminal event path. */
    recheckBlocked?: () => Promise<void>;
  }): Promise<{
    notifiedParents: string[];
    createdInboxIds: string[];
    remindedChild: boolean;
    autoResolvedIds: string[];
    debounced: boolean;
  }> {
    let autoResolvedIds: string[] = [];

    if (input.state !== 'live' || input.status?.state !== 'blocked') {
      this.cancelBlockedTimer(input.missionId, input.nodeId);
    }

    const returnedHealthyStatus =
      input.state === 'live' &&
      (input.status?.state === 'working' ||
        input.status?.state === 'idle' ||
        input.status?.state === 'done');
    const returnedLiveFromFinished = input.state === 'live' && input.previousState === 'finished';

    if (returnedHealthyStatus || returnedLiveFromFinished) {
      const healed = this.autoResolveNodeStateItems({
        missionId: input.missionId,
        nodeId: input.nodeId,
        reason: returnedHealthyStatus
          ? `Auto-resolved: node returned to ${input.status?.state}`
          : 'Auto-resolved: terminal returned live',
        kinds: ['blocked_dialog', 'error'],
      });
      autoResolvedIds = healed.resolvedIds;
    } else if (input.state === 'finished') {
      // A live interactive prompt dialog (e.g. permission/auth) cannot remain actionable once the terminal exits.
      const healed = this.autoResolveNodeStateItems({
        missionId: input.missionId,
        nodeId: input.nodeId,
        reason: 'Auto-resolved: terminal exited',
        kinds: ['blocked_dialog'],
      });
      autoResolvedIds = healed.resolvedIds;
    }

    const rawTriggerKind: SubscriptionEventKind | null =
      input.state === 'finished'
        ? 'finished'
        : input.status?.state === 'blocked'
          ? 'blocked'
          : input.status?.state === 'error'
            ? 'error'
            : null;

    const key = `${input.missionId}:${input.nodeId}`;
    const pending = this.pendingBlockedTimers.get(key);
    if (pending && input.status?.state === 'blocked') {
      // The prompt can change during the debounce window (e.g. permission -> auth).
      pending.status = { ...input.status };
      pending.recheck = input.recheckBlocked;
    }
    // Edge-triggered: ignore repeated events while the node stays in the same alert state
    const isRepeatState =
      (rawTriggerKind === 'finished' && input.previousState === 'finished') ||
      (rawTriggerKind === 'blocked' && input.previousStatus === 'blocked') ||
      (rawTriggerKind === 'error' && input.previousStatus === 'error');
    const triggerKind = isRepeatState ? null : rawTriggerKind;

    if (!triggerKind) {
      return {
        notifiedParents: [],
        createdInboxIds: [],
        remindedChild: false,
        autoResolvedIds,
        debounced: false,
      };
    }

    if (triggerKind === 'blocked' && input.status && this.blockedDebounceMs > 0) {
      if (!pending) {
        const timer = setTimeout(async () => {
          const alert = this.pendingBlockedTimers.get(key);
          if (alert?.timer !== timer) return;
          if (alert.recheck) {
            await alert.recheck().catch(() => {});
            // Recovery, replacement or shutdown may have cancelled this specific alert.
            if (this.pendingBlockedTimers.get(key) !== alert) return;
          }
          this.pendingBlockedTimers.delete(key);
          const latest = this.store.getNodeRow(input.missionId, input.nodeId);
          if (!latest || latest.reconcileState === 'stopped' || latest.hcStatus !== 'blocked') {
            return;
          }
          this.emitConfirmedNodeAlert({
            missionId: input.missionId,
            nodeId: input.nodeId,
            triggerKind: 'blocked',
            status: alert.status,
          });
        }, this.blockedDebounceMs);
        timer.unref?.();
        this.pendingBlockedTimers.set(key, {
          timer,
          status: { ...input.status },
          recheck: input.recheckBlocked,
        });
      }
      return {
        notifiedParents: [],
        createdInboxIds: [],
        remindedChild: false,
        autoResolvedIds,
        debounced: true,
      };
    }

    const emitted = this.emitConfirmedNodeAlert({
      missionId: input.missionId,
      nodeId: input.nodeId,
      triggerKind,
      status: input.status,
    });
    return {
      ...emitted,
      remindedChild: false,
      autoResolvedIds,
      debounced: false,
    };
  }
}
