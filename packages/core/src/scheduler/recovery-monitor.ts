import type { HcTerminalStatus } from '@muho/hc-client';
import type { MissionRecoveryConfig } from '@muho/shared';
import type { DeliveryEngine } from '../comm/delivery.ts';
import type { SubscriptionAndInboxService } from '../comm/subscriptions.ts';
import type { KanbanService } from '../shared/kanban.ts';
import type { MissionStore } from '../storage/mission-store.ts';

const TRANSIENT_NETWORK_PATTERNS: RegExp[] = [
  /econnreset/i,
  /etimedout/i,
  /enotfound/i,
  /eai_again/i,
  /epipe/i,
  /socket\s+hang\s+up/i,
  /stream\s+disconnected/i,
  /network\s+(error|timeout|unreachable|changed)/i,
  /fetch\s+failed/i,
  /connection\s+(reset|refused|closed|lost|timed\s*out)/i,
  /\b(502|503|504|429)\b/,
  /rate\s*limit/i,
  /overloaded/i,
];

export type RecoveryTriggerKind = 'network.restored' | 'system.wake' | 'machine.reconnected';

export interface RecoveryTriggerResult {
  missionId: string;
  trigger: RecoveryTriggerKind;
  autoResumeEnabled: boolean;
  resumedNodes: string[];
  escalatedNodes: string[];
  routedVia: 'none' | 'dispatcher' | 'direct';
}

/**
 * Connectivity & Sleep Monitor + Optional Auto-Resume Service (ADR-0007 D1/D5).
 *
 * Strictly adheres to GLOSSARY.md: NEVER mutates or extends hc-core's native 5-state `hc_status`.
 * Instead stores lightweight `interrupt_reason` / `auto_resume_attempts` observation metadata
 * on `nodes`, and operates independently of `scheduler.enabled` so manual Missions benefit too.
 */
export class RecoveryMonitorService {
  private readonly store: MissionStore;
  private readonly kanban: KanbanService;
  private readonly delivery: DeliveryEngine;
  private readonly subs: SubscriptionAndInboxService;
  private readonly sleepThresholdMs: number;
  private readonly wakeWindowMs: number;
  private lastClockMs: number;
  private lastWakeMs = 0;

  constructor(options: {
    store: MissionStore;
    kanban: KanbanService;
    delivery: DeliveryEngine;
    subs: SubscriptionAndInboxService;
    sleepThresholdMs?: number;
    wakeWindowMs?: number;
    nowMs?: number;
  }) {
    this.store = options.store;
    this.kanban = options.kanban;
    this.delivery = options.delivery;
    this.subs = options.subs;
    this.sleepThresholdMs = options.sleepThresholdMs ?? 30_000;
    this.wakeWindowMs = options.wakeWindowMs ?? 60_000;
    this.lastClockMs = options.nowMs ?? Date.now();
  }

  static isTransientNetworkError(msg?: string | null, screenTail?: string | null): boolean {
    const haystack = `${msg ?? ''}\n${screenTail ?? ''}`.trim();
    if (!haystack) return false;
    return TRANSIENT_NETWORK_PATTERNS.some((re) => re.test(haystack));
  }

  getRecoveryConfig(missionId: string): MissionRecoveryConfig {
    try {
      const mf = this.store.readMissionYaml(missionId);
      return {
        auto_resume: mf.recovery?.auto_resume ?? false,
        max_attempts: mf.recovery?.max_attempts ?? 3,
      };
    } catch {
      return { auto_resume: false, max_attempts: 3 };
    }
  }

  /**
   * Detects OS sleep/wake via monotonic clock jump (> sleepThresholdMs between periodic ticks).
   */
  checkClockJump(nowMs = Date.now()): { woke: boolean; gapMs: number } {
    const gapMs = nowMs - this.lastClockMs;
    this.lastClockMs = nowMs;
    if (gapMs > this.sleepThresholdMs) {
      this.lastWakeMs = nowMs;
      return { woke: true, gapMs };
    }
    return { woke: false, gapMs };
  }

  isWithinWakeWindow(nowMs = Date.now()): boolean {
    return this.lastWakeMs > 0 && nowMs - this.lastWakeMs <= this.wakeWindowMs;
  }

