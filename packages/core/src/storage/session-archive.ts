import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { HcClient } from '@muho/hc-client';
import {
  type ArchivedSession,
  ArchivedSessionSchema,
  type EffortLevel,
  type HarnessClient,
  type NodeConfig,
  NodeConfigSchema,
} from '@muho/shared';
import { desc, eq } from 'drizzle-orm';
import { stringify } from 'yaml';
import type { DeliveryEngine } from '../comm/delivery.ts';
import * as schema from '../db/schema.ts';
import {
  buildContextBootstrapMessage,
  getHarnessAdapter,
  type NormalizedTurn,
} from '../harnesses/index.ts';
import type { SessionMirrorService } from '../harnesses/session-mirror.ts';
import { stripMuhoLabels } from '../reconciler.ts';
import { type MissionStore, writeAtomicFile } from './mission-store.ts';
import { redactSecrets } from './redact.ts';

export interface ArchiveNodeOptions {
  missionId: string;
  nodeId: string;
  title?: string;
  summary?: string;
  tags?: string[];
  kanbanCardId?: string | null;
  dropWorktree?: boolean;
  keepTerminal?: boolean;
  copyToGlobal?: boolean;
  originMissionDeleted?: boolean;
  actorNode?: string;
}

export interface ArchiveFilter {
  missionId?: string;
  q?: string;
  client?: HarnessClient;
  tag?: string;
}

export interface RestoreArchiveOptions {
  targetMissionId?: string;
  nodeId?: string;
  parent?: string | null;
  tag?: string;
  space?: string;
  machine?: string;
  workspacePath?: string;
  client?: HarnessClient;
  model?: string;
  effort?: EffortLevel;
  fallbackBootstrap?: boolean;
  actorNode?: string;
}

export interface RestorePlanResult {
  archive: ArchivedSession;
  targetMissionId: string;
  node: NodeConfig;
  restoreMode: 'native' | 'context_bootstrap';
  fallbackReason: string | null;
  resumeSessionArg: string | null;
  bootstrapPrompt: string | null;
}

/**
 * Session-Centric Archive Engine (ADR-0008):
 * Archives an Agent Node's logical session memory (SQLite `archived_sessions` + readable YAML +
 * flushed transcript mirror) while releasing its physical PTY & removing it from active
 * `mission.yaml` so topology trees stay clean and sessions remain searchable & restorable
 * across machines and CLI Harnesses.
 */
export class SessionArchiveService {
  private readonly store: MissionStore;
  private readonly hc: HcClient;
  private readonly mirror: SessionMirrorService;
  private readonly delivery: DeliveryEngine;

  constructor(options: {
    store: MissionStore;
    hc: HcClient;
    mirror: SessionMirrorService;
    delivery: DeliveryEngine;
  }) {
    this.store = options.store;
    this.hc = options.hc;
    this.mirror = options.mirror;
    this.delivery = options.delivery;
  }

  private missionArchivesDir(missionId: string): string {
    return join(this.store.missionSessionsDir(missionId), 'archives');
  }

  private generateArchiveId(): string {
    const d = new Date();
    const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    return `ARC-${ymd}-${randomBytes(3).toString('hex')}`;
  }

  private rowToArchive(row: typeof schema.archivedSessions.$inferSelect): ArchivedSession {
    return ArchivedSessionSchema.parse({
      archive_id: row.archiveId,
      mission_id: row.missionId,
      origin_mission_deleted: Boolean(row.originMissionDeleted),
      title: row.title,
      summary: row.summary,
      tags: JSON.parse(row.tagsJson || '[]'),
      origin_node_id: row.originNodeId,
      kanban_card_id: row.kanbanCardId ?? null,
      client: row.client,
      session_id: row.sessionId ?? null,
      rollout_path: row.rolloutPath ?? null,
      mirror_path: row.mirrorPath ?? null,
      machine: row.machine,
      workspace_path: row.workspacePath,
      effective_workspace_path: row.effectiveWorkspacePath,
      isolation: row.isolation || 'none',
      worktree_preserved: Boolean(row.worktreePreserved),
      model: row.model ?? null,
      effort: row.effort ?? null,
      resume_mode: row.resumeMode || 'native',
      archived_at: new Date(row.archivedAt).toISOString(),
    });
  }

