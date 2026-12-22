import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { KanbanCard } from '@muho/shared';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { inboxItems, kanbanCards, messages } from '../db/schema.ts';
import { type MissionStore, sha256Hex } from '../storage/mission-store.ts';

const text = z.string().trim().min(1);
export const reviewInput = z
  .object({
    id: text,
    revision: text,
    request: text,
    verdict: z.enum(['approved', 'needs_info', 'needs_human', 'rejected']),
    evidence: text,
    scope: text.optional(),
    acceptance: text.optional(),
    question: text.optional(),
  })
  .strict();

export const operatorInput = z.discriminatedUnion('action', [
  z.object({ action: z.literal('request'), revision: text, reviewer: text }).strict(),
  z.object({ action: z.literal('authorize'), revision: text, request: text }).strict(),
  z.object({ action: z.literal('withdraw'), revision: text }).strict(),
  z
    .object({ action: z.literal('release'), revision: text, claimId: text, verification: text })
    .strict(),
]);

export type ReviewInput = z.infer<typeof reviewInput>;
export type OperatorInput = z.infer<typeof operatorInput>;

export interface Claim {
  id: string;
  revision: string;
  owner: string;
  targetNode: string;
  entryId?: string;
  messageId?: string;
  session?: string;
  ownerSession?: string;
  initializing?: boolean;
  spawn?: { machine: string; workspace: string };
  feedback?: string;
}

export interface Requirement {
  revision: string;
  fingerprint: string;
  diskHash: string;
  proposers: string[];
  history: Array<{ revision: string; actor: string; action: string; at: number; detail: unknown }>;
  reviewer?: string;
  reviewerSession?: string;
  request?: string;
  review?: ReviewInput;
  inboxId?: string;
  answer?: string;
  authorizedBy?: string;
  claim?: Claim;
  paused?: string;
}

export class GateError extends Error {
  constructor(
    message: string,
    readonly status: 403 | 409 = 409,
  ) {
    super(message);
  }
}

export function requirementFields(card: KanbanCard) {
  return Object.fromEntries(
    Object.entries(card.fields).filter(
      ([name]) => !['progress', 'display_name', 'validation'].includes(name),
    ),
  );
}

function fingerprint(card: KanbanCard): string {
  return sha256Hex(
    JSON.stringify([
      card.title,
      card.t_machine,
      card.t_workspace,
      [...card.depends_on].sort(),
      card.acceptance_type,
      card.acceptance_criteria,
      card.lifecycle,
      requirementFields(card),
    ]),
  );
}

function whereCard(missionId: string, id: string) {
  return and(eq(kanbanCards.missionId, missionId), eq(kanbanCards.id, id));
}

export function sessionKey(node: NonNullable<ReturnType<MissionStore['getNodeRow']>>) {
  return JSON.stringify([
    node.hcAddress,
    node.sessionId,
    node.client,
    node.hcMachine,
    node.workspacePath,
    node.effectiveWorkspacePath,
  ]);
}

export function managedAgent(
  store: MissionStore,
  missionId: string,
  id: string,
  recovering = false,
) {
  const node = store.getNodeRow(missionId, id);
  if (
    !node?.client ||
    node.ownership !== 'managed' ||
    node.reconcileState !== 'synced' ||
    !node.hcAddress ||
    (!recovering && node.hcStatus === 'error') ||
    node.hcStatus === 'stopped'
  ) {
    throw new GateError(`需要在线的受管 Agent Node · ${id}`, 403);
  }
  return node;
}

/** Server-only state. The YAML mirror and card updates never supply this column. */
export class RequirementStore {
  onPendingCancelled?: (messageId: string) => void;

  constructor(
    private readonly store: MissionStore,
    private readonly readCard: (missionId: string, id: string) => KanbanCard | null,
  ) {}

  private fresh(card: KanbanCard, diskHash: string, previous?: Requirement): Requirement {
    return {
      revision: crypto.randomUUID(),
      fingerprint: fingerprint(card),
      diskHash,
      proposers: previous?.proposers ?? [],
      history: previous?.history ?? [],
    };
  }

  private diskHash(missionId: string, id: string) {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new GateError('Invalid card ID');
    const path = join(this.store.missionSharedDir(missionId), 'kanban', 'cards', `${id}.yaml`);
    try {
      return sha256Hex(readFileSync(path));
    } catch {
      return '';
    }
  }

  get(missionId: string, id: string): Requirement {
    const row = this.store.db.select().from(kanbanCards).where(whereCard(missionId, id)).get();
    if (!row) throw new GateError(`Card not found · ${id}`);
    if (row.requirementJson) return JSON.parse(row.requirementJson);
    // Pre-upgrade card. First observation creates an unapproved revision.
    const card = this.readCard(missionId, id);
    if (!card) throw new GateError(`Card not found · ${id}`);
    const state = this.fresh(card, this.diskHash(missionId, id));
    this.store.db
      .update(kanbanCards)
      .set({ requirementJson: JSON.stringify(state) })
      .where(and(whereCard(missionId, id), isNull(kanbanCards.requirementJson)))
      .run();
    return this.get(missionId, id);
  }