  /**
   * Observes a node runtime transition without altering `hc_status`.
   * Tags `interrupt_reason = 'network_or_sleep'` when a transient disconnect or sleep stall occurs,
   * and clears the tag once the node resumes healthy execution.
   */
  observeNodeTransition(input: {
    missionId: string;
    nodeId: string;
    previousStatus: string | null;
    status: HcTerminalStatus | null;
    screenTail?: string | null;
    nowMs?: number;
  }): { tagged: boolean; cleared: boolean } {
    const now = input.nowMs ?? Date.now();
    const nodeRow = this.store.getNodeRow(input.missionId, input.nodeId);
    if (!nodeRow?.client) {
      return { tagged: false, cleared: false };
    }

    const nextState = input.status?.state ?? null;

    if (nextState === 'error') {
      // Edge-triggered: never re-tag or duplicate `node.interrupted` while already in error / tagged
      if (input.previousStatus === 'error' || nodeRow.interruptReason === 'network_or_sleep') {
        return { tagged: false, cleared: false };
      }
      const transient =
        RecoveryMonitorService.isTransientNetworkError(input.status?.msg, input.screenTail) ||
        this.isWithinWakeWindow(now);
      if (transient) {
        this.store.patchNodeRuntime(input.missionId, input.nodeId, {
          interruptReason: 'network_or_sleep',
          interruptedAt: now,
        });
        this.store.appendEvent({
          missionId: input.missionId,
          actorNode: 'system:recovery',
          targetNode: input.nodeId,
          kind: 'node.interrupted',
          payload: {
            reason: 'network_or_sleep',
            statusMsg: input.status?.msg ?? null,
            withinWakeWindow: this.isWithinWakeWindow(now),
          },
        });
        return { tagged: true, cleared: false };
      }
      return { tagged: false, cleared: false };
    }

    // If within wake window and a node assigned to a running card suddenly went idle/done from working
    if (
      (nextState === 'idle' || nextState === 'done') &&
      input.previousStatus === 'working' &&
      this.isWithinWakeWindow(now) &&
      nodeRow.interruptReason !== 'network_or_sleep'
    ) {
      const hasRunningCard =
        this.kanban.listCards(input.missionId, { status: 'running', assignee: input.nodeId })
          .length > 0;
      if (hasRunningCard) {
        this.store.patchNodeRuntime(input.missionId, input.nodeId, {
          interruptReason: 'network_or_sleep',
          interruptedAt: now,
        });
        this.store.appendEvent({
          missionId: input.missionId,
          actorNode: 'system:recovery',
          targetNode: input.nodeId,
          kind: 'node.interrupted',
          payload: { reason: 'network_or_sleep', trigger: 'wake_stall' },
        });
        return { tagged: true, cleared: false };
      }
    }

    // Clear interrupt tag once node cleanly returns to working
    if (nextState === 'working' && nodeRow.interruptReason) {
      this.store.patchNodeRuntime(input.missionId, input.nodeId, {
        interruptReason: null,
        interruptedAt: null,
        autoResumeAttempts: 0,
      });
      return { tagged: false, cleared: true };
    }

    return { tagged: false, cleared: false };
  }

  /**
   * Marks nodes on a reconnected remote machine that were `machine_offline` and still hold
   * incomplete work so they can be auto-resumed if `recovery.auto_resume` is enabled.
   */
  markMachineReconnected(missionId: string, machineName: string, nowMs = Date.now()): string[] {
    const nodes = this.store.listNodeRows(missionId);
    const runningAssignees = new Set(
      this.kanban
        .listCards(missionId, { status: 'running' })
        .map((c) => c.assignee_node)
        .filter((x): x is string => Boolean(x)),
    );
    const marked: string[] = [];
    for (const n of nodes) {
      if (!n.client || n.hcMachine !== machineName) continue;
      if (
        n.reconcileState === 'machine_offline' &&
        (n.hcStatus === 'error' || runningAssignees.has(n.id))
      ) {
        this.store.patchNodeRuntime(missionId, n.id, {
          interruptReason: 'network_or_sleep',
          interruptedAt: nowMs,
        });
        marked.push(n.id);
      }
    }
    return marked;
  }

