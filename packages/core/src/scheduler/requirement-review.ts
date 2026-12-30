import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { KanbanCard } from '@muho/shared';
import type { DeliveryEngine } from '../comm/delivery.ts';
import type { SubscriptionAndInboxService } from '../comm/subscriptions.ts';
import type { KanbanService } from '../shared/kanban.ts';
import {
  GateError,
  type OperatorInput,
  type Requirement,
  requirementFields,
  type ReviewInput,
  sessionKey,
} from '../shared/requirements.ts';
import { type MissionStore, sha256Hex } from '../storage/mission-store.ts';

export interface RequirementDescribeContext {
  requirementsByCardId?: Map<string, Requirement>;
  nodeById?: Map<string, ReturnType<MissionStore['listNodeRows']>[number]>;
  dispatcherNodeId?: string;
  messageStatusById?: Map<string, string | undefined>;
}

function cardFingerprint(card: KanbanCard): string {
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

function cardDiskHash(store: MissionStore, missionId: string, id: string): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) return '';
  const path = join(store.missionSharedDir(missionId), 'kanban', 'cards', `${id}.yaml`);
  try {
    return sha256Hex(readFileSync(path));
  } catch {
    return '';
  }
}

export class RequirementReview {
  constructor(
    private readonly store: MissionStore,
    private readonly kanban: KanbanService,
    private readonly delivery: DeliveryEngine,
    private readonly subs: SubscriptionAndInboxService,
  ) {
    subs.onRequirementAnswer = (missionId, id, inboxId, answer) =>
      this.answer(missionId, id, inboxId, answer);
  }

  card(missionId: string, id: string) {
    const card = this.kanban.getCard(missionId, id);
    if (!card) throw new GateError(`找不到卡片 · ${id}`);
    return card;
  }

  describe(missionId: string, card: KanbanCard, context?: RequirementDescribeContext) {
    const state =
      context?.requirementsByCardId?.get(card.id) ??
      this.kanban.requirements.get(missionId, card.id);
    const {
      revision,
      reviewer,
      request,
      review,
      inboxId,
      answer,
      authorizedBy,
      claim,
      paused,
      proposers,
      history,
    } = state;

    let reviewerLookup: { ok: true; session: string } | { ok: false } | null = null;
    const getReviewerSession = (reviewerId: string) => {
      if (!reviewerLookup) {
        try {
          let session: string;
          if (context?.nodeById && context.dispatcherNodeId !== undefined) {
            const node = context.nodeById.get(reviewerId);
            if (
              !node?.client ||
              node.ownership !== 'managed' ||
              node.reconcileState !== 'synced' ||
              !node.hcAddress ||
              node.hcStatus === 'error' ||
              node.hcStatus === 'stopped'
            ) {
              throw new GateError(`需要在线的受管 Agent Node · ${reviewerId}`, 403);
            }
            if (
              node.nodeRole === 'dispatcher' ||
              reviewerId === context.dispatcherNodeId ||
              reviewerId === card.assignee_node ||
              reviewerId === state.claim?.targetNode ||
              state.proposers.includes(reviewerId)
            ) {
              throw new GateError('审核节点必须独立于提案、调度和执行节点', 403);
            }
            session = sessionKey(node);
          } else {
            session = this.kanban.requirements.reviewer(missionId, card, state, reviewerId);
          }
          reviewerLookup = { ok: true, session };
        } catch {
          reviewerLookup = { ok: false };
        }
      }
      return reviewerLookup;
    };

    let approved = false;
    if (
      state.authorizedBy &&
      state.review?.verdict === 'approved' &&
      state.reviewer &&
      !state.inboxId &&
      !state.paused &&
      state.review.revision === state.revision
    ) {
      if (context) {
        if (
          state.fingerprint === cardFingerprint(card) &&
          Boolean(state.diskHash) &&
          state.diskHash === cardDiskHash(this.store, missionId, card.id)
        ) {
          const lookedUp = getReviewerSession(state.reviewer);
          approved = lookedUp.ok && lookedUp.session === state.reviewerSession;
        }
      } else {
        approved = this.kanban.requirements.approved(missionId, card, state);
      }
    }

    let reason = paused;
    const deliveryStatus = claim
      ? claim.messageId && context?.messageStatusById?.has(claim.messageId)
        ? context.messageStatusById.get(claim.messageId)
        : this.kanban.requirements.messageStatus(claim)
      : undefined;
    if (deliveryStatus === 'unconfirmed') reason = '投递结果待核实';
    if (deliveryStatus === 'cancelled') reason = '委派已取消，请核实后释放';
    if (!reason && reviewer) {
      const lookedUp = getReviewerSession(reviewer);
      if (!lookedUp.ok) {
        reason = '审核节点不可用，请重新指定';
      } else if (state.reviewerSession !== lookedUp.session) {
        reason = '审核会话已变化，请重新送审';
      }
    }
    return {
      revision,
      reviewer,
      request,
      review,
      inboxId,
      answer,
      authorizedBy,
      claim,
      deliveryStatus,
      reason,
      approved,
      proposers,
      history,
    };
  }

  validRequest(
    missionId: string,
    card: KanbanCard,
    state: Requirement,
    actor: string,
    request: string,
  ) {
    return (
      state.reviewer === actor &&
      request === state.request &&
      !state.review &&
      !state.paused &&
      state.reviewerSession === this.kanban.requirements.reviewer(missionId, card, state, actor)
    );
  }

