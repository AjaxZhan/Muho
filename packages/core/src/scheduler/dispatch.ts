import { type KanbanCard, SuperAgentMentionSchema } from '@muho/shared';
import { eq } from 'drizzle-orm';
import type { DeliveryCheck, DeliveryEngine, SendMessageReceipt } from '../comm/delivery.ts';
import { superagentEntries } from '../db/schema.ts';
import type { KanbanService } from '../shared/kanban.ts';
import {
  type Claim,
  GateError,
  managedAgent,
  type Requirement,
  requirementFields,
  sessionKey,
} from '../shared/requirements.ts';
import { pendingUpdates, roundForMessage } from '../superagent/task-ledger.ts';
import type { MissionStore } from '../storage/mission-store.ts';
import type { MissionSchedulerStatus } from './kanban-scheduler.ts';
import type { RequirementReview } from './requirement-review.ts';

export interface DispatchInput {
  missionId: string;
  cardId: string;
  revision: string;
  targetNode: string;
}

type Spawn = { machine: string; workspace: string };

export class DispatchService {
  constructor(
    private readonly store: MissionStore,
    private readonly kanban: KanbanService,
    private readonly delivery: DeliveryEngine,
    private readonly review: RequirementReview,
    private readonly status: (missionId: string) => MissionSchedulerStatus,
  ) {}

  isDispatcher(missionId: string, id: string) {
    const node = this.store.getNodeRow(missionId, id);
    return (
      node?.nodeRole === 'dispatcher' ||
      id === (this.store.readMissionYaml(missionId).scheduler?.dispatcher_node ?? 'dispatcher')
    );
  }

  private checkSource(missionId: string, entryId: string) {
    const entry = this.store.db
      .select()
      .from(superagentEntries)
      .where(eq(superagentEntries.id, entryId))
      .get();
    // Focus follows the currently visible panel. Only structured mentions constrain
    // the destination across projects. The Router resolves unqualified user intent.
    const mentions = SuperAgentMentionSchema.array().parse(
      JSON.parse(entry?.metaJson ?? '{}').mentions ?? [],
    );
    if (
      entry?.role !== 'user' ||
      !entry.content.trim() ||
      (mentions.length && !mentions.some((mention) => mention.mission_id === missionId))
    ) {
      throw new GateError('需要可核实的用户委托', 403);
    }
  }

  private check(
    missionId: string,
    card: KanbanCard,
    state: Requirement,
    claim: Claim,
    spawn?: Spawn,
    phase: 'prepare' | 'dispatch' | 'resume' = 'prepare',
  ) {
    const resume = phase === 'resume';
    const preparingRework = phase === 'prepare' && !!claim.feedback && card.status === 'review';
    if (
      this.store.getMissionRow(missionId)?.status !== 'active' ||
      state.paused ||
      state.inboxId ||
      state.revision !== claim.revision ||
      card.status === 'done' ||
      (card.status === 'review' && !preparingRework) ||
      (card.assignee_node && card.assignee_node !== claim.targetNode) ||
      state.reviewer === claim.targetNode ||
      this.isDispatcher(missionId, claim.targetNode)
    ) {
      throw new GateError('当前卡片或目标节点不可派发');
    }
    const target = spawn ?? managedAgent(this.store, missionId, claim.targetNode, resume);
    if (
      'nodeRole' in target &&
      (target.nodeRole !== 'normal' || (claim.session && claim.session !== sessionKey(target)))
    )
      throw new GateError('目标会话已变更');
    const machine = 'hcMachine' in target ? target.hcMachine : target.machine;
    const workspace = 'workspacePath' in target ? target.workspacePath : target.workspace;
    if (
      (claim.spawn && (claim.spawn.machine !== machine || claim.spawn.workspace !== workspace)) ||
      (card.t_machine && machine !== card.t_machine) ||
      (card.t_workspace && workspace !== card.t_workspace)
    ) {
      throw new GateError('执行机或工作区与本版需求不一致');
    }
    if (claim.entryId) {
      if (resume && card.status !== 'running') throw new GateError('委派已结束');
      this.checkSource(missionId, claim.entryId);
      if (card.depends_on.some((id) => this.kanban.getCard(missionId, id)?.status !== 'done'))
        throw new GateError('前置任务尚未完成');
      return;
    }
    const status = this.status(missionId);
    const activeOthers = status.activeExecutionNodes.filter((id) => id !== claim.targetNode);
    if (
      !status.config.enabled ||
      !status.dispatcherExists ||
      claim.ownerSession !== sessionKey(managedAgent(this.store, missionId, claim.owner)) ||
      claim.owner !== status.config.dispatcher_node ||
      !this.kanban.requirements.approved(missionId, card, state) ||
      (!preparingRework && card.status !== (resume || claim.feedback ? 'running' : 'todo')) ||
      activeOthers.length >= status.config.max_concurrent_nodes ||
      !card.depends_on.every((id) => this.kanban.getCard(missionId, id)?.status === 'done')
    ) {
      throw new GateError('调度、审核、依赖或配额条件已改变');
    }
  }