  /** Shared by explicit removal and session archiving. Only surviving direct children move. */
  async removeActiveNode(
    missionId: string,
    nodeId: string,
    reason: 'deleted' | 'archived' | 'mission_deleted',
  ): Promise<void> {
    const { children } = this.store.removeNodeAndPromoteChildren(missionId, nodeId);
    if (reason === 'mission_deleted') return;

    await Promise.all(children.map(async (child) => {
      if (child.agent) {
        try {
          this.delivery.notifyParentChange(missionId, child.id, nodeId, child.parent, reason);
        } catch (error) {
          // The tree is already committed. One failed notification must not block siblings.
          this.store.appendEvent({
            missionId,
            actorNode: 'system:topology',
            targetNode: child.id,
            kind: 'node.parent_notice_failed',
            payload: { previous: nodeId, parent: child.parent, error: String(error) },
          });
        }
      }
      const address = this.store.getNodeRow(missionId, child.id)?.hcAddress;
      if (address) {
        // Only update the logical parent. Reconcile retries if the Machine is offline.
        await this.hc.terminalLabel(address, { 'muho.parent': child.parent ?? '' }).catch(() => {});
      }
    }));
  }

  /**
   * Archives an active Agent Node (ADR-0008 D1):
   * 1) Rejects Pure Terminal Nodes (`client === null`).
   * 2) Captures `session_id` via fallback if unset and flushes transcript mirror (or screen snapshot).
   * 3) Handles `git-worktree` safely (NEVER deletes non-worktree user business directories).
   * 4) Persists archive index + YAML mirror, terminates PTY, and removes node from `mission.yaml`.
   */
  async archiveNode(options: ArchiveNodeOptions): Promise<ArchivedSession> {
    const { missionId, nodeId } = options;
    const nodeRow = this.store.getNodeRow(missionId, nodeId);
    if (!nodeRow) {
      throw new Error(`Node "${nodeId}" not found in mission "${missionId}"`);
    }
    if (!nodeRow.client) {
      throw new Error(
        `Node "${nodeId}" is a Pure Terminal Node (agent: null) and has no Agent Session to archive`,
      );
    }

    const client = nodeRow.client as HarnessClient;
    const adapter = getHarnessAdapter(client);
    const parsedAgent = nodeRow.configJson
      ? (JSON.parse(nodeRow.configJson) as {
          role?: string;
          config?: { model?: string; effort?: EffortLevel };
        })
      : null;

    // Step 1: Ensure session_id capture & flush latest transcript mirror
    let sessionId = nodeRow.sessionId ?? null;
    let rolloutPath = nodeRow.rolloutPath ?? null;
    const effectiveWs = nodeRow.effectiveWorkspacePath ?? nodeRow.workspacePath;

    if (!sessionId || (adapter.client === 'mcode' && !rolloutPath)) {
      try {
        const missionFile = this.store.readMissionYaml(missionId);
        const nodeCfg = missionFile.nodes.find((n) => n.id === nodeId);
        if (nodeCfg) {
          const neverStartedHookedNode =
            !sessionId &&
            nodeCfg.ownership !== 'adopted' &&
            adapter.capabilities.supportsHooks &&
            (adapter.capabilities.emitsOsc7501 || adapter.capabilities.supportsDeterministicSessionId) &&
            nodeRow.lastTurn === 0 &&
            nodeRow.hcStatus !== 'working';
          const effectiveNodeCfg =
            sessionId && nodeCfg.agent
              ? { ...nodeCfg, agent: { ...nodeCfg.agent, session_id: sessionId } }
              : nodeCfg;
          const discovered = neverStartedHookedNode
            ? null
            : await adapter.discoverSessionFallback(
                {
                  missionId,
                  node: effectiveNodeCfg,
                  effectiveWorkspacePath: effectiveWs,
                  nodeToken: '',
                  developerInstructions: '',
                },
                this.hc,
              );
          const matchesExpected = !sessionId || discovered?.sessionId === sessionId;
          const existingOwner = discovered?.sessionId
            ? this.store.findSessionOwner(discovered.sessionId, {
                machine: nodeRow.hcMachine,
                excludeMissionId: missionId,
                excludeNodeId: nodeId,
              })
            : null;
          if (discovered && matchesExpected && !existingOwner) {
            sessionId = discovered.sessionId;
            rolloutPath = discovered.logPath || null;
            if (discovered.logPath) {
              this.mirror.bindSession({
                missionId,
                nodeId,
                machine: nodeRow.hcMachine,
                sessionId,
                remotePath: discovered.logPath,
              });
            } else {
              this.store.patchNodeRuntime(missionId, nodeId, { sessionId });
            }
          }
        }
      } catch {
        // Best-effort fallback discovery
      }
    }

    const archiveId = this.generateArchiveId();
    let mirrorAbsPath: string | null = null;
    let mirrorRelPath: string | null = null;

    if (sessionId) {
      await this.mirror.syncNodeSession(missionId, nodeId).catch(() => null);
      const localMirror = this.mirror.localSessionPath(missionId, sessionId);
      if (existsSync(localMirror)) {
        mirrorAbsPath = localMirror;
        mirrorRelPath = `sessions/${sessionId.replace(/[^a-zA-Z0-9._-]/g, '_')}.jsonl`;
      }
    }

    // If no transcript file exists yet and terminal is live, capture redacted screen snapshot
    if (!mirrorAbsPath && nodeRow.hcAddress) {
      const screen = await this.hc.terminalRead(nodeRow.hcAddress, 120).catch(() => '');
      if (screen.trim()) {
        const snapPath = join(this.missionArchivesDir(missionId), `${archiveId}.snapshot.jsonl`);
        const snapLine = JSON.stringify({
          role: 'assistant',
          text: redactSecrets(screen.trim()),
          timestamp: new Date().toISOString(),
        });
        writeAtomicFile(snapPath, `${snapLine}\n`);
        mirrorAbsPath = snapPath;
        mirrorRelPath = `sessions/archives/${archiveId}.snapshot.jsonl`;
      }
    }

    // Copy mirror to durable global `$MUHO_HOME/archives/` when requested (e.g. before Mission delete)
    if (options.copyToGlobal && mirrorAbsPath && existsSync(mirrorAbsPath)) {
      const globalMirror = join(this.store.globalArchivesDir(), `${archiveId}.jsonl`);
      mkdirSync(this.store.globalArchivesDir(), { recursive: true });
      copyFileSync(mirrorAbsPath, globalMirror);
      mirrorRelPath = globalMirror;
    }

    // Step 2: Handle git-worktree cleanup safely (NEVER touch non-worktree business directories)
    let worktreePreserved = false;
    if (nodeRow.isolation === 'git-worktree') {
      if (options.dropWorktree) {
        const on = nodeRow.hcMachine !== 'local' ? nodeRow.hcMachine : undefined;
        const managedWtDir = join(nodeRow.workspacePath, '.muho-worktrees', missionId, nodeId);
        const wtRes = await this.hc
          .machineExec({
            on,
            cwd: nodeRow.workspacePath,
            argv: ['git', 'worktree', 'remove', '--force', managedWtDir],
          })
          .catch(() => ({ code: 1, stdout: '', stderr: '' }));
        if (wtRes.code !== 0) {
          await this.hc
            .machineExec({
              on,
              cwd: nodeRow.workspacePath,
              argv: ['rm', '-rf', managedWtDir],
            })
            .catch(() => {});
        }
        worktreePreserved = false;
      } else {
        worktreePreserved = true;
      }
    }

    // Step 3: Persist archive record in SQLite + YAML metadata mirror
    const now = Date.now();
    const resumeMode: 'native' | 'snapshot_only' =
      sessionId && adapter.capabilities.supportsResume ? 'native' : 'snapshot_only';
    const title =
      options.title?.trim() || nodeRow.description?.trim() || parsedAgent?.role || nodeId;
    const summary = options.summary?.trim() || '';
    const tags = Array.from(new Set((options.tags ?? []).map((t) => t.trim()).filter(Boolean)));

    const record = ArchivedSessionSchema.parse({
      archive_id: archiveId,
      mission_id: missionId,
      origin_mission_deleted: Boolean(options.originMissionDeleted),
      title,
      summary,
      tags,
      origin_node_id: nodeId,
      kanban_card_id: options.kanbanCardId ?? null,
      client,
      session_id: sessionId,
      rollout_path: rolloutPath,
      mirror_path: mirrorRelPath,
      machine: nodeRow.hcMachine,
      workspace_path: nodeRow.workspacePath,
      effective_workspace_path: effectiveWs,
      isolation: nodeRow.isolation === 'git-worktree' ? 'git-worktree' : 'none',
      worktree_preserved: worktreePreserved,
      model: parsedAgent?.config?.model ?? null,
      effort: parsedAgent?.config?.effort ?? null,
      resume_mode: resumeMode,
      archived_at: new Date(now).toISOString(),
    });

    this.store.db
      .insert(schema.archivedSessions)
      .values({
        archiveId: record.archive_id,
        missionId: record.mission_id,
        originMissionDeleted: record.origin_mission_deleted,
        title: record.title,
        summary: record.summary,
        tagsJson: JSON.stringify(record.tags),
        originNodeId: record.origin_node_id,
        kanbanCardId: record.kanban_card_id,
        client: record.client,
        sessionId: record.session_id,
        rolloutPath: record.rollout_path,
        mirrorPath: record.mirror_path,
        machine: record.machine,
        workspacePath: record.workspace_path,
        effectiveWorkspacePath: record.effective_workspace_path,
        isolation: record.isolation,
        worktreePreserved: record.worktree_preserved,
        model: record.model,
        effort: record.effort,
        resumeMode: record.resume_mode,
        archivedAt: now,
      })
      .run();

    const yamlMetaPath = options.copyToGlobal
      ? join(this.store.globalArchivesDir(), `${archiveId}.yaml`)
      : join(this.missionArchivesDir(missionId), `${archiveId}.yaml`);
    writeAtomicFile(yamlMetaPath, stringify(record));

    // Step 4: Kill live PTY (unless keepTerminal is set) & strip muho.* labels so future nodes with the same ID never collide with this finished terminal
    if (nodeRow.hcAddress) {
      const shouldKeep =
        options.keepTerminal === true ||
        (nodeRow.ownership === 'adopted' && options.keepTerminal !== false);
      if (!shouldKeep) {
        await this.hc.terminalKill(nodeRow.hcAddress).catch(() => {});
      }
      await stripMuhoLabels(this.hc, nodeRow.hcAddress).catch(() => {});
    }

    await this.removeActiveNode(
      missionId,
      nodeId,
      options.originMissionDeleted ? 'mission_deleted' : 'archived',
    );

    this.store.appendEvent({
      missionId,
      actorNode: options.actorNode ?? 'operator:ui',
      targetNode: nodeId,
      kind: 'node.archived',
      payload: {
        archiveId: record.archive_id,
        client: record.client,
        sessionId: record.session_id,
        resumeMode: record.resume_mode,
        worktreePreserved: record.worktree_preserved,
      },
    });

    return record;
  }