  private notify(missionId: string, card: KanbanCard, state: Requirement) {
    if (!state.reviewer || !state.request) throw new GateError('缺少审核节点');
    const command = `muho kanban review ${card.id} --revision ${state.revision} --request ${state.request} --verdict approved --evidence "依据" --scope "范围、约束和工作区" --acceptance "验收方法"`;
    return this.delivery.enqueueMessage({
      missionId,
      fromNode: 'system:requirements',
      toNode: state.reviewer,
      kind: 'review',
      relation: 'system',
      expectsReply: false,
      check: { kind: 'review', cardId: card.id, revision: state.revision, request: state.request },
      content: [
        '独立需求审核 · 只读核实原始需求、已有实现、重复工作、依赖和授权范围。请勿执行开发或修改卡片。',
        JSON.stringify(card),
        state.answer ? `用户答复 · ${state.answer}` : '',
        '将结论提交回本卡，审核通过后由用户确认本版。',
        command,
        '信息不足用 needs_info，驳回用 rejected，需要用户决定用 needs_human 并附 --question，由 Server 发起一次 ask-human。',
      ]
        .filter(Boolean)
        .join('\n'),
    }).message_id;
  }

  operate(missionId: string, id: string, input: OperatorInput) {
    const requirements = this.kanban.requirements;
    return this.store.db.transaction(
      () => {
        const card = this.card(missionId, id);
        const state = requirements.current(missionId, card, input.revision);
        if (input.action === 'release') {
          if (
            !state.claim ||
            state.claim.id !== input.claimId ||
            requirements.messageStatus(state.claim) === 'delivering'
          )
            throw new GateError('请核实当前委派');
          requirements.cancelPending(state.claim);
          delete state.claim;
          delete state.authorizedBy;
          state.paused = '已结束旧委派，请重新送审';
        } else if (input.action === 'withdraw') {
          if (state.claim && requirements.cancelPending(state.claim)) delete state.claim;
          delete state.authorizedBy;
          requirements.closeQuestion(missionId, state);
          state.paused = '已撤回';
        } else if (input.action === 'request') {
          if (state.claim) throw new GateError('请先核实并结束旧委派');
          state.reviewerSession = requirements.reviewer(missionId, card, state, input.reviewer);
          state.reviewer = input.reviewer;
          state.request = crypto.randomUUID();
          delete state.review;
          requirements.closeQuestion(missionId, state);
          delete state.answer;
          delete state.authorizedBy;
          delete state.paused;
          this.notify(missionId, card, state);
        } else {
          if (state.claim || state.request !== input.request || state.authorizedBy)
            throw new GateError('请刷新当前审核记录');
          state.authorizedBy = 'user:web';
          if (!requirements.approved(missionId, card, state))
            throw new GateError('本版需要独立审核通过');
        }
        requirements.save(missionId, id, state, 'user:web', input.action, {
          ...input,
          request: state.request,
        });
        return this.describe(missionId, card);
      },
      { behavior: 'immediate' },
    );
  }

  submit(missionId: string, actor: string, input: ReviewInput) {
    const requirements = this.kanban.requirements;
    return this.store.db.transaction(
      () => {
        const card = this.card(missionId, input.id);
        const state = requirements.current(missionId, card, input.revision);
        if (!this.validRequest(missionId, card, state, actor, input.request)) {
          throw new GateError('仅当前指定审核会话可以提交本次结论', 403);
        }
        if (input.verdict === 'approved' && (!input.scope || !input.acceptance || input.question)) {
          throw new GateError('通过须给出明确范围、验收条件并解决未决问题');
        }
        state.review = input;
        if (input.verdict === 'needs_human') {
          if (!input.question) throw new GateError('请提供具体问题');
          state.inboxId = this.subs.createInboxItem({
            missionId,
            nodeId: actor,
            requirementCardId: card.id,
            kind: 'need_human',
            title: `需求审核 · ${card.id} · ${card.title}`,
            summary: [input.evidence, input.scope, input.acceptance, `需求版本 ${state.revision}`]
              .filter(Boolean)
              .join('\n'),
            question: input.question,
          }).id;
        }
        requirements.save(missionId, card.id, state, actor, 'reviewed', {
          ...input,
          inboxId: state.inboxId,
        });
        return this.describe(missionId, card);
      },
      { behavior: 'immediate' },
    );
  }

  private answer(missionId: string, id: string, inboxId: string, answer: string) {
    // resolveInboxItem owns the transaction for the answer and the next review request.
    const card = this.kanban.getCard(missionId, id);
    if (!card) return;
    const state = this.kanban.requirements.get(missionId, id);
    if (state.inboxId !== inboxId || state.paused || !state.reviewer) return;
    this.kanban.requirements.current(missionId, card, state.revision);
    if (
      this.kanban.requirements.reviewer(missionId, card, state, state.reviewer) !==
      state.reviewerSession
    ) {
      throw new GateError('审核会话已变更，请重新送审');
    }
    state.answer = answer;
    state.request = crypto.randomUUID();
    delete state.inboxId;
    delete state.review;
    this.kanban.requirements.save(missionId, id, state, 'user:web', 'answered', {
      inboxId,
      answer,
    });
    return this.notify(missionId, card, state);
  }
}
