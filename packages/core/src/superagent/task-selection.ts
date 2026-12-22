import { existsSync, realpathSync } from 'node:fs';
import { normalize } from 'node:path';
import type { KanbanCard } from '@muho/shared';
import { and, eq, inArray } from 'drizzle-orm';
import { inboxItems, messages, nodes } from '../db/schema.ts';
import { isTerminalForegroundShell } from '../reconciler.ts';
import { GateError } from '../shared/requirements.ts';
import type { Round } from './task-ledger.ts';
import type { Route, Runtime } from './task-routing.ts';

type NodeRow = typeof nodes.$inferSelect;

function pathKey(machine: string, path: string) {
  return machine === 'local' && existsSync(path) ? realpathSync(path) : normalize(path);
}

export function sameSession(round: Round, node?: NodeRow | null) {
  return (
    node &&
    node.hcAddress === round.selection.address &&
    (!round.selection.sessionId || node.sessionId === round.selection.sessionId) &&
    node.hcMachine === round.selection.machine &&
    node.workspacePath === round.selection.workspace &&
    (node.effectiveWorkspacePath ?? node.workspacePath) === round.selection.effectivePath
  );
}

function relevant(goal: string, role: string) {
  const words = (s: string) => s.toLowerCase().match(/[a-z0-9]{3,}|[\p{Script=Han}]+/gu) ?? [];
  const label = role.toLowerCase();
  const generic = new Set([
    'the',
    'and',
    'for',
    'from',
    'with',
    'test',
    'this',
    'that',
    'fix',
    'check',
    'code',
    'agent',
    'node',
  ]);
  return words(goal).some(
    (word) =>
      !generic.has(word) &&
      (label.includes(word) ||
        (/\p{Script=Han}/u.test(word) &&
          Array.from(word).some((_, i) => i > 0 && label.includes(word.slice(i - 1, i + 1))))),
  );
}

export class TaskSelector {
  private readonly store;
  private readonly board;
  constructor(private runtime: Runtime) {
    this.store = runtime.store;
    this.board = runtime.kanban;
  }

  busy(node: NodeRow, exceptCard?: string) {
    const db = this.store.db;
    if (
      db
        .select()
        .from(messages)
        .where(
          and(
            eq(messages.missionId, node.missionId),
            eq(messages.toNode, node.id),
            inArray(messages.status, ['pending', 'queued', 'delivering', 'unconfirmed']),
          ),
        )
        .limit(1)
        .get()
    )
      return true;
    if (
      db
        .select()
        .from(inboxItems)
        .where(
          and(
            eq(inboxItems.missionId, node.missionId),
            eq(inboxItems.nodeId, node.id),
            eq(inboxItems.status, 'open'),
          ),
        )
        .limit(1)
        .get()
    )
      return true;
    return this.board
      .listCards(node.missionId)
      .some(
        (card) =>
          card.id !== exceptCard &&
          card.status !== 'done' &&
          ((card.assignee_node === node.id && card.status === 'running') ||
            this.board.requirements.get(node.missionId, card.id).claim?.targetNode === node.id),
      );
  }