  /**
   * Migrates any previously archived sessions of a Mission into durable global
   * `$MUHO_HOME/archives/` and marks `origin_mission_deleted = true` BEFORE
   * the Mission directory is trashed or purged (ADR-0008).
   */
  migrateMissionArchivesBeforeDelete(
    missionId: string,
    options?: { worktreesPurged?: boolean },
  ): void {
    const existingRows = this.store.db
      .select()
      .from(schema.archivedSessions)
      .where(eq(schema.archivedSessions.missionId, missionId))
      .all();

    if (existingRows.length === 0) return;

    const globalDir = this.store.globalArchivesDir();
    mkdirSync(globalDir, { recursive: true });

    for (const row of existingRows) {
      const arc = this.rowToArchive(row);
      let nextMirrorPath = arc.mirror_path;
      const resolvedMirror = this.resolveMirrorFilePath(arc);
      if (resolvedMirror && existsSync(resolvedMirror)) {
        const globalMirror = join(globalDir, `${arc.archive_id}.jsonl`);
        if (resolvedMirror !== globalMirror) {
          copyFileSync(resolvedMirror, globalMirror);
        }
        nextMirrorPath = globalMirror;
      }

      const nextWorktreePreserved =
        options?.worktreesPurged && arc.isolation === 'git-worktree'
          ? false
          : arc.worktree_preserved;

      const updatedRecord: ArchivedSession = {
        ...arc,
        origin_mission_deleted: true,
        mirror_path: nextMirrorPath,
        worktree_preserved: nextWorktreePreserved,
      };

      this.store.db
        .update(schema.archivedSessions)
        .set({
          originMissionDeleted: true,
          mirrorPath: nextMirrorPath,
          worktreePreserved: nextWorktreePreserved,
        })
        .where(eq(schema.archivedSessions.archiveId, arc.archive_id))
        .run();

      writeAtomicFile(join(globalDir, `${arc.archive_id}.yaml`), stringify(updatedRecord));
    }
  }

