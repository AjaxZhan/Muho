import { existsSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import type { HcClient } from '@muho/hc-client';
import {
  HarnessClientSchema,
  type KanbanCard,
  MissionFileSchema,
  type NodeConfig,
  NodeConfigSchema,
  type SuperAgentEntry,
  SuperAgentMentionSchema,
} from '@muho/shared';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { DeliveryEngine } from '../comm/delivery.ts';
import {
  messages,
  pendingRefs,
  superagentPrompts,
  superagentTracks,
  taskRounds,
} from '../db/schema.ts';
import type { KanbanSchedulerService } from '../scheduler/kanban-scheduler.ts';
import type { KanbanService } from '../shared/kanban.ts';
import { type Claim, GateError, sessionKey } from '../shared/requirements.ts';
import { type MissionStore, sha256Hex } from '../storage/mission-store.ts';
import { redactSecrets } from '../storage/redact.ts';
import type { RestorePlanResult, SessionArchiveService } from '../storage/session-archive.ts';
import type { SuperAgentService } from './superagent-service.ts';
import {
  answerCovered,
  currentRound,
  pendingReferences,
  pendingUpdates,
  type Round,
  roundForMessage,
} from './task-ledger.ts';
import { sameSession, TaskSelector } from './task-selection.ts';

const text = z.string().trim().min(1);
const actor = 'operator:superagent';
const routeInput = z
  .object({
    entryId: text,
    goal: text,
    acceptance: text,
    key: text.default('main'),
    missionId: text.optional(),
    project: text.optional(),
    cardId: text.optional(),
    nodeId: text.optional(),
    preferredNode: text.optional(),
    client: HarnessClientSchema.optional(),
    machine: text.optional(),
    workspace: text.optional(),
    write: z.boolean().default(false),
    fresh: z.boolean().default(false),
    separate: z.boolean().default(false),
    artifacts: z.array(text).optional(),
    dependsOn: z.array(text).optional(),
  })
  .strict();
export type Route = z.infer<typeof routeInput>;
const resultInput = z
  .object({
    roundId: text,
    conclusion: text,
    evidence: text,
    coveredEntryIds: z.array(text).optional(),
  })
  .strict();
const returnInput = z.object({ id: text, claimId: text, reason: text }).strict();
export interface Runtime {
  store: MissionStore;
  hc: HcClient;
  kanban: KanbanService;
  delivery: DeliveryEngine;
  scheduler: KanbanSchedulerService;
  archives: SessionArchiveService;
  superagent: SuperAgentService;
  launch: (missionId: string, node: NodeConfig, restore?: RestorePlanResult) => Promise<void>;
  changed: (missionId: string) => void;
}

function availableFile(store: MissionStore, missionId: string, file: string) {
  try {
    const root = realpathSync(store.missionSharedDir(missionId));
    const path = realpathSync(join(root, file.replace(/^shared\//, '')));
    const rel = relative(root, path);
    return !rel.startsWith('..') && !isAbsolute(rel) && statSync(path).isFile();
  } catch {
    return false;
  }
}

export class TaskRoutingService {
  private readonly store: MissionStore;
  private readonly router: SuperAgentService;
  private readonly board: KanbanService;
  private readonly selector: TaskSelector;
  private readonly routing = new Map<string, Promise<Round>>();

  constructor(private runtime: Runtime) {
    this.store = runtime.store;
    this.selector = new TaskSelector(runtime);
    this.router = runtime.superagent;
    this.board = runtime.kanban;
  }

  private read(id: string) {
    const round = this.store.db.select().from(taskRounds).where(eq(taskRounds.id, id)).get();
    if (!round) throw new GateError('未找到执行轮次');
    return round;
  }

  private source(entryId: string, missionId?: string, cardId?: string) {
    const input = this.router.getEntry(entryId);
    const prompt = this.store.db
      .select()
      .from(superagentPrompts)
      .where(eq(superagentPrompts.entryId, entryId))
      .get();
    const returned = missionId && cardId ? currentRound(this.store, missionId, cardId) : undefined;
    const retryReturn =
      returned?.phase === 'returned' &&
      returned.originIds[0] === entryId &&
      this.router.toolOrigins([entryId]).length === 1;
    if (
      input?.role !== 'user' ||
      !input.content.trim() ||
      !prompt ||
      (!retryReturn && !['active', 'sending'].includes(prompt.status)) ||
      prompt.source === 'callback'
    ) {
      throw new GateError('需要当前 Router 批次的用户委托', 403);
    }
    return input;
  }

  private latest() {
    const seen = new Set<string>();
    return this.store.db
      .select()
      .from(taskRounds)
      .orderBy(desc(taskRounds.createdAt))
      .all()
      .filter((round) => {
        const key = JSON.stringify([round.missionId, round.cardId]);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  }

  private project(input: Route, source: SuperAgentEntry, actionKey: string) {
    const ref = this.store.db
      .select()
      .from(pendingRefs)
      .where(eq(pendingRefs.entryId, input.entryId))
      .get();
    const referenced = ref?.roundId ? this.read(ref.roundId) : undefined;
    const matches =
      !ref || input.separate
        ? []
        : this.latest().filter((round) =>
            referenced
              ? referenced.missionId === round.missionId && referenced.cardId === round.cardId
              : ref.originIds.some((id) => round.originIds.includes(id)),
          );
    const target = matches.filter(
      (round) =>
        (!input.cardId || input.cardId === round.cardId) &&
        (!input.missionId || input.missionId === round.missionId),
    );
    if (matches.length && (target.length !== 1 || input.project))
      throw new GateError('请确认引用任务及所属项目');
    const mentions = SuperAgentMentionSchema.array().parse(source.meta.mentions ?? []);
    const explicit = [...new Set(mentions.map((m) => m.mission_id))];
    if (input.project && (input.missionId || input.cardId || explicit.length))
      throw new GateError('新建项目与指定目标冲突');
    const missionId = input.project
      ? 'project-' + actionKey.slice(0, 12)
      : (input.missionId ??
        target[0]?.missionId ??
        (explicit.length === 1 ? explicit[0] : undefined));
    if (!missionId || (explicit.length && !explicit.includes(missionId)))
      throw new GateError('请明确目标 Mission');
    const named = mentions.filter((m) => m.mission_id === missionId && m.node_id);
    if (
      named.length &&
      !(input.nodeId ? named.some((m) => m.node_id === input.nodeId) : named.length === 1)
    )
      throw new GateError('请核对点名节点');
    const nodeId = input.nodeId ?? named[0]?.node_id ?? undefined;
    if (nodeId && input.fresh) throw new GateError('请确认点名执行或启用新会话');
    if (
      input.project &&
      this.store.getMissionRow(missionId) &&
      this.store.getMissionRow(missionId)?.name !== input.project
    )
      throw new GateError('本次委托已创建其他项目');
    if (input.project && !this.store.getMissionRow(missionId)) {
      if (
        this.store.listMissions().some((row) => row.name === input.project) ||
        existsSync(this.store.missionYamlPath(missionId))
      )
        throw new GateError('已有同名项目，请确认目标');
      this.store.createMission(
        MissionFileSchema.parse({
          version: 1,
          mission: { id: missionId, name: input.project, background: input.goal },
          nodes: [],
        }),
      );
      this.board.ensureKanbanLayout(missionId);
      this.store.appendEvent({
        missionId,
        actorNode: actor,
        kind: 'mission.created',
        payload: { entryId: input.entryId, name: input.project },
      });
      this.runtime.changed(missionId);
    }
    if (this.store.getMissionRow(missionId)?.status !== 'active')
      throw new GateError('需要活动的 Mission');
    const cardId = input.cardId ?? target[0]?.cardId;
    const card = cardId ? this.board.getCard(missionId, cardId) : null;
    if (cardId && !card) throw new GateError('未找到指定卡片');
    const previous = card ? currentRound(this.store, missionId, card.id) : undefined;
    if (
      previous &&
      previous.originIds.includes(input.entryId) &&
      previous.phase !== 'returned' &&
      !(previous.phase === 'cancelled' && !previous.messageId)
    )
      throw new GateError('同一任务已处理此输入');
    if (input.dependsOn && card && !card.depends_on.every((id) => input.dependsOn?.includes(id)))
      throw new GateError('请先核实原卡依赖');
    const dependencies = input.dependsOn ?? card?.depends_on ?? [];
    if (dependencies.some((id) => this.board.getCard(missionId, id)?.status !== 'done'))
      throw new GateError('前置任务尚未完成');
    return { missionId, card, previous, nodeId };
  }

  private prepare(
    input: Route,
    source: SuperAgentEntry,
    actionKey: string,
    requestHash: string,
    missionId: string,
    card: KanbanCard | null,
    previous: Round | undefined,
    choice: Awaited<ReturnType<TaskSelector['select']>>,
  ) {
    const { targetNode, machine, workspace, selected, restore, reason } = choice;
    const { scheduler } = this.runtime;
    const updating = previous?.phase === 'sent' || previous?.phase === 'returned';
    const acceptance =
      updating && !input.acceptance.includes(previous.selection.acceptance)
        ? previous.selection.acceptance + '\n' + input.acceptance
        : input.acceptance;
    const required = [
      ...new Set([...(updating ? previous.selection.required : []), ...(input.artifacts ?? [])]),
    ];
    const reference =
      !input.separate && !previous && source.reply_to_id
        ? this.router.getEntry(source.reply_to_id)
        : null;
    const prior = !reference
      ? []
      : this.store.db
          .select()
          .from(superagentTracks)
          .where(eq(superagentTracks.missionId, missionId))
          .all()
          .filter(
            (track) =>
              (reference.linked_message_id &&
                track.linkedMessageId === reference.linked_message_id) ||
              track.originEntryIds?.includes(reference.id),
          );
    const priorMessages = prior.flatMap((track) =>
      track.linkedMessageId ? [track.linkedMessageId] : [],
    );
    const originIds = [
      ...new Set([
        input.entryId,
        ...(previous?.originIds ?? []),
        ...prior.flatMap((track) => track.originEntryIds ?? []),
      ]),
    ];
    const write = input.write || !!(updating && previous.selection.write);
    const roundId = crypto.randomUUID();
    const newRound = (current: KanbanCard, claim: Claim) => {
      this.store.db
        .insert(taskRounds)
        .values({
          id: roundId,
          missionId,
          cardId: current.id,
          revision: claim.revision,
          claimId: claim.id,
          actionKey,
          requestHash,
          originIds,
          targetNode: claim.targetNode,
          phase: 'preparing',
          createdAt: Math.max(Date.now(), (previous?.createdAt ?? 0) + 1),
          selection: {
            goal: input.goal,
            acceptance,
            reason,
            machine,
            workspace,
            required,
            write,
            priorMessages,
            archiveId: restore?.archive.archive_id,
            sessionId: selected?.sessionId,
            address: selected?.hcAddress,
            effectivePath: selected?.effectiveWorkspacePath ?? workspace,
          },
        })
        .run();
    };
    return this.board
      .upsertCard(
        missionId,
        {
          id: card?.id,
          expectedVersion: card?.version ?? 0,
          actorNode: actor,
          title: input.goal,
          acceptance_criteria: acceptance,
          depends_on: input.dependsOn,
          t_machine: machine,
          t_workspace: workspace,
          assignee_node: targetNode,
          status: 'running',
        },
        () => {
          this.source(source.id, missionId, card?.id);
          if (selected) {
            const live = this.store.getNodeRow(missionId, targetNode);
            if (!live || live.deliveryHold || sessionKey(selected) !== sessionKey(live))
              throw new GateError('执行会话已变化');
            if (
              !input.nodeId &&
              previous?.targetNode !== targetNode &&
              this.selector.busy(live, card?.id)
            )
              throw new GateError('节点已被认领');
          }
          if (!card) return;
          const state = this.board.requirements.get(missionId, card.id);
          this.board.requirements.current(missionId, card, state.revision);
          if (
            previous?.phase === 'returned' &&
            input.entryId === previous.originIds[0] &&
            (input.goal !== previous.selection.goal ||
              input.acceptance !== previous.selection.acceptance ||
              machine !== previous.selection.machine ||
              workspace !== previous.selection.workspace)
          )
            throw new GateError('退回重派须沿用原始范围');
          if (state.inboxId || state.paused || previous?.phase === 'preparing')
            throw new GateError('请先核实卡片未决事项');
          if (previous?.phase === 'sent' && state.claim?.id !== previous.claimId)
            throw new GateError('原委派已被撤回或更改');
          if (state.claim) {
            if (!previous || state.claim.id !== previous.claimId || !updating)
              throw new GateError('本轮已有委派');
            const status = this.board.requirements.messageStatus(state.claim);
            if (status === 'delivered') {
              if (
                targetNode !== previous.targetNode &&
                previous.selection.receipt &&
                this.router.getEntry(previous.selection.receipt)?.meta.status !== 'completed'
              )
                throw new GateError('更换执行者前请先核实原委派');
              const old = this.store.getNodeRow(missionId, previous.targetNode);
              if (
                old?.deliveryHold ||
                (old && !sameSession(previous, old)) ||
                (old && old.id !== targetNode && !['idle', 'done'].includes(old.hcStatus ?? ''))
              )
                throw new GateError('请先核验原执行者的实际进展');
            } else if (!this.board.requirements.cancelPending(state.claim))
              throw new GateError('请先核实旧投递');
            delete state.claim;
            delete state.authorizedBy;
            this.board.requirements.save(missionId, card.id, state, actor, 'superseded', {
              roundId,
              entryId: input.entryId,
            });
          }
          if (previous?.phase === 'sent')
            this.store.db
              .update(taskRounds)
              .set({ phase: 'superseded' })
              .where(eq(taskRounds.id, previous.id))
              .run();
        },
        (current) => {
          const revision = this.board.requirements.get(missionId, current.id).revision;
          const claim = scheduler.claimDirect({
            missionId,
            cardId: current.id,
            revision,
            entryId: input.entryId,
            targetNode,
            spawn: selected ? undefined : { machine, workspace },
          });
          newRound(current, claim);
        },
      )
      .then(() => this.read(roundId));
  }

  private send(round: Round, previous?: Round, restore?: RestorePlanResult, memory = '') {
    const { missionId, cardId, claimId, targetNode, originIds, selection } = round;
    const node = this.store.getNodeRow(missionId, targetNode);
    if (
      node &&
      selection.write &&
      this.selector.writeConflict(
        node.hcMachine,
        node.effectiveWorkspacePath ?? node.workspacePath,
        node,
      )
    )
      throw new GateError('工作目录已被占用');
    if (!node || node.deliveryHold || (selection.address && !sameSession(round, node)))
      throw new GateError('请核对执行会话或先交回任务');
    const content = [
      '[' + cardId + '] ' + selection.goal,
      '验收要求：' + selection.acceptance,
      selection.required.length && '约定文件：' + selection.required.join(', '),
      previous && '上轮目标：' + previous.selection.goal,
      previous?.result &&
        '上轮记录：' + previous.result.conclusion + ' ' + previous.result.evidence,
      restore?.bootstrapPrompt,
      memory,
      '请示时在标题注明卡号。完成后报告结论、覆盖范围和验证依据，使用 muho kanban upsert ' +
        cardId +
        ' --status review。误派时停止并执行 muho kanban return ' +
        cardId +
        ' --claim ' +
        claimId +
        ' --reason "原因及已执行操作"。',
    ]
      .filter(Boolean)
      .join('\n');
    const registration = this.store.db.transaction(
      () => {
        if (this.read(round.id).phase !== 'preparing') throw new GateError('委派已失效');
        const receipt = this.runtime.scheduler.deliverClaim(missionId, cardId, claimId, content);
        const messageId = receipt.message_id;
        const targetTurn = this.message(messageId)?.targetTurn;
        const linked = this.router.insertDelegation({
          missionId,
          nodeId: targetNode,
          messageId,
          status: this.message(messageId)?.status ?? receipt.status,
          deliveryMode: receipt.delivery_mode,
          baselineTurn: targetTurn != null ? Math.max(0, targetTurn - 1) : undefined,
          originEntryIds: originIds,
          actionKey: 'round:' + round.id,
          requestHash: round.requestHash,
          roundId: round.id,
          cardId,
          content: this.runtime.delivery.getMessageBody(messageId) ?? content,
        });
        this.store.db
          .update(taskRounds)
          .set({
            messageId,
            phase: 'sent',
            selection: {
              ...selection,
              address: node.hcAddress,
              sessionId: node.sessionId,
              effectivePath: node.effectiveWorkspacePath ?? node.workspacePath,
              receipt: linked.entry.id,
              trackId: linked.track.id,
            },
          })
          .where(eq(taskRounds.id, round.id))
          .run();
        this.router.coverTaskInput(originIds[0]!);
        return linked;
      },
      { behavior: 'immediate' },
    );
    this.router.publishEntry(registration.entry);
    const targetTurn = this.message(registration.track.linked_message_id)?.targetTurn;
    if (
      targetTurn &&
      node.lastTurn >= targetTurn &&
      ['idle', 'done'].includes(node.hcStatus ?? '')
    ) {
      this.router.onMissionNodeSettled({
        missionId,
        nodeId: targetNode,
        turn: node.lastTurn,
        reason: 'turn_completed',
      });
    }
    this.runtime.changed(missionId);
    return this.read(round.id);
  }

  private joinClaim(
    input: Route,
    missionId: string,
    card: KanbanCard,
    actionKey: string,
    requestHash: string,
  ) {
    const state = this.board.requirements.get(missionId, card.id);
    const claim = state.claim;
    if (!claim) return;
    const nodeId = input.nodeId;
    if (
      claim.entryId ||
      state.paused ||
      claim.revision !== state.revision ||
      (input.machine && input.machine !== card.t_machine) ||
      (input.workspace && input.workspace !== card.t_workspace) ||
      (nodeId && nodeId !== claim.targetNode) ||
      input.goal !== card.title ||
      input.acceptance !== card.acceptance_criteria ||
      !claim.messageId
    )
      throw new GateError('已有委派，请核对本轮执行范围');
    const node = this.store.getNodeRow(missionId, claim.targetNode);
    if (!node || node.deliveryHold || sessionKey(node) !== claim.session)
      throw new GateError('目标会话已变更');
    this.board.requirements.current(missionId, card, claim.revision);
    if (this.board.requirements.messageStatus(claim) === 'cancelled')
      throw new GateError('原委派已撤回');
    const existingMessage = this.message(claim.messageId);
    if (!existingMessage || ['unconfirmed', 'delivering'].includes(existingMessage.status))
      throw new GateError('当前投递结果待核实');
    if (
      input.write &&
      this.selector.writeConflict(
        node.hcMachine,
        node.effectiveWorkspacePath ?? node.workspacePath,
        node,
      )
    )
      throw new GateError('请先核实原委派工作区');
    const round = this.store.db
      .insert(taskRounds)
      .values({
        id: crypto.randomUUID(),
        missionId,
        cardId: card.id,
        revision: state.revision,
        claimId: claim.id,
        actionKey,
        requestHash,
        originIds: [input.entryId],
        targetNode: claim.targetNode,
        selection: {
          goal: input.goal,
          acceptance: input.acceptance,
          reason: '关联已有调度委派',
          write: input.write,
          machine: node.hcMachine,
          workspace: node.workspacePath,
          address: node.hcAddress,
          sessionId: node.sessionId,
          effectivePath: node.effectiveWorkspacePath ?? node.workspacePath,
          required: input.artifacts ?? [],
        },
        phase: 'preparing',
        createdAt: Date.now(),
      })
      .returning()
      .get();
    try {
      return this.send(round);
    } catch (error) {
      if (this.read(round.id).phase === 'preparing')
        this.store.db.delete(taskRounds).where(eq(taskRounds.id, round.id)).run();
      throw error;
    }
  }

  private async execute(input: Route, actionKey: string, requestHash: string) {
    const replay = this.store.db
      .select()
      .from(taskRounds)
      .where(eq(taskRounds.actionKey, actionKey))
      .get();
    if (replay) {
      if (replay.requestHash !== requestHash) throw new GateError('重试内容与原委托不一致');
      if (replay.phase !== 'preparing') return replay;
      const existing = this.store.getNodeRow(replay.missionId, replay.targetNode);
      if (!sameSession(replay, existing)) throw new GateError('建点状态待核实，请检查后撤回');
      const previous = this.store.db
        .select()
        .from(taskRounds)
        .where(
          and(eq(taskRounds.missionId, replay.missionId), eq(taskRounds.cardId, replay.cardId)),
        )
        .orderBy(desc(taskRounds.createdAt))
        .offset(1)
        .limit(1)
        .get();
      const memory = await this.router.memory?.recall(replay.originIds, replay.selection.goal, replay.missionId);
      return this.send(replay, previous, undefined, memory);
    }
    const source = this.source(input.entryId, input.missionId, input.cardId);
    const { missionId, card, previous, nodeId } = this.project(input, source, actionKey);
    if (
      previous?.phase === 'returned' &&
      previous.originIds[0] === input.entryId &&
      nodeId === previous.targetNode
    )
      throw new GateError('用户点名的任务已退回，请先确认改派');
    input.nodeId = nodeId;
    if (card && !previous) {
      const joined = this.joinClaim(input, missionId, card, actionKey, requestHash);
      if (joined) return joined;
    }
    const choice = await this.selector.select(input, missionId, card, previous);
    // Terminal inspection can yield to the Dispatcher. Recheck ownership before mutating the card.
    if (card && !previous) {
      const joined = this.joinClaim(input, missionId, card, actionKey, requestHash);
      if (joined) return joined;
    }
    const { selected, machine, workspace, targetNode, restore } = choice;
    if (!selected && !isAbsolute(workspace) && !workspace.startsWith('~/'))
      throw new GateError('请提供明确的工作区绝对路径');
    const conflict =
      (input.write || previous?.selection.write) &&
      this.selector.writeConflict(machine, selected?.effectiveWorkspacePath ?? workspace, selected);
    if (conflict && (selected || restore))
      throw new GateError('已有任务占用工作目录，请串行或指定独立工作区');
    const node = selected
      ? undefined
      : (restore?.node ??
        NodeConfigSchema.parse({
          id: targetNode,
          parent: null,
          lifecycle: 'ephemeral',
          description: input.goal,
          hc: { machine, space: missionId, tag: targetNode, address: null },
          workspace: { path: workspace, isolation: conflict ? 'git-worktree' : 'none' },
          agent: {
            client: input.client ?? this.router.getConfig().client,
            session_id: null,
            role: input.goal,
          },
        }));
    const round = await this.prepare(
      input,
      source,
      actionKey,
      requestHash,
      missionId,
      card,
      previous,
      choice,
    );
    if (previous?.messageId && this.message(previous.messageId)?.status === 'cancelled')
      this.router.onDeliveryStatusUpdate({
        missionId,
        toNode: previous.targetNode,
        messageIds: [previous.messageId],
        status: 'cancelled',
      });
    try {
      if (node) await this.runtime.launch(missionId, node, restore);
      const memory = await this.router.memory?.recall(round.originIds, input.goal, missionId);
      return this.send(round, previous, restore, memory);
    } catch (error) {
      if (this.read(round.id).phase === 'preparing') await this.cancel(round.id);
      throw error;
    }
  }

  async route(body: unknown) {
    const input = routeInput.parse(body);
    if (input.workspace && !isAbsolute(input.workspace) && !input.workspace.startsWith('~/'))
      throw new GateError('请提供工作区绝对路径');
    input.goal = redactSecrets(input.goal);
    input.acceptance = redactSecrets(input.acceptance);
    const actionKey = sha256Hex(JSON.stringify([input.entryId, input.key]));
    const requestHash = sha256Hex(JSON.stringify(input));
    let pending = this.routing.get(actionKey);
    if (!pending) {
      pending = this.execute(input, actionKey, requestHash).finally(() =>
        this.routing.delete(actionKey),
      );
      this.routing.set(actionKey, pending);
    }
    const round = await pending;
    if (round.requestHash !== requestHash) throw new GateError('同一动作键对应不同请求');
    return this.view(round);
  }

  private message(messageId: string | null) {
    return messageId
      ? this.store.db.select().from(messages).where(eq(messages.id, messageId)).get()
      : undefined;
  }

  private view(round: Round, refs = pendingReferences(this.store)) {
    const { missionId, cardId, targetNode, messageId, selection, phase } = round;
    const node = this.store.getNodeRow(missionId, targetNode);
    const card = this.board.getCard(missionId, cardId);
    const pending = pendingUpdates(this.store, round, refs);
    const message = this.message(round.messageId);
    const receipt = selection.receipt ? this.router.getEntry(selection.receipt) : null;
    const missing = selection.required.filter(
      (file) => !availableFile(this.store, missionId, file),
    );
    let status: string = phase;
    if (phase === 'sent') {
      status = message?.status ?? 'unconfirmed';
      if (node?.deliveryHold) status = 'held';
      else if (!card || !sameSession(round, node) || node?.hcStatus === 'error')
        status = 'unconfirmed';
      else if (status === 'delivered') {
        status = receipt?.meta.status === 'completed' ? 'review' : 'running';
        if (
          (round.result?.turn && round.result.turn === receipt?.meta.turn) ||
          !answerCovered(this.store, round, Number(receipt?.meta.turn ?? 0))
        )
          status = 'running';
        if (node?.hcStatus === 'blocked') status = 'blocked';
        if (status === 'review' && missing.length) status = 'missing';
      }
    }
    return {
      missionId,
      cardId,
      roundId: round.id,
      originEntryIds: round.originIds,
      targetNode,
      messageId,
      status,
      pending,
      missing,
      canCancel: message?.status === 'queued' || message?.status === 'pending',
      ...selection,
      ...round.result,
      revision: round.revision,
      claimId: round.claimId,
      targetTurn: message?.targetTurn,
      turn: receipt?.meta.turn,
      updatedAt: round.createdAt,
      cardStatus: card?.status,
    };
  }

  list() {
    const latest = this.latest();
    const refs = pendingReferences(this.store);
    const recent = latest
      .filter((round) => ['verified', 'cancelled'].includes(round.phase))
      .slice(0, 30);
    return {
      tasks: latest
        .filter(
          (round) =>
            !['verified', 'cancelled'].includes(round.phase) ||
            recent.includes(round) ||
            pendingUpdates(this.store, round, refs).length,
        )
        .map((round) => this.view(round, refs)),
    };
  }

  private release(round: Round, reason: string) {
    const { missionId, cardId, claimId } = round;
    if (!this.board.getCard(missionId, cardId)) return;
    const state = this.board.requirements.get(missionId, cardId);
    if (state.claim?.id !== claimId) return;
    delete state.claim;
    delete state.authorizedBy;
    this.board.requirements.save(missionId, cardId, state, actor, reason, {
      claimId,
      roundId: round.id,
    });
  }

  cancelled(messageId: string) {
    const round = roundForMessage(this.store, messageId);
    if (round?.phase === 'sent')
      void this.cancel(round.id).catch(() => {
        // Another card edit may already have invalidated this message under its own lock.
        this.runtime.changed(round.missionId);
      });
  }

  private async cancel(roundId: string) {
    const round = this.read(roundId);
    if (round.phase === 'cancelled') return this.view(round);
    if (!['sent', 'preparing'].includes(round.phase)) throw new GateError('该轮已结束');
    this.store.db.transaction(
      () => {
        const message = this.message(round.messageId);
        if (message && !['queued', 'pending', 'cancelled'].includes(message.status))
          throw new GateError('已开始投递，请核实实际进展');
        this.store.db
          .update(taskRounds)
          .set({ phase: 'cancelled' })
          .where(eq(taskRounds.id, round.id))
          .run();
        this.release(round, 'task_cancelled');
        if (message && message.status !== 'cancelled')
          this.runtime.delivery.cancelMessage(message.id);
      },
      { behavior: 'immediate' },
    );
    const card = this.board.getCard(round.missionId, round.cardId);
    if (
      card?.status === 'running' &&
      card.assignee_node === round.targetNode &&
      this.board.requirements.get(round.missionId, round.cardId).revision === round.revision
    ) {
      await this.board.upsertCard(round.missionId, {
        id: round.cardId,
        expectedVersion: card.version,
        assignee_node: null,
        status: 'backlog',
        actorNode: actor,
      });
    }
    this.runtime.changed(round.missionId);
    return this.view(this.read(roundId));
  }

  async returnTask(missionId: string, nodeId: string, body: unknown) {
    const { id, claimId, reason } = returnInput.parse(body);
    const round = currentRound(this.store, missionId, id);
    const node = this.store.getNodeRow(missionId, nodeId);
    if (
      !round ||
      round.claimId !== claimId ||
      round.targetNode !== nodeId ||
      !sameSession(round, node) ||
      node?.deliveryHold ||
      this.message(round.messageId)?.status !== 'delivered'
    )
      throw new GateError('需要当前委派的执行者', 403);
    if (round.phase === 'returned') return { returned: true };
    if (round.phase !== 'sent' || this.board.requirements.get(missionId, id).claim?.id !== claimId)
      throw new GateError('原委派已失效');
    const card = this.board.getCard(missionId, id);
    if (!card) throw new GateError('卡片已变化');
    await this.board.upsertCard(
      missionId,
      {
        id,
        status: 'backlog',
        expectedVersion: card.version,
        actorNode: nodeId,
        assignee_node: null,
      },
      () => {
        if (
          this.board.requirements.get(missionId, id).claim?.id !== claimId ||
          this.store.getNodeRow(missionId, nodeId)?.deliveryHold
        )
          throw new GateError('原委派已失效');
        this.release(round, 'task_returned');
        this.store.db
          .update(taskRounds)
          .set({
            phase: 'returned',
            result: { conclusion: '误派退回', evidence: redactSecrets(reason) },
          })
          .where(eq(taskRounds.id, round.id))
          .run();
      },
    );
    this.runtime.changed(missionId);
    return { returned: true };
  }

  private checkResult(round: Round, covered?: string[]) {
    const { missionId, cardId, selection } = round;
    const track = this.store.db
      .select()
      .from(superagentTracks)
      .where(eq(superagentTracks.id, selection.trackId ?? ''))
      .get();
    const card = this.board.getCard(missionId, cardId);
    const node = this.store.getNodeRow(missionId, round.targetNode);
    if (
      !card ||
      round.phase !== 'sent' ||
      currentRound(this.store, missionId, cardId)?.id !== round.id ||
      !sameSession(round, node) ||
      node?.deliveryHold ||
      pendingUpdates(this.store, round).length
    )
      throw new GateError('有更新、接管或执行环境变化，请重新核对');
    const state = this.board.requirements.current(missionId, card, round.revision);
    if (card.depends_on.some((id) => this.board.getCard(missionId, id)?.status !== 'done'))
      throw new GateError('前置任务发生变化');
    const receipt = selection.receipt && this.router.getEntry(selection.receipt);
    if (
      state.paused ||
      state.inboxId ||
      state.claim?.id !== round.claimId ||
      track?.status !== 'settled' ||
      (track.sessionId && track.sessionId !== node?.sessionId) ||
      this.message(round.messageId)?.status !== 'delivered' ||
      !receipt ||
      receipt.meta.status !== 'completed' ||
      typeof receipt.meta.turn !== 'number' ||
      receipt.meta.turn <= track.baselineTurn
    )
      throw new GateError('尚无本轮可核实的执行结果');
    if (!answerCovered(this.store, round, receipt.meta.turn))
      throw new GateError('等待本轮执行者处理最新答复');
    if (covered) {
      if (
        round.originIds.some((id) => !covered.includes(id)) ||
        covered.some((id) => !round.originIds.includes(id))
      )
        throw new GateError('核验必须覆盖本轮所有要求');
      const missing = selection.required.filter(
        (file) => !availableFile(this.store, missionId, file),
      );
      if (missing.length) throw new GateError('缺少约定文件 ' + missing.join(', '));
    }
    return { card, turn: receipt.meta.turn };
  }

  private async result(body: unknown, final: boolean) {
    const input = resultInput.parse(body);
    const round = this.read(input.roundId);
    const { missionId, cardId, originIds, selection } = round;
    const conclusion = redactSecrets(input.conclusion);
    const evidence = redactSecrets(input.evidence);
    if (
      final &&
      round.phase === 'verified' &&
      round.result?.conclusion === conclusion &&
      round.result.evidence === evidence &&
      JSON.stringify(round.result.coveredEntryIds) === JSON.stringify(input.coveredEntryIds)
    )
      return this.view(round);
    const covered = final ? (input.coveredEntryIds ?? []) : undefined;
    const { card, turn } = this.checkResult(round, covered);
    if (!final) {
      this.store.db.transaction(() => {
        this.store.db
          .update(taskRounds)
          .set({ result: { conclusion, evidence, turn } })
          .where(eq(taskRounds.id, round.id))
          .run();
        this.store.db
          .update(superagentTracks)
          .set({ status: 'watching', baselineTurn: turn, settledAt: null })
          .where(eq(superagentTracks.id, selection.trackId!))
          .run();
      });
      return this.view(this.read(round.id));
    }
    let entry: SuperAgentEntry | undefined;
    const updated = await this.board.upsertCard(
      missionId,
      {
        id: cardId,
        expectedVersion: card.version,
        actorNode: actor,
        status: 'done',
        artifacts: selection.required,
      },
      () => {
        this.checkResult(this.read(round.id), covered);
        this.release(round, 'task_verified');
        entry = this.router.appendEntry(
          {
            role: 'assistant',
            replyToId: originIds[0],
            focusMissionId: missionId,
            focusNodeId: round.targetNode,
            content: [conclusion, evidence, ...selection.required].join('\n'),
            meta: {
              task_verified: true,
              origin_entry_ids: originIds,
              roundId: round.id,
              cardId,
              track_id: selection.trackId,
              items: [
                {
                  roundId: round.id,
                  cardId,
                  missionId,
                  nodeId: round.targetNode,
                  trackId: selection.trackId,
                  messageId: round.messageId,
                  originEntryIds: originIds,
                  turn,
                },
              ],
            },
          },
          false,
        );
        this.router.memory?.record(entry.id, { mission: missionId, origins: originIds });
        this.store.db
          .update(taskRounds)
          .set({
            phase: 'verified',
            result: { conclusion, evidence, entryId: entry.id, coveredEntryIds: covered, turn },
          })
          .where(eq(taskRounds.id, round.id))
          .run();
      },
    );
    if (entry) this.router.publishEntry(entry);
    this.runtime.changed(missionId);
    await this.runtime.scheduler.handleCardCompleted(missionId, updated, { actorNode: actor });
    return this.view(this.read(round.id));
  }

  async action(action: string, body: unknown) {
    if (action === 'route') return this.route(body);
    if (action === 'cancel')
      return this.cancel(z.object({ roundId: text }).strict().parse(body).roundId);
    if (action === 'verify' || action === 'progress') return this.result(body, action === 'verify');
    if (action === 'context') {
      const { entryId } = z.object({ entryId: text }).strict().parse(body);
      this.source(entryId);
      const resume = this.latest().filter(
        (round) => round.phase === 'sent' && pendingUpdates(this.store, round).includes(entryId),
      );
      this.router.coverTaskInput(entryId);
      for (const round of resume)
        void this.runtime.delivery.flushTarget(round.missionId, round.targetNode);
      return { entryId };
    }
    throw new Error('未知任务操作');
  }
}