  claim(
    input: DispatchInput,
    owner: string,
    options: { entryId?: string; spawn?: Spawn; feedback?: string } = {},
  ) {
    const { missionId, cardId, revision, targetNode } = input;
    const requirements = this.kanban.requirements;
    return this.store.db.transaction(
      () => {
        const card = this.review.card(missionId, cardId);
        const state = requirements.current(missionId, card, revision);
        if (state.claim) {
          if (
            options.entryId &&
            state.claim.entryId === options.entryId &&
            state.claim.targetNode === targetNode &&
            state.claim.revision === revision &&
            !state.paused
          )
            return state.claim;
          throw new GateError('本轮已有委派');
        }
        const claim: Claim = {
          id: crypto.randomUUID(),
          revision,
          owner,
          targetNode,
          entryId: options.entryId,
          feedback: options.feedback,
          spawn: options.spawn,
        };
        if (!options.entryId)
          claim.ownerSession = sessionKey(managedAgent(this.store, missionId, owner));
        const target = this.store.getNodeRow(missionId, targetNode);
        if (target?.deliveryHold) {
          throw new GateError('目标节点已被用户接管');
        }
        if (target && options.spawn) throw new GateError('节点已存在');
        if (target) claim.session = sessionKey(target);
        if (
          !options.entryId &&
          !options.spawn &&
          !options.feedback &&
          this.status(missionId).activeExecutionNodes.includes(targetNode)
        )
          throw new GateError('节点正在执行任务');
        this.check(missionId, card, state, claim, options.spawn);
        state.claim = claim;
        requirements.save(missionId, cardId, state, owner, 'claimed', claim);
        return claim;
      },
      { behavior: 'immediate' },
    );
  }

  cancel(missionId: string, cardId: string, claimId: string, reason: string) {
    const requirements = this.kanban.requirements;
    this.store.db.transaction(
      () => {
        if (!this.kanban.getCard(missionId, cardId)) return;
        const state = requirements.get(missionId, cardId);
        if (state.claim?.id !== claimId) return;
        if (!requirements.cancelPending(state.claim)) {
          state.paused = `请核实已投递的委派 · ${reason}`;
        } else {
          delete state.claim;
          state.paused = reason;
        }
        delete state.authorizedBy;
        requirements.save(missionId, cardId, state, 'system:scheduler', 'cancelled', {
          claimId,
          reason,
        });
      },
      { behavior: 'immediate' },
    );
  }

  deliver(
    missionId: string,
    cardId: string,
    claimId: string,
    content?: string,
  ): SendMessageReceipt {
    const requirements = this.kanban.requirements;
    return this.store.db.transaction(
      () => {
        const card = this.review.card(missionId, cardId);
        const state = requirements.get(missionId, cardId);
        const claim = state.claim;
        if (claim?.id !== claimId || state.paused) throw new GateError('委派已失效');
        if (claim.messageId) {
          if (requirements.messageStatus(claim) === 'cancelled') throw new GateError('委派已撤回');
          return {
            message_id: claim.messageId,
            status: 'queued' as const,
            delivery_mode: 'queued' as const,
          };
        }
        requirements.current(missionId, card, claim.revision);
        this.check(missionId, card, state, claim);
        const target = managedAgent(this.store, missionId, claim.targetNode);
        claim.initializing = !claim.session && !target.sessionId;
        claim.session = sessionKey(target);
        const task = claim.entryId
          ? content
          : [
              claim.feedback
                ? `[Acceptance Rework ${card.rework_count + 1} for ${cardId}]`
                : `[Kanban ${cardId}]`,
              card.title,
              `需求版本 ${state.revision}`,
              JSON.stringify(requirementFields(card)),
              state.review?.scope,
              card.acceptance_criteria,
              state.review?.acceptance,
              claim.feedback,
              `开工后用 muho kanban upsert ${cardId} --assignee ${claim.targetNode} --status running 回填进展。`,
            ]
              .filter(Boolean)
              .join('\n');
        if (!task?.trim()) throw new GateError('缺少用户委托内容');
        const receipt = this.delivery.enqueueMessage({
          missionId,
          fromNode: claim.owner,
          toNode: claim.targetNode,
          content: task,
          kind: claim.feedback ? 'review' : 'task',
          expectsReply: !claim.entryId,
          check: { kind: 'dispatch', cardId, claimId },
        });
        claim.messageId = receipt.message_id;
        requirements.save(missionId, cardId, state, claim.owner, 'dispatched', claim);
        return receipt;
      },
      { behavior: 'immediate' },
    );
  }