  save(
    missionId: string,
    id: string,
    state: Requirement,
    actor: string,
    action: string,
    detail: unknown,
  ) {
    state.history.push({ revision: state.revision, actor, action, at: Date.now(), detail });
    this.store.db
      .update(kanbanCards)
      .set({ requirementJson: JSON.stringify(state) })
      .where(whereCard(missionId, id))
      .run();
    this.store.appendEvent({
      missionId,
      actorNode: actor,
      kind: `kanban.${action}`,
      payload: { cardId: id, revision: state.revision, detail },
    });
  }

  closeQuestion(missionId: string, state: Requirement) {
    if (!state.inboxId) return;
    this.store.db
      .update(inboxItems)
      .set({
        status: 'resolved',
        resolvedAt: Date.now(),
        autoResolved: true,
        resolutionText: '此审核请求已失效',
      })
      .where(
        and(
          eq(inboxItems.missionId, missionId),
          eq(inboxItems.id, state.inboxId),
          eq(inboxItems.status, 'open'),
        ),
      )
      .run();
    delete state.inboxId;
  }

  messageStatus(claim: Claim) {
    return claim.messageId
      ? this.store.db.select().from(messages).where(eq(messages.id, claim.messageId)).get()?.status
      : undefined;
  }

  cancelPending(claim: Claim) {
    if (!claim.messageId) return true;
    const update = this.store.db
      .update(messages)
      .set({ status: 'cancelled' })
      .where(and(eq(messages.id, claim.messageId), inArray(messages.status, ['pending', 'queued'])))
      .returning({ id: messages.id })
      .get();
    if (update) this.onPendingCancelled?.(update.id);
    return this.messageStatus(claim) === 'cancelled';
  }

  /** Computed alongside the card upsert, so a stale approval can never survive a write. */
  next(
    card: KanbanCard,
    diskHash: string,
    previous: typeof kanbanCards.$inferSelect | undefined,
    actor: string,
    external = false,
  ): string {
    const old: Requirement | undefined = previous?.requirementJson
      ? JSON.parse(previous.requirementJson)
      : undefined;
    if (external && old?.diskHash === diskHash) return JSON.stringify(old);
    const reassigned =
      previous?.assigneeNode !== card.assignee_node &&
      old?.claim?.targetNode !== card.assignee_node;
    const reopened =
      previous &&
      previous.status !== card.status &&
      (card.status === 'backlog' || (card.status === 'todo' && previous.status !== 'backlog'));
    const diskChanged =
      previous && old && old.diskHash !== this.diskHash(previous.missionId, card.id);
    const changed =
      !old ||
      diskChanged ||
      external ||
      old.fingerprint !== fingerprint(card) ||
      reassigned ||
      reopened;
    const state = changed ? this.fresh(card, diskHash, old) : old;
    if (changed && old && previous) this.closeQuestion(previous.missionId, old);
    if (changed && old)
      state.history.push({
        revision: old.revision,
        actor,
        action: 'invalidated',
        at: Date.now(),
        detail: { nextRevision: state.revision, external, claimId: old.claim?.id },
      });
    state.diskHash = diskHash;
    if (changed && !state.proposers.includes(actor)) state.proposers.push(actor);
    const claim = old?.claim;
    if (
      claim &&
      (changed ||
        card.status === 'done' ||
        card.status === 'review' ||
        (card.status === 'running' && previous?.status === 'todo'))
    ) {
      const cancelled = this.cancelPending(claim);
      if (cancelled) {
        delete state.claim;
        state.paused = '委派在投递前变更，请重新送审';
        delete state.authorizedBy;
      } else if (changed) {
        // Preserve the claim until an Operator has checked what actually ran.
        state.claim = claim;
        state.paused = '已投递的委派需要核实后释放';
      }
    }
    return JSON.stringify(state);
  }

  current(missionId: string, card: KanbanCard, revision: string): Requirement {
    const state = this.get(missionId, card.id);
    if (
      state.revision !== revision ||
      state.fingerprint !== fingerprint(card) ||
      !state.diskHash ||
      state.diskHash !== this.diskHash(missionId, card.id)
    ) {
      throw new GateError('需求版本已变更，请刷新并重新审核');
    }
    return state;
  }

  reviewer(missionId: string, card: KanbanCard, state: Requirement, id: string) {
    const node = managedAgent(this.store, missionId, id);
    const dispatcher =
      this.store.readMissionYaml(missionId).scheduler?.dispatcher_node ?? 'dispatcher';
    if (
      node.nodeRole === 'dispatcher' ||
      id === dispatcher ||
      id === card.assignee_node ||
      id === state.claim?.targetNode ||
      state.proposers.includes(id)
    ) {
      throw new GateError('审核节点必须独立于提案、调度和执行节点', 403);
    }
    return sessionKey(node);
  }

  approved(missionId: string, card: KanbanCard, state: Requirement): boolean {
    if (
      !state.authorizedBy ||
      state.review?.verdict !== 'approved' ||
      !state.reviewer ||
      state.inboxId ||
      state.paused ||
      state.review.revision !== state.revision
    )
      return false;
    try {
      this.current(missionId, card, state.revision);
      return this.reviewer(missionId, card, state, state.reviewer) === state.reviewerSession;
    } catch {
      return false;
    }
  }

  eligible(missionId: string, card: KanbanCard) {
    const state = this.get(missionId, card.id);
    return !state.claim && this.approved(missionId, card, state);
  }
}