  /**
   * Executes recovery auto-resume for a Mission upon `network.restored` / `system.wake` /
   * `machine.reconnected`. Works whether `scheduler.enabled` is true OR false!
   */
  triggerRecovery(missionId: string, trigger: RecoveryTriggerKind): RecoveryTriggerResult {
    const recovery = this.getRecoveryConfig(missionId);
    if (!recovery.auto_resume) {
      return {
        missionId,
        trigger,
        autoResumeEnabled: false,
        resumedNodes: [],
        escalatedNodes: [],
        routedVia: 'none',
      };
    }

    const missionFile = this.store.readMissionYaml(missionId);
    const schedulerEnabled = missionFile.scheduler?.enabled ?? false;
    const dispatcherNodeId = missionFile.scheduler?.dispatcher_node ?? 'dispatcher';
    const hasDispatcher =
      schedulerEnabled && Boolean(this.store.getNodeRow(missionId, dispatcherNodeId));

    const nodes = this.store.listNodeRows(missionId);
    const interrupted = nodes.filter(
      (n) =>
        n.client &&
        n.interruptReason === 'network_or_sleep' &&
        (!hasDispatcher || n.id !== dispatcherNodeId) &&
        n.reconcileState !== 'machine_offline',
    );

    if (interrupted.length === 0) {
      return {
        missionId,
        trigger,
        autoResumeEnabled: true,
        resumedNodes: [],
        escalatedNodes: [],
        routedVia: 'none',
      };
    }

    const runningCards = this.kanban.listCards(missionId, { status: 'running' });
    const cardByNode = new Map<string, string>();
    for (const c of runningCards) {
      if (c.assignee_node) cardByNode.set(c.assignee_node, `${c.id} (${c.title})`);
    }

    const resumedNodes: string[] = [];
    const escalatedNodes: string[] = [];
    const dispatcherBatch: string[] = [];

    for (const n of interrupted) {
      const nextAttempts = n.autoResumeAttempts + 1;
      if (nextAttempts > recovery.max_attempts) {
        this.store.patchNodeRuntime(missionId, n.id, {
          interruptReason: null,
          interruptedAt: null,
        });
        this.subs.createInboxItem({
          missionId,
          nodeId: n.id,
          kind: 'error',
          title: `Node "${n.id}" exceeded auto-resume limit (${recovery.max_attempts})`,
          summary: `Interrupted by network/sleep (${trigger}) and failed to recover after ${recovery.max_attempts} automatic resume attempts.`,
          question: 'Please inspect the terminal and manually resume or intervene.',
          dedupeOpen: true,
        });
        escalatedNodes.push(n.id);
        continue;
      }

      this.store.patchNodeRuntime(missionId, n.id, {
        autoResumeAttempts: nextAttempts,
      });
      resumedNodes.push(n.id);

      const cardHint = cardByNode.get(n.id);
      if (hasDispatcher) {
        dispatcherBatch.push(
          `- ${n.id} (attempt ${nextAttempts}/${recovery.max_attempts}${cardHint ? `, card: ${cardHint}` : ''})`,
        );
      } else {
        this.delivery.enqueueMessage({
          missionId,
          fromNode: 'system:recovery',
          toNode: n.id,
          relation: 'system',
          kind: 'notice',
          expectsReply: false,
          content:
            `[Auto-Resume ${nextAttempts}/${recovery.max_attempts}] 检测到网络中断或电脑休眠已恢复（${trigger}）。` +
            `请检查当前进度并继续完成未结束的工作${cardHint ? `（关联看板卡片：${cardHint}）` : ''}。`,
        });
      }
    }

    if (hasDispatcher && dispatcherBatch.length > 0) {
      this.delivery.enqueueMessage({
        missionId,
        fromNode: 'system:recovery',
        toNode: dispatcherNodeId,
        relation: 'system',
        kind: 'notice',
        expectsReply: false,
        content: [
          `[Recovery Notice: ${trigger}] 检测到网络/休眠中断已恢复，以下节点需要核对状态并发送续跑指令：`,
          ...dispatcherBatch,
          '请确认对应任务尚未完成，并通过 `muho send <node> "检测到网络/休眠恢复，请继续未完成任务..."` 唤醒续跑。',
        ].join('\n'),
      });
    }

    const routedVia: 'none' | 'dispatcher' | 'direct' =
      resumedNodes.length > 0 ? (hasDispatcher ? 'dispatcher' : 'direct') : 'none';

    this.store.appendEvent({
      missionId,
      actorNode: 'system:recovery',
      kind: 'recovery.auto_resume_triggered',
      payload: {
        trigger,
        routedVia,
        resumedNodes,
        escalatedNodes,
      },
    });

    return {
      missionId,
      trigger,
      autoResumeEnabled: true,
      resumedNodes,
      escalatedNodes,
      routedVia,
    };
  }
}