  /**
   * Archives all active Agent Nodes of a Mission into durable global `$MUHO_HOME/archives/`
   * immediately before Mission deletion (ADR-0007 D8 + ADR-0008).
   */
  async archiveMissionNodesBeforeDelete(
    missionId: string,
    options?: { keepTerminals?: boolean; killAdopted?: boolean; dropWorktree?: boolean },
  ): Promise<ArchivedSession[]> {
    const nodeRows = this.store.listNodeRows(missionId);
    const archived: ArchivedSession[] = [];
    for (const n of nodeRows) {
      if (!n.client) continue;
      try {
        const rec = await this.archiveNode({
          missionId,
          nodeId: n.id,
          keepTerminal: n.ownership === 'adopted' ? !options?.killAdopted : options?.keepTerminals,
          dropWorktree: options?.dropWorktree,
          copyToGlobal: true,
          originMissionDeleted: true,
          actorNode: 'system:mission_delete',
        });
        archived.push(rec);
      } catch {
        // Best-effort archive during mission deletion
      }
    }
    this.migrateMissionArchivesBeforeDelete(missionId, {
      worktreesPurged: options?.dropWorktree,
    });

    return archived;
  }

  listArchives(filter?: ArchiveFilter): ArchivedSession[] {
    const rows = this.store.db
      .select()
      .from(schema.archivedSessions)
      .orderBy(desc(schema.archivedSessions.archivedAt))
      .all();

    const q = filter?.q?.trim().toLowerCase();
    return rows
      .map((r) => this.rowToArchive(r))
      .filter((arc) => {
        if (filter?.missionId && arc.mission_id !== filter.missionId) return false;
        if (filter?.client && arc.client !== filter.client) return false;
        if (filter?.tag && !arc.tags.includes(filter.tag)) return false;
        if (q) {
          const hay = [
            arc.archive_id,
            arc.mission_id,
            arc.title,
            arc.summary,
            arc.origin_node_id,
            arc.machine,
            arc.workspace_path,
            arc.client,
            ...arc.tags,
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
  }

  getArchive(archiveId: string): ArchivedSession | null {
    const row = this.store.db
      .select()
      .from(schema.archivedSessions)
      .where(eq(schema.archivedSessions.archiveId, archiveId))
      .get();
    return row ? this.rowToArchive(row) : null;
  }

  private resolveMirrorFilePath(arc: ArchivedSession): string | null {
    if (!arc.mirror_path) return null;
    if (existsSync(arc.mirror_path)) return arc.mirror_path;
    const globalCandidate = join(this.store.globalArchivesDir(), `${arc.archive_id}.jsonl`);
    if (existsSync(globalCandidate)) return globalCandidate;
    if (!arc.origin_mission_deleted) {
      const missionCandidate = join(this.store.missionRoot(arc.mission_id), arc.mirror_path);
      if (existsSync(missionCandidate)) return missionCandidate;
    }
    return null;
  }

  readArchiveTranscript(archiveId: string, tailTurns = 20): NormalizedTurn[] {
    const arc = this.getArchive(archiveId);
    if (!arc) return [];
    const filePath = this.resolveMirrorFilePath(arc);
    if (!filePath) return [];
    const raw = readFileSync(filePath, 'utf8');
    return getHarnessAdapter(arc.client).normalizeSessionTurns(raw, tailTurns);
  }

  deleteArchive(archiveId: string): boolean {
    const existing = this.getArchive(archiveId);
    if (!existing) return false;
    this.store.db
      .delete(schema.archivedSessions)
      .where(eq(schema.archivedSessions.archiveId, archiveId))
      .run();

    const cleanupPaths = [
      join(this.store.globalArchivesDir(), `${archiveId}.yaml`),
      join(this.store.globalArchivesDir(), `${archiveId}.jsonl`),
      ...(!existing.origin_mission_deleted
        ? [
            join(this.missionArchivesDir(existing.mission_id), `${archiveId}.yaml`),
            join(this.missionArchivesDir(existing.mission_id), `${archiveId}.snapshot.jsonl`),
          ]
        : []),
    ];
    for (const p of cleanupPaths) {
      if (existsSync(p)) {
        try {
          unlinkSync(p);
        } catch {
          // Ignore best-effort cleanup
        }
      }
    }
    return true;
  }

  /**
   * Computes a restore plan: picks `native` resume when machine, client, workspace, worktree,
   * and `session_id` match; otherwise transparently switches to `context_bootstrap` fallback
   * (ADR-0008 D3/D4).
   */
  planRestore(archiveId: string, options: RestoreArchiveOptions = {}): RestorePlanResult {
    const archive = this.getArchive(archiveId);
    if (!archive) {
      throw new Error(`Archived session "${archiveId}" not found`);
    }

    const targetMissionId = options.targetMissionId?.trim() || archive.mission_id;
    const targetMissionRow = this.store.getMissionRow(targetMissionId);
    if (!targetMissionRow) {
      throw new Error(
        `Target mission "${targetMissionId}" not found (specify targetMissionId to restore into an active mission)`,
      );
    }

    const targetMissionFile = this.store.readMissionYaml(targetMissionId);
    const existingIds = new Set(targetMissionFile.nodes.map((n) => n.id));
    let nextNodeId = options.nodeId?.trim();
    if (!nextNodeId) {
      let suffix = 1;
      while (existingIds.has(`${archive.origin_node_id}_r${suffix}`)) {
        suffix += 1;
      }
      nextNodeId = `${archive.origin_node_id}_r${suffix}`;
    } else if (existingIds.has(nextNodeId)) {
      throw new Error(`Node "${nextNodeId}" already exists in mission "${targetMissionId}"`);
    }

    const targetMachine = options.machine?.trim() || archive.machine;
    const targetClient: HarnessClient = options.client ?? archive.client;
    const targetWorkspace = options.workspacePath?.trim() || archive.workspace_path;
    const targetEffectiveWs =
      archive.isolation === 'git-worktree' &&
      archive.worktree_preserved &&
      targetMachine === archive.machine &&
      targetWorkspace === archive.workspace_path
        ? archive.effective_workspace_path
        : targetWorkspace;

    const adapter = getHarnessAdapter(targetClient);
    let fallbackReason: string | null = null;
    if (options.fallbackBootstrap) {
      fallbackReason = 'user_requested_fallback';
    } else if (archive.resume_mode !== 'native' || !archive.session_id) {
      fallbackReason = 'missing_native_session_id';
    } else if (!adapter.capabilities.supportsResume) {
      fallbackReason = 'harness_lacks_native_resume';
    } else if (targetMachine !== archive.machine) {
      fallbackReason = `machine_changed:${archive.machine}->${targetMachine}`;
    } else if (targetClient !== archive.client) {
      fallbackReason = `client_changed:${archive.client}->${targetClient}`;
    } else if (targetWorkspace !== archive.workspace_path) {
      fallbackReason = 'workspace_changed';
    } else if (archive.isolation === 'git-worktree' && !archive.worktree_preserved) {
      fallbackReason = 'worktree_was_dropped';
    }

    const restoreMode: 'native' | 'context_bootstrap' = fallbackReason
      ? 'context_bootstrap'
      : 'native';

    const model = options.model ?? archive.model ?? undefined;
    const effort = options.effort ?? archive.effort ?? undefined;
    const node = NodeConfigSchema.parse({
      id: nextNodeId,
      description: archive.title,
      parent: options.parent ?? null,
      node_role: 'normal',
      lifecycle: 'normal',
      hc: {
        machine: targetMachine,
        space: options.space?.trim() || targetMissionId,
        tag: options.tag?.trim() || nextNodeId,
        address: null,
      },
      workspace: {
        path: targetEffectiveWs,
        isolation: 'none',
      },
      agent: {
        client: targetClient,
        session_id: restoreMode === 'native' ? archive.session_id : null,
        role: archive.title,
        config: model || effort ? { model, effort } : undefined,
      },
    });

    const resumeSessionArg =
      restoreMode === 'native'
        ? targetClient === 'pi' && archive.rollout_path
          ? archive.rollout_path
          : targetClient === 'omp' &&
              targetMachine === 'local' &&
              archive.rollout_path &&
              existsSync(archive.rollout_path)
            ? archive.rollout_path
            : archive.session_id
        : null;

    const bootstrapPrompt =
      restoreMode === 'context_bootstrap'
        ? buildContextBootstrapMessage(
            archive,
            this.readArchiveTranscript(archiveId, 15),
            fallbackReason ?? 'fallback',
          )
        : null;

    return {
      archive,
      targetMissionId,
      node,
      restoreMode,
      fallbackReason,
      resumeSessionArg,
      bootstrapPrompt,
    };
  }

  /**
   * Enqueues the Context-Bootstrap prompt onto a newly spawned fallback node and logs `archive.restored`.
   */
  finalizeRestore(input: {
    plan: RestorePlanResult;
    hcAddress: string | null;
    actorNode?: string;
  }): void {
    const { plan, hcAddress, actorNode } = input;
    if (plan.restoreMode === 'context_bootstrap' && plan.bootstrapPrompt) {
      this.delivery.enqueueMessage({
        missionId: plan.targetMissionId,
        fromNode: 'system:archive',
        toNode: plan.node.id,
        relation: 'system',
        kind: 'task',
        expectsReply: false,
        content: plan.bootstrapPrompt,
      });
    }
    this.store.appendEvent({
      missionId: plan.targetMissionId,
      actorNode: actorNode ?? 'operator:ui',
      targetNode: plan.node.id,
      kind: 'archive.restored',
      payload: {
        archiveId: plan.archive.archive_id,
        restoreMode: plan.restoreMode,
        fallbackReason: plan.fallbackReason,
        client: plan.node.agent?.client ?? null,
        hcAddress,
      },
    });
  }
}