  async select(input: Route, missionId: string, card: KanbanCard | null, previous?: Round) {
    const yaml = this.store.readMissionYaml(missionId);
    const machine = input.machine ?? card?.t_machine ?? previous?.selection.machine;
    const workspace = input.workspace ?? card?.t_workspace ?? previous?.selection.workspace;
    const candidates = this.store.listNodeRows(missionId);
    const prior =
      previous &&
      candidates.find((node) => node.id === previous.targetNode && sameSession(previous, node));
    if (prior?.deliveryHold) throw new GateError('原任务正由用户接管，请先核对并交回');
    const archive =
      previous &&
      !prior &&
      !input.fresh &&
      previous.phase !== 'returned' &&
      this.runtime.archives
        .listArchives({ missionId })
        .find(
          (a) =>
            a.origin_node_id === previous.targetNode &&
            Date.parse(a.archived_at) >= previous.createdAt &&
            (previous.selection.sessionId
              ? a.session_id === previous.selection.sessionId
              : a.kanban_card_id === previous.cardId),
        );
    const ordered = candidates
      .map((node) => {
        const role = yaml.nodes.find((n) => n.id === node.id)?.agent?.role ?? '';
        const score =
          node === prior && previous?.phase !== 'returned'
            ? 3
            : node.id === input.preferredNode
              ? 2
              : relevant(input.goal, [node.id, node.description, role].join(' '))
                ? 1
                : 0;
        return { node, score };
      })
      .sort((a, b) => b.score - a.score);
    if (input.write && !workspace && !input.nodeId && !input.preferredNode && !prior) {
      const directories = new Set(
        ordered
          .filter(({ score }) => score > 0)
          .map(({ node }) => JSON.stringify([node.hcMachine, node.workspacePath])),
      );
      if (directories.size > 1) throw new GateError('多个仓库匹配，请先确认写入目标');
    }
    for (const { node, score } of ordered) {
      const named = input.nodeId === node.id;
      if (input.nodeId ? !named : !score || input.fresh || archive) continue;
      if (
        !node.client ||
        !node.hcAddress ||
        node.nodeRole !== 'normal' ||
        node.ownership !== 'managed' ||
        node.reconcileState !== 'synced' ||
        node.interruptReason ||
        node.deliveryHold ||
        node.id === (yaml.scheduler?.dispatcher_node ?? 'dispatcher') ||
        (previous?.targetNode === node.id && (!prior || previous.phase === 'returned')) ||
        (machine && node.hcMachine !== machine) ||
        (input.client && input.client !== node.client) ||
        (workspace && node.workspacePath !== workspace && node.effectiveWorkspacePath !== workspace)
      )
        continue;
      if (
        input.write &&
        node.isolation === 'git-worktree' &&
        (!node.effectiveWorkspacePath || node.effectiveWorkspacePath === node.workspacePath)
      )
        continue;
      const live = await this.runtime.hc.terminalGet(node.hcAddress).catch(() => null);
      if (
        live?.state !== 'live' ||
        isTerminalForegroundShell(live) ||
        live.status?.state === 'error'
      )
        continue;
      const continuing = node === prior && previous?.phase === 'sent';
      if (
        !named &&
        !continuing &&
        (!['idle', 'done'].includes(live.status?.state ?? '') || this.busy(node, card?.id))
      )
        continue;
      return {
        targetNode: node.id,
        machine: node.hcMachine,
        workspace: node.workspacePath,
        reason: named
          ? '按用户点名排队'
          : node === prior
            ? '沿用原任务的执行会话'
            : '角色与目标匹配，节点空闲',
        selected: node,
        restore: undefined,
      };
    }
    if (input.nodeId) throw new GateError('点名节点不可用、已被接管或目标会话已变化');
    const targetNode = 'task-' + crypto.randomUUID().slice(0, 10);
    const restore = archive
      ? this.runtime.archives.planRestore(archive.archive_id, {
          nodeId: targetNode,
          machine,
          workspacePath: workspace,
          client: input.client,
          actorNode: 'operator:superagent',
        })
      : undefined;
    if (!restore && !workspace && (input.write || (machine && machine !== 'local')))
      throw new GateError('请先确认执行机和工作目录，项目已保留');
    return {
      targetNode,
      machine: restore?.node.hc.machine ?? machine ?? 'local',
      workspace:
        restore?.node.workspace.path ?? workspace ?? this.store.missionSharedDir(missionId),
      reason: restore
        ? restore.restoreMode === 'native'
          ? '恢复归档会话'
          : '通过归档镜像交接'
        : '为任务新建独立会话',
      selected: undefined,
      restore,
    };
  }

  writeConflict(machine: string, path: string, self?: NodeRow) {
    const directory = pathKey(machine, path);
    return this.store.db
      .select()
      .from(nodes)
      .where(eq(nodes.hcMachine, machine))
      .all()
      .some(
        (other) =>
          !(self && self.id === other.id && self.missionId === other.missionId) &&
          pathKey(machine, other.effectiveWorkspacePath ?? other.workspacePath) === directory &&
          (other.deliveryHold ||
            ['working', 'blocked'].includes(other.hcStatus ?? '') ||
            this.busy(other)),
      );
  }
}
