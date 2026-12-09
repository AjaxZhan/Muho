import { randomBytes } from 'node:crypto';
import type { HcClient, HcTerminalStatus } from '@muho/hc-client';
import { and, desc, eq, gte } from 'drizzle-orm';
import * as schema from '../db/schema.ts';
import type { MissionStore } from '../storage/mission-store.ts';
import type { DeliveryEngine } from './delivery.ts';

export type SubscriptionEventKind = 'finished' | 'blocked' | 'error' | 'idle_unreported';

export const DEFAULT_DELEGATE_SUBSCRIPTION_EVENTS: SubscriptionEventKind[] = [
  'finished',
  'blocked',
  'error',
  'idle_unreported',
];

export interface AskHumanInput {
  missionId: string;
  nodeId?: string | null;
  kind?: 'need_human' | 'blocked_dialog' | 'error' | 'machine_offline' | 'drift';
  title: string;
  summary?: string;
  question?: string;
  options?: string[];
  /** When true, reuse/update an existing open inbox item for the same (missionId, nodeId, kind). */
  dedupeOpen?: boolean;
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
  resolutionText: string | null;
  createdAt: number;
  resolvedAt: number | null;
}

/**
 * Priority Inbox + Parent Subscription Watchdog (docs/architecture/03-comm-mcp-and-tunnel.md §2, §5).
 */
export class SubscriptionAndInboxService {
  private readonly store: MissionStore;
  private readonly delivery: DeliveryEngine;
  private readonly hc: HcClient;
  private readonly onInboxChange?: (missionId: string, item: InboxItemRecord) => void;

  constructor(options: {
    store: MissionStore;
    delivery: DeliveryEngine;
    hc: HcClient;
    onInboxChange?: (missionId: string, item: InboxItemRecord) => void;
  }) {
    this.store = options.store;
    this.delivery = options.delivery;
    this.hc = options.hc;
    this.onInboxChange = options.onInboxChange;
  }

  private rowToInbox(row: typeof schema.inboxItems.$inferSelect): InboxItemRecord {
    return {
      id: row.id,
      missionId: row.missionId,
      nodeId: row.nodeId,
      kind: row.kind,
      title: row.title,
      summary: row.summary,
      question: row.question,
      options: row.optionsJson ? (JSON.parse(row.optionsJson) as string[]) : [],
      status: row.status === 'resolved' ? 'resolved' : 'open',
      resolutionText: row.resolutionText,
      createdAt: row.createdAt,
      resolvedAt: row.resolvedAt,
    };
  }

  /** Creates a Priority Inbox item (from `muho ask-human`, blocked dialog, machine_offline, etc.). */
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