  private hasLinkedWork(missionId: string, node: string) {
    return this.kanban
      .listCards(missionId)
      .some(
        (c) =>
          (c.assignee_node === node && c.status === 'running') ||
          this.kanban.requirements.get(missionId, c.id).claim?.targetNode === node,
      );
  }

  validate(msg: {
    missionId: string;
    id: string;
    fromNode: string;
    toNode: string;
    check?: DeliveryCheck;
  }) {
    const { missionId, fromNode, toNode, check } = msg;
    try {
      if (!check) {
        if (['system:scheduler', 'system:requirements', 'system:recovery'].includes(fromNode))
          return false;
        return (
          !this.store.getNodeRow(missionId, fromNode) || !this.isDispatcher(missionId, fromNode)
        );
      }
      if (check.kind === 'manual_resume') {
        const node = this.store.getNodeRow(missionId, toNode);
        return (
          !!node &&
          sessionKey(node) === check.session &&
          !this.hasLinkedWork(missionId, toNode) &&
          !this.store.readMissionYaml(missionId).scheduler?.enabled
        );
      }
      if (check.kind === 'wake') {
        const status = this.status(missionId);
        return (
          status.config.enabled &&
          status.dispatcherExists &&
          status.availableSlots > 0 &&
          status.config.dispatcher_node === toNode &&
          sessionKey(managedAgent(this.store, missionId, toNode)) === check.session &&
          (!check.upstream || this.kanban.getCard(missionId, check.upstream)?.status === 'done') &&
          check.cards.every(
            (c) =>
              status.readyTodoCards.some((card) => card.id === c.id) &&
              this.kanban.requirements.get(missionId, c.id).revision === c.revision,
          )
        );
      }
      const card = this.review.card(missionId, check.cardId);
      const requirements = this.kanban.requirements;
      if (check.kind === 'review') {
        return this.review.validRequest(
          missionId,
          card,
          requirements.current(missionId, card, check.revision),
          toNode,
          check.request,
        );
      }
      const state = requirements.get(missionId, card.id);
      const claim = state.claim;
      if (
        claim?.id !== check.claimId ||
        claim.targetNode !== toNode ||
        (check.kind === 'dispatch' && (claim.messageId !== msg.id || claim.owner !== fromNode)) ||
        (check.kind === 'resume' && requirements.messageStatus(claim) !== 'delivered')
      )
        return false;
      requirements.current(missionId, card, claim.revision);
      if (claim.initializing) {
        const target = managedAgent(this.store, missionId, toNode);
        if (claim.session !== sessionKey({ ...target, sessionId: null })) return false;
        claim.session = sessionKey(target);
        delete claim.initializing;
        requirements.save(missionId, card.id, state, 'system:scheduler', 'session_bound', {
          claimId: claim.id,
        });
      }
      this.check(missionId, card, state, claim, undefined, check.kind);
      const round = roundForMessage(this.store, claim.messageId ?? null);
      if (round) {
        if (round.phase !== 'sent' || round.claimId !== claim.id) return false;
        if (pendingUpdates(this.store, round).length) return 'defer' as const;
      }
      return true;
    } catch (error) {
      if (check?.kind === 'dispatch') {
        this.cancel(
          missionId,
          check.cardId,
          check.claimId,
          error instanceof Error ? error.message : '投递复核失败',
        );
      }
      return false;
    }
  }
}