    const id = `INB-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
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
      resolutionText: null,
      createdAt: now,
      resolvedAt: null,
    };
    this.store.db.insert(schema.inboxItems).values(row).run();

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

    const record = this.rowToInbox(row);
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
   * Resolves a Priority Inbox item and optionally delivers the human's decision back to the
   * requesting node via the State-Aware Delivery Engine. Set `deliver: false` to silently
   * dismiss / mark as read without injecting a message into the node's terminal.
   */
  resolveInboxItem(options: {
    missionId: string;
    itemId: string;
    resolutionText: string;
    actorNode?: string;
    urgent?: boolean;
    deliver?: boolean;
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

    const shouldDeliver = options.deliver !== false;
    const now = Date.now();
    this.store.db
      .update(schema.inboxItems)
      .set({
        status: 'resolved',
        resolutionText: options.resolutionText,
        resolvedAt: now,
      })
      .where(eq(schema.inboxItems.id, options.itemId))
      .run();

    const updatedRow = this.store.db
      .select()
      .from(schema.inboxItems)
      .where(eq(schema.inboxItems.id, options.itemId))
      .get();
    const record = this.rowToInbox(updatedRow ?? existing);

    let deliveryMessageId: string | undefined;
    if (shouldDeliver && record.nodeId && this.store.getNodeRow(options.missionId, record.nodeId)) {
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
      deliveryMessageId = receipt.message_id;
    }

    this.store.appendEvent({
      missionId: options.missionId,
      actorNode: options.actorNode ?? 'user:web',
      targetNode: record.nodeId,
      kind: 'inbox.resolved',
      payload: {
        inboxId: record.id,
        deliveryMessageId,
        silent: !shouldDeliver,
        reply: options.resolutionText,
      },
    });

    this.onInboxChange?.(options.missionId, record);
    return { item: record, deliveryMessageId };
  }

  /**
   * Silently marks all open Priority Inbox items in a mission as resolved (read)
   * without injecting any messages into agent terminals.
   */
  markAllInboxRead(options: { missionId: string; actorNode?: string; resolutionText?: string }): {
    updatedCount: number;
  } {
    const openRows = this.store.db
      .select()
      .from(schema.inboxItems)
      .where(
        and(
          eq(schema.inboxItems.missionId, options.missionId),
          eq(schema.inboxItems.status, 'open'),
        ),
      )
      .all();

    if (openRows.length === 0) {
      return { updatedCount: 0 };
    }

    const now = Date.now();
    const note = options.resolutionText ?? '已一键标为已读';
    this.store.db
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
        ),
      )
      .run();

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
    const events = options.events ?? DEFAULT_DELEGATE_SUBSCRIPTION_EVENTS;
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

    return rows.map((r) => ({
      ...r,
      events: JSON.parse(r.eventsJson) as SubscriptionEventKind[],
    }));
  }

  /**
   * Handles a node runtime transition observed from `hc events.subscribe`:
   * - Routes `blocked` / `error` / `finished` to subscribed `parentNode` (or Priority Inbox for roots).
   * - Detects `idle_unreported` when a delegated child finishes a turn without messaging parent or updating Kanban.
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
  }): Promise<{ notifiedParents: string[]; createdInboxIds: string[]; remindedChild: boolean }> {
    const subs = this.listSubscriptions(input.missionId, input.nodeId);
    const nodeRow = this.store.getNodeRow(input.missionId, input.nodeId);
    const notifiedParents: string[] = [];
    const createdInboxIds: string[] = [];
    let remindedChild = false;

    const rawTriggerKind: SubscriptionEventKind | null =
      input.state === 'finished'
        ? 'finished'
        : input.status?.state === 'blocked'
          ? 'blocked'
          : input.status?.state === 'error'
            ? 'error'
            : null;

    // Edge-triggered: ignore repeated events while the node stays in the same alert state
    const isRepeatState =
      (rawTriggerKind === 'finished' && input.previousState === 'finished') ||
      (rawTriggerKind === 'blocked' && input.previousStatus === 'blocked') ||
      (rawTriggerKind === 'error' && input.previousStatus === 'error');
    const triggerKind = isRepeatState ? null : rawTriggerKind;

    if (triggerKind) {
      const matchingSubs = subs.filter((s) => s.events.includes(triggerKind));
      const detail =
        triggerKind === 'blocked'
          ? `blocked (${input.status?.kind ?? 'dialog'}): ${input.status?.msg ?? 'waiting for interactive input'}`
          : triggerKind === 'error'
            ? `error: ${input.status?.msg ?? 'runtime error'}`
            : 'terminal finished';

      if (matchingSubs.length > 0) {
        for (const sub of matchingSubs) {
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
      } else if (nodeRow?.parentId && this.store.getNodeRow(input.missionId, nodeRow.parentId)) {
        // Static child in mission.yaml without an explicit subscriptions row still notifies its parent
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
      } else {
        // Root node (or missing parent) escalates straight to Priority Inbox (deduplicated while open)
        const inboxKind = triggerKind === 'blocked' ? 'blocked_dialog' : 'error';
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
            triggerKind === 'blocked'
              ? `Node "${input.nodeId}" blocked (${input.status?.kind ?? 'prompt'})`
              : `Node "${input.nodeId}" ${triggerKind}`,
          summary: input.status?.msg ?? `Node "${input.nodeId}" transitioned to ${triggerKind}`,
          question: 'Please inspect the terminal or provide guidance to unblock this node.',
          dedupeOpen: true,
        });
        if (!hadOpen) {
          createdInboxIds.push(item.id);
        }
      }
      return { notifiedParents, createdInboxIds, remindedChild };
    }

    // Check `idle_unreported`: turn incremented and now idle/done without reporting to parent or updating kanban
    const turnCompleted =
      input.currentTurn > input.previousTurn &&
      (input.status?.state === 'idle' || input.status?.state === 'done');

    if (turnCompleted) {
      const unreportedSubs = subs.filter((s) => s.events.includes('idle_unreported'));
      if (unreportedSubs.length > 0) {
        const sinceMs = input.turnStartedAtMs ?? Date.now() - 60_000;
        const recentReports = this.store.db
          .select()
          .from(schema.events)
          .where(
            and(
              eq(schema.events.missionId, input.missionId),
              eq(schema.events.actorNode, input.nodeId),
              gte(schema.events.ts, sinceMs),
            ),
          )
          .all()
          .filter(
            (ev) =>
              ev.kind === 'message.queued' ||
              ev.kind === 'message.steer' ||
              ev.kind === 'kanban.card_updated' ||
              ev.kind === 'kanban.card_created' ||
              ev.kind === 'inbox.created',
          );

        if (recentReports.length === 0) {
          let screenTail = '';
          if (nodeRow?.hcAddress) {
            try {
              const raw = await this.hc.terminalRead(nodeRow.hcAddress, 30);
              screenTail = raw.split('\n').slice(-30).join('\n').trim();
            } catch {
              // Ignore read failure
            }
          }

          for (const sub of unreportedSubs) {
            this.delivery.enqueueMessage({
              missionId: input.missionId,
              fromNode: 'system:watchdog',
              toNode: sub.parentNode,
              relation: 'system',
              kind: 'notice',
              expectsReply: false,
              content:
                `[Child Watchdog] Node "${input.nodeId}" completed turn ${input.currentTurn} without reporting or updating Kanban.` +
                (screenTail ? `\n\nLast 30 lines:\n${screenTail}` : ''),
            });
            notifiedParents.push(sub.parentNode);
          }

          this.delivery.enqueueMessage({
            missionId: input.missionId,
            fromNode: 'system:watchdog',
            toNode: input.nodeId,
            relation: 'system',
            kind: 'notice',
            expectsReply: false,
            content:
              'Reminder: you finished a turn without reporting progress to your parent or updating Kanban. Use `muho send <parent> ...` or `muho kanban upsert ...` if work is ready.',
          });
          remindedChild = true;
        }
      }
    }

    return { notifiedParents, createdInboxIds, remindedChild };
  }
}
